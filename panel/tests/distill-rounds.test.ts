// 蒸馏轮次历史 + 死信解析测试（2026-10-09 事故驱动的新功能）
// 覆盖：成功轮会话归属 / 空产出原因 / l1-deferred / l1-empty 契约行 /
//       死信块解析（L1 过滤、时间归属）/ maxRounds 截断与倒序
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { parseRecentRounds } from "../server/distill.js";

const T = (h: string, m: string, s: string) => `2026-10-09T${h}:${m}:${s}.000+08:00`;

describe("parseRecentRounds · out 轮次", () => {
  it("成功轮：Processing 归属会话 + Extraction complete 携带数字", () => {
    const out = [
      `${T("10", "02", "24")} INFO  [tdai-gateway] [memory-tdai] [capture] ⏱ Capture timing (noise)`,
      `${T("10", "14", "27")} INFO  [tdai-gateway] [pipeline-factory] [l1] Processing 10 L0 messages across 1 sessionId group(s) for session zcode-default (queried=20, sliceEnd=10, hasMore=false, hasFullBacklog=true)`,
      `${T("10", "14", "40")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=5, stored=5 (dedup merge 5)`,
      `${T("10", "14", "41")} INFO  [tdai-gateway] [pipeline-factory] [l1] L1 complete: extracted=5, stored=5 (1 group(s))`,
    ];
    const { rounds } = parseRecentRounds(out, []);
    expect(rounds).toHaveLength(1);
    expect(rounds[0]).toMatchObject({
      session: "zcode-default",
      status: "ok",
      extracted: 5,
      stored: 5,
    });
    expect(rounds[0]!.reason).toContain("dedup");
  });

  it("空产出轮：括号内原因被捕获", () => {
    const out = [
      `${T("14", "46", "32")} INFO  [tdai-gateway] [pipeline-factory] [l1] Processing 10 L0 messages across 1 sessionId group(s) for session zcode-default (queried=20, sliceEnd=10, hasMore=false, hasFullBacklog=true)`,
      `${T("14", "46", "44")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=0, stored=0 (no memories returned: 2 message(s) → 1 scene segment(s))`,
    ];
    const { rounds } = parseRecentRounds(out, []);
    expect(rounds[0]!.status).toBe("empty");
    expect(rounds[0]!.extracted).toBe(0);
    expect(rounds[0]!.reason).toContain("no memories returned");
  });

  it("延后轮：l1-deferred 带原因与会话，且不产出完成轮", () => {
    const out = [
      `${T("10", "14", "27")} INFO  [tdai-gateway] [pipeline-factory] [l1] Processing 6 L0 messages across 1 sessionId group(s) for session zcode-default (queried=6, sliceEnd=6, hasMore=false, hasFullBacklog=false)`,
      `${T("10", "19", "30")} WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-deferred reason=llm_error sessionKey=zcode-default — batch deferred, checkpoint cursor unchanged`,
    ];
    const { rounds } = parseRecentRounds(out, []);
    expect(rounds).toHaveLength(1);
    expect(rounds[0]!).toMatchObject({ session: "zcode-default", status: "deferred", reason: "llm_error" });
  });

  it("l1-empty 契约行（上游 v2.0.2+ 格式）识别为空产出轮", () => {
    const out = [
      `${T("12", "00", "00")} INFO  [tdai-gateway] [pipeline-factory] [l1] Processing 3 L0 messages across 1 sessionId group(s) for session s2-automation (queried=3, sliceEnd=3, hasMore=false, hasFullBacklog=false)`,
      `${T("12", "00", "05")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] l1-empty reason=empty_scenes sessionKey=s2-automation`,
    ];
    const { rounds } = parseRecentRounds(out, []);
    expect(rounds[0]!).toMatchObject({ session: "s2-automation", status: "empty", reason: "empty_scenes" });
  });

  it("多会话交错时轮次归属各自的 Processing 会话；输出最新在前且受 maxRounds 截断", () => {
    const out: string[] = [];
    for (let i = 0; i < 8; i++) {
      const hh = String(10 + i).padStart(2, "0");
      out.push(`${T(hh, "00", "00")} INFO  [tdai-gateway] [pipeline-factory] [l1] Processing 2 L0 messages across 1 sessionId group(s) for session sess-${i} (queried=2, sliceEnd=2, hasMore=false, hasFullBacklog=false)`);
      out.push(`${T(hh, "00", "05")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=${i + 1}, stored=${i + 1}`);
    }
    const { rounds } = parseRecentRounds(out, [], 5);
    expect(rounds).toHaveLength(5);
    expect(rounds[0]!.session).toBe("sess-7"); // 最新在前
    expect(rounds[0]!.extracted).toBe(8);
    expect(rounds[4]!.session).toBe("sess-3");
  });

  it("并行完成行自带 session/sid：逐组归属，不再依赖 Processing 行（adf734a 回归修补）", () => {
    const out = [
      `${T("16", "43", "51")} INFO  [tdai-gateway] [pipeline-factory] [l1] Processing 10 L0 messages across 3 sessionId group(s) for session zcode-default (queried=10, sliceEnd=10, hasMore=true, hasFullBacklog=false)`,
      `${T("16", "45", "01")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=3, stored=2, session=zcode-default, sid=sess-aaa`,
      `${T("16", "45", "30")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=0, stored=0, session=zcode-default, sid=sess-bbb (no memories returned: 2 message(s) → 1 scene segment(s))`,
      `${T("16", "46", "10")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=1, stored=1, session=zcode-default, sid=sess-ccc`,
    ];
    const { rounds } = parseRecentRounds(out, []);
    expect(rounds).toHaveLength(3);
    expect(rounds.map((r) => r.session)).toEqual(["sess-ccc", "sess-bbb", "sess-aaa"]); // 最新在前
    expect(rounds[1]!.reason).toContain("no memories returned"); // 原因捕获不受 session 字段影响
  });

  it("旧格式无 session/sid：首行回退 Processing 会话，后续行为「?」（过渡期兼容）", () => {
    const out = [
      `${T("09", "00", "00")} INFO  [tdai-gateway] [pipeline-factory] [l1] Processing 6 L0 messages across 2 sessionId group(s) for session zcode-default (queried=6, sliceEnd=6, hasMore=false, hasFullBacklog=false)`,
      `${T("09", "01", "00")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=1, stored=1`,
      `${T("09", "02", "00")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=1, stored=1`,
    ];
    const { rounds } = parseRecentRounds(out, []);
    expect(rounds[1]!.session).toBe("zcode-default"); // 首个完成行回退 Processing 会话
    expect(rounds[0]!.session).toBe("?"); // 后续并行完成行无归属（过渡期）
  });
});

describe("parseRecentRounds · err 死信", () => {
  it("L1 死信块解析（近似时间取最近时间戳行，非 L1 任务被过滤）", () => {
    const err = [
      `${T("10", "47", "29")} WARN  [tdai-gateway] [pipeline-worker] Lock conflict timeout [L1] (task=x): dropping task`,
      // 观测块头是判定的锚（2026-10-21 修：曾把 core.l1.failed 也当死信 ⇒ 与 worker 计数打架）
      "[observability][console][log][ERROR] core.task.dead_letter {",
      "  session_id: 'l0-panel-acc-1',",
      "  task_type: 'L2',",
      "  task_id: 'L2-x',",
      "  error: 'some L2 error',",
      "  retry_count: 3",
      "}",
      `${T("14", "52", "27")} ERROR [tdai-gateway] dead letter:`,
      "{",
      "  session_id: 'zcode-default',",
      "  task_type: 'L1',",
      "  task_id: 'L1-zcode-default-retry3-1791528765937',",
      "  error: 'L1 extraction failed: Upstream request failed: Endpoint is unavailable.',",
      "  retry_count: 3",
      "}",
    ];
    const { deadLetters } = parseRecentRounds([], err);
    expect(deadLetters).toHaveLength(1);
    expect(deadLetters[0]).toMatchObject({
      session: "zcode-default",
      taskId: "L1-zcode-default-retry3-1791528765937",
      retryCount: 3,
    });
    expect(deadLetters[0]!.error).toContain("Endpoint is unavailable");
    expect(deadLetters[0]!.at).toBe(T("14", "52", "27"));
  });

  it("无死信时返回空数组", () => {
    const { deadLetters, rounds } = parseRecentRounds([], [`${T("10", "00", "00")} WARN noise`]);
    expect(deadLetters).toHaveLength(0);
    expect(rounds).toHaveLength(0);
  });

  it("err 侧 l1-deferred 也进轮次（dedup_failed 新 reason + 92 条存量可见性修复）", () => {
    const err = [
      `${T("11", "00", "00")} WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-deferred reason=dedup_failed sessionKey=zcode-default — batch deferred, checkpoint cursor unchanged`,
    ];
    const { rounds } = parseRecentRounds([], err);
    expect(rounds).toHaveLength(1);
    expect(rounds[0]).toMatchObject({ session: "zcode-default", status: "deferred", reason: "dedup_failed" });
  });

  it("out+err 混合：按 at 归并排序（不因扫描顺序错乱）", () => {
    const out = [
      `${T("10", "00", "00")} INFO  [tdai-gateway] [pipeline-factory] [l1] Processing 2 L0 messages across 1 sessionId group(s) for session s1 (queried=2, sliceEnd=2, hasMore=false, hasFullBacklog=false)`,
      `${T("10", "00", "05")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=2, stored=2, session=s1, sid=sess-x`,
    ];
    const err = [
      `${T("09", "00", "00")} WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-deferred reason=llm_error sessionKey=s1 — batch deferred, checkpoint cursor unchanged`,
    ];
    const { rounds } = parseRecentRounds(out, err);
    expect(rounds.map((r) => r.status)).toEqual(["ok", "deferred"]); // 最新在前：ok(10:00) > deferred(09:00)
  });

  it("存量 deferred 洪水不淹没轮次窗口：60 条 err 延后 + 10 条 out ok，窗口内 ok 全保留", () => {
    const out: string[] = [];
    const err: string[] = [];
    for (let i = 0; i < 60; i++) {
      const mm = String(i % 60).padStart(2, "0");
      err.push(`${T("08", mm, "00")} WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-deferred reason=llm_error sessionKey=s1 — batch deferred, checkpoint cursor unchanged`);
    }
    for (let i = 0; i < 10; i++) {
      const mm = String(10 + i).padStart(2, "0");
      out.push(`${T("09", mm, "00")} INFO  [tdai-gateway] [pipeline-factory] [l1] Processing 2 L0 messages across 1 sessionId group(s) for session s2 (queried=2, sliceEnd=2, hasMore=false, hasFullBacklog=false)`);
      out.push(`${T("09", mm, "05")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=${i + 1}, stored=${i + 1}, session=s2, sid=sess-y`);
    }
    const { rounds } = parseRecentRounds(out, err, 50);
    expect(rounds).toHaveLength(50); // 截窗
    const oks = rounds.filter((r) => r.status === "ok");
    expect(oks).toHaveLength(10); // 10 条 ok 全在窗内（未被 err 洪水挤出）
    expect(rounds[0]!.status).toBe("ok"); // 最新在前
  });

  it("死信分节：网关启动前的转储块标 residue（历史残留），启动后的标 current", () => {
    const err = [
      // 网关启动于 UTC 01:00 —— 之前的转储块是上一进程残留
      `2026-10-12T00:30:00.000+08:00 ERROR [tdai-gateway] dead letter:`,
      "{",
      "  session_id: 'zcode-default',",
      "  task_type: 'L1',",
      "  task_id: 'L1-old-1',",
      "  error: 'old residue error',",
      "  retry_count: 3",
      "}",
      // 本次启动后的死信
      `2026-10-12T16:30:00.000+08:00 ERROR [tdai-gateway] dead letter:`,
      "{",
      "  session_id: 'zcode-default',",
      "  task_type: 'L1',",
      "  task_id: 'L1-new-1',",
      "  error: 'current error',",
      "  retry_count: 1",
      "}",
    ];
    const startedAtIso = "2026-10-12T01:00:00.000Z"; // = +08:00 09:00
    const { deadLetters } = parseRecentRounds([], err, 50, startedAtIso);
    expect(deadLetters).toHaveLength(2);
    expect(deadLetters[0]).toMatchObject({ taskId: "L1-new-1", residue: false });
    expect(deadLetters[1]).toMatchObject({ taskId: "L1-old-1", residue: true });
  });
});

describe("parseRecentRounds · 厂商/模型归属（2026-10-13）", () => {
  it("完成行带 model=/provider= → 轮次带归属，reason 不受影响", () => {
    const out = [
      `${T("11", "00", "00")} INFO  [tdai-gateway] [pipeline-factory] [l1] Processing 10 L0 messages across 1 sessionId group(s) for session zcode-default (queried=10, sliceEnd=10, hasMore=false, hasFullBacklog=false)`,
      `${T("11", "00", "40")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=3, stored=3, session=zcode-default, sid=sess-aaa, model=deepseek-v4.1-flash, provider=opencode-go`,
    ];
    const { rounds } = parseRecentRounds(out, []);
    expect(rounds[0]).toMatchObject({
      session: "sess-aaa",
      status: "ok",
      model: "deepseek-v4.1-flash",
      provider: "opencode-go",
    });
  });

  it("空产出行带归属且括号原因同时保留", () => {
    const out = [
      `${T("11", "01", "00")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=0, stored=0, session=zcode-default, sid=sess-bbb, model=deepseek-v4.1-flash, provider=opencode-go (no memories returned: 2 message(s) → 1 scene segment(s))`,
    ];
    const { rounds } = parseRecentRounds(out, []);
    expect(rounds[0]).toMatchObject({
      status: "empty",
      model: "deepseek-v4.1-flash",
      provider: "opencode-go",
    });
    expect(rounds[0]!.reason).toContain("no memories returned");
  });

  it("延后行带 model=/provider=（out 与 err 两侧）", () => {
    const out = [
      `${T("11", "02", "00")} WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-deferred reason=dedup_failed sessionKey=zcode-default, model=deepseek-v4.1-flash, provider=opencode-go — batch deferred, checkpoint cursor unchanged (concurrency reached, current: 6, limit: 5)`,
    ];
    const err = [
      `${T("11", "03", "00")} WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-deferred reason=llm_error sessionKey=zcode-default, model=deepseek-v4.1-flash, provider=opencode-go — batch deferred, checkpoint cursor unchanged`,
    ];
    const { rounds } = parseRecentRounds(out, err);
    expect(rounds).toHaveLength(2);
    for (const r of rounds) {
      expect(r.provider).toBe("opencode-go");
      expect(r.model).toBe("deepseek-v4.1-flash");
    }
  });

  it("死信块 error 的归属后缀被提取并剥离（翻译匹配不受污染）", () => {
    const err = [
      `${T("14", "52", "27")} ERROR [tdai-gateway] dead letter:`,
      "{",
      "  session_id: 'zcode-default',",
      "  task_type: 'L1',",
      "  task_id: 'L1-zcode-default-retry3-1',",
      "  error: 'L1 dedup failed: concurrency reached, current: 6, limit: 5 (model=deepseek-v4.1-flash, provider=opencode-go)',",
      "  retry_count: 3",
      "}",
    ];
    const { deadLetters } = parseRecentRounds([], err);
    expect(deadLetters).toHaveLength(1);
    expect(deadLetters[0]).toMatchObject({
      model: "deepseek-v4.1-flash",
      provider: "opencode-go",
    });
    // 后缀已从 error 剥离：中文翻译映射仍能命中
    expect(deadLetters[0]!.error).not.toContain("provider=");
    expect(deadLetters[0]!.error).toContain("concurrency reached");
  });

  it("旧格式（无归属字段）：model/provider 为 undefined，解析不回归", () => {
    const out = [
      `${T("11", "04", "00")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=5, stored=5 (dedup merge 5)`,
    ];
    const err = [
      `${T("11", "05", "00")} ERROR [tdai-gateway] dead letter:`,
      "{",
      "  session_id: 'zcode-default',",
      "  task_type: 'L1',",
      "  task_id: 'L1-x',",
      "  error: 'L1 extraction failed: Endpoint is unavailable.',",
      "  retry_count: 3",
      "}",
    ];
    const { rounds, deadLetters } = parseRecentRounds(out, err);
    expect(rounds[0]!.model).toBeUndefined();
    expect(rounds[0]!.provider).toBeUndefined();
    expect(rounds[0]!.reason).toContain("dedup");
    expect(deadLetters[0]!.model).toBeUndefined();
    expect(deadLetters[0]!.provider).toBeUndefined();
    expect(deadLetters[0]!.error).toContain("Endpoint is unavailable");
  });

  it("中文厂商名（阶跃星辰，v3 在役值）过正则与死信块（2026-10-15 归属移植回归）", () => {
    const out = [
      `${T("18", "00", "00")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=2, stored=1, session=zcode-default, sid=sess_67ae9f24, model=step-3.7-flash, provider=阶跃星辰`,
      `${T("18", "00", "30")} WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-deferred reason=parse_error sessionKey=zcode-default, model=step-3.7-flash, provider=阶跃星辰 — batch deferred, checkpoint cursor unchanged`,
    ];
    const err = [
      `${T("18", "01", "00")} ERROR [tdai-gateway] dead letter:`,
      "{",
      "  session_id: 'zcode-default',",
      "  task_type: 'L1',",
      "  task_id: 'L1-zcode-default-x',",
      "  error: 'L1 extraction response was structural garbage (parse_fail), batch deferred (model=step-3.7-flash, provider=阶跃星辰)',",
      "  retry_count: 3",
      "}",
    ];
    const { rounds, deadLetters } = parseRecentRounds(out, err);
    const ok = rounds.find((r) => r.status === "ok");
    expect(ok).toMatchObject({ model: "step-3.7-flash", provider: "阶跃星辰", session: "sess_67ae9f24" });
    const deferred = rounds.find((r) => r.status === "deferred");
    expect(deferred).toMatchObject({ model: "step-3.7-flash", provider: "阶跃星辰", reason: "parse_error" });
    expect(deadLetters[0]).toMatchObject({ model: "step-3.7-flash", provider: "阶跃星辰" });
    expect(deadLetters[0]!.error).not.toContain("provider=");
  });
});

// ── 会话名注显（2026-10-13 用户要求：会话 id 翻译为会话名，L0 记录同款）──
// app.ts distill-rounds 出口：session 值为 sid 且库里有 title → sessionTitle；
// sessionKey（zcode-default）/未命中 → 不注，原样显示。
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import supertest from "supertest";
import { createApp, type PanelDeps } from "../server/app.js";

describe("distill-rounds 会话名注显", () => {
  let dir: string;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tdai-distill-title-"));
    const dbPath = join(dir, "db.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec(`create table session (id text primary key, title text, directory text, parent_id text);`);
    db.exec(`insert into session values ('sess-aaa', '面板开发会话', 'D:\proj', null);`);
    db.close();
    // gateway.out 尾：一条带 sid 的完成行 + 一条旧格式（无 sid，归属 Processing 的 sessionKey）
    const out = [
      `2026-10-13T17:15:41.906+08:00 INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=3, stored=2, session=zcode-default, sid=sess-aaa, model=deepseek-v4.1-flash, provider=opencode-go`,
      `2026-10-13T17:15:26.668+08:00 INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=0, stored=0, session=zcode-default, sid=sess_097bb1a8-c4a1-4ade-99a7-04386787af4c`,
    ].join("\n");
    writeFileSync(join(dir, "gateway.out"), out, "utf-8");
    const deps: PanelDeps = {
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: join(dir, "data"),
      logOutPath: join(dir, "gateway.out"),
      gatewayBaseUrl: "http://127.0.0.1:1",
      quotaDbPath: dbPath,
    };
    app = createApp(deps);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("sid 命中 session 表 → sessionTitle=会话名；未命中/无 sid 行 → 不注", async () => {
    const res = await supertest(app).get("/api/data/distill-rounds");
    expect(res.status).toBe(200);
    const bySid = res.body.rounds.find((r: { session: string }) => r.session === "sess-aaa");
    const noTitle = res.body.rounds.find((r: { session: string }) => r.session.startsWith("sess_097b"));
    expect(bySid.sessionTitle).toBe("面板开发会话");
    expect(noTitle.sessionTitle).toBeUndefined();
    // 归属字段不受影响
    expect(bySid.provider).toBe("opencode-go");
  });
});
