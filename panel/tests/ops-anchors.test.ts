// 锚点流失监控回归（2026-10-31 拍板④）：场景锚点 id 集合 diff 的纯函数、目录 IO 降级、
// /api/ops/l2 路由集成。背景：10-30 在役自压把三大场景锚点行打掉 82~87% 且零 C 拒绝——
// 本监控让流失当日可见；断言覆盖非默认路径（损坏文件/空目录/目录缺失/首快照无前序）。
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import supertest from "supertest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  extractAnchorIds,
  diffAnchorSets,
  readAnchorWatch,
} from "../server/opsMetrics.js";
import { createApp, type PanelDeps } from "../server/app.js";

const SCENE = (ids: string[], body = "正文") =>
  ids.map((id, i) => `- 记忆锚点 ${id} 第${i + 1}条说明 ${body}`).join("\n");

describe("extractAnchorIds（锚点提取纯函数）", () => {
  it("多 id 去重收集", () => {
    const s = extractAnchorIds("a m_1793353093275_9053c5e9 中 m_1793353093275_9053c5e9 尾 m_1793354000000_aaaabbbb");
    expect(s.size).toBe(2);
    expect(s.has("m_1793353093275_9053c5e9")).toBe(true);
  });

  it("词边界：更长 hex 尾不误收", () => {
    // m_1_9053c5e99（9 位 hex）整体不匹配 8 位形态；m_1793353093275_9053c5e9x 同理
    const s = extractAnchorIds("m_1793353093275_9053c5e99 m_1793353093275_9053c5e9y m_1793353093275_9053c5e9");
    expect(s.size).toBe(1);
  });

  it("空/畸形输入返回空集", () => {
    expect(extractAnchorIds("").size).toBe(0);
    expect(extractAnchorIds("没有锚点的内容").size).toBe(0);
    expect(extractAnchorIds("m_short_ab m_无hex_12345678").size).toBe(0);
  });
});

describe("diffAnchorSets（两状态差集）", () => {
  it("纯流失/纯新增/混合/空集", () => {
    const p = new Set(["a", "b", "c"]);
    expect(diffAnchorSets(p, new Set(["a", "b", "c"]))).toEqual({ lost: 0, gained: 0 });
    expect(diffAnchorSets(p, new Set(["a", "b"]))).toEqual({ lost: 1, gained: 0 });
    expect(diffAnchorSets(new Set(["a"]), new Set(["a", "x", "y"]))).toEqual({ lost: 0, gained: 2 });
    expect(diffAnchorSets(p, new Set(["b", "d"]))).toEqual({ lost: 2, gained: 1 });
    expect(diffAnchorSets(new Set(), new Set())).toEqual({ lost: 0, gained: 0 });
  });
});

describe("readAnchorWatch（目录 IO + 轨迹）", () => {
  let dir: string;
  const scope = "team%3Adefault%7Cagent%3Adefault";
  const SCOPE_ENC = encodeURIComponent("team:default|agent:default"); // encodeURIComponent 不编码 | → 与在役目录名一致
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "anchor-watch-"));
    const live = join(dir, "profiles", SCOPE_ENC, "scene_blocks");
    const snap = join(dir, "profiles", SCOPE_ENC, ".backup", "scene_blocks");
    mkdirSync(live, { recursive: true });
    mkdirSync(snap, { recursive: true });
    // 快照1（旧）：锚 a,b,c,d —— 目录名字典序=时间序
    mkdirSync(join(snap, "scene_blocks_20261030_230000_x"));
    writeFileSync(join(snap, "scene_blocks_20261030_230000_x", "s1.md"), SCENE(["m_1_aaaaaaaa", "m_2_bbbbbbbb", "m_3_cccccccc", "m_4_dddddddd"]));
    // 快照2（新）：丢 b、c（流失2），新增 e（+1）
    mkdirSync(join(snap, "scene_blocks_20261030_240000_y"));
    writeFileSync(join(snap, "scene_blocks_20261030_240000_y", "s1.md"), SCENE(["m_1_aaaaaaaa", "m_4_dddddddd", "m_5_eeeeeeee"]));
    // 快照2 塞一个损坏文件（非 UTF-8 字节）→ 应跳过不拖垮
    writeFileSync(join(snap, "scene_blocks_20261030_240000_y", "bad.md"), Buffer.from([0xff, 0xfe, 0x00]));
    // 现役：再丢 d（流失1），新增 f,g
    writeFileSync(join(live, "s1.md"), SCENE(["m_1_aaaaaaaa", "m_5_eeeeeeee", "m_6_ffffffff", "m_7_99999999"]));
    // 干扰项：无 scene_blocks 的孤儿 scope、快照根下的隐藏目录——都应被忽略
    mkdirSync(join(dir, "profiles", "empty-scope"), { recursive: true });
    mkdirSync(join(snap, ".hidden"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));

  it("现役聚合 + 快照轨迹 + 相邻 diff 正确", () => {
    const w = readAnchorWatch(dir);
    expect(w.empty).toBe(false);
    expect(w.current).toBe(4); // a,e,f,g
    expect(w.scenes).toBe(1);
    // 轨迹：快照1(4) → 快照2(3, −2/+1) → 现役(4, −1/+2)
    expect(w.track).toEqual([
      { name: "scene_blocks_20261030_230000_x", anchors: 4, lost: 0, gained: 0 },
      { name: "scene_blocks_20261030_240000_y", anchors: 3, lost: 2, gained: 1 },
      { name: "现役", anchors: 4, lost: 1, gained: 2 },
    ]);
    expect(w.latestLost).toBe(1);
    expect(w.latestGained).toBe(2);
  });

  it("目录全缺失 → empty 占位（不抛错）", () => {
    const empty = readAnchorWatch(mkdtempSync(join(tmpdir(), "anchor-none-")));
    expect(empty).toMatchObject({ empty: true, current: 0, scenes: 0, track: [] });
  });
});

describe("/api/ops/l2 集成（anchors 字段下发）", () => {
  let dir: string;
  let app: ReturnType<typeof createApp>;
  let adminCookie = "";
  const ADMIN_TOKEN = "anchor-watch-admin";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "anchor-route-"));
    const live = join(dir, "profiles", encodeURIComponent("team:default|agent:default"), "scene_blocks");
    mkdirSync(live, { recursive: true });
    writeFileSync(join(live, "s1.md"), SCENE(["m_1_aaaaaaaa", "m_2_bbbbbbbb"]));
    const authPath = join(dir, "console-auth.json");
    writeFileSync(authPath, JSON.stringify({ adminTokenSha256: createHash("sha256").update(ADMIN_TOKEN).digest("hex"), sessions: {} }), "utf-8");
    writeFileSync(join(dir, "tdai-gateway.yaml"), "llm:\n  activeProvider: x\n  providers: []\n", "utf-8");
    const deps: PanelDeps = {
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: dir,
      logOutPath: join(dir, "out.log"),
      gatewayBaseUrl: "http://127.0.0.1:1",
      consoleAuthPath: authPath,
    };
    app = createApp(deps);
    const login = await supertest(app).post("/api/auth/login").send({ token: ADMIN_TOKEN });
    const sc = login.headers["set-cookie"];
    adminCookie = (Array.isArray(sc) ? sc : []).map((c: string) => c.split(";")[0]).join("; ");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));

  it("响应携带 anchors 且数字正确", async () => {
    const res = await supertest(app).get("/api/ops/l2").set("Cookie", adminCookie).expect(200);
    expect(res.body.anchors).toMatchObject({ empty: false, current: 2, scenes: 1, latestLost: 0, latestGained: 0 });
    expect(res.body.anchors.track.at(-1)).toMatchObject({ name: "现役", anchors: 2 });
  });
});
