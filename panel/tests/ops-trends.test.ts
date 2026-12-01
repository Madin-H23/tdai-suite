// 观测台批1（2026-11-04）：趋势小时桶 + 近 24h 聚合 + 场景帽余量 + /api/ops/l2 新字段集成。
// 覆盖 REVIEW 修正项：failopen 只认 .err 事件行（.out failopen=N 汇总字段不计）、
// 无时间戳行静默跳过不报错、scene-extract task 去重作 runs 代理、旧字段形状零改动。
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import supertest from "supertest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { parseOpsTrends, readSceneFiles } from "../server/opsMetrics.js";
import { createApp, type PanelDeps } from "../server/app.js";

describe("parseOpsTrends（趋势小时桶 + 近 24h 聚合，纯函数）", () => {
  // 定窗：now=2026-11-04T01:00+08:00 → 24h 窗=2026-11-03T01:00 之后
  const NOW = new Date("2026-11-04T01:00:00.000+08:00");

  const OUT = [
    // read-budget：同小时 3 行（task 111 ×2 + task 222 ×1）+ 1 行无 task_id；over_run 1/4
    `2026-11-03T18:10:00.000+08:00 DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-budget path="a.md" chars=50000 run_chars=50000 over_file=true over_run=true crossed_run=true task_id=scene-extract-111`,
    `2026-11-03T18:20:00.000+08:00 DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-budget path="b.md" chars=20000 run_chars=70000 over_file=false over_run=false crossed_run=false task_id=scene-extract-111`,
    `2026-11-03T18:30:00.000+08:00 DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-budget path="c.md" chars=10000 run_chars=80000 over_file=false over_run=false crossed_run=false task_id=scene-extract-222`,
    `2026-11-03T18:40:00.000+08:00 DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-budget path="d.md" chars=1000 run_chars=1000 over_file=false over_run=false crossed_run=false`,
    // 30h 前（窗外）：进桶、不进 24h 聚合
    `2026-11-01T19:00:00.000+08:00 DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-budget path="old.md" chars=9000 run_chars=9000 over_file=true over_run=true crossed_run=true task_id=scene-extract-333`,
    // 语义闸 .out 批次汇总行：captureGate 计数；failopen=1 是汇总字段 → 不计 failopen（.err 唯一源）
    `2026-11-04T00:52:04.463+08:00 INFO  [tdai-gateway] [memory-tdai] [capture] metric=capture_semantic_gate mode=shadow value=0 hits=0 skipped=0 oversize=0 capped=0 top=0.72 failopen=0 hash_excluded=0 session=zcode-default ms=1155`,
    `2026-11-03T23:00:00.000+08:00 INFO  [tdai-gateway] [memory-tdai] [capture] metric=capture_semantic_gate mode=shadow value=0 hits=0 top=0.79 failopen=1 session=zcode-default ms=900`,
    // ⑤⑦ 闸锚点（带时间戳，进桶）
    `2026-11-03T16:00:00.000+08:00 INFO  [tdai-gateway] [memory-tdai] [storage-tools] metric=l2_format_v2 value=1 path=职业发展.md`,
    `2026-11-03T16:30:00.000+08:00 INFO  [tdai-gateway] [memory-tdai] [recall-rank] metric=l2_recall_rank value=1 scenes=14 signals=w1:0.35`,
    // 无时间戳行：l2_scenes SEND / 非趋势行——静默跳过
    `[observability][console][metric] SEND metric=l2_scenes_created instance=default value=1`,
    `2026-11-03T18:50:00.000+08:00 DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-cache-metrics would_hit=true path="a.md" chars=50000 hash=abc entries=10 task_id=scene-extract-111`,
  ].join("\n");

  const ERR = [
    // 写侧帽拒绝：10-31 旧事件（12 天尾窗，窗外——REVIEW §2 的误报防）+ 24h 内 1 次
    `2026-10-31T10:05:47.661+08:00 WARN  [tdai-gateway] [memory-tdai] [storage-tools] edit rejected (over_scene_char_cap): "技术研究-TDAI记忆系统治理与观测.md" 216938/32000 chars`,
    `2026-11-03T20:00:00.000+08:00 WARN  [tdai-gateway] [memory-tdai] [storage-tools] write rejected (over_scene_char_cap): "a.md" 40000/32000 chars`,
    // no-op 门控 / 迭代撞顶（24h 内各 1）
    `2026-11-03T17:04:22.216+08:00 WARN  [tdai-gateway] [memory-tdai] [extractor] l2-noop-processed instance=default created=0 updated=0 deleted=0 — 全零 diff 轮（只观测，游标照常）`,
    `2026-11-03T11:06:00.000+08:00 WARN  [tdai-gateway] [memory-tdai] [standalone-runner] run() hit tool-iteration cap: steps=20 >= maxIterations=20, last step finishReason=tool-calls`,
    // failopen 事件行（.err 唯一源）+ 25h 前旧事件（窗外）
    `2026-11-03T12:21:09.808+08:00 WARN  [tdai-gateway] [memory-tdai][capture-semantic-gate] metric=capture_semantic_gate status=failopen reason=judge_failed err=The operation was aborted due to timeout`,
    `2026-11-02T00:00:00.000+08:00 WARN  [tdai-gateway] [memory-tdai][capture-semantic-gate] metric=capture_semantic_gate status=failopen reason=judge_failed err=old`,
    // L2 失败：09:24 同分钟两行（run() failed + Task failed 重试行）= 1 次事件；12:21 再 1 次
    `2026-11-03T09:24:40.100+08:00 ERROR [tdai-gateway] [memory-tdai] [standalone-runner] run() failed after 10732ms: No output generated`,
    `2026-11-03T09:24:40.449+08:00 WARN  [tdai-gateway] [pipeline-worker] Task failed (retry 1/3, delay=5000ms): [memory-tdai] [pipeline-factory] [L2] 场景抽取失败 1/1 组 — team:default|agent:default: No output generated. Check the stream for errors.`,
    `2026-11-03T12:21:09.804+08:00 ERROR [tdai-gateway] [memory-tdai] [standalone-runner] run() failed after 15047ms: The operation was aborted due to timeout`,
    // 无时间戳失败 trace（EXCEPTION + 续行）——跳过不报错、不计数
    `[observability][console][trace] EXCEPTION span=core.l2.extraction error=[memory-tdai] [pipeline-factory] [L2] 场景抽取失败 — No output generated. Check the stream for errors.`,
    `  error: '[memory-tdai] [pipeline-factory] [L2] 场景抽取失败 — No output generated.',`,
    // ⑥ 闸（err 落点，带时间戳）
    `2026-11-03T15:00:00.000+08:00 INFO  [tdai-gateway] [memory-tdai] [standalone-runner] metric=l2_supersede value=12 path=技术研究-后台服务架构学习.md`,
  ].join("\n");

  const t = parseOpsTrends(OUT, ERR, NOW);

  it("24h 聚合：窗外旧事件不计（帽拒绝 10-31 / failopen 11-02）", () => {
    expect(t.capRejections24h).toBe(1);
    expect(t.failopen24h).toBe(1);
    expect(t.noop24h).toBe(1);
    expect(t.iterationCapWarn24h).toBe(1);
    expect(t.readEvents24h).toBe(4);
    expect(t.overRun24h).toBe(1);
    expect(t.l2Runs24h).toBe(2); // task 111/222 去重；333 在窗外
  });

  it("L2 失败按分钟去重：同分钟 run() failed + Task failed = 1 次 → 今日真实 2 次", () => {
    expect(t.l2Failures24h).toBe(2);
  });

  it("failopen 双流防重：.out 汇总行 failopen=1 字段不计（只认 .err 事件行）", () => {
    // .err 事件行仅 12:21 一条在窗内（11-02 旧事件窗外、.out 23:00 汇总行字段形态不计）
    expect(t.failopen24h).toBe(1);
  });

  it("小时桶：scene-extract task 去重、over_run 计数、无 task_id 行不进 runs", () => {
    const b18 = t.buckets.find((b) => b.hour === "2026-11-03T18:00")!;
    expect(b18).toMatchObject({ readEvents: 4, overRun: 1, l2Runs: 2, capRejections: 0 });
    const bOld = t.buckets.find((b) => b.hour === "2026-11-01T19:00")!;
    expect(bOld).toMatchObject({ readEvents: 1, overRun: 1, l2Runs: 1 });
  });

  it("小时桶：帽拒绝 / 四闸（capture_semantic_gate / l2_supersede / l2_format_v2 / l2_recall_rank）", () => {
    expect(t.buckets.find((b) => b.hour === "2026-10-31T10:00")).toMatchObject({ capRejections: 1 });
    expect(t.buckets.find((b) => b.hour === "2026-11-03T20:00")).toMatchObject({ capRejections: 1 });
    expect(t.buckets.find((b) => b.hour === "2026-11-03T15:00")).toMatchObject({ l2Supersede: 1 });
    expect(t.buckets.find((b) => b.hour === "2026-11-03T16:00")).toMatchObject({ l2FormatV2: 1, l2RecallRank: 1 });
    expect(t.buckets.find((b) => b.hour === "2026-11-03T23:00")).toMatchObject({ captureGate: 1 });
    expect(t.buckets.find((b) => b.hour === "2026-11-04T00:00")).toMatchObject({ captureGate: 1 });
  });

  it("桶升序、只含有事件的桶；趋势窗口按最旧/最新贡献行实测", () => {
    const hours = t.buckets.map((b) => b.hour);
    expect([...hours].sort()).toEqual(hours);
    // 最旧=2026-10-31T10:05:47.661（帽拒绝），最新=2026-11-04T00:52:04.463（语义闸）→ ≈86.8h
    expect(t.trendWindowHours).toBe(86.8);
  });

  it("全无时间戳输入：空桶、窗口 0、计数 0、不报错", () => {
    const t2 = parseOpsTrends(
      ["[observability][console][metric] SEND metric=l2_scenes_created instance=default value=1", "garbage"].join("\n"),
      ["[observability][console][trace] EXCEPTION ... No output generated", ""].join("\n"),
      NOW,
    );
    expect(t2.buckets).toEqual([]);
    expect(t2.trendWindowHours).toBe(0);
    expect(t2.l2Failures24h).toBe(0);
    expect(t2.readEvents24h).toBe(0);
  });

  it("noop 分子与 runs 代理窗口对齐：out 观测窗之前的 noop 不计（REVIEW §2⑥）", () => {
    // out 侧最旧 read-budget=20:00（6h 前）→ noopCutoff=max(24h 截点, 20:00)=20:00；
    // 10:00 的 noop 在 24h 内但在 out 观测窗之前 → 不计（否则 1/1=100% 假观察）
    const t4 = parseOpsTrends(
      [
        `2026-11-03T20:00:00.000+08:00 DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-budget path="a.md" chars=100 run_chars=100 over_file=false over_run=false crossed_run=false task_id=scene-extract-A`,
        `2026-11-03T20:30:00.000+08:00 DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-budget path="b.md" chars=100 run_chars=200 over_file=false over_run=false crossed_run=false task_id=scene-extract-B`,
      ].join("\n"),
      [
        `2026-11-03T10:00:00.000+08:00 WARN  [tdai-gateway] [memory-tdai] [extractor] l2-noop-processed instance=default created=0 updated=0 deleted=0 — 全零 diff 轮`,
        `2026-11-03T20:30:00.000+08:00 WARN  [tdai-gateway] [memory-tdai] [extractor] l2-noop-processed instance=default created=0 updated=0 deleted=0 — 全零 diff 轮`,
      ].join("\n"),
      NOW,
    );
    expect(t4.noop24h).toBe(1);
    expect(t4.l2Runs24h).toBe(2);
  });

  it("L2 失败四形态各自可计数（extract()/completed output=0 形态）", () => {
    const t3 = parseOpsTrends(
      "",
      [
        `2026-11-03T05:00:00.000+08:00 ERROR [tdai-gateway] [memory-tdai] [auto-capture] extract() LLM runner failed: timeout`,
        `2026-11-03T06:00:00.000+08:00 WARN  [tdai-gateway] [memory-tdai] [standalone-runner] run() completed: 5000ms, steps=20, output=0 chars`,
        `2026-11-01T06:00:00.000+08:00 WARN  [tdai-gateway] [memory-tdai] [standalone-runner] run() completed: 5000ms, steps=20, output=0 chars`,
      ].join("\n"),
      NOW,
    );
    expect(t3.l2Failures24h).toBe(2); // 窗外 completed 行不计
  });
});

describe("readSceneFiles（场景帽余量，content.length 口径）", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "scene-files-"));
    // "中"=1 个 UTF-16 码元 / 3 个 UTF-8 字节：chars=7、utf8 字节=17——口径红线断言点
    writeFileSync(join(dir, "中文场景.md"), "中".repeat(5) + "ab");
    writeFileSync(join(dir, "empty.md"), "");
    writeFileSync(join(dir, "note.txt"), "非 md 忽略");
    mkdirSync(join(dir, "sub.md")); // 目录伪装 .md：readFileSync 抛错 → 跳过不拖垮
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));

  it("chars=content.length（非字节数）；ratio=chars/cap；按 chars 降序；非 md/坏项跳过", () => {
    const rows = readSceneFiles(dir, 10);
    expect(rows).toEqual([
      { name: "中文场景.md", chars: 7, ratio: 0.7 },
      { name: "empty.md", chars: 0, ratio: 0 },
    ]);
  });

  it("目录缺失 → null（前端降级）", () => {
    expect(readSceneFiles(join(dir, "不存在"), 10)).toBeNull();
  });
});

describe("/api/ops/l2 集成（批1 新字段下发 + 旧字段零改动）", () => {
  let dir: string;
  let emptyDataDir: string;
  let app: ReturnType<typeof createApp>;
  let appNoScene: ReturnType<typeof createApp>;
  let adminCookie = "";
  const ADMIN_TOKEN = "ops-trends-admin";

  const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3600e3).toISOString();
  const failAt = iso(2); // 同一两行共享同一时间戳 → 同分钟去重

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ops-trends-route-"));
    emptyDataDir = mkdtempSync(join(tmpdir(), "ops-trends-noscene-"));

    const out = [
      `${iso(5)} DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-budget path="a.md" chars=500 run_chars=500 over_file=false over_run=true crossed_run=true task_id=scene-extract-r1`,
      `${iso(5)} DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-budget path="b.md" chars=100 run_chars=600 over_file=false over_run=false crossed_run=false task_id=scene-extract-r1`,
      `${iso(30)} DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-budget path="old.md" chars=50 run_chars=50 over_file=false over_run=true crossed_run=true task_id=scene-extract-r2`,
    ].join("\n");
    const err = [
      `${iso(3)} WARN  [tdai-gateway] [memory-tdai][capture-semantic-gate] metric=capture_semantic_gate status=failopen reason=judge_failed err=timeout`,
      `${failAt} ERROR [tdai-gateway] [memory-tdai] [standalone-runner] run() failed after 1000ms: No output generated`,
      `${failAt} WARN  [tdai-gateway] [pipeline-worker] Task failed (retry 1/3): [L2] 场景抽取失败 — No output generated.`,
      `${iso(48)} WARN  [tdai-gateway] [memory-tdai] [storage-tools] write rejected (over_scene_char_cap): "old.md" 99/10 chars`,
    ].join("\n");
    writeFileSync(join(dir, "out.log"), out, "utf-8");
    writeFileSync(join(dir, "err.log"), err, "utf-8");

    // 场景目录：大文件 ratio=0.8（chars 口径）+ 空文件
    const sceneDir = join(dir, "profiles", "team%3Adefault%7Cagent%3Adefault", "scene_blocks");
    mkdirSync(sceneDir, { recursive: true });
    writeFileSync(join(sceneDir, "大场景.md"), "中".repeat(2) + "abcdef"); // chars=8
    writeFileSync(join(sceneDir, "空.md"), "");

    const authPath = join(dir, "console-auth.json");
    writeFileSync(authPath, JSON.stringify({ adminTokenSha256: createHash("sha256").update(ADMIN_TOKEN).digest("hex"), sessions: {} }), "utf-8");
    writeFileSync(join(dir, "tdai-gateway.yaml"), "llm:\n  activeProvider: x\n  providers: []\nmemory:\n  persona:\n    sceneCharCap: 10\n", "utf-8");

    const deps: PanelDeps = {
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: dir,
      logOutPath: join(dir, "out.log"),
      logErrPath: join(dir, "err.log"),
      gatewayBaseUrl: "http://127.0.0.1:1",
      consoleAuthPath: authPath,
    };
    app = createApp(deps);
    // 第二实例：dataDir 无 profiles → sceneFiles 降级 null
    appNoScene = createApp({ ...deps, dataDir: emptyDataDir });

    const login = await supertest(app).post("/api/auth/login").send({ token: ADMIN_TOKEN });
    const sc = login.headers["set-cookie"];
    adminCookie = (Array.isArray(sc) ? sc : []).map((c: string) => c.split(";")[0]).join("; ");
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    rmSync(emptyDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });

  it("旧字段逐项在位（形状零改动）", async () => {
    const res = await supertest(app).get("/api/ops/l2").set("Cookie", adminCookie).expect(200);
    for (const key of [
      "readBudget", "cache", "l2Triples", "capRejections", "noop",
      "iterationCapWarn", "failures", "gates", "snapshots", "caps", "anchors",
    ]) {
      expect(res.body).toHaveProperty(key);
    }
    expect(res.body.gates).toEqual({
      captureShortcircuit: { events: 0 },
      supersede: { events: 0, lines: 0 },
      formatV2: { events: 0 },
      recallRank: { events: 0 },
    });
    expect(res.body.caps).toEqual({ sceneCharCap: 10 });
    expect(res.body.capRejections.count).toBe(1); // .err 尾窗全量（含 48h 前旧拒绝）
  });

  it("新字段：trends 24h 聚合 / sceneFiles 字符口径 / health / l2Failures24h", async () => {
    const res = await supertest(app).get("/api/ops/l2").set("Cookie", adminCookie).expect(200);
    expect(res.body.l2Failures24h).toBe(1); // 同分钟两行去重
    expect(res.body.trends.l2Failures24h).toBe(1);
    expect(res.body.trends.capRejections24h).toBe(0); // 48h 前旧拒绝被 24h 窗滤掉
    expect(res.body.trends.failopen24h).toBe(1);
    expect(res.body.trends.readEvents24h).toBe(2);
    expect(res.body.trends.overRun24h).toBe(1);
    expect(res.body.trends.l2Runs24h).toBe(1); // r1 去重；r2 窗外
    expect(res.body.trends.trendWindowHours).toBeGreaterThan(0);

    expect(res.body.sceneFiles).toEqual([
      { name: "大场景.md", chars: 8, ratio: 0.8 },
      { name: "空.md", chars: 0, ratio: 0 },
    ]);

    // L2 失败(红) + 场景帽 0.8(黄) + failopen(黄) → alert；红先黄后
    expect(res.body.health.level).toBe("alert");
    expect(res.body.health.concerns.map((c: { id: string }) => c.id)).toEqual([
      "l2Failures",
      "sceneRatio",
      "failopen",
    ]);
    expect(res.body.health.headline).toContain("L2 失败");
    expect(res.body.health.headline).toContain("大场景.md");
  });

  it("生产场景目录读不到 → sceneFiles=null（降级不 500）", async () => {
    const res = await supertest(appNoScene).get("/api/ops/l2").set("Cookie", adminCookie).expect(200);
    expect(res.body.sceneFiles).toBeNull();
    expect(res.body.health.concerns.find((c: { id: string }) => c.id === "sceneRatio")).toBeUndefined();
  });
});
