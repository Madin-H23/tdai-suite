// quota 模块共享工具：数字/时间格式化、localStorage 凭证与缓存、供应商窗口色阶。
// 口径与 quota-tool 前端一致；凭证仍只存本机浏览器 localStorage。

export interface QuotaField {
  key: string;
  label: string;
  type: string;
  placeholder?: string;
  required?: boolean;
  options?: Array<{ value: string; label: string }>;
}

export const CRED_PREFIX = "q_";
export const RESULT_PREFIX = "q_result_";

export function fmtTok(n: number | null | undefined): string {
  if (!Number.isFinite(n as number)) return "—";
  const a = Math.abs(n as number);
  if (a >= 1e9) return ((n as number) / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return ((n as number) / 1e6).toFixed(2) + "M";
  if (a >= 1e3) return ((n as number) / 1e3).toFixed(1) + "k";
  return String(n);
}

export function fmtNum(n: number | null | undefined): string {
  if (!Number.isFinite(n as number)) return "—";
  return (n as number).toLocaleString("en-US");
}

export function fmtDur(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  if (ms >= 3600e3) return (ms / 3600e3).toFixed(1) + "h";
  if (ms >= 60e3) return (ms / 60e3).toFixed(1) + "m";
  return Math.round(ms / 1000) + "s";
}

export function fmtShortIso(msOrIso: number | string): string {
  const d = typeof msOrIso === "number" ? new Date(msOrIso) : new Date(msOrIso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (x: number) => String(x).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function dirTail(dir: string | null | undefined): string {
  const parts = String(dir ?? "").split(/[\\/]+/).filter(Boolean);
  return parts.length ? (parts[parts.length - 1] ?? "—") : "—";
}

export interface Page<T> {
  /** 当前页数据（按调用侧传入顺序切片） */
  slice: T[];
  /** 钳制后的有效页码（1 起）；空列表恒为 1 */
  page: number;
  totalPages: number;
  total: number;
  /** 当前页首条在全集中的 0 起偏移，供全局序号（跨页连续排名）使用 */
  offset: number;
}

/** 客户端分页：page 越界（0/负数/超总页数）与空列表一律钳到合法值，避免渲染空页或负偏移 */
export function paginate<T>(items: T[], page: number, size: number): Page<T> {
  const total = items.length;
  const safeSize = Number.isFinite(size) && size > 0 ? Math.floor(size) : 10;
  const totalPages = Math.max(1, Math.ceil(total / safeSize));
  const safePage = Number.isFinite(page) ? Math.floor(page) : 1;
  const clamped = Math.min(Math.max(safePage, 1), totalPages);
  const offset = (clamped - 1) * safeSize;
  return { slice: items.slice(offset, offset + safeSize), page: clamped, totalPages, total, offset };
}

export function getStoredCreds(instanceId: string): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(`q_creds_${instanceId}`) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

export function saveStoredCreds(instanceId: string, creds: Record<string, string>): void {
  localStorage.setItem(`q_creds_${instanceId}`, JSON.stringify(creds));
}

export function hasSavedCreds(instanceId: string, fields: Array<{ key: string; required?: boolean }>): boolean {
  return fields.some((f) => f.required && (getStoredCreds(instanceId)[f.key] ?? "").trim() !== "");
}

export interface QuotaWindow {
  label: string;
  total: number | null;
  used: number | null;
  remaining: number | null;
  percentage: number | null;
  resetAt: string | null;
  unit: string;
}

export interface QuotaResult {
  ok: true;
  updatedAt: string;
  summary?: Array<{ label: string; value: string }>;
  windows: QuotaWindow[];
  details: Array<{ title: string; rows: Array<[string, unknown]> }>;
}

export function cachedResult(instanceId: string): QuotaResult | null {
  try {
    return JSON.parse(localStorage.getItem(RESULT_PREFIX + instanceId) ?? "null") as QuotaResult | null;
  } catch {
    return null;
  }
}

export function storeResult(instanceId: string, result: QuotaResult): void {
  localStorage.setItem(RESULT_PREFIX + instanceId, JSON.stringify(result));
}

// ── 额度燃尽历史（2026-10-09 二期）──
// 查询成功时按 instanceId 追加采样帧 {t, windows:{label: pct}}，封顶 HISTORY_CAP
// 帧（超出丢最旧）。读写全程 try/catch：隐私模式/超额写入只丢帧，不阻塞查询。

export const HISTORY_PREFIX = "q_hist_";
export const HISTORY_CAP = 500;

export interface QuotaHistoryFrame {
  t: number;
  windows: Record<string, number>;
}

export function readFrames(instanceId: string): QuotaHistoryFrame[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_PREFIX + instanceId) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (f): f is QuotaHistoryFrame =>
        !!f && typeof f === "object" && typeof (f as QuotaHistoryFrame).t === "number" &&
        !!(f as QuotaHistoryFrame).windows && typeof (f as QuotaHistoryFrame).windows === "object",
    );
  } catch {
    return [];
  }
}

/** 追加一帧；返回追加后的完整帧序列。无可记窗口（空 windows / pct 全 null）时不动历史。 */
export function appendSample(instanceId: string, result: QuotaResult, nowMs: number = Date.now()): QuotaHistoryFrame[] {
  const windows: Record<string, number> = {};
  for (const w of result.windows ?? []) {
    // 注意 Number(null)===0 会把「无数据」误记成 0%：null/undefined/空串显式跳过
    const raw: unknown = w.percentage;
    if (raw === null || raw === undefined || raw === "") continue;
    const p = Number(raw);
    if (Number.isFinite(p)) windows[w.label] = p;
  }
  const frames = readFrames(instanceId);
  if (!Object.keys(windows).length) return frames;
  frames.push({ t: nowMs, windows });
  while (frames.length > HISTORY_CAP) frames.shift();
  try {
    localStorage.setItem(HISTORY_PREFIX + instanceId, JSON.stringify(frames));
  } catch {
    /* 隐私模式/配额写满：丢帧不阻塞 */
  }
  return frames;
}

export function clearSamples(instanceId: string): void {
  try {
    localStorage.removeItem(HISTORY_PREFIX + instanceId);
  } catch {
    /* 同 appendSample */
  }
}

export interface QuotaSample {
  t: number;
  pct: number;
}

/** 按窗口 label 抽取 {t, pct} 序列（缺 label / 非有限数的帧跳过） */
export function windowSeries(frames: QuotaHistoryFrame[], label: string): QuotaSample[] {
  const out: QuotaSample[] = [];
  for (const f of frames) {
    const p = f.windows?.[label];
    if (typeof p === "number" && Number.isFinite(p)) out.push({ t: f.t, pct: p });
  }
  return out;
}

// ── 耗速预测（2026-10-09 二期）──
// 语义：≥2 帧算 Δpct/Δt；只在「当前窗口期」内投影——pct 骤降视为窗口重置，
// epoch 从最近一次重置起算（旧窗口期的速率不被带入）；对照 resetAt 判断
// 是否在重置前撞 100%。速率 <0 / 无 resetAt / resetAt 已过 / 时钟回拨
// （最新帧在未来）一律不给投影结论（null），绝不误报。

export const MIN_PREDICT_FRAMES = 2;
/** pct 下降超过该百分点视为窗口重置（rounding 噪声不误判重置） */
export const RESET_DROP_EPS = 0.5;

/**
 * resetAt 归一为 epoch ms。适配器口径不一：多数归一成 ISO 串，zhipu 原样
 * 透传 epoch 毫秒数字（Date.parse 对数字返回 NaN——预测会静默失效）；
 * 秒级数字（>0 且 ≤1e12）按 claude 口径 ×1000。无效一律 NaN。
 */
export function resetToMs(resetAt: string | number | null | undefined): number {
  if (resetAt === null || resetAt === undefined) return NaN;
  if (typeof resetAt === "number") {
    if (!Number.isFinite(resetAt) || resetAt <= 0) return NaN;
    return resetAt > 1e12 ? resetAt : resetAt * 1000;
  }
  const s = String(resetAt).trim();
  if (!s) return NaN;
  const ms = Date.parse(s);
  if (Number.isFinite(ms)) return ms;
  const n = Number(s);
  if (Number.isFinite(n) && n > 0) return n > 1e12 ? n : n * 1000;
  return NaN;
}

export interface WindowPrediction {
  label: string;
  /** 参与计算的帧数（epoch 切片后） */
  frames: number;
  /** 百分点/小时；数据不足或时钟异常为 null */
  ratePerHour: number | null;
  /** 按当前速率距撞 100% 的小时数；无速率/不增长为 null */
  etaHours: number | null;
  /** 是否会在重置前耗尽；无法判定为 null */
  exhaustsBeforeReset: boolean | null;
}

/** 取最近一次窗口重置之后的帧（pct 显著下降 = 重置） */
function sliceWindowEpoch(series: QuotaSample[]): QuotaSample[] {
  let start = 0;
  for (let i = 1; i < series.length; i++) {
    if ((series[i] as QuotaSample).pct < (series[i - 1] as QuotaSample).pct - RESET_DROP_EPS) start = i;
  }
  return series.slice(start);
}

export function predictWindow(label: string, series: QuotaSample[], resetAt: string | number | null, nowMs: number): WindowPrediction {
  const epoch = sliceWindowEpoch(series);
  const base: WindowPrediction = { label, frames: epoch.length, ratePerHour: null, etaHours: null, exhaustsBeforeReset: null };
  if (epoch.length < MIN_PREDICT_FRAMES) return base;
  const first = epoch[0] as QuotaSample;
  const last = epoch[epoch.length - 1] as QuotaSample;
  const dtMs = last.t - first.t;
  const dp = last.pct - first.pct;
  // 时钟回拨/同一时刻双帧：时间基准不可信，无速率
  if (!Number.isFinite(dtMs) || dtMs <= 0 || nowMs < last.t) return base;
  const ratePerHour = dp / (dtMs / 3600e3);
  if (last.pct >= 100) return { ...base, ratePerHour, exhaustsBeforeReset: true };
  if (ratePerHour <= 0) return { ...base, ratePerHour, exhaustsBeforeReset: false };
  const etaHours = (100 - last.pct) / ratePerHour;
  const resetMs = resetToMs(resetAt);
  // 无 resetAt = 不知道窗口期还剩多久：只给速率，不给 ETA/投影结论
  if (!Number.isFinite(resetMs)) return { ...base, ratePerHour, etaHours: null };
  const hoursToReset = (resetMs - nowMs) / 3600e3;
  // 重置时刻已过（数据未刷新）：投影无意义
  if (hoursToReset <= 0) return { ...base, ratePerHour, etaHours };
  return { ...base, ratePerHour, etaHours, exhaustsBeforeReset: etaHours <= hoursToReset };
}

// ── 阈值提醒（2026-10-09 二期）──
// 任一窗口 ≥90% 或预测重置前撞线 → 提醒。去重键含 instanceId+窗口+resetAt
// （窗口每轮换 resetAt，换键才能提醒下一期）；已提醒集合落 localStorage。

export const ALERT_THRESHOLD = 90;
/** 告警数据新鲜度上限：缓存超过此时长不再作为告警输入（灰色过期提示代替） */
export const ALERT_MAX_AGE_MS = 24 * 3600e3;
const NOTIFIED_KEY = "q_alert_notified";
const NOTIFIED_CAP = 200;

export interface QuotaAlert {
  /** instanceId::窗口label::resetAt —— 去重键必须含三者 */
  key: string;
  instanceId: string;
  name: string;
  label: string;
  pct: number;
  reason: "threshold" | "burnout";
  message: string;
}

export interface AlertInput {
  instanceId: string;
  name: string;
  windows: QuotaWindow[];
  frames: QuotaHistoryFrame[];
}

export interface AlertInput {
  instanceId: string;
  name: string;
  windows: QuotaWindow[];
  frames: QuotaHistoryFrame[];
  /** 本次缓存数据的查询时间：超过 maxAgeMs 或窗口已重置 → 不再作为告警（防「狼来了」） */
  updatedAt?: string;
}

function alertKey(instanceId: string, label: string, resetAt: string | null): string {
  return `${instanceId}::${label}::${resetAt ?? "na"}`;
}

/** 窗口数据是否已过期：resetAt 已过（数据属上一窗口期）或 updatedAt 超龄 */
export function isWindowStale(
  input: AlertInput,
  w: QuotaWindow,
  nowMs: number,
  maxAgeMs: number = ALERT_MAX_AGE_MS,
): boolean {
  const resetMs = resetToMs(w.resetAt ?? null);
  if (Number.isFinite(resetMs) && resetMs <= nowMs) return true;
  const updatedMs = input.updatedAt ? Date.parse(input.updatedAt) : NaN;
  if (!Number.isFinite(updatedMs)) return true; // 无时间戳=无法证明新鲜，保守判过期
  return nowMs - updatedMs > maxAgeMs;
}

/**
 * 过期缓存清单（灰色中性提示，区别于额度告警）：凭证未存/长期未查询的厂商，
 * 缓存超过 maxAgeMs 或窗口已重置 → 提示「数据为 N 前缓存」，而不是继续挂红告警。
 */
export function collectStaleCaches(
  inputs: AlertInput[],
  nowMs: number,
  maxAgeMs: number = ALERT_MAX_AGE_MS,
): Array<{ instanceId: string; name: string; ageMs: number }> {
  const out: Array<{ instanceId: string; name: string; ageMs: number }> = [];
  for (const v of inputs) {
    const updatedMs = v.updatedAt ? Date.parse(v.updatedAt) : NaN;
    const ageMs = Number.isFinite(updatedMs) ? Math.max(0, nowMs - updatedMs) : Infinity;
    const allStale = (v.windows ?? []).every((w) => isWindowStale(v, w, nowMs, maxAgeMs));
    if ((v.windows ?? []).length > 0 && allStale) {
      out.push({ instanceId: v.instanceId, name: v.name, ageMs });
    }
  }
  return out;
}

export function collectAlerts(
  inputs: AlertInput[],
  nowMs: number,
  maxAgeMs: number = ALERT_MAX_AGE_MS,
): QuotaAlert[] {
  const alerts: QuotaAlert[] = [];
  for (const v of inputs) {
    for (const w of v.windows ?? []) {
      const p = Number(w.percentage);
      if (!Number.isFinite(p)) continue;
      // 时效闸（2026-10-12 补额度二期闭环）：过期窗口不告警，由 collectStaleCaches
      // 出灰色提示——否则 resetAt 已过的旧缓存永远挂红（「狼来了」）。
      if (isWindowStale(v, w, nowMs, maxAgeMs)) continue;
      const burnout =
        predictWindow(w.label, windowSeries(v.frames, w.label), w.resetAt ?? null, nowMs).exhaustsBeforeReset === true;
      if (p < ALERT_THRESHOLD && !burnout) continue;
      const message =
        p >= ALERT_THRESHOLD
          ? burnout
            ? `已用 ${p.toFixed(1)}%，且按当前耗速将在重置前耗尽`
            : `已用 ${p.toFixed(1)}%（≥${ALERT_THRESHOLD}% 预警线）`
          : "按当前耗速，重置前耗尽";
      alerts.push({
        key: alertKey(v.instanceId, w.label, w.resetAt ?? null),
        instanceId: v.instanceId,
        name: v.name,
        label: w.label,
        pct: p,
        reason: p >= ALERT_THRESHOLD ? "threshold" : "burnout",
        message,
      });
    }
  }
  return alerts;
}

export function readNotified(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(NOTIFIED_KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function pendingAlerts(alerts: QuotaAlert[], notified: string[]): QuotaAlert[] {
  const seen = new Set(notified);
  return alerts.filter((a) => !seen.has(a.key));
}

export function markNotified(keys: string[]): void {
  if (!keys.length) return;
  try {
    const merged = [...new Set([...readNotified(), ...keys])];
    while (merged.length > NOTIFIED_CAP) merged.shift();
    localStorage.setItem(NOTIFIED_KEY, JSON.stringify(merged));
  } catch {
    /* 隐私模式：不持久化，仅当次会话内重复提醒 */
  }
}

// ── 服务端快照合并（2026-10-12 补「只写不读」闭环）──
// 查询成功即 POST /api/quota/snapshot（多端同源、只含百分比不含凭证），但总览
// 此前只读本浏览器 localStorage——换浏览器全空。合并策略：同 instanceId 按
// updatedAt 取新；快照来源的厂商无燃尽历史帧（frames 空），告警自然只剩阈值通道。

export interface SnapshotVendor {
  instanceId: string;
  name: string;
  windows: Array<{ label: string; percentage: number | null }>;
}

/**
 * 本地缓存视图 ∪ 服务端快照：同 id 取 updatedAt 较新者；快照来源项标注
 * fromSnapshot（无 resetAt/帧，告警自动退化为阈值通道）。两侧 id 集取并集，
 * 顺序保持 local 原序、快照新增者按快照序追加。
 *
 * hidden：额度页「显示」开关（q_quota_hidden）。快照独有厂商同样受其约束——
 * 2026-10-13 用户报告：隐藏厂商借当日快照推送回流总览+预警（09-19 火山事件的
 * 快照分支重演；本地半边由 readVendorCacheViews 过滤，快照半边此前裸奔）。
 * 快照独有厂商同时套用与本地一致的幽灵过滤（退场内置厂商不得回流，
 * volcano2 前科；custom-* 自定义实例放行）。
 */
export function mergeVendorViews(
  local: VendorCacheView[],
  snapshot: { updatedAt: string; vendors: SnapshotVendor[] },
  hidden: string[] = [],
): VendorCacheView[] {
  const snapById = new Map(snapshot.vendors.map((v) => [v.instanceId, v]));
  const out: VendorCacheView[] = [];
  const seen = new Set<string>();
  const snapWindows = (v: SnapshotVendor) =>
    v.windows.map((w) => ({
      label: w.label, total: null, used: null, remaining: null,
      percentage: w.percentage, resetAt: null, unit: "%",
    }));
  for (const v of local) {
    const snap = snapById.get(v.instanceId);
    if (!snap) {
      out.push(v);
    } else {
      const localMs = v.updatedAt ? Date.parse(v.updatedAt) : NaN;
      const snapMs = Date.parse(snapshot.updatedAt);
      // 服务端快照更新（如另一浏览器查过）→ 用快照窗口，本地帧丢弃（无历史可比）
      if (Number.isFinite(snapMs) && (!Number.isFinite(localMs) || snapMs > localMs)) {
        out.push({ instanceId: v.instanceId, name: v.name, updatedAt: snapshot.updatedAt, windows: snapWindows(snap) });
      } else {
        out.push(v);
      }
    }
    seen.add(v.instanceId);
  }
  // 快照独有（本浏览器从未查过的厂商）：补入，标记快照来源；
  // 套用与 readVendorCacheViews 一致的幽灵过滤 + 额度页隐藏开关
  for (const v of snapshot.vendors) {
    if (seen.has(v.instanceId)) continue;
    const isBuiltin = v.instanceId in VENDOR_CN;
    if (!isBuiltin && !v.instanceId.startsWith("custom-")) continue;
    if (hidden.includes(v.instanceId)) continue;
    out.push({ instanceId: v.instanceId, name: v.name, updatedAt: snapshot.updatedAt, windows: snapWindows(v) });
  }
  return out;
}

// 窗口显示优先级：5h > 周 > 月 > 其他（与各 provider label 约定对齐）
export function windowPriority(label: string): number {
  const s = String(label).toLowerCase();
  if (s.includes("5h") || s.includes("rolling") || s.includes("session")) return 0;
  if (s.includes("week") || s.includes("周")) return 1;
  if (s.includes("month") || s.includes("月")) return 2;
  return 3;
}

export function pctColor(p: number): string {
  return p >= 80 ? "text-alert" : p >= 50 ? "text-warn" : "text-phos";
}

export function barColor(p: number): string {
  return p >= 80 ? "bg-alert" : p >= 50 ? "bg-warn" : "bg-phos";
}

export function truncName(s: string | null | undefined, n: number): string {
  s = String(s ?? "");
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

// 厂商列表排序+隐藏过滤：order 中的按序在前，未入序的按原序追加，hidden 整体剔除
export function applyProviderOrder<T extends { id: string }>(providers: T[], order: string[], hidden: string[]): T[] {
  return [
    ...order.map((id) => providers.find((p) => p.id === id)).filter((p): p is T => !!p),
    ...providers.filter((p) => !order.includes(p.id)),
  ].filter((p) => !hidden.includes(p.id));
}

// ── 厂商缓存卡的共享显示模型 ──
// 内置厂商中文名（与后端 providers 元数据对应）；退场厂商（如 volcano2）的遗留
// 缓存依此视为幽灵过滤掉。
export const VENDOR_CN: Record<string, string> = {
  zhipu: "智谱 / Z.ai",
  opencode: "OpenCode Go",
  bailian: "阿里云百炼 Token Plan",
  volcano: "火山方舟 Coding Plan",
  deepseek: "DeepSeek 官方",
  stepfun: "阶跃星辰 StepFun",
  commandcode: "Command Code",
  // ── 2026-10-07 扩容至 20 家 ──
  openai: "OpenAI 平台",
  claude: "Claude (Anthropic)",
  openrouter: "OpenRouter",
  moonshot: "Kimi 开放平台",
  kimi: "Kimi Code",
  minimax: "MiniMax",
  grok: "xAI (Grok)",
  chutes: "Chutes",
  deepinfra: "DeepInfra",
  poe: "Poe",
  elevenlabs: "ElevenLabs",
  fireworks: "Fireworks AI",
  vercel: "Vercel AI Gateway",
  synthetic: "Synthetic",
  zenmux: "ZenMux",
  longcat: "LongCat",
  qwencloud: "Qwen Token Plan",
};

function readJsonSetting<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}

export interface VendorCacheView {
  instanceId: string;
  /** 显示名：内置=中文名（可被改名覆盖），自定义=实例标签 */
  name: string;
  windows: QuotaWindow[];
  /** 本次缓存数据的查询时间（QuotaResult.updatedAt）；数据龄角标与告警时效闸用 */
  updatedAt?: string;
}

/** 额度页「显示」开关（q_quota_hidden）：总览合并快照时需显式传入。 */
export function readHiddenProviderIds(): string[] {
  return readJsonSetting<string[]>("q_quota_hidden", []);
}

/**
 * 总览「VENDOR QUOTA 缓存卡」的显示模型：读同一份 q_result_* 缓存，套用额度页
 * 的同一套本机设置——隐藏(q_quota_hidden)、改名(q_quota_labels)、自定义实例标签
 * (q_quota_custom)、排序(q_quota_order)。此前总览自建一套读取逻辑，四类设置全部
 * 不同步（2026-09-19 用户报告火山隐藏后总览仍显示，实测连带挖出其余三类）。
 * 未入排序序列的按首窗口百分比降序兜底。
 */
export function readVendorCacheViews(): VendorCacheView[] {
  const labels = readJsonSetting<Record<string, string>>("q_quota_labels", {});
  const customs = readJsonSetting<Record<string, { label?: string }>>("q_quota_custom", {});
  const order = readJsonSetting<string[]>("q_quota_order", []);
  const hidden = readJsonSetting<string[]>("q_quota_hidden", []);
  const views: Array<VendorCacheView & { pct: number }> = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(RESULT_PREFIX)) continue;
    const instanceId = key.slice(RESULT_PREFIX.length);
    const isBuiltin = instanceId in VENDOR_CN;
    const isCustom = instanceId.startsWith("custom-");
    if (!isBuiltin && !isCustom) continue; // 幽灵缓存过滤（退场内置厂商）
    if (hidden.includes(instanceId)) continue; // 与额度页「显示」开关同步
    let r: QuotaResult | null;
    try {
      r = JSON.parse(localStorage.getItem(key) ?? "null") as QuotaResult | null;
    } catch {
      continue; // 损坏缓存跳过
    }
    if (!r?.windows?.length) continue;
    const name = isCustom
      ? customs[instanceId]?.label ?? labels[instanceId] ?? instanceId
      : labels[instanceId] ?? VENDOR_CN[instanceId] ?? instanceId;
    const pct = Number(r.windows[0]?.percentage);
    views.push({ instanceId, name, windows: r.windows, pct: Number.isFinite(pct) ? pct : -1, updatedAt: r.updatedAt });
  }
  const ordered = order
    .map((id) => views.find((v) => v.instanceId === id))
    .filter((v): v is VendorCacheView & { pct: number } => !!v);
  const rest = views.filter((v) => !order.includes(v.instanceId)).sort((a, b) => b.pct - a.pct);
  return [...ordered, ...rest].map(({ instanceId, name, windows, updatedAt }) => ({ instanceId, name, windows, updatedAt }));
}
