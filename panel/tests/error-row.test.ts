import { describe, it, expect } from "vitest";
import { layerErrorAttribution } from "../src/lib/errorRow.js";

// 层错误行「超出的信息写到第二行」（2026-10-21 用户反馈）的归属拆分契约。
// 回归要点：厂商:模型**不得**再混进首行——旧实现整串 truncate，
// 标题一长就把 (厂商: 模型) 一起裁掉（截图里 `minimax…` 即被裁的尾巴）。
describe("layerErrorAttribution", () => {
  it("标题 + 来源 + 厂商:模型 → 厂商:模型单独归第二行", () => {
    const r = layerErrorAttribution({
      sessionTitle: "PR 战役S3 会话：「代码类」项目快速拿 merged PR",
      sourceLabel: "ZCode",
      provider: "opencode-go",
      model: "minimax-m3.1-flash-free",
    });
    expect(r.who).toBe("PR 战役S3 会话：「代码类」项目快速拿 merged PR · ZCode");
    expect(r.model).toBe("(opencode-go: minimax-m3.1-flash-free)");
    expect(r.who).not.toContain("opencode-go");
  });

  it("无来源 → 首行只有会话名", () => {
    const r = layerErrorAttribution({ sessionTitle: "麻将运势推演与分析", provider: "opencode-go", model: "m" });
    expect(r.who).toBe("麻将运势推演与分析");
  });

  it("无标题时按 sid → session 兜底", () => {
    expect(layerErrorAttribution({ sid: "sess-abc" }).who).toBe("sess-abc");
    expect(layerErrorAttribution({ session: "zcode-default" }).who).toBe("zcode-default");
  });

  it("厂商或模型缺一 → 不产出厂商行（不出现半截括号）", () => {
    expect(layerErrorAttribution({ provider: "opencode-go" }).model).toBe("");
    expect(layerErrorAttribution({ model: "minimax" }).model).toBe("");
    expect(layerErrorAttribution({}).model).toBe("");
  });

  it("全空 → 首行为空串（调用方显示占位符）", () => {
    expect(layerErrorAttribution({})).toEqual({ who: "", model: "" });
  });

  it("厂商:模型整段完整、不截断（长模型名也全给）", () => {
    const long = "a".repeat(200);
    const r = layerErrorAttribution({ provider: "p", model: long });
    expect(r.model).toBe(`(p: ${long})`);
  });
});
