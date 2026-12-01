import { describe, it, expect } from "vitest";
import { sourceBadgeClass, sourceBadgeTone } from "../src/lib/sourceBadge.js";

// 来源徽标配色（2026-10-22 用户要求「ZCode 改粉色，且不要与面板现有配色重复」）。
// 契约：ZCode 与 DSH 必须是两种不同颜色；未知/空标签保持中性灰，不受本次改色影响。
describe("sourceBadge", () => {
  it("ZCode 用品红(pink)，不再是原来的青(phos)", () => {
    expect(sourceBadgeTone("ZCode")).toBe("zcode");
    expect(sourceBadgeClass("ZCode")).toBe("bg-pink-soft text-pink");
    expect(sourceBadgeClass("ZCode")).not.toContain("phos");
  });

  it("DSH 保持蓝色不变（改 ZCode 不得影响 DSH）", () => {
    expect(sourceBadgeTone("DSH")).toBe("dsh");
    expect(sourceBadgeClass("DSH")).toBe("bg-blue-soft text-blue");
  });

  it("ZCode 与 DSH 是两套不同配色（不重复）", () => {
    expect(sourceBadgeClass("ZCode")).not.toBe(sourceBadgeClass("DSH"));
  });

  it("未知来源 / 空值 / 破折号 → 中性灰", () => {
    for (const v of ["—", "", undefined, null, "DSH2", "zcode", "其它客户端"]) {
      expect(sourceBadgeTone(v)).toBe("unknown");
      expect(sourceBadgeClass(v)).toBe("bg-line/60 text-ink-lo");
    }
  });

  it("大小写敏感：zcode 不是 ZCode（旧日志的裸 key 走中性，不误染）", () => {
    expect(sourceBadgeClass("zcode")).toBe("bg-line/60 text-ink-lo");
  });
});
