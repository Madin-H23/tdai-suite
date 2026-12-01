// L2 场景块文件解析（排版优化，2026-10-10）：
// 文件 = META 头（-----META-START----- … -----META-END-----，key: value 行，
// 键可重复）+ markdown 正文。解析出结构化 meta 供面板做头部卡，正文交给
// MarkdownLite。无标记/标记未闭合 → 整体按正文处理（存量兼容，绝不丢内容）。

export interface SceneMetaEntry {
  key: string;
  value: string;
}

export interface ParsedScene {
  meta: SceneMetaEntry[];
  body: string;
}

const START = "-----META-START-----";
const END = "-----META-END-----";

export function parseSceneContent(text: string): ParsedScene {
  const raw = String(text ?? "");
  const startIdx = raw.indexOf(START);
  if (startIdx === -1) return { meta: [], body: raw };
  const endIdx = raw.indexOf(END, startIdx + START.length);
  if (endIdx === -1) return { meta: [], body: raw }; // 未闭合：整体按正文，宁全勿缺
  const metaBlock = raw.slice(startIdx + START.length, endIdx);
  const body = raw.slice(endIdx + END.length).replace(/^\s*\n/, "");
  const meta: SceneMetaEntry[] = [];
  for (const line of metaBlock.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    const sep = t.indexOf(": "); // 值里含冒号（ISO 时间戳）：只按第一个 ": " 切
    if (sep <= 0) continue;
    meta.push({ key: t.slice(0, sep).trim(), value: t.slice(sep + 2).trim() });
  }
  return { meta, body };
}

/**
 * 变更摘要拆条：summary/summary-note 的值以 「｜」 连接多个【批次】条目。
 * 拆出的条目去首尾空白、丢空段；无分隔符时整值单条（兼容单批次场景）。
 */
export function splitSummaryEntries(value: string): string[] {
  return String(value ?? "")
    .split("｜")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * UTC 时间标记转北京时间（2026-10-23 方案 A，用户拍板「只改显示层」；
 * 同日扩展为「全局统一」：L2 场景块 + L3 画像 + L1 记录共用本函数）。
 *
 * 涉及的三种形态（都带 Z＝显式 UTC）：
 *   ① 带年月日：`2026-09-20 06:19Z` / `2026-10-23T06:21:44.029Z`（ISO 或空格分隔）
 *   ② 不带年的批次标记：`10-23 06:21Z`（L2 批次 summary/正文最常见）
 *   ③ 独立时分：`01:51Z 批在案` / `04:46:13Z`（只有时刻，没有日期）
 * ①②转换成北京时间并保留原有粒度（`2026-09-20 14:19`、`2026-10-23 14:21:44`）；
 * ③只转时刻（无日期可依附，跨日不影响显示）。
 *
 * 不动的东西：不带 Z 的裸时间（无法判定 UTC）、时区偏移写法（`+08:00`）、
 * markdown 围栏代码块与行内代码段（可能是示例/配置）、非法值（13 月/45 日/
 * 02-29 平年/25 点，保原文不猜）。存储保持 UTC 不动，本函数只用于渲染。
 * ②的年份取 yearHint（通常是该文件/记录的 updated 年份；输出不含年份，
 * 仅跨年时月日归属受影响）。幂等：转换结果不再带 Z，重复调用无变化。
 */
export function utcMarkersToBj(text: string, yearHint?: number): string {
  const raw = String(text ?? "");
  if (!raw) return raw;
  const year = yearHint ?? new Date().getFullYear();
  const p = (n: number) => String(n).padStart(2, "0");
  const valid = (y: number, mo: number, d: number, h: number, mi: number, s?: number): boolean => {
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || (s !== undefined && s > 59)) {
      return false;
    }
    // Date 会把非法值静默进位（13 月→次年 1 月、平年 2-29→3-1），回读校验挡掉
    const t = new Date(Date.UTC(y, mo - 1, d, h, mi, s ?? 0));
    return !isNaN(t.getTime()) && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
  };
  // 三种形态合在一个正则里：命中即消费，非法值保原文后不会被更低优先级形态再切一次
  const MARKER_RE =
    /(?:(?<![\d-])(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?|(?<![\d-])(\d{2})-(\d{2}) (\d{2}):(\d{2})|(?<![\d:.-])(\d{2}):(\d{2})(?::(\d{2}))?)Z/g;
  const convert = (seg: string): string =>
    seg.replace(
      MARKER_RE,
      (
        m: string,
        y: string | undefined,
        mo: string | undefined,
        d: string | undefined,
        h: string | undefined,
        mi: string | undefined,
        s: string | undefined,
        bmo: string | undefined,
        bd: string | undefined,
        bh: string | undefined,
        bmi: string | undefined,
        ch: string | undefined,
        cmi: string | undefined,
        cs: string | undefined,
      ) => {
        if (y !== undefined) {
          const yy = Number(y);
          const M = Number(mo);
          const D = Number(d);
          const H = Number(h);
          const MI = Number(mi);
          const S = s === undefined ? undefined : Number(s);
          if (!valid(yy, M, D, H, MI, S)) return m;
          const t = new Date(Date.UTC(yy, M - 1, D, H, MI, S ?? 0));
          const out = `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
          return S === undefined ? out : `${out}:${p(t.getSeconds())}`;
        }
        if (bmo !== undefined) {
          const M = Number(bmo);
          const D = Number(bd);
          const H = Number(bh);
          const MI = Number(bmi);
          if (!valid(year, M, D, H, MI)) return m;
          const t = new Date(Date.UTC(year, M - 1, D, H, MI));
          return `${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
        }
        const H = Number(ch);
        const MI = Number(cmi);
        const S = cs === undefined ? undefined : Number(cs);
        if (H > 23 || MI > 59 || (S !== undefined && S > 59)) return m;
        const t = new Date(Date.UTC(2000, 0, 1, H, MI, S ?? 0));
        const out = `${p(t.getHours())}:${p(t.getMinutes())}`;
        return S === undefined ? out : `${out}:${p(t.getSeconds())}`;
      },
    );
  const lines = raw.split("\n");
  let inFence = false;
  return lines
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return line
        .split(/(`[^`]*`)/)
        .map((part) =>
          part.length > 1 && part.startsWith("`") && part.endsWith("`") ? part : convert(part),
        )
        .join("");
    })
    .join("\n");
}

/**
 * 场景卡片「只读归档 vs 活动可读写」视觉对比（2026-11-19 用户要求）。
 * 归档从「灰底灰字小徽标」升为琥珀整卡 + 锁定图标，活动场景配磷绿正向徽标，
 * 两者一眼可分——避免归档被误当成第 N+1 个活动场景。
 * 颜色全部复用 index.css 已有 token（warn=amber / phos）：归档暖色、活动冷绿色，
 * 不与错误态 alert(rose) 撞色；类名钩子供 scene-meta.test.ts 精确断言。
 */
export type SceneCardKind = "archive" | "active";

export interface SceneCardTone {
  /** 整卡容器：归档琥珀描边+底，活动保持中性 */
  card: string;
  /** 文件名文字：归档琥珀色 */
  filename: string;
  /** 徽标类名：归档实心琥珀 / 活动磷绿 */
  badge: string;
  /** 徽标文案 */
  label: string;
  /** 徽标 hover 说明 */
  title: string;
}

export function sceneCardTone(kind: SceneCardKind): SceneCardTone {
  if (kind === "archive") {
    return {
      card: "rounded-lg bg-warn-soft/40 ring-1 ring-warn/50",
      filename: "text-warn",
      badge: "rounded-full bg-warn-soft px-1.5 py-px text-warn ring-1 ring-warn/40 font-medium",
      label: "🔒 归档 · 只读",
      title: "只读归档：旧批次段已归档（锚点守恒），不参与 maxScenes 计量，LLM 不应写入",
    };
  }
  return {
    card: "rounded-lg bg-panel ring-1 ring-line",
    filename: "",
    badge: "rounded-full bg-phos-soft px-1.5 py-px text-phos",
    label: "🔓 活动 · 可读写",
    title: "活动场景：LLM 可读写，计入 maxScenes 计量",
  };
}
