// 票2：健康卡 L2 失败文案中文主因升级（issue #1）
import { describe, it, expect } from "vitest";
import { computeHealth, type HealthOps } from "../server/health.js";

const base: HealthOps = {
  capRejections24h: 0, anchorsLatestLost: 0, l2Failures24h: 0, sceneFiles: null,
  noop24h: 0, l2Runs24h: 0, failopen24h: 0, readEvents24h: 0, overRun24h: 0, iterationCapWarn24h: 0,
};

describe("computeHealth · L2 失败中文文案（票2）", () => {
  it("GWT-1：厂商超时为主因 → 中文主因 + 原始对话未丢 + 可观察", () => {
    const h = computeHealth({
      ...base,
      l2Failures24h: 4,
      l2FailureKinds24h: { connect_timeout: 3, l2_no_output: 1 },
    });
    const c = h.concerns.find((x) => x.id === "l2Failures");
    expect(c).toBeDefined();
    expect(c!.text).toContain("厂商网络超时");
    expect(c!.text).toContain("原始对话未丢");
    expect(c!.text).toContain("可观察");
    expect(c!.text).toContain("4 次"); // N 取 l2Failures24h，不是 sum(kinds)=4（此例恰好相等）
    expect(c!.targetTab).toBe("快照与失败分类");
  });

  it("主因取计数最多类；四类并列时按固定顺序取第一个（钉死）", () => {
    const h = computeHealth({
      ...base, l2Failures24h: 4,
      l2FailureKinds24h: { l2_no_output: 2, connect_timeout: 2 }, // 并列
    });
    const c = h.concerns.find((x) => x.id === "l2Failures")!;
    expect(c.text).toContain("厂商网络超时"); // connect_timeout 固定顺序优先于 l2_no_output
  });

  it("N 固定取 l2Failures24h（与 kinds 和不等时验证）", () => {
    const h = computeHealth({
      ...base, l2Failures24h: 7,
      l2FailureKinds24h: { l2_no_output: 2 }, // sum=2 ≠ 7
    });
    const c = h.concerns.find((x) => x.id === "l2Failures")!;
    expect(c.text).toContain("7 次");
  });

  it("兜底：l2Failures24h>0 但 kinds 空 → 原文案，不空主因", () => {
    const h = computeHealth({ ...base, l2Failures24h: 2, l2FailureKinds24h: {} });
    const c = h.concerns.find((x) => x.id === "l2Failures")!;
    expect(c.text).toBe("近 24h L2 失败 2 次：场景抽取轮次报错或零输出");
    expect(c.text).not.toContain("主因：");
  });

  it("全 unknown（l2_unclassified）→ 走兜底原文案，不把「未分类错误」当主因（P2-1）", () => {
    const h = computeHealth({ ...base, l2Failures24h: 2, l2FailureKinds24h: { l2_unclassified: 2 } });
    const c = h.concerns.find((x) => x.id === "l2Failures")!;
    expect(c.text).toBe("近 24h L2 失败 2 次：场景抽取轮次报错或零输出");
    expect(c.text).not.toContain("未分类错误");
  });

  it("回归：无分类字段（旧路径）→ 文案逐字不变", () => {
    const h = computeHealth({ ...base, l2Failures24h: 3 });
    const c = h.concerns.find((x) => x.id === "l2Failures")!;
    expect(c.text).toBe("近 24h L2 失败 3 次：场景抽取轮次报错或零输出");
  });
});
