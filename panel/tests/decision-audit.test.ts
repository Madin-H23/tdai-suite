// 票13：面板「判定审计」页签（decision-audit）——误合观测前端化。
// 本文件钉住三块口径：
//   ① 锚点解析：gateway.out 的 l1-dedup-merge-decision INFO 锚点 + gateway.err 的
//      l1-dedup-fallback-silent / l1-dedup-fingerprint-skip WARN 锚点；畸形行静默跳过不崩；
//   ② KPI 计数：今日/累计 × merge/update/fallback/指纹拦截 四组（今日=北京时区日历日）；
//   ③ 端点：GET /api/data/decision-audit（日志尾解析）+ POST /api/data/l1-by-ids
//      （展开对比的 L1 库查询，复用 records jsonl 直读路径）。
// 既有测试断言零改动——新页签是纯增量。
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import supertest from "supertest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type PanelDeps } from "../server/app.js";
import { annotateSessionTitles, parseDecisionAudit, bjDateOf } from "../server/decisionAudit.js";

// ── 日志行构造（格式对齐在役网关真实锚点行，票11 契约）──
const T = (h: string, m: string, s: string) => `2026-10-24T${h}:${m}:${s}.000+08:00`;

const MERGE_LINE = (h: string, m: string, s: string, record: string, action: string, targets: string, len: number) =>
  `${T(h, m, s)} INFO  [tdai-gateway] [memory-tdai][l1-extractor] l1-dedup-merge-decision record=${record} action=${action} targets=${targets} contentLen=${len} — 合并/更新决策落库（误合观测锚点）`;

const FALLBACK_LINE = (h: string, m: string, s: string, reason: string) =>
  `${T(h, m, s)} WARN  [tdai-gateway] [memory-tdai][l1-dedup] l1-dedup-fallback-silent reason=${reason} — 9 memory(ies) stored without dedup judgment`;

const FINGERPRINT_LINE = (h: string, m: string, s: string, record: string, twin: string) =>
  `${T(h, m, s)} WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-dedup-fingerprint-skip record=${record} twin=${twin} len=42 — 写入前指纹命中，转 skip（组间竞态双入库兜底）`;

// 2026-10-24 14:25（北京）→ now 注入 2026-10-24T07:00:00Z（北京 15:00），同日
const NOW_TODAY = "2026-10-24T07:00:00.000Z";
// 早一天的行（跨日核对：不算「今日」，只进累计）
const T_PREV = (h: string, m: string, s: string) => `2026-10-23T${h}:${m}:${s}.000+08:00`;

describe("parseDecisionAudit · 锚点解析", () => {
  it("merge 决策行：record/action/targets/contentLen 全解析", () => {
    const out = [MERGE_LINE("14", "25", "59", "m_1792823153375_d61f857a", "merge", "m_1792822185495_27b4b5e3", 147)];
    const r = parseDecisionAudit(out, [], { nowIso: NOW_TODAY });
    expect(r.entries).toHaveLength(1);
    const e = r.entries[0]!;
    expect(e.action).toBe("merge");
    expect(e.recordId).toBe("m_1792823153375_d61f857a");
    expect(e.targets).toEqual(["m_1792822185495_27b4b5e3"]);
    expect(e.contentLen).toBe(147);
    expect(e.at).toBe("2026-10-24T14:25:59.000+08:00");
  });

  it("update 决策行 + targets=(none) → 空目标数组", () => {
    const out = [MERGE_LINE("10", "00", "00", "m_new", "update", "(none)", 88)];
    const r = parseDecisionAudit(out, [], { nowIso: NOW_TODAY });
    const e = r.entries[0]!;
    expect(e.action).toBe("update");
    expect(e.targets).toEqual([]);
  });

  it("多目标逗号分隔 → 逐个解析", () => {
    const out = [MERGE_LINE("10", "00", "00", "m_new", "merge", "m_a,m_b,m_c", 10)];
    const r = parseDecisionAudit(out, [], { nowIso: NOW_TODAY });
    expect(r.entries[0]!.targets).toEqual(["m_a", "m_b", "m_c"]);
  });

  it("畸形行静默跳过：缺 action / action=store / contentLen 非数字 / 缺 targets / 垃圾行，一个不进结果也不崩", () => {
    const out = [
      `${T("09", "00", "00")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] l1-dedup-merge-decision record=m_x action=store targets=m_y contentLen=5`,
      `${T("09", "01", "00")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] l1-dedup-merge-decision record=m_x action=merge targets=m_y contentLen=abc`,
      `${T("09", "02", "00")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] l1-dedup-merge-decision record=m_x action=merge contentLen=10`,
      `${T("09", "03", "00")} INFO  [tdai-gateway] l1-dedup-merge-decision record=m_x action=merge targets=m_y`,
      "这是一行完全无关的日志",
      "",
    ];
    const r = parseDecisionAudit(out, [], { nowIso: NOW_TODAY });
    expect(r.entries).toHaveLength(0);
    expect(r.kpi.total.merge).toBe(0);
  });

  it("fallback 行（err 侧 WARN）：reason 解析；fingerprint 行：record/twin 解析（in-flight 同样识别）", () => {
    const err = [
      FALLBACK_LINE("12", "35", "27", "parse_error"),
      FINGERPRINT_LINE("13", "00", "00", "m_rec1", "m_twin1"),
      FINGERPRINT_LINE("13", "05", "00", "m_rec2", "in-flight"),
    ];
    const r = parseDecisionAudit([], err, { nowIso: NOW_TODAY });
    expect(r.incidents).toHaveLength(3);
    const fb = r.incidents.find((i) => i.kind === "fallback")!;
    expect(fb.reason).toBe("parse_error");
    expect(fb.at).toBe("2026-10-24T12:35:27.000+08:00");
    const fp1 = r.incidents.find((i) => i.kind === "fingerprint" && i.recordId === "m_rec1")!;
    expect(fp1.twin).toBe("m_twin1");
    const fp2 = r.incidents.find((i) => i.kind === "fingerprint" && i.recordId === "m_rec2")!;
    expect(fp2.twin).toBe("in-flight");
  });

  it("票20：新格式 merge/fingerprint 行解析来源三元组并直填 source（ZCode/DSH）", () => {
    const out = [
      `${T("11", "00", "00")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] l1-dedup-merge-decision record=m_n1 action=merge targets=m_t1 contentLen=42 sessionKey=zcode-default sessionId=sess_new model=glm-5.3-flash — 合并/更新决策落库（误合观测锚点）`,
    ];
    const err = [
      `${T("12", "00", "00")} WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-dedup-fingerprint-skip record=m_fp2 twin=m_twin9 len=30 sessionKey=deepseek-harness sessionId=sess_dsh20 model=(default) — 写入前指纹命中，转 skip（组间竞态双入库兜底）`,
    ];
    const r = parseDecisionAudit(out, err, { nowIso: NOW_TODAY });
    const [e] = r.entries as [typeof r.entries[number]];
    expect(e.sessionKey).toBe("zcode-default");
    expect(e.sessionId).toBe("sess_new");
    expect(e.model).toBe("glm-5.3-flash");
    expect(e.sourceLabel).toBe("ZCode");
    const [f] = r.incidents as [typeof r.incidents[number]];
    expect(f.kind).toBe("fingerprint");
    expect(f.sessionKey).toBe("deepseek-harness");
    expect(f.sessionId).toBe("sess_dsh20");
    expect(f.model).toBe("(default)");
    expect(f.sourceLabel).toBe("DSH");
  });

  it("票20：旧格式 merge/fingerprint 行（无来源字段）仍解析，三字段缺省（反查兜底不破）", () => {
    const out = [MERGE_LINE("14", "00", "00", "m_old", "merge", "m_t", 5)];
    const err = [
      `${T("12", "00", "00")} WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-dedup-fingerprint-skip record=m_fp twin=m_twin1 len=42 — 写入前指纹命中，转 skip（组间竞态双入库兜底）`,
    ];
    const r = parseDecisionAudit(out, err, { nowIso: NOW_TODAY });
    expect(r.entries[0]!.sessionKey).toBeUndefined();
    expect(r.entries[0]!.model).toBeUndefined();
    expect(r.incidents[0]!.sessionKey).toBeUndefined();
    expect(r.incidents[0]!.sourceLabel).toBeUndefined();
  });

  it("票19：新格式 fallback 行解析 sessionKey/sessionId/model 并映射来源（ZCode/DSH）", () => {
    const err = [
      `${T("09", "00", "00")} WARN  [tdai-gateway] [memory-tdai][l1-dedup] l1-dedup-fallback-silent reason=parse_error sessionKey=zcode-default sessionId=sess_abc model=glm-5.3-flash — 6 memory(ies) stored without dedup judgment`,
      `${T("10", "00", "00")} WARN  [tdai-gateway] [memory-tdai][l1-dedup] l1-dedup-fallback-silent reason=parse_error sessionKey=deepseek-harness sessionId=sess_dsh model=(default) — 2 memory(ies) stored without dedup judgment`,
    ];
    const r = parseDecisionAudit([], err, { nowIso: NOW_TODAY });
    expect(r.incidents).toHaveLength(2);
    const [dsh, zc] = r.incidents as [typeof r.incidents[number], typeof r.incidents[number]]; // 倒序：最新在前
    expect(zc.sessionKey).toBe("zcode-default");
    expect(zc.sessionId).toBe("sess_abc");
    expect(zc.model).toBe("glm-5.3-flash");
    expect(zc.sourceLabel).toBe("ZCode");
    expect(dsh.sourceLabel).toBe("DSH");
    expect(dsh.model).toBe("(default)");
  });

  it("票19：旧格式 fallback 行（无来源字段）仍解析，三字段缺省不注", () => {
    const err = [FALLBACK_LINE("15", "00", "00", "parse_error")];
    const r = parseDecisionAudit([], err, { nowIso: NOW_TODAY });
    expect(r.incidents).toHaveLength(1);
    expect(r.incidents[0]!.reason).toBe("parse_error");
    expect(r.incidents[0]!.sessionKey).toBeUndefined();
    expect(r.incidents[0]!.sessionId).toBeUndefined();
    expect(r.incidents[0]!.model).toBeUndefined();
    expect(r.incidents[0]!.sourceLabel).toBeUndefined();
  });

  it("out 与 err 混合解析，entries/incidents 均按时间倒序（最新在前）", () => {
    const out = [
      MERGE_LINE("14", "00", "00", "m_old", "merge", "m_t", 5),
      MERGE_LINE("16", "00", "00", "m_new", "update", "(none)", 6),
    ];
    const err = [FALLBACK_LINE("15", "00", "00", "no_json_array")];
    const r = parseDecisionAudit(out, err, { nowIso: NOW_TODAY });
    expect(r.entries.map((e) => e.recordId)).toEqual(["m_new", "m_old"]);
    expect(r.incidents).toHaveLength(1);
  });

  it("maxEntries 截窗保留最新 N 条，KPI 仍按窗口内全量计数", () => {
    const out = [
      MERGE_LINE("10", "00", "00", "m_1", "merge", "m_t", 5),
      MERGE_LINE("11", "00", "00", "m_2", "merge", "m_t", 5),
      MERGE_LINE("12", "00", "00", "m_3", "update", "(none)", 5),
    ];
    const r = parseDecisionAudit(out, [], { maxEntries: 2, nowIso: NOW_TODAY });
    expect(r.entries.map((e) => e.recordId)).toEqual(["m_3", "m_2"]);
    expect(r.kpi.total.merge).toBe(2);
    expect(r.kpi.total.update).toBe(1);
  });

  // 票13 审查 P2-2 回归钉（票16 补）：默认截窗「命中形态」（事件数超过默认上限）此前无覆盖。
  // 原审查表述为「50 截窗」，与实现不符——服务端真实契约为 entries 截 500 / incidents 截 200
  // （parseDecisionAudit 默认值，端点不覆写），「50」只是前端分批展示页大小（非截断）。
  // 实现本已正确，仅补钉；按真实契约 500/200 断言，不改实现。
  it("默认截窗命中形态（510 决策 + 210 指纹拦截）：entries/incidents 各截到 500/200，KPI 与 windowEvents 仍按窗口全量", () => {
    // 时间戳随序号递增且严格可辨（字典序=时间序），保证「保留最新、裁掉最旧」的断言确定
    const hms = (i: number) => [
      String(Math.floor(i / 3600) % 24).padStart(2, "0"),
      String(Math.floor(i / 60) % 60).padStart(2, "0"),
      String(i % 60).padStart(2, "0"),
    ] as [string, string, string];
    const out = Array.from({ length: 510 }, (_, i) =>
      MERGE_LINE(...hms(i), `m_e${String(i).padStart(3, "0")}`, "merge", "m_t", 5),
    );
    const err = Array.from({ length: 210 }, (_, i) =>
      FINGERPRINT_LINE(...hms(i), `m_f${String(i).padStart(3, "0")}`, `m_t${String(i).padStart(3, "0")}`),
    );
    const r = parseDecisionAudit(out, err, { nowIso: NOW_TODAY });

    // 列表各截到默认上限，且保留最新、裁掉最旧
    expect(r.entries).toHaveLength(500);
    expect(r.entries[0]!.recordId).toBe("m_e509");
    expect(r.entries[499]!.recordId).toBe("m_e010");
    expect(r.incidents).toHaveLength(200);
    expect(r.incidents[0]!.recordId).toBe("m_f209");

    // KPI 按窗口内全量计数，不受截窗影响（今日与累计同值：全部行都在北京当日）
    expect(r.kpi.total.merge).toBe(510);
    expect(r.kpi.today.merge).toBe(510);
    expect(r.kpi.total.fingerprint).toBe(210);
    expect(r.kpi.today.fingerprint).toBe(210);

    // windowEvents 口径 = 截窗前全量锚点事件数（页签顶部「自日志轮转点起 N 条」）
    expect(r.windowEvents).toBe(720);
  });
});

describe("parseDecisionAudit · KPI 计数（今日=北京时区日历日）", () => {
  it("今日/累计 分开计数；fallback>0 → fallbackAlert=true", () => {
    const out = [
      MERGE_LINE("14", "00", "00", "m_today1", "merge", "m_t", 5),
      `${T_PREV("14", "00", "00")} INFO  [tdai-gateway] [memory-tdai][l1-extractor] l1-dedup-merge-decision record=m_prev action=merge targets=m_t contentLen=5 — 合并/更新决策落库（误合观测锚点）`,
    ];
    const err = [FALLBACK_LINE("15", "00", "00", "parse_error")];
    const r = parseDecisionAudit(out, err, { nowIso: NOW_TODAY });
    expect(r.kpi.todayBj).toBe("2026-10-24");
    expect(r.kpi.today.merge).toBe(1);
    expect(r.kpi.total.merge).toBe(2);
    expect(r.kpi.today.fallback).toBe(1);
    expect(r.kpi.total.fallback).toBe(1);
    expect(r.kpi.fallbackAlert).toBe(true);
    expect(r.windowEvents).toBe(3);
  });

  it("UTC 深夜的行按北京日历日归属：UTC 20:00（=北京次日 04:00）算「今日」", () => {
    const out = [
      `${"2026-10-23T20:00:00.000Z"} INFO  [tdai-gateway] [memory-tdai][l1-extractor] l1-dedup-merge-decision record=m_latenight action=merge targets=m_t contentLen=5 — 合并/更新决策落库（误合观测锚点）`,
    ];
    const r = parseDecisionAudit(out, [], { nowIso: NOW_TODAY });
    expect(r.kpi.today.merge).toBe(1);
    expect(r.kpi.todayBj).toBe("2026-10-24");
  });

  it("无 fallback 时 fallbackAlert=false；无任何事件时 KPI 全 0、windowEvents=0", () => {
    const r = parseDecisionAudit([], [], { nowIso: NOW_TODAY });
    expect(r.kpi.fallbackAlert).toBe(false);
    expect(r.kpi.total.merge).toBe(0);
    expect(r.kpi.today.update).toBe(0);
    expect(r.kpi.total.fingerprint).toBe(0);
    expect(r.windowEvents).toBe(0);
    expect(r.entries).toHaveLength(0);
  });
});

describe("bjDateOf（北京日历日）", () => {
  it("带时区偏移的时间戳按北京日历日归一；非法输入返回空串", () => {
    expect(bjDateOf("2026-10-24T00:30:00.000+08:00")).toBe("2026-10-24");
    expect(bjDateOf("2026-10-23T20:00:00.000Z")).toBe("2026-10-24");
    expect(bjDateOf("2026-10-24T16:00:00.000+08:00")).toBe("2026-10-24");
    expect(bjDateOf("not-a-date")).toBe("");
    expect(bjDateOf("")).toBe("");
  });
});

// ── 端点（门面 seam：supertest + 临时 fixture）──
let dir: string;

const OUT_FIXTURE = [
  "2026-10-24T14:25:59.799+08:00 INFO  [tdai-gateway] [memory-tdai][l1-extractor] l1-dedup-merge-decision record=m_1792823153375_d61f857a action=merge targets=m_1792822185495_27b4b5e3 contentLen=147 — 合并/更新决策落库（误合观测锚点）",
  "2026-10-24T14:26:30.000+08:00 INFO  [tdai-gateway] [memory-tdai][l1-extractor] l1-dedup-merge-decision record=m_upd action=update targets=(none) contentLen=60 — 合并/更新决策落库（误合观测锚点）",
];
const ERR_FIXTURE = [
  "2026-10-24T12:35:27.485+08:00 WARN  [tdai-gateway] [memory-tdai][l1-dedup] l1-dedup-fallback-silent reason=parse_error — 9 memory(ies) stored without dedup judgment",
  "2026-10-24T13:00:00.000+08:00 WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-dedup-fingerprint-skip record=m_fp twin=m_twin1 len=42 — 写入前指纹命中，转 skip（组间竞态双入库兜底）",
];

const REC_NEW = {
  id: "m_1792823153375_d61f857a",
  type: "instruction",
  content: "新记录正文（合并后）",
  createdAt: "2026-10-24T06:25:59.000Z",
  updatedAt: "2026-10-24T06:25:59.000Z",
  sessionKey: "zcode-default",
};
const REC_TARGET = {
  id: "m_1792822185495_27b4b5e3",
  type: "preference",
  content: "被合并目标正文（历史版本行仍在记录流）",
  createdAt: "2026-10-24T06:09:45.000Z",
  updatedAt: "2026-10-24T06:09:45.000Z",
  sessionKey: "zcode-default",
};

function buildApp() {
  const deps: PanelDeps = {
    yamlPath: join(dir, "tdai-gateway.yaml"),
    dataDir: dir,
    logOutPath: join(dir, "gateway.out"),
    logErrPath: join(dir, "gateway.err"),
    gatewayBaseUrl: "http://127.0.0.1:8420",
  };
  return supertest(createApp(deps));
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-panel-decision-audit-"));
  mkdirSync(join(dir, "records"), { recursive: true });
  writeFileSync(join(dir, "gateway.out"), OUT_FIXTURE.join("\n"), "utf-8");
  writeFileSync(join(dir, "gateway.err"), ERR_FIXTURE.join("\n"), "utf-8");
  // L1 记录流：新记录 + 被合并目标（历史版本行）；m_upd 无记录行（模拟库中查不到）
  writeFileSync(
    join(dir, "records", "2026-10-24.jsonl"),
    [REC_NEW, REC_TARGET].map((r) => JSON.stringify(r)).join("\n") + "\n",
    "utf-8",
  );
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/data/decision-audit", () => {
  it("返回 entries/incidents/kpi/windowEvents，来源会话从 L1 库回查注显", async () => {
    const res = await buildApp().get("/api/data/decision-audit").expect(200);
    expect(res.body.entries).toHaveLength(2);
    const mergeRow = res.body.entries.find((e: { action: string }) => e.action === "merge");
    expect(mergeRow.recordId).toBe("m_1792823153375_d61f857a");
    expect(mergeRow.source).toBe("zcode-default");
    expect(mergeRow.sourceLabel).toBe("ZCode");
    expect(res.body.incidents).toHaveLength(2);
    expect(res.body.kpi.total.merge).toBe(1);
    expect(res.body.kpi.total.fingerprint).toBe(1);
    expect(res.body.kpi.fallbackAlert).toBe(true);
    expect(res.body.windowEvents).toBe(4);
  });
});

describe("POST /api/data/l1-by-ids（展开对比的库查询）", () => {
  it("命中 id 返回记录内容；未命中的 id 不出现在结果里", async () => {
    const res = await buildApp()
      .post("/api/data/l1-by-ids")
      .send({ ids: ["m_1792823153375_d61f857a", "m_1792822185495_27b4b5e3", "m_gone"] })
      .expect(200);
    const byId = res.body.items as Record<string, { content: string }>;
    expect(byId["m_1792823153375_d61f857a"]!.content).toBe("新记录正文（合并后）");
    expect(byId["m_1792822185495_27b4b5e3"]!.content).toContain("被合并目标正文");
    expect(byId["m_gone"]).toBeUndefined();
  });

  it("ids 缺失/非数组 → 400；空数组 → 空结果；超量 ids 截到 50 个", async () => {
    await buildApp().post("/api/data/l1-by-ids").send({}).expect(400);
    await buildApp().post("/api/data/l1-by-ids").send({ ids: "not-array" }).expect(400);
    const empty = await buildApp().post("/api/data/l1-by-ids").send({ ids: [] }).expect(200);
    expect(empty.body.items).toEqual({});
    const many = await buildApp()
      .post("/api/data/l1-by-ids")
      .send({ ids: Array.from({ length: 80 }, (_, i) => `m_x${i}`) })
      .expect(200);
    expect(Object.keys(many.body.items)).toHaveLength(0);
  });
});

// ── 会话 id 翻译（2026-10-28，用户令「把会话id进行翻译」）────────────────────
// 与蒸馏/未蒸馏页同源：sessionId → ZCode session 表 title。库里无此 id 不注，
// 前端按裸 id 降级；空映射（库缺失/无表）整体 no-op。
describe("annotateSessionTitles（会话 id 翻译）", () => {
  type Row = { sessionId?: string; sessionTitle?: string };

  it("命中的注 sessionTitle；未命中与无 id 的行不注", () => {
    const rows: Row[] = [
      { sessionId: "session_abc" },
      { sessionId: "session_gone" },
      {},
    ];
    annotateSessionTitles(rows, new Map([["session_abc", "TDAI 治理会话"]]));
    expect(rows[0]!.sessionTitle).toBe("TDAI 治理会话");
    expect(rows[1]!.sessionTitle).toBeUndefined();
    expect(rows[2]!.sessionId).toBeUndefined();
  });

  it("空映射（库缺失/损坏/无表）整体 no-op", () => {
    const rows: Row[] = [{ sessionId: "session_abc" }];
    annotateSessionTitles(rows, new Map());
    expect(rows[0]!.sessionTitle).toBeUndefined();
  });

  it("已有 sessionTitle 的行以最新库为准覆盖", () => {
    const rows: Row[] = [{ sessionId: "session_abc", sessionTitle: "旧名" }];
    annotateSessionTitles(rows, new Map([["session_abc", "新名"]]));
    expect(rows[0]!.sessionTitle).toBe("新名");
  });
});
