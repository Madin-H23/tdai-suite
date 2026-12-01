// 跨仓契约：网关 l1-extractor 的轮次日志 ↔ 面板 readLastDistill 的解析。
// 背景（2026-09-20 实测）：空产出轮此前不打 "Extraction complete" 行，面板
// 「最近蒸馏」只认该行 → 156 次历史空轮在面板完全隐形（用户见 L0 有记录、
// 未蒸馏无积压、最近蒸馏无该轮，误以为丢数据）。网关侧已补同格式 INFO 行，
// 本测试钉住「空产出轮可被解析为最近一轮」这一契约。
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLastDistill } from "../server/distill.js";
import { emptyReasonLabel, isEmptyFailure, deadErrorLabel } from "../src/lib/distillReason.js";

let dir: string;
const logPath = () => join(dir, "gateway.out");

const line = (at: string, ex: number, st: number, suffix = "") =>
  `${at} INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=${ex}, stored=${st}${suffix}\n`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-distill-log-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("readLastDistill（轮次日志解析契约）", () => {
  it("非空轮：取最后一条并解析计数", () => {
    writeFileSync(
      logPath(),
      line("2026-09-20T09:37:32.000+08:00", 5, 5) + line("2026-09-20T10:15:39.000+08:00", 8, 8),
      "utf-8",
    );
    expect(readLastDistill(logPath())).toMatchObject({ extracted: 8, stored: 8 });
  });

  it("空产出轮（extracted=0）也要被识别为最近一轮（带原因后缀仍可解析）", () => {
    const text =
      line("2026-09-20T09:37:32.000+08:00", 5, 5) +
      line("2026-09-20T10:15:39.000+08:00", 0, 0, " (no memories returned: 2 message(s) → 1 scene segment(s))");
    writeFileSync(logPath(), text, "utf-8");
    const r = readLastDistill(logPath());
    expect(r).toMatchObject({ extracted: 0, stored: 0 });
    expect(r?.at).toContain("2026-09-20T10:15:39");
  });

  it("质量门全滤空轮（另一空产出路径）同样可解析", () => {
    writeFileSync(
      logPath(),
      line("2026-09-20T11:00:00.000+08:00", 0, 0, " (all 3 message(s) filtered by L1 quality gate)"),
      "utf-8",
    );
    expect(readLastDistill(logPath())).toMatchObject({ extracted: 0, stored: 0 });
  });

  it("无匹配行 → null；文件不存在 → null", () => {
    writeFileSync(logPath(), "2026-09-20T09:00:00.000+08:00 INFO something else\n", "utf-8");
    expect(readLastDistill(logPath())).toBeNull();
    expect(readLastDistill(join(dir, "nope.log"))).toBeNull();
  });
});

// ── 上游 v2.0.2+ 契约：空产出轮改打 `l1-empty reason=<闭集>`（WARN） ──
const emptyLine = (at: string, reason: string, extra = "") =>
  `${at} WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-empty reason=${reason} sessionKey=zcode-default scenes=0 inputMsgs=2${extra}\n`;

describe("readLastDistill（双格式兼容：Extraction complete + l1-empty）", () => {
  it("上游 l1-empty 行被识别为最近一轮（extracted=0 且带 reason）", () => {
    writeFileSync(
      logPath(),
      line("2026-09-20T09:37:32.000+08:00", 5, 5) + emptyLine("2026-09-20T10:15:39.000+08:00", "empty_scenes"),
      "utf-8",
    );
    const r = readLastDistill(logPath());
    expect(r).toMatchObject({ extracted: 0, stored: 0, reason: "empty_scenes" });
    expect(r?.at).toContain("2026-09-20T10:15:39");
  });

  it("空轮之后又有非空轮 → 仍然取非空轮（不能把空轮优先写死）", () => {
    writeFileSync(
      logPath(),
      emptyLine("2026-09-20T10:15:39.000+08:00", "empty_scenes") + line("2026-09-20T10:32:00.000+08:00", 3, 3),
      "utf-8",
    );
    expect(readLastDistill(logPath())).toMatchObject({ extracted: 3, stored: 3 });
  });

  it("未知 reason 标签原样透传（上游新增原因值时面板不崩）", () => {
    writeFileSync(logPath(), emptyLine("2026-09-20T11:00:00.000+08:00", "some_future_reason"), "utf-8");
    expect(readLastDistill(logPath())).toMatchObject({ reason: "some_future_reason" });
  });

  it("缺 reason= 的 l1-empty 行不误匹配（防日志格式半成品）", () => {
    writeFileSync(
      logPath(),
      "2026-09-20T11:00:00.000+08:00 WARN  [tdai-gateway] [memory-tdai][l1-extractor] l1-empty sessionKey=zcode-default\n",
      "utf-8",
    );
    expect(readLastDistill(logPath())).toBeNull();
  });
});

describe("distillReason 展示映射（前端共享）", () => {
  it("已知标签给中文；未知标签原样返回", () => {
    expect(emptyReasonLabel("empty_scenes")).toBe("模型判定无新记忆可记");
    expect(emptyReasonLabel("brand_new_reason")).toBe("brand_new_reason");
  });

  it("失败类原因与合法空产出的分类", () => {
    expect(isEmptyFailure("llm_error")).toBe(true);
    expect(isEmptyFailure("parse_fail")).toBe(true);
    expect(isEmptyFailure("empty_response")).toBe(true); // C2：空响应=失败族（非合法空判定）
    expect(isEmptyFailure("empty_scenes")).toBe(false);
    expect(isEmptyFailure("normalized_all_dropped")).toBe(false);
    expect(isEmptyFailure(undefined)).toBe(false);
  });

  it("C2：empty_response 中文标签（与结构垃圾族区分）", () => {
    expect(emptyReasonLabel("empty_response")).toBe("上游返回空内容（瞬态，已延后重试）");
  });
});

describe("deadErrorLabel（死信错误中文化）", () => {
  it("已知错误模式映射为中文", () => {
    expect(deadErrorLabel("L1 extraction response contained no JSON array")).toContain("JSON 数组");
    expect(deadErrorLabel("Upstream request failed: Endpoint is unavailable.")).toContain("端点不可用");
    expect(deadErrorLabel("您的账户已达到速率限制，请您控制请求频率")).toContain("速率限制");
    expect(deadErrorLabel("LLM call exceeded overall deadline (180000ms)")).toContain("超时");
    expect(deadErrorLabel("401 Unauthorized")).toContain("认证失败");
    expect(deadErrorLabel("ECONNRESET")).toContain("网络连接失败");
  });
  it("DNS 解析失败提取域名（ENOTFOUND 优先于通用连接失败）", () => {
    const out = deadErrorLabel("L1 extraction failed: Cannot connect to API: getaddrinfo ENOTFOUND api.stepfun.com");
    expect(out).toContain("域名解析失败");
    expect(out).toContain("api.stepfun.com");
  });
  it("连接失败无详情（上游不可达族）", () => {
    expect(deadErrorLabel("L1 extraction failed: Cannot connect to API:")).toContain("上游连接失败");
    expect(deadErrorLabel("Cannot connect to API")).toContain("上游连接失败");
  });
  it("2026-10-15 补：厂商并发限额拒绝（提取 current/limit 数值）", () => {
    const out = deadErrorLabel(
      "L1 extraction failed: Failed after 3 attempts. Last error: concurrency reached, current: 6, limit: 5",
    );
    expect(out).toContain("并发限额");
    expect(out).toContain("6");
    expect(out).toContain("5");
    expect(out).toContain("重试");
  });
  it("2026-10-15 补：LLM 调用被中止（超时硬期限族，extraction/dedup 双侧）", () => {
    expect(deadErrorLabel("L1 extraction failed: aborted during LLM call")).toContain("中止");
    expect(deadErrorLabel("L1 dedup failed: aborted during LLM call")).toContain("中止");
  });
  it("2026-10-15 补：结构垃圾三标签（no_json/parse_fail/not_array）整批延后", () => {
    expect(deadErrorLabel("L1 extraction response was structural garbage (no_json), batch deferred")).toContain("未返回 JSON");
    expect(deadErrorLabel("L1 extraction response was structural garbage (parse_fail), batch deferred")).toContain("解析失败");
    expect(deadErrorLabel("L1 extraction response was structural garbage (not_array), batch deferred")).toContain("非数组");
    expect(deadErrorLabel("L1 extraction response was structural garbage (no_json), batch deferred")).toContain("延后");
  });
  it("未知错误原样返回（上游新增形态不猜）", () => {
    expect(deadErrorLabel("some brand new upstream error")).toBe("some brand new upstream error");
    expect(deadErrorLabel("")).toBe("");
  });
  // 2026-10-22：L3 层错误此前整条是英文（"[L3] Persona generation failed (scope=…)"），
  // 用户报「L3 中的报错信息没有进行翻译」。网关侧已把失败原因带进消息（原因族命中
  // 上面的模式即按原因翻译），本条兜底只覆盖"无原因族/历史消息"。
  it("2026-10-22 补：L3 画像生成失败（无原因族的历史消息兜底）", () => {
    const out = deadErrorLabel(
      "[memory-tdai] [pipeline-factory] [L3] Persona generation failed (scope=team:default|agent:default)",
    );
    expect(out).toBe("L3 画像生成失败");
  });
  it("2026-10-22 补：L3 消息带原因族时按原因翻译（不被 L3 兜底条遮住）", () => {
    expect(
      deadErrorLabel(
        "[memory-tdai] [pipeline-factory] [L3] Persona generation failed (scope=team:default|agent:default): " +
          "Cannot connect to API: Connect Timeout Error (model=minimax-m3.1-flash-free, provider=opencode-go)",
      ),
    ).toContain("上游连接失败");
    expect(
      deadErrorLabel(
        "[memory-tdai] [pipeline-factory] [L3] Persona generation failed (scope=team:default|agent:default): " +
          "The operation was aborted due to timeout (model=minimax-m3.1-flash-free, provider=opencode-go)",
      ),
    ).toContain("超时");
  });
  it("2026-10-22 补：L1/L2 既有翻译不受影响（回归）", () => {
    expect(deadErrorLabel("L1 dedup failed: Cannot connect to API: read ECONNRESET")).toContain("上游连接失败");
    expect(deadErrorLabel("L2 场景抽取失败 1/1 组 — team:default: Endpoint is unavailable")).toContain("端点不可用");
  });
});
