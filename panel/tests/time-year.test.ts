// yearOf：从 ISO 字符串 / epoch ms 取本机时区年份，供「不带年的 UTC 标记」转北京时锚定年份。
import { describe, it, expect } from "vitest";
import { yearOf } from "../src/time.js";

describe("yearOf", () => {
  it("ISO 字符串（含 Z）取本机时区年份", () => {
    expect(yearOf("2026-10-23T06:21:44.029Z")).toBe(2026);
    // 跨年边界：UTC 12-31 20:00 = 北京次年 01-01 04:00 ⇒ 取北京年份
    expect(yearOf("2026-12-31T20:00:00Z")).toBe(2027);
  });

  it("epoch ms 数字", () => {
    expect(yearOf(Date.UTC(2026, 9, 23, 6, 21))).toBe(2026);
  });

  it("空值 / 非法输入返回 undefined", () => {
    expect(yearOf("")).toBeUndefined();
    expect(yearOf(undefined)).toBeUndefined();
    expect(yearOf("not-a-date")).toBeUndefined();
  });
});
