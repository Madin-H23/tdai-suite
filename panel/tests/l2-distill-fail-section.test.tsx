// @vitest-environment jsdom
// 票3：失败分类 tab 的 L2 蒸馏失败区——中文说明 + 脱敏样本 + 缺省不渲染 + 无二次泄漏。
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { L2DistillFailSection } from "../src/pages/MemoryOpsPage.js";

const baseOps = {
  failures: {}, snapshots: { sceneCount: 0, metaCount: 0 },
  trends: null, sceneFiles: null, health: null,
  // OpsL2 其他必填字段用 any 补齐（组件只消费 l2 fields）
} as any;

describe("L2DistillFailSection（票3）", () => {
  it("字段缺失 → 子区不渲染（既有 quota 表格零改动）", () => {
    const { container } = render(<L2DistillFailSection ops={baseOps} />);
    expect(container.querySelector('[data-testid="l2-distill-fail"]')).toBeNull();
  });

  it("GWT-1：样本显示中文标签/影响/建议，非英文原文", () => {
    const ops = {
      ...baseOps,
      l2FailureKinds24h: { connect_timeout: 2, l2_no_output: 1 },
      l2FailureSamples: [{
        at: "2026-11-19T10:00:00", kind: "connect_timeout",
        cn: { label: "厂商网络超时", impact: "该轮未蒸馏、原始对话未丢", advice: "可观察，频繁则查网络/代理" },
        redacted: "run() failed | Connect Timeout | https://opencode.ai/zen",
      }],
    };
    render(<L2DistillFailSection ops={ops} />);
    expect(screen.getByText("L2 蒸馏失败（中文说明）")).toBeTruthy();
    expect(screen.getByText("厂商网络超时")).toBeTruthy();
    expect(screen.getAllByText("该轮未蒸馏、原始对话未丢").length).toBeGreaterThan(0);
    expect(screen.getByText(/可观察，频繁则查网络\/代理/)).toBeTruthy();
  });

  it("GWT-3：只渲染 redacted 与固定 cn 枚举，DOM 无二次泄漏", () => {
    const secret = "TESTTOKEN" + "SECRET001";
    const ops = {
      ...baseOps,
      l2FailureKinds24h: { connect_timeout: 1 },
      l2FailureSamples: [{
        at: "2026-11-19T10:00:00", kind: "connect_timeout",
        cn: { label: "厂商网络超时", impact: "原始对话未丢", advice: "可观察" },
        redacted: `run() failed | [REDACTED] | https://opencode.ai/zen`,
      }],
    };
    const { container } = render(<L2DistillFailSection ops={ops} />);
    expect(container.textContent).not.toContain(secret);
    // title/aria-label 不得携带原文
    const nodes = container.querySelectorAll("[title],[aria-label]");
    nodes.forEach((n) => {
      expect(n.getAttribute("title") ?? "").not.toContain(secret);
      expect(n.getAttribute("aria-label") ?? "").not.toContain(secret);
    });
  });

  it("分类计数渲染中文标签（P2-2：不显示英文 kind）", () => {
    const ops = {
      ...baseOps,
      l2FailureKinds24h: { connect_timeout: 3, l2_no_output: 1 },
      l2FailureSamples: [],
    };
    render(<L2DistillFailSection ops={ops} />);
    const ct = screen.getByTestId("l2-kind-connect_timeout").textContent!;
    expect(ct).toContain("厂商网络超时");
    expect(ct).toContain("3");
    expect(ct).not.toContain("connect_timeout");
    expect(screen.getByTestId("l2-kind-l2_no_output").textContent).toContain("LLM 返回空内容");
  });
});
