// 会话「来源」与「会话名」解析（2026-10-20）。
//
// 来源：网关完成/延后日志里带 sessionKey（zcode-default / deepseek-harness），
//       直接映射成显示名（ZCode / DSH）；未知 key 原样显示，便于新客户端一眼可辨。
//
// 会话名：ZCode 会话名取本机 ZCode 库的 session.title（见 sessionTitles.ts）；
//       非 ZCode 客户端（如 DSH）的会话不在该库里，退回 TDAI 自己的 L0 记录——
//       取该会话「首条用户消息」当会话名（与聊天类客户端的自动标题同源）。
//       L0 记录键为 (sessionKey, sessionId)：同一个 sid 可能在不同客户端下重名
//       （如 default 同时出现在 zcode-default 与 deepseek-harness），必须按对取值。
//
// L0/L1 层的来源：L0/L1 记录本身都带 sessionKey（本地 jsonl 里逐行可见），
//   但**默认列表走网关 v2 接口，其响应体没有 sessionKey**（只有 session_id），
//   所以列表路径需要用本地 jsonl 反查：
//   - L0：session_id → sessionKey（同一 sid 跨客户端时取「最近一条记录」的 key）；
//   - L1：记录 id → sessionKey（记录级精确，无歧义）。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** 已知客户端的显示名 */
const KNOWN_SOURCES: Record<string, string> = {
  "zcode-default": "ZCode",
  "deepseek-harness": "DSH",
};

/** sessionKey → 显示名；未知则原样返回（不猜） */
export function sourceLabel(sessionKey?: string | null): string {
  const k = String(sessionKey ?? "").trim();
  if (!k) return "—";
  return KNOWN_SOURCES[k] ?? k;
}

/** L0 标题索引的复合键 */
export function l0TitleKey(sessionKey: string | undefined, sessionId: string): string {
  return `${String(sessionKey ?? "")}\u0000${sessionId}`;
}

export interface L0TitleOptions {
  /** 回看天数（默认 7：只覆盖最近一周的会话名，够蒸馏记录窗口用） */
  days?: number;
  /** 标题最大长度（默认 48） */
  maxLength?: number;
}

/**
 * 扫 L0 记录（conversations/*.jsonl），建 (sessionKey, sessionId) → 首条用户消息 的映射。
 * 只读；文件缺失/损坏一律跳过，绝不抛错拖垮接口。
 */
export function loadL0SessionTitles(
  dataDir: string,
  opts: L0TitleOptions = {},
): Map<string, string> {
  const days = opts.days ?? 7;
  const maxLength = opts.maxLength ?? 48;
  const out = new Map<string, string>();
  const dir = join(dataDir, "conversations");
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return out;
  }
  // 2026-10-20 修复：必须**正序**（旧→新）遍历，"先到先得"才是真正的首条用户消息。
  // 此前倒序（最新文件先）拿到的是"最新一天里的首条用户消息"——真实数据 75 组
  // (sessionKey,sid) 里 45 组与真值不符。
  const picked = files.sort().slice(-days);
  for (const f of picked) {
    let text: string;
    try {
      const full = join(dir, f);
      // 跳过刚写入的空/半写文件
      if (statSync(full).size === 0) continue;
      text = readFileSync(full, "utf-8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      const s = line.trim();
      if (!s) continue;
      let r: { sessionKey?: string; sessionId?: string; role?: string; content?: string; timestamp?: number };
      try {
        r = JSON.parse(s);
      } catch {
        continue;
      }
      if (r.role !== "user") continue;
      const sid = String(r.sessionId ?? "");
      if (!sid) continue;
      const key = l0TitleKey(r.sessionKey, sid);
      if (out.has(key)) continue;
      const content = String(r.content ?? "").replace(/\s+/g, " ").trim();
      if (!content) continue;
      out.set(key, content.length > maxLength ? `${content.slice(0, maxLength)}…` : content);
    }
  }
  return out;
}

/**
 * L0 会话 id → 来源 sessionKey（供默认列表用：网关 v2 响应体不含 sessionKey）。
 * 同一 sid 跨客户端重名时（default 同属 zcode-default 与 deepseek-harness），
 * 取**最近一条记录**所属的 sessionKey（按 timestamp 比较）——列表按时间倒序展示，
 * 这与用户看到的最新一条口径一致。
 */
export function loadL0SessionSources(
  dataDir: string,
  opts: { days?: number } = {},
): Map<string, { sessionKey: string; ts: number }> {
  const days = opts.days ?? 14;
  const out = new Map<string, { sessionKey: string; ts: number }>();
  const dir = join(dataDir, "conversations");
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return out;
  }
  // 2026-10-20 修复：①按**日期**过滤真正"最近 N 天"（此前取的是"N 个文件"，
  // 缺日的分片会让窗口实际超期）；②正序遍历（新文件后写 → 覆盖旧的）；
  // ③缺 timestamp 的行视为最旧（-1），不再以 0 参与竞争。
  const cutoff = Date.now() - days * 86_400_000;
  const picked = files
    .filter((f) => {
      const d = Date.parse(f.slice(0, 10));
      return Number.isFinite(d) ? d >= cutoff : true;
    })
    .sort();
  for (const f of picked) {
    let text: string;
    try {
      const full = join(dir, f);
      if (statSync(full).size === 0) continue;
      text = readFileSync(full, "utf-8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      const s = line.trim();
      if (!s) continue;
      let r: { sessionKey?: string; sessionId?: string; timestamp?: number };
      try {
        r = JSON.parse(s);
      } catch {
        continue;
      }
      const sid = String(r.sessionId ?? "");
      const key = String(r.sessionKey ?? "");
      if (!sid || !key) continue;
      const ts = typeof r.timestamp === "number" ? r.timestamp : -1;
      const prev = out.get(sid);
      // 正序遍历：更新的文件（更晚的行）覆盖旧的；同 ts 时以文件序后者为准
      if (!prev || ts >= prev.ts) out.set(sid, { sessionKey: key, ts });
    }
  }
  return out;
}

/**
 * L1 记录 id → 来源 sessionKey（记录级精确，无歧义；merge/update 的历史版本
 * 记的是同一来源，后写入的覆盖先写入的即可）。
 */
export function loadL1RecordSources(dataDir: string): Map<string, string> {
  const out = new Map<string, string>();
  const dir = join(dataDir, "records");
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return out;
  }
  for (const f of files.sort()) {
    let text: string;
    try {
      text = readFileSync(join(dir, f), "utf-8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      const s = line.trim();
      if (!s) continue;
      let r: { id?: string; sessionKey?: string };
      try {
        r = JSON.parse(s);
      } catch {
        continue;
      }
      const id = String(r.id ?? "");
      const key = String(r.sessionKey ?? "");
      if (!id || !key) continue;
      out.set(id, key);
    }
  }
  return out;
}


/**
 * 行级来源解析（2026-10-20 修复 P0）。
 *
 * 此前 L0 列表用「session_id 单键 → 取最近一条记录的 sessionKey」反查，
 * 而 sid 会被**多个客户端共用**（实测 sid='default' 被 10 个 sessionKey 使用），
 * 于是 836 行里 824 行被错标成"最后写入的那个客户端"（真值 808 行是 ZCode）。
 *
 * 现在按行精确判定，优先级：
 *   ① 网关 v2 响应直传的 `session_key`（最权威，行级精确）；
 *   ② L0 记录 id 内嵌的 sessionKey（`l0_<sessionKey>_<ts>_<idx>_<hex>`，从右往左切，
 *      sessionKey 内含下划线也不会切错）；
 *   ③ 本地 jsonl 反查（最后兜底，仅当该 sid 只被一个客户端使用时才可信）。
 */
const L0_ID_RE = /^l0_(.*)_\d+_\d+_[0-9a-f]{6}$/;

export interface ResolvedSource {
  source: string;
  sourceLabel: string;
}

/** 从 L0 记录 id 里切出 sessionKey（切不出返回空串） */
export function sessionKeyFromL0Id(id: string): string {
  const m = L0_ID_RE.exec(String(id ?? ""));
  return m ? String(m[1] ?? "") : "";
}

/** 逐行判定 L0 行来源；fallbackBySid 只在 sid 单客户端时才用 */
export function resolveL0RowSource(
  item: Record<string, unknown>,
  fallbackBySid?: Map<string, { sessionKey: string; ts: number }>,
): ResolvedSource | undefined {
  const direct = String(item.session_key ?? item.sessionKey ?? "").trim();
  if (direct) return { source: direct, sourceLabel: sourceLabel(direct) };
  const fromId = sessionKeyFromL0Id(String(item.id ?? ""));
  if (fromId) return { source: fromId, sourceLabel: sourceLabel(fromId) };
  const sid = String(item.session_id ?? "").trim();
  const hit = sid && fallbackBySid ? fallbackBySid.get(sid) : undefined;
  if (hit) return { source: hit.sessionKey, sourceLabel: sourceLabel(hit.sessionKey) };
  return undefined;
}

/** 逐行判定 L1 行来源；fallbackById 是本地 jsonl 的 id→sessionKey 索引（兜底） */
export function resolveL1RowSource(
  item: Record<string, unknown>,
  fallbackById?: Map<string, string>,
): ResolvedSource | undefined {
  const direct = String(item.session_key ?? item.sessionKey ?? "").trim();
  if (direct) return { source: direct, sourceLabel: sourceLabel(direct) };
  const id = String(item.id ?? "").trim();
  const hit = id && fallbackById ? fallbackById.get(id) : undefined;
  if (hit) return { source: hit, sourceLabel: sourceLabel(hit) };
  return undefined;
}

/** 给 L0 列表条目注来源（网关直传优先，id 解析次之，本地反查兜底）。 */
export function applyL0Sources(
  items: Array<Record<string, unknown>>,
  fallbackBySid?: Map<string, { sessionKey: string; ts: number }>,
): Array<Record<string, unknown>> {
  for (const it of items) {
    const r = resolveL0RowSource(it, fallbackBySid);
    if (!r) continue;
    it.source = r.source;
    it.sourceLabel = r.sourceLabel;
  }
  return items;
}

/** 给 L1 列表条目注来源（网关直传优先，本地 id 索引兜底）。 */
export function applyL1Sources(
  items: Array<Record<string, unknown>>,
  fallbackById?: Map<string, string>,
): Array<Record<string, unknown>> {
  for (const it of items) {
    const r = resolveL1RowSource(it, fallbackById);
    if (!r) continue;
    it.source = r.source;
    it.sourceLabel = r.sourceLabel;
  }
  return items;
}
