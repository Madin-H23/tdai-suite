import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRecentRounds } from "../server/distill.js";
import {
  sourceLabel, loadL0SessionTitles, l0TitleKey,
  loadL0SessionSources, loadL1RecordSources, applyL0Sources, applyL1Sources,
  resolveL0RowSource, resolveL1RowSource, sessionKeyFromL0Id,
} from "../server/sessionSource.js";

// ---------------------------------------------------------------------------
// 蒸馏记录「来源」+ 非 ZCode 客户端会话名（2026-10-20 用户要求）：
//  ① 来源取日志里的 sessionKey（zcode-default → ZCode，deepseek-harness → DSH）；
//  ② DSH 之类的会话不在 ZCode 的 session 表里 → 用 TDAI 自己的 L0 记录兜底
//     （取该会话首条用户消息当会话名），且按 (sessionKey, sessionId) 取值，
//     避免同 sid 跨客户端重名（default 同时属 zcode-default 与 deepseek-harness）。
// ---------------------------------------------------------------------------

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "src-"));
  mkdirSync(join(dir, "conversations"), { recursive: true });
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeConv(day: string, rows: Array<Record<string, unknown>>) {
  writeFileSync(
    join(dir, "conversations", day),
    rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
    "utf-8",
  );
}

describe("sourceLabel", () => {
  it("已知 sessionKey 映射成显示名，未知原样返回，缺省为 —", () => {
    expect(sourceLabel("zcode-default")).toBe("ZCode");
    expect(sourceLabel("deepseek-harness")).toBe("DSH");
    expect(sourceLabel("some-new-client")).toBe("some-new-client");
    expect(sourceLabel(undefined)).toBe("—");
    expect(sourceLabel("")).toBe("—");
  });
});

describe("parseRecentRounds 捕获来源", () => {
  it("完成行带 session= → 捕获为 source", () => {
    const { rounds } = parseRecentRounds(
      [
        `2026-10-20T14:33:56+08:00 INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=5, stored=4, session=zcode-default, sid=sess-aaa, model=minimax-m3.1-flash-free, provider=opencode-go`,
        `2026-10-20T14:30:03+08:00 INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=1, stored=1, session=deepseek-harness, sid=session-dsh-1, model=minimax-m3.1-flash-free, provider=opencode-go`,
      ],
      [],
      10,
    );
    expect(rounds).toHaveLength(2);
    expect(rounds[0]!.session).toBe("sess-aaa");
    expect(rounds[0]!.source).toBe("zcode-default");
    expect(rounds[1]!.source).toBe("deepseek-harness");
  });

  it("延后行（err 侧）也捕获来源", () => {
    const { rounds } = parseRecentRounds(
      [],
      [
        `2026-10-20T12:44:52+08:00 WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-deferred reason=dedup_failed sessionKey=deepseek-harness, model=m, provider=p — batch deferred`,
      ],
      10,
    );
    expect(rounds[0]!.source).toBe("deepseek-harness");
    expect(rounds[0]!.status).toBe("deferred");
  });

  it("旧日志无 session= → source 缺省（不猜）", () => {
    const { rounds } = parseRecentRounds(
      [
        `2026-10-20T10:14:27+08:00 INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=3, stored=2`,
      ],
      [],
      10,
    );
    expect(rounds[0]!.source).toBeUndefined();
  });
});

describe("loadL0SessionTitles", () => {
  it("取会话首条用户消息作会话名（DSH 这类非 ZCode 客户端的唯一本地来源）", () => {
    writeConv("2026-10-20.jsonl", [
      { sessionKey: "deepseek-harness", sessionId: "session-dsh-1", role: "user", content: "[联调自测] hooks 落库链路验证", timestamp: 1 },
      { sessionKey: "deepseek-harness", sessionId: "session-dsh-1", role: "assistant", content: "好的", timestamp: 2 },
      { sessionKey: "deepseek-harness", sessionId: "session-dsh-1", role: "user", content: "第二条用户消息", timestamp: 3 },
    ]);
    const m = loadL0SessionTitles(dir);
    expect(m.get(l0TitleKey("deepseek-harness", "session-dsh-1"))).toBe("[联调自测] hooks 落库链路验证");
  });

  it("同 sid 跨客户端不串味（default 同时属 zcode-default 与 deepseek-harness）", () => {
    writeConv("2026-10-20.jsonl", [
      { sessionKey: "zcode-default", sessionId: "default", role: "user", content: "ZCode 侧的第一条消息", timestamp: 1 },
      { sessionKey: "deepseek-harness", sessionId: "default", role: "user", content: "DSH 侧的第一条消息", timestamp: 2 },
    ]);
    const m = loadL0SessionTitles(dir);
    expect(m.get(l0TitleKey("zcode-default", "default"))).toBe("ZCode 侧的第一条消息");
    expect(m.get(l0TitleKey("deepseek-harness", "default"))).toBe("DSH 侧的第一条消息");
  });

  it("assistant 消息不作标题；超长截断加省略号；无 conversations 目录返回空表", () => {
    writeConv("2026-10-20.jsonl", [
      { sessionKey: "x", sessionId: "s1", role: "assistant", content: "助手消息", timestamp: 1 },
      { sessionKey: "x", sessionId: "s2", role: "user", content: "A".repeat(120), timestamp: 2 },
    ]);
    const m = loadL0SessionTitles(dir, { maxLength: 20 });
    expect(m.has(l0TitleKey("x", "s1"))).toBe(false);
    const t = m.get(l0TitleKey("x", "s2")) ?? "";
    expect(t.length).toBe(21);
    expect(t.endsWith("…")).toBe(true);

    const empty = mkdtempSync(join(tmpdir(), "src-empty-"));
    expect(loadL0SessionTitles(empty).size).toBe(0);
    rmSync(empty, { recursive: true, force: true });
  });
});

describe("L0/L1 层的来源反查（列表走网关 v2，响应体无 sessionKey）", () => {
  it("loadL0SessionSources：session_id → 最近一条记录的 sessionKey（同 sid 跨客户端取最新）", () => {
    writeConv("2026-10-20.jsonl", [
      { sessionKey: "zcode-default", sessionId: "sess-a", role: "user", content: "x", timestamp: 100 },
      { sessionKey: "deepseek-harness", sessionId: "sess-a", role: "user", content: "x", timestamp: 900 },
      { sessionKey: "deepseek-harness", sessionId: "sess-b", role: "user", content: "x", timestamp: 500 },
    ]);
    const m = loadL0SessionSources(dir);
    expect(m.get("sess-a")?.sessionKey).toBe("deepseek-harness"); // 900 > 100
    expect(m.get("sess-b")?.sessionKey).toBe("deepseek-harness");
  });

  it("loadL1RecordSources：记录 id → sessionKey（记录级精确）", () => {
    const dir2 = mkdtempSync(join(tmpdir(), "src-l1-"));
    mkdirSync(join(dir2, "records"), { recursive: true });
    writeFileSync(
      join(dir2, "records", "2026-10-20.jsonl"),
      [
        JSON.stringify({ id: "m_1", sessionKey: "zcode-default", content: "a" }),
        JSON.stringify({ id: "m_2", sessionKey: "deepseek-harness", content: "b" }),
        JSON.stringify({ id: "m_1", sessionKey: "zcode-default", content: "a2" }),
      ].join("\n") + "\n",
      "utf-8",
    );
    const m = loadL1RecordSources(dir2);
    expect(m.get("m_1")).toBe("zcode-default");
    expect(m.get("m_2")).toBe("deepseek-harness");
    rmSync(dir2, { recursive: true, force: true });
  });

  it("applyL0Sources / applyL1Sources：注 source 与显示名，未知条目不标", () => {
    const l0 = applyL0Sources(
      [{ session_id: "sess-a" }, { session_id: "unknown" }],
      new Map([["sess-a", { sessionKey: "deepseek-harness", ts: 1 }]]),
    );
    expect(l0[0]).toMatchObject({ source: "deepseek-harness", sourceLabel: "DSH" });
    expect(l0[1]!.source).toBeUndefined();

    const l1 = applyL1Sources(
      [{ id: "m_1" }, { id: "m_x" }],
      new Map([["m_1", "zcode-default"]]),
    );
    expect(l1[0]).toMatchObject({ source: "zcode-default", sourceLabel: "ZCode" });
    expect(l1[1]!.sourceLabel).toBeUndefined();
  });
});

describe("行级来源判定（2026-10-20 P0 修复：sid 会被多客户端共用）", () => {
  it("网关直传的 session_key 优先（行级精确）", () => {
    const r = resolveL0RowSource({ session_key: "zcode-default", session_id: "default" });
    expect(r).toEqual({ source: "zcode-default", sourceLabel: "ZCode" });
  });

  it("无直传时从 L0 记录 id 切 sessionKey（含下划线的 key 也不切错）", () => {
    expect(sessionKeyFromL0Id("l0_zcode-default_1792463125813_0_411360")).toBe("zcode-default");
    expect(sessionKeyFromL0Id("l0_my_client_x_1792463125813_0_411360")).toBe("my_client_x");
    expect(sessionKeyFromL0Id("m_1792_abc")).toBe("");
    const r = resolveL0RowSource({ id: "l0_deepseek-harness_1792463125813_0_411360" });
    expect(r?.sourceLabel).toBe("DSH");
  });

  it("sid 被多客户端共用时不得整段继承（关键回归：default 属 10 个客户端）", () => {
    // 本地兜底索引里 'default' 只剩一个 winner —— 但有 id/直传时必须按行判定
    const bySid = new Map([["default", { sessionKey: "deepseek-harness", ts: 9 }]]);
    const row = resolveL0RowSource({ id: "l0_zcode-default_1792463125813_0_411360", session_id: "default" }, bySid);
    expect(row?.source).toBe("zcode-default"); // 不能被兜底索引盖成 deepseek-harness
  });

  it("L1 同样优先直传，其次本地 id 索引", () => {
    expect(resolveL1RowSource({ session_key: "deepseek-harness" })?.sourceLabel).toBe("DSH");
    expect(resolveL1RowSource({ id: "m_1" }, new Map([["m_1", "zcode-default"]]))?.sourceLabel).toBe("ZCode");
    expect(resolveL1RowSource({ id: "m_x" })).toBeUndefined();
  });
});

describe("会话名取真·首条用户消息（2026-10-20 修复：此前取的是最新一天的首条）", () => {
  it("跨天时取最早那天用户消息", () => {
    writeConv("2026-10-19.jsonl", [
      { sessionKey: "zcode-default", sessionId: "s1", role: "user", content: "TRUE FIRST", timestamp: 100 },
    ]);
    writeConv("2026-10-20.jsonl", [
      { sessionKey: "zcode-default", sessionId: "s1", role: "user", content: "LATER", timestamp: 900 },
    ]);
    const m = loadL0SessionTitles(dir, { days: 30 });
    expect(m.get(l0TitleKey("zcode-default", "s1"))).toBe("TRUE FIRST");
  });
});
