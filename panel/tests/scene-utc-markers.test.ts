// 记忆内容里的 UTC 时间标记转北京时间（2026-10-23：显示层统一，存储不动）。
// 覆盖 L2 场景块 summary/正文、L3 画像正文、L1 记录正文共用的转换：
//   「10-23 06:21Z」（批次标记）与「2026-09-20 06:19Z」/ ISO T 形 / 独立时分。
// 假定测试机时区为 UTC+8（与面板运行环境一致，fmtBj 同前提）。
import { describe, it, expect } from "vitest";
import { utcMarkersToBj } from "../src/lib/scene.js";

describe("utcMarkersToBj（UTC 标记 → 北京时间）", () => {
  it("单标记：+8 小时", () => {
    expect(utcMarkersToBj("【10-23 06:21Z 本批·整合新记忆】", 2026)).toBe(
      "【10-23 14:21 本批·整合新记忆】",
    );
    expect(utcMarkersToBj("## ★10-23 00:30Z 本批", 2026)).toBe("## ★10-23 08:30 本批");
  });

  it("同段多标记全部转换", () => {
    const s = "【10-22 01:59Z 甲】｜【10-22 02:06Z 乙】｜【10-22 10:11Z 丙】";
    expect(utcMarkersToBj(s, 2026)).toBe(
      "【10-22 09:59 甲】｜【10-22 10:06 乙】｜【10-22 18:11 丙】",
    );
  });

  it("跨日 / 跨月 / 跨年进位", () => {
    expect(utcMarkersToBj("10-23 20:00Z", 2026)).toBe("10-24 04:00");
    expect(utcMarkersToBj("10-31 20:00Z", 2026)).toBe("11-01 04:00");
    expect(utcMarkersToBj("12-31 20:00Z", 2026)).toBe("01-01 04:00");
  });

  it("不带 Z 的裸时间不动（可能是本地时间或区间）", () => {
    expect(utcMarkersToBj("10-22 12:25 记录", 2026)).toBe("10-22 12:25 记录");
    expect(utcMarkersToBj("10-18~10-23 窗口", 2026)).toBe("10-18~10-23 窗口");
    expect(utcMarkersToBj("2026-10-23T06:21:44", 2026)).toBe("2026-10-23T06:21:44"); // 无 Z：不猜时区
  });

  it("带年份的完整时间（空格分隔 / ISO T 形 / 可选秒与毫秒）", () => {
    expect(utcMarkersToBj("2026-09-20 06:19Z", 2026)).toBe("2026-09-20 14:19");
    expect(utcMarkersToBj("updated: 2026-10-23T06:21:44.029Z", 2026)).toBe(
      "updated: 2026-10-23 14:21:44",
    );
    expect(utcMarkersToBj("2026-12-31T20:00:00Z", 2026)).toBe("2027-01-01 04:00:00");
  });

  it("独立时分标记（无日期）只转时刻，跨日按 24 小时回绕", () => {
    expect(utcMarkersToBj("已于本场景 01:51Z 批在案", 2026)).toBe("已于本场景 09:51 批在案");
    expect(utcMarkersToBj("04:46:13Z 的邮件", 2026)).toBe("12:46:13 的邮件");
    expect(utcMarkersToBj("20:30Z 收尾", 2026)).toBe("04:30 收尾");
  });

  it("围栏代码块内不动", () => {
    const s = ["前文 10-23 06:21Z", "```", "示例 10-23 06:21Z", "```", "后文 10-23 06:21Z"].join("\n");
    expect(utcMarkersToBj(s, 2026)).toBe(
      ["前文 10-23 14:21", "```", "示例 10-23 06:21Z", "```", "后文 10-23 14:21"].join("\n"),
    );
  });

  it("行内代码段不动", () => {
    expect(utcMarkersToBj("格式 `10-23 06:21Z`，实值 10-23 06:21Z", 2026)).toBe(
      "格式 `10-23 06:21Z`，实值 10-23 14:21",
    );
  });

  it("非法月/日/时保原文（不猜）", () => {
    expect(utcMarkersToBj("13-45 09:99Z", 2026)).toBe("13-45 09:99Z");
    expect(utcMarkersToBj("02-29 10:00Z", 2025)).toBe("02-29 10:00Z"); // 平年 2-29 不存在
    expect(utcMarkersToBj("10-23 25:00Z", 2026)).toBe("10-23 25:00Z");
    expect(utcMarkersToBj("2026-13-45 09:99Z", 2026)).toBe("2026-13-45 09:99Z");
    expect(utcMarkersToBj("25:61Z", 2026)).toBe("25:61Z");
  });

  it("幂等：转换结果再次转换不变", () => {
    const once = utcMarkersToBj("【10-23 06:21Z 本批】", 2026);
    expect(utcMarkersToBj(once, 2026)).toBe(once);
  });

  it("yearHint 缺省：用当前年份（输出不含年，仅验证 +8 与进位）", () => {
    expect(utcMarkersToBj("01-01 20:00Z")).toBe("01-02 04:00");
  });

  it("空串 / undefined 容忍", () => {
    expect(utcMarkersToBj("")).toBe("");
    expect(utcMarkersToBj(undefined as never)).toBe("");
  });
});
