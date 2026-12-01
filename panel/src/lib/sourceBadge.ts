// 来源徽标配色（2026-10-22 用户要求：ZCode 改粉色，且不得与面板既有配色重复）。
// 现状（2026-11-04 dense 换装）：ZCode=品红(pink)、DSH=蓝(blue)、未知=中性灰。
// 底色保留 soft tint（12% color-mix 派生）——tests/source-badge.test.ts 以类名钩子断言
// bg-pink-soft/bg-blue-soft（视觉层红线：类名钩子不动）；主色改 OKLCH 低饱和后 tint 更收敛。
// 为什么不用正粉：错误态 alert 就是 rose，来源徽标常和错误文字同一行，
// 正粉会和报警撞色；pink token 取偏紫的品红（OKLCH hue 328，chroma 压到 0.14）拉开距离。
export type SourceBadgeTone = "zcode" | "dsh" | "unknown";

/** 只认精确标签：旧日志/记录可能给出 "—"、空串或别的 key，一律中性。 */
export function sourceBadgeTone(label?: string | null): SourceBadgeTone {
  if (label === "ZCode") return "zcode";
  if (label === "DSH") return "dsh";
  return "unknown";
}

const TONE_CLASS: Record<SourceBadgeTone, string> = {
  zcode: "bg-pink-soft text-pink",
  dsh: "bg-blue-soft text-blue",
  unknown: "bg-line/60 text-ink-lo",
};

export function sourceBadgeClass(label?: string | null): string {
  return TONE_CLASS[sourceBadgeTone(label)];
}
