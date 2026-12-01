// 思考等级（2026-10-20 用户需求：把「关思考」开关改为按等级，参考 ZCode 的
// Default/Low/High/Max 与 enabled/disabled 档）。面板与网关 resolveThinkingLevel
// 同口径：显式等级 > 旧三态(true→disabled/false→enabled) > env 兜底。

export type ThinkingLevel = "default" | "disabled" | "enabled" | "low" | "high" | "max";

export const THINKING_LEVELS: ThinkingLevel[] = ["default", "disabled", "enabled", "low", "high", "max"];

export const THINKING_LEVEL_LABELS: Record<ThinkingLevel, string> = {
  default: "默认",
  disabled: "关闭",
  enabled: "开",
  low: "低",
  high: "高",
  max: "最高",
};

export const THINKING_LEVEL_HINTS: Record<ThinkingLevel, string> = {
  default: "不注入思考参数（启动件 TDAI_DISABLE_THINKING=true 时按「关闭」处理）",
  disabled: "注入 thinking:{type:disabled}（上游不认则自动剥离重试）",
  enabled: "明确开启思考（不注入参数，由上游默认思考行为决定）",
  low: "reasoning_effort=low（轻思考，省 token）",
  high: "reasoning_effort=high（重思考，耗 token 换质量）",
  max: "reasoning_effort=high + thinking:{type:enabled}（最高档）",
};

/** 等级是否属于「会思考」的档（用于预算告警：开思考时 maxTokens 太小会烧穿） */
export function isThinkingOn(level: ThinkingLevel): boolean {
  return level === "enabled" || level === "low" || level === "high" || level === "max";
}

/** 有效等级：显式等级 > 旧三态 > 缺省（default） */
export function effectiveThinkingLevel(l?: { thinkingLevel?: string; disableThinking?: boolean }): ThinkingLevel {
  const raw = l?.thinkingLevel;
  if (raw && (THINKING_LEVELS as string[]).includes(raw)) return raw as ThinkingLevel;
  if (l?.disableThinking === true) return "disabled";
  if (l?.disableThinking === false) return "enabled";
  return "default";
}

/** 展示用短标签（VENDORS 卡行内用） */
export function levelTag(l?: { thinkingLevel?: string; disableThinking?: boolean }): string {
  return THINKING_LEVEL_LABELS[effectiveThinkingLevel(l)];
}

/**
 * 该模型是否**不支持思考等级控制**（2026-10-20）。
 *
 * 与网关 llm-runner 的判定同口径：`/minimax[-_.]?m\d/i`（MiniMax 推理型 M 系
 * 要求 adaptive thinking）。这类模型会**忽略**注入的 thinking/reasoning_effort，
 * 思考由模型自适应决定——面板必须显式告知用户"你设的档对该模型无效"，
 * 否则用户会以为"最高档已生效"而实际六档等价。
 */
export function modelIgnoresThinkingLevel(model?: string | null): boolean {
  return /minimax[-_.]?m\d/i.test(String(model ?? ""));
}

/** 等级对当前模型是否真的生效（false = 会被模型忽略） */
export function levelTakesEffect(
  l: { thinkingLevel?: string; disableThinking?: boolean } | undefined,
  model?: string | null,
): boolean {
  if (!modelIgnoresThinkingLevel(model)) return true;
  // 自适应模型：只有「默认/关闭/开」这类"不依赖参数"的档谈得上语义，
  // low/high/max 的强度参数一定被忽略。
  const lv = effectiveThinkingLevel(l);
  return lv === "default" || lv === "disabled" || lv === "enabled";
}

/** 面板提示语（模型忽略强度档时用） */
export const LEVEL_IGNORED_HINT = "该模型要求 adaptive thinking，思考强度档（低/高/最高）会被忽略——思考由模型自适应决定";
