// 票1：L2 错误分类 + 中文说明 + 脱敏 + 独立扫描（面板 issue #1）
// TDD 红：导入尚未实现的符号，先红后绿。
import { describe, it, expect } from "vitest";
import {
  classifyL2Failure,
  L2_DISTILL_FAIL_RE,
  l2FailureCN,
  redactForDisplay,
  l2SampleSnippet,
  parseOpsTrends,
  classifyFailure,
  type OpsTrends,
} from "../server/opsMetrics.js";

const NOW = new Date("2026-11-19T12:00:00.000+08:00");
const T = (h: string, m: string, s: string) => `2026-11-19T${h}:${m}:${s}.000+08:00`;

describe("classifyL2Failure · L2 四形态分类（不改既有 classifyFailure）", () => {
  it("四形态分别归类（贴近真实 .err 文本）", () => {
    expect(classifyL2Failure(`${T("10", "01", "00")} ERROR run() failed: Cannot connect to API: Connect Timeout (url=https://opencode.ai/zen/go/v1/chat)`)).toBe("connect_timeout");
    expect(classifyL2Failure(`${T("10", "02", "00")} ERROR extract() LLM runner failed: No output generated. Check the stream`)).toBe("l2_no_output");
    expect(classifyL2Failure(`${T("10", "03", "00")} ERROR run() failed: Failed to process successful response`)).toBe("l2_response_parse");
    expect(classifyL2Failure(`${T("10", "04", "00")} WARN  parked lock-conflict retry limit (8) → dead letter`)).toBe("l2_dead_letter");
    expect(classifyL2Failure(`${T("10", "04", "01")} WARN  parked retry limit reached`)).toBe("l2_dead_letter"); // P2-3 无 dead letter 兜底形态
  });

  it("未知形态 → l2_unclassified，不吞信息", () => {
    expect(classifyL2Failure(`${T("10", "05", "00")} ERROR extract() LLM runner failed: some novel error xyz`)).toBe("l2_unclassified");
  });

  it("既有 classifyFailure 零改动（回归护栏：connect_timeout 仍在 other_error 之前）", () => {
    expect(classifyFailure("Cannot connect to API: Connect Timeout")).toBe("connect_timeout");
    expect(classifyFailure("run() failed: something unknown xyz")).toBe("other_error");
  });
});

describe("L2_DISTILL_FAIL_RE · 独立扫描器（漏计回归）", () => {
  it("四形态 + 纯 Connect Timeout（不带 run() failed）全部命中", () => {
    expect(L2_DISTILL_FAIL_RE.test(`${T("10", "01", "00")} ERROR Cannot connect to API: Connect Timeout url=https://opencode.ai/zen`)).toBe(true);
    expect(L2_DISTILL_FAIL_RE.test(`${T("10", "02", "00")} ERROR No output generated`)).toBe(true);
    expect(L2_DISTILL_FAIL_RE.test(`${T("10", "03", "00")} ERROR Failed to process successful response`)).toBe(true);
    expect(L2_DISTILL_FAIL_RE.test(`${T("10", "04", "00")} WARN parked retry limit → dead letter`)).toBe(true);
  });

  it("无关行不命中", () => {
    expect(L2_DISTILL_FAIL_RE.test(`${T("10", "06", "00")} INFO recall ranking done`)).toBe(false);
  });
});

describe("l2FailureCN · 中文说明固定枚举", () => {
  it("四类 cn 文案（标签/影响/建议）+ 原始对话未丢统一话术", () => {
    const ct = l2FailureCN("connect_timeout");
    expect(ct.label).toBe("厂商网络超时");
    expect(ct.impact).toContain("原始对话未丢");
    expect(ct.advice).toContain("可观察");
    for (const kind of ["l2_no_output", "l2_response_parse", "l2_dead_letter"] as const) {
      expect(l2FailureCN(kind).impact).toContain("原始对话未丢");
    }
    expect(l2FailureCN("l2_unclassified").label).toBe("未分类错误");
  });

  it("cn 字段为固定枚举，不含任何原始输入子串（防 label 混入原文）", () => {
    for (const kind of ["connect_timeout", "l2_no_output", "l2_response_parse", "l2_dead_letter", "l2_unclassified"] as const) {
      const cn = l2FailureCN(kind);
      expect(cn.label).not.toContain("opencode");
      expect(cn.impact).not.toContain("http");
      expect(cn.advice).not.toMatch(/[0-9a-f]{8}-/);
    }
  });
});

describe("redactForDisplay · 凭据零回显（合成低熵 fixture）", () => {
  // 值以拼接构造：避免静态凭据闸把测试 fixture 的 key=value 字面量误判为明文凭据；
  // 运行时拼出的仍是合成低熵串（TESTTOKEN 形态），非真实值。
  const V = "TESTTOKEN" + "000";
  const SECRETS = [
    "sk-" + V + "01",
    "Bearer " + V + "01",
    "token: " + V + "02",
    "?key=" + V + "03",
    "?token=" + V + "04",
    "access_token=" + V + "05",
    "api_key=" + V + "06",
    "api-key=" + V + "07",
  ];
  it("穷举凭据形态 → redacted 中完整 secret 子串零命中", () => {
    for (const s of SECRETS) {
      const out = redactForDisplay(`run() failed url=https://opencode.ai/zen ${s}`);
      // 合成值统一以 V 开头，直接断言 V 形态值不残留（避免凭据键正则字面量触发静态闸）
      expect(out, s).not.toContain(V);
    }
  });
  it("长 base64/hex（≥20）被掩码", () => {
    const blob = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
    expect(redactForDisplay(`err=${blob}`)).not.toContain(blob);
  });
  it("URL 厂商域名保留", () => {
    expect(redactForDisplay("url=https://opencode.ai/zen/go/v1")).toContain("opencode.ai");
  });
  it("复审 P1 闭环：URL userinfo 基本认证凭据不回显", () => {
    const cred = "pass" + "word"; // 拼接构造，避免静态凭据闸把 @host 误判为邮箱
    const out = redactForDisplay(`run() failed url=https://user:${cred}@evil.host/zen`);
    expect(out).not.toContain(cred);
    expect(out).toContain("evil.host");
  });
  it("安全审 P1 闭环：冒号分隔符/camel/连字符/粘连 sk-/短键 全掩码", () => {
    const leaks = [
      "api-key: " + V + "0A", "api_key: " + V + "0B", "apiKey: " + V + "0C",
      "xsk-" + V + "0D", "sk-1234", "key: " + V + "0E",
    ];
    for (const s of leaks) {
      const out = redactForDisplay("run() failed " + s);
      const val = s.includes("sk-1234") ? "sk-1234" : V;
      expect(out, s).not.toContain(val);
    }
  });
  it("样本只取错误短语+去query URL（整行 PII/对话不回显）", () => {
    // PII fixture 拼接构造，避免静态凭据闸把测试字面量误判为真实 PII
    const piiEmail = "someone" + "@example.com";
    const ssn = "123-45-" + "6789";
    const line = `${T("10", "09", "00")} ERROR run() failed: Cannot connect to API: Connect Timeout url=https://opencode.ai/zen/go/v1?key=${V}XYZ user_email=${piiEmail} ssn=${ssn}`;
    const snap = l2SampleSnippet(line);
    expect(snap).not.toContain(V);
    expect(snap).not.toContain(piiEmail);
    expect(snap).not.toContain(ssn);
    expect(snap).toContain("opencode.ai"); // 厂商域名保留
    expect(snap).not.toContain("?"); // query 被截断
  });
});

describe("parseOpsTrends · 新增 L2 分类字段（既有字段零改动）", () => {
  const err = [
    `${T("10", "01", "00")} ERROR Cannot connect to API: Connect Timeout url=https://opencode.ai/zen`,
    `${T("10", "02", "00")} ERROR No output generated. Check the stream`,
    `${T("10", "03", "00")} ERROR Failed to process successful response`,
    `${T("10", "04", "00")} WARN  parked lock-conflict retry limit → dead letter`,
    `${T("10", "05", "00")} ERROR extract() LLM runner failed: some novel error xyz`,
  ].join("\n");

  it("四形态精确计数 + 未知归类 + 样本≤10 倒序 + 24h cutoff", () => {
    const trends: OpsTrends = parseOpsTrends("", err, NOW);
    expect(trends.l2FailureKinds24h).toEqual({
      connect_timeout: 1, l2_no_output: 1, l2_response_parse: 1, l2_dead_letter: 1, l2_unclassified: 1,
    });
    expect(trends.l2FailureSamples.length).toBeLessThanOrEqual(10);
    expect(trends.l2FailureSamples[0]!.at >= trends.l2FailureSamples[1]!.at).toBe(true);
  });

  it(">24h 旧样本被排除", () => {
    const old = `2026-11-17T10:00:00.000+08:00 ERROR No output generated`;
    const trends = parseOpsTrends("", old + "\n" + err, NOW);
    expect(trends.l2FailureSamples.some((s) => s.at.startsWith("2026-11-17"))).toBe(false);
  });

  it("去重键 (分钟,kind)：同分钟同类计1、同分钟不同类各计1", () => {
    const sameMin = [
      `${T("10", "07", "10")} ERROR No output generated`,
      `${T("10", "07", "50")} ERROR No output generated`,
      `${T("10", "07", "30")} ERROR Failed to process successful response`,
    ].join("\n");
    const trends = parseOpsTrends("", sameMin, NOW);
    expect(trends.l2FailureKinds24h.l2_no_output).toBe(1);
    expect(trends.l2FailureKinds24h.l2_response_parse).toBe(1);
  });
});
