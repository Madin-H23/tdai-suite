// 未蒸馏积压计算 + 最近蒸馏结果提取。
// 口径（handoff §2，均经实测验证）：
//  - 未蒸馏 = conversations/*.jsonl 中 timestamp > 该 sessionKey 的 last_l1_cursor 的行数
//  - 距下轮 = everyN - pending（pending < everyN 时）；pending >= everyN 视为 0（等待/正在蒸馏）
//  - 最近蒸馏 = gateway.out 尾部最近一条 "Extraction complete: extracted=N, stored=M"
import { readdirSync, readFileSync, openSync, readSync, closeSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { readJsonlLines } from "./dataView.js";

export interface CheckpointFile {
  runner_states?: Record<string, { last_l1_cursor?: number }>;
  pipeline_states?: Record<string, unknown>;
  total_memories_extracted?: number;
  l0_conversations_count?: number;
}

export function readCheckpoint(dataDir: string): CheckpointFile {
  try {
    return JSON.parse(readFileSync(join(dataDir, ".metadata", "checkpoint.json"), "utf-8"));
  } catch {
    return {};
  }
}

// 逐行扫按日 jsonl（单文件 ≤1 天的量），行内 timestamp 与游标比较。
// 读文件走 readJsonlLines（mtime 缓存 + 单文件失败跳过）：网关并发追加写时
// Windows 文件锁可能瞬时不可读，此处绝不抛错拖垮 /api/overview。
function scanL0Rows(conversationsDir: string): Array<{ sessionKey: string; sessionId?: string; role: string; content: string; timestamp: number }> {
  let files: string[];
  try {
    files = readdirSync(conversationsDir).filter((f) => f.endsWith(".jsonl")).sort();
  } catch {
    return [];
  }
  const rows: Array<{ sessionKey: string; sessionId?: string; role: string; content: string; timestamp: number }> = [];
  for (const f of files) {
    const lines = readJsonlLines(join(conversationsDir, f));
    if (!lines) continue;
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line) as { sessionKey?: string; sessionId?: string; role?: string; content?: string; timestamp?: number };
        if (o.sessionKey && typeof o.timestamp === "number") {
          rows.push({
            sessionKey: o.sessionKey,
            // 多线程治理（2026-10-09）：行级真实会话 id，未蒸馏明细据此展示分线
            sessionId: typeof o.sessionId === "string" && o.sessionId ? o.sessionId : undefined,
            role: String(o.role ?? "unknown"),
            content: String(o.content ?? ""),
            timestamp: o.timestamp,
          });
        }
      } catch {
        // 单行损坏跳过，不影响整体
      }
    }
  }
  return rows;
}

export interface SessionPending {
  key: string;
  pending: number;
  roundsToNext: number;
}

export interface PendingSummary {
  total: number;
  everyN: number;
  sessions: SessionPending[];
  /** 未蒸馏行内 distinct 真实会话 id 数（多线程口径；1 流可并发多会话） */
  activeSessions: number;
  /** 按会话线的积压分布（仅非空 sid，按积压降序） */
  bySid: Array<{ sid: string; pending: number }>;
}

export function computePending(
  dataDir: string,
  everyN: number,
  checkpoint: CheckpointFile = readCheckpoint(dataDir),
): PendingSummary {
  const { sessions, total, activeSessions, bySid } = computePendingRows(dataDir, everyN, checkpoint, false);
  return {
    total,
    everyN,
    sessions: sessions.map((s) => ({ key: s.key, pending: s.pending, roundsToNext: s.roundsToNext })),
    activeSessions,
    bySid,
  };
}

export interface PendingRow {
  role: string;
  content: string; // 超 400 字符截断（详情视图预览用）
  timestamp: number;
  /** 行级真实 ZCode 会话 id（多线程治理可见性）；存量旧行无此字段 */
  sessionId?: string;
  /** 会话名（id→title 读本机库 session 表注名）；库里无此 id 时不注 */
  sessionTitle?: string;
}

export interface SessionPendingRows extends SessionPending {
  rows: PendingRow[]; // 时间倒序（最新在前）
  /** 该会话的 L1 游标（epoch ms）＝已蒸馏到的位置；缺省=尚未进蒸馏体系 */
  cursor?: number;
}

export function computePendingRows(
  dataDir: string,
  everyN: number,
  checkpoint: CheckpointFile = readCheckpoint(dataDir),
  withRows: boolean,
): { sessions: SessionPendingRows[]; total: number; activeSessions: number; bySid: Array<{ sid: string; pending: number }> } {
  const cursors = checkpoint.runner_states ?? {};
  const bySession = new Map<string, PendingRow[]>();
  const bySid = new Map<string, number>();
  for (const row of scanL0Rows(join(dataDir, "conversations"))) {
    const cursor = cursors[row.sessionKey]?.last_l1_cursor;
    // 没有游标的 session 尚未进蒸馏体系（如新注册的 runner），不计积压
    if (typeof cursor !== "number") continue;
    if (row.timestamp > cursor) {
      const list = bySession.get(row.sessionKey) ?? [];
      list.push({ role: row.role, content: row.content, timestamp: row.timestamp, sessionId: row.sessionId });
      bySession.set(row.sessionKey, list);
      if (row.sessionId) bySid.set(row.sessionId, (bySid.get(row.sessionId) ?? 0) + 1);
    }
  }
  const sessions: SessionPendingRows[] = [...bySession.entries()]
    .map(([key, rows]) => {
      rows.sort((a, b) => b.timestamp - a.timestamp);
      if (withRows) {
        rows = rows.slice(0, 50).map((r) => ({ ...r, content: r.content.slice(0, 400) }));
      } else {
        rows = [];
      }
      const pending = bySession.get(key)?.length ?? 0;
      const cursor = (checkpoint.runner_states ?? {})[key]?.last_l1_cursor;
      return {
        key,
        pending,
        roundsToNext: pending >= everyN ? 0 : everyN - pending,
        rows,
        cursor: typeof cursor === "number" ? cursor : undefined,
      };
    })
    .sort((a, b) => a.key.localeCompare(b.key));
  return {
    sessions,
    total: sessions.reduce((n, s) => n + s.pending, 0),
    activeSessions: bySid.size,
    bySid: [...bySid.entries()]
      .map(([sid, pending]) => ({ sid, pending }))
      .sort((a, b) => b.pending - a.pending),
  };
}

export interface LastDistill {
  extracted: number;
  stored: number;
  at: string; // 日志时间戳原文
  /** 空产出原因标签（上游 v2.0.2+ 的 l1-empty 契约携带；本机旧格式行无此字段） */
  reason?: string;
}

const EXTRACT_RE =
  /(\d{4}-\d{2}-\d{2}T[^\s]+)\s+\S*\s*\[tdai-gateway\].*Extraction complete: extracted=(\d+), stored=(\d+)/;

// 双格式兼容（2026-09-20）：本机在役网关打 `Extraction complete: extracted=0,…`，
// 上游 v2.0.2+ 改打 `l1-empty reason=<闭集标签> …`。两种行都必须被认作"最近一轮"，
// 否则本地面板在网关同步上游后会把 0 产出轮重新变成隐形状态。
const L1_EMPTY_RE =
  /(\d{4}-\d{2}-\d{2}T[^\s]+)\s+\S*\s*\[tdai-gateway\].*\bl1-empty\s+reason=([A-Za-z0-9_]+)/;

export function readLastDistill(logOutPath: string, tailBytes = 512 * 1024): LastDistill | null {
  const text = readLogTail(logOutPath, tailBytes);
  const lines = text.split("\n");
  // 从尾部倒扫：命中的第一行（= 最近一轮）即返回；同一行不可能同时匹配两种格式
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? "";
    const m = line.match(EXTRACT_RE);
    if (m) {
      return { at: m[1] ?? "", extracted: Number(m[2]), stored: Number(m[3]) };
    }
    const e = line.match(L1_EMPTY_RE);
    if (e) {
      return { at: e[1] ?? "", extracted: 0, stored: 0, reason: e[2] ?? "" };
    }
  }
  return null;
}

export function readLogTail(logPath: string, tailBytes = 16 * 1024): string {
  try {
    const fd = openSync(logPath, "r");
    try {
      const size = statSync(logPath).size;
      const start = Math.max(0, size - tailBytes);
      const buf = Buffer.alloc(size - start);
      readSync(fd, buf, 0, buf.length, start);
      return buf.toString("utf-8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

// ── 蒸馏轮次历史 + 死信队列（2026-10-09 事故驱动：失败/停摆此前在面板完全不可见）──

export interface DistillRound {
  at: string; // 日志时间戳原文
  session: string;
  status: "ok" | "empty" | "deferred";
  extracted?: number;
  stored?: number;
  /** 空产出/延后的原因原文（括号内说明或 l1-deferred reason 标签） */
  reason?: string;
  /** 厂商:模型归属（2026-10-13 网关完成/延后日志带 model=/provider=） */
  model?: string;
  provider?: string;
  /** 会话名（session 为 sid 时由 app.ts 注显；sessionKey/未命中时不注） */
  sessionTitle?: string;
  /** 来源客户端的 sessionKey 原文（2026-10-20：zcode-default / deepseek-harness…） */
  source?: string;
  /** 来源显示名（app.ts 注：ZCode / DSH / 未知 key 原样） */
  sourceLabel?: string;
}

export interface DeadLetterEntry {
  at: string; // 近似时间（err 中最近的时间戳行；死信转储自身不带时间）
  session: string;
  /** 出错的那条会话 id（失败消息后缀里的 session=） */
  sid?: string;
  taskId: string;
  error: string;
  retryCount: number;
  /** true=网关本次启动之前的 err 残留（上一进程写入），仅供参考；false=本次启动以来 */
  residue: boolean;
  /** 厂商:模型归属：从失败消息后缀 "(model=…, provider=…)" 提取（提取后从 error 剥离） */
  model?: string;
  provider?: string;
  /** 会话名（session 为 sid 时由 app.ts 注显；sessionKey/未命中时不注） */
  sessionTitle?: string;
  /** 来源客户端 sessionKey（2026-10-20：死信转储的 session_id 即 sessionKey） */
  source?: string;
  /** 来源显示名（app.ts 注） */
  sourceLabel?: string;
}

// ── 分层错误报告（2026-10-21 用户需求：L2/L3 的错误也要显示，参考「蒸馏记录」形式）──
// 此前死信只解析 task_type==='L1'，L2/L3 的失败与死信在面板完全不可见；
// 而 /health 的 worker 计数是**跨层全局数**，无法定位到层。layerErrors 按层归集：
//   failed       = 日志尾窗口内该层的失败尝试数（worker 的 "Task failed (retry N/M)" 行）
//   deadLettered = 该层死信条数（转储块 + "Dead letter: <层>" 行）
//   entries      = 最近失败条目（最新在前），含重试序号与死信标记
export type LayerKey = "L1" | "L2" | "L3";

export interface LayerFailureEntry {
  at: string; // 日志时间戳原文
  layer: LayerKey;
  /** 出错的那条会话 id（网关 2026-10-21 起在失败消息后缀里带 session=） */
  sid?: string;
  /** 失败消息（截断 160 字符，与死信列表同口径） */
  message: string;
  /** 该次失败的重试序号（worker 行带 retry N/M；死信条目为最终重试数） */
  retryCount?: number;
  /** true=已耗尽重试进入死信 */
  deadLettered?: boolean;
  /** true=网关本次启动之前的残留（上一进程写入），仅供参考 */
  residue?: boolean;
  session?: string;
  source?: string;
  sourceLabel?: string;
  model?: string;
  provider?: string;
  taskId?: string;
  sessionTitle?: string;
}

export interface LayerErrorStats {
  layer: LayerKey;
  /** 失败尝试数（不含死信行本身） */
  failed: number;
  /** 死信条数 */
  deadLettered: number;
  /** 最近失败条目（最新在前） */
  entries: LayerFailureEntry[];
}

export const LAYER_KEYS: LayerKey[] = ["L1", "L2", "L3"];

/** 从失败消息里取层标记：L1 走 "L1 dedup failed"，L2/L3 走 "[L2] …" / "[L3] …" */
export function layerOfMessage(msg: string): LayerKey | undefined {
  const m = /\bL([123])\b/.exec(String(msg ?? ""));
  if (!m) return undefined;
  return `L${m[1]}` as LayerKey;
}

const TS_PREFIX_RE = /^(\d{4}-\d{2}-\d{2}T[^\s]+)/;
const PROCESSING_RE =
  /(\d{4}-\d{2}-\d{2}T[^\s]+)\s+\S+\s+\[tdai-gateway\].*Processing \d+ L0 messages.*for session (\S+)/;
// 2026-10-12：组间并行后逐组完成行不再跟随唯一的 Processing 行——网关完成日志
// 直接带 session/sid（MemoryCore adf734a 之后的三种完成行都有），无则回退归属行
// （旧日志：仅每组第一行能归到 sessionKey，其余「?」）。
// 2026-10-13：完成行尾部带 model=/provider=（厂商/模型归属，l1-extractor
// pmTag），捕获为可选组——旧日志无这两组照常解析。
const COMPLETE_RE =
  /(\d{4}-\d{2}-\d{2}T[^\s]+)\s+\S+\s+\[tdai-gateway\].*Extraction complete: extracted=(\d+), stored=(\d+)(?:, session=([^,\s]+), sid=([^,\s]+))?(?:, model=([^,\s]+))?(?:, provider=([^,\s]+))?(?: \(([^)]*)\))?/;
const L1_EMPTY_TAG_RE =
  /(\d{4}-\d{2}-\d{2}T[^\s]+)\s+\S+\s+\[tdai-gateway\].*\bl1-empty\s+reason=([A-Za-z0-9_]+)/;
const DEFERRED_RE =
  /(\d{4}-\d{2}-\d{2}T[^\s]+)\s+\S+\s+\[tdai-gateway\].*\bl1-deferred reason=(\S+) sessionKey=([^,\s]+)(?:, model=([^,\s]+))?(?:, provider=([^,\s]+))?/;
// 失败消息归属后缀 "(model=…, provider=…)"（l1-extractor 抛出的 L1ExtractionFailure）
// 失败消息归属后缀（面板契约，与网关 l1-extractor 的 pmSuffix / L2 抛出消息同款）：
//   (model=…, provider=…)            旧两段式
//   (model=…, provider=…, session=…) 新三段式（2026-10-21 补会话 ⇒ 面板能答"哪个会话出错"）
// provider 段排除逗号，才能在两段式与三段式间无歧义地切分。
const PM_SUFFIX_RE = /\s*\(model=([^,)\s]+), provider=([^,)\s]+)(?:, session=([^,)\s]+))?\)\s*$/;

/**
 * 从 out/err 日志尾部解析蒸馏轮次历史与 L1 死信。
 * 轮次：`Processing … for session X`（归属会话）+ `Extraction complete: …(原因)`
 * （完成）+ `l1-deferred reason=R sessionKey=K`（延后）。死信：err 尾部的任务
 * 转储块（session_id/task_type/task_id/error/retry_count），只取 L1。
 */
export function parseRecentRounds(
  outLines: string[],
  errLines: string[],
  maxRounds = 50,
  /** 网关本次启动时间（/health uptime 反推）：死信按它分「本次启动 / 历史残留」两节 */
  gatewayStartedAtIso?: string,
): { rounds: DistillRound[]; deadLetters: DeadLetterEntry[]; layerErrors: LayerErrorStats[] } {
  const rounds: DistillRound[] = [];
  let pendingSession: string | undefined;

  for (const line of outLines) {
    const p = PROCESSING_RE.exec(line);
    if (p) {
      pendingSession = p[2] ?? undefined;
      continue;
    }
    const d = COMPLETE_RE.exec(line);
    if (d) {
      const extracted = Number(d[2]);
      rounds.push({
        at: d[1] ?? "",
        // 归属优先级：完成行内 sid（并行后逐组自带）> 行内 sessionKey > Processing 行 > ?
        session: d[5] ?? d[4] ?? pendingSession ?? "?",
        status: extracted > 0 ? "ok" : "empty",
        extracted,
        stored: Number(d[3]),
        reason: d[8] ? String(d[8]).slice(0, 90) : undefined,
        model: d[6],
        provider: d[7],
        // 来源客户端（2026-10-20）：完成行内 session= 即 sessionKey（zcode-default / deepseek-harness）
        source: d[4],
      });
      if (!d[5] && !d[4]) pendingSession = undefined;
      continue;
    }
    const e = L1_EMPTY_TAG_RE.exec(line);
    if (e) {
      rounds.push({ at: e[1] ?? "", session: pendingSession ?? "?", status: "empty", extracted: 0, stored: 0, reason: e[2], source: pendingSession });
      pendingSession = undefined;
      continue;
    }
    const f = DEFERRED_RE.exec(line);
    if (f) {
      rounds.push({
        at: f[1] ?? "",
        session: f[3] ?? "?",
        status: "deferred",
        reason: f[2],
        model: f[4],
        provider: f[5],
        // 延后行的 sessionKey 就是来源（无 sid 归属）
        source: f[3],
      });
      pendingSession = undefined;
    }
  }

  // err 侧：l1-deferred 是 WARN→stderr（gateway.err），out 里没有——此前解析只扫
  // out，92 条延后轮在面板「最近蒸馏」完全不可见（S1 二审修正 3）。err 循环只跑
  // DEFERRED_RE（Processing 归属行只在 out，err 侧不做归属回填）；与 out 轮次按
  // at 归并排序后再截窗——否则存量 deferred 行会淹没/错乱轮次窗口。
  for (const line of errLines) {
    const f = DEFERRED_RE.exec(line);
    if (f) {
      rounds.push({
        at: f[1] ?? "",
        session: f[3] ?? "?",
        status: "deferred",
        reason: f[2],
        model: f[4],
        provider: f[5],
        source: f[3],
      });
    }
  }
  rounds.sort((a, b) => a.at.localeCompare(b.at)); // 同一 logger 格式，字典序=时间序

  const startedMs = gatewayStartedAtIso ? Date.parse(gatewayStartedAtIso) : NaN;
  const deadLetters: DeadLetterEntry[] = [];
  /** 分层失败条目（2026-10-21）：死信转储块 + worker 失败行，按层归集 */
  const layerEntries: LayerFailureEntry[] = [];
  let cur: Partial<DeadLetterEntry> & { taskType?: string } | null = null;
  /**
   * 观测事件名（2026-10-21 修口径）：**必须锚定事件名**才把块当死信。
   * 此前只要块里有 session_id/task_type/error/retry_count 就当死信 ⇒ 把
   * `core.l1.failed`（每次任务失败都打的观测事件）误当成死信 ⇒ 面板「死信 N 条」
   * 与 worker 的 tasksDeadLettered 打架（10-12 那次「卡 0 vs 列表」的真凶）。
   * 真死信事件 = `core.task.dead_letter`（worker.moveToDeadLetter 里发出）。
   */
  let obsEvent: string | undefined;
  /** 最近一条「Dead letter: <层>」行派生的条目：随后的同事件转储块会替换它（去重） */
  let pendingDeadLetterEntry: LayerFailureEntry | null = null;
  let lastTs = "";
  // worker 失败行（2026-10-21）："Task failed (retry N/M, delay=Xms): <消息>" —— 消息
  // 头部带层标记（L1 dedup failed / [L2] … / [L3] …），据此归层。这是「重试中」的
  // 失败（尚未耗尽重试），此前面板完全看不到，只剩全局 worker 计数。
  const TASK_FAILED_RE = /Task failed \(retry (\d+)\/(\d+), delay=\d+ms\): (.*)$/;
  const DEAD_LETTER_MSG_RE = /Dead letter: (L[123]) \[[^\]]*\] after (\d+) retries: (.*)$/;
  for (const line of errLines) {
    const ts = TS_PREFIX_RE.exec(line);
    if (ts) lastTs = ts[1] ?? lastTs;

    // ① worker 失败行（重试中的失败）
    const tf = TASK_FAILED_RE.exec(line);
    if (tf) {
      const layer = layerOfMessage(tf[3] ?? "");
      if (layer) {
        const atMs = Date.parse(lastTs);
        // 归属后缀 "(model=…, provider=…)"（L1 的既有契约，PM_SUFFIX_RE）：
        // **必须在截断前提取**——长消息（如 Connect Timeout 带地址列表）会把尾部后缀
        // 截掉，导致厂商:模型归属丢失（2026-10-21 用户报「显示厂商和模型的功能没了」）。
        const rawMsg = tf[3] ?? "";
        const pm = PM_SUFFIX_RE.exec(rawMsg);
        const body = pm ? rawMsg.replace(PM_SUFFIX_RE, "") : rawMsg;
        layerEntries.push({
          at: lastTs,
          layer,
          message: body.slice(0, 160),
          retryCount: Number(tf[1]),
          deadLettered: false,
          residue: Number.isFinite(startedMs) && Number.isFinite(atMs) ? atMs < startedMs : false,
          model: pm?.[1],
          provider: pm?.[2],
          // 会话（网关 2026-10-21 起在失败消息后缀里带 session=）
          sid: pm?.[3],
        });
      }
      continue;
    }

    // ② 「Dead letter: <层> … after N retries: <err>」——真死信事件的第一处痕迹
    //   （worker.moveToDeadLetter：先打这行，随后打 core.task.dead_letter 转储块 ⇒
    //     同一事件两处痕迹，去重见下方块闭合处）
    const dl = DEAD_LETTER_MSG_RE.exec(line);
    if (dl) {
      const layer = dl[1] as LayerKey;
      const atMs = Date.parse(lastTs);
      const rawMsg = dl[3] ?? "";
      const pm = PM_SUFFIX_RE.exec(rawMsg);
      const body = pm ? rawMsg.replace(PM_SUFFIX_RE, "") : rawMsg;
      pendingDeadLetterEntry = {
        at: lastTs,
        layer,
        message: body.slice(0, 160),
        retryCount: Number(dl[2]),
        deadLettered: true,
        residue: Number.isFinite(startedMs) && Number.isFinite(atMs) ? atMs < startedMs : false,
        session: "zcode-default",
        model: pm?.[1],
        provider: pm?.[2],
        sid: pm?.[3],
      };
      layerEntries.push(pendingDeadLetterEntry);
      // 紧随其后的转储块属于同一事件
      obsEvent = "core.task.dead_letter";
      continue;
    }

    // ②b 旧格式死信头（"ERROR [tdai-gateway] dead letter:" 后面跟字段块）——
    //     与新格式（observability 的 core.task.dead_letter）等价，都要认。
    if (/\bdead letter\b/i.test(line) && /ERROR/.test(line)) {
      obsEvent = "core.task.dead_letter";
      cur = null;
      continue;
    }

    // ③ 观测事件头：[observability][console][log][ERROR] core.xxx {
    const ev = /\[observability\]\[console\]\[log\]\[ERROR\]\s+(core\.[A-Za-z0-9_.]+)/.exec(line);
    if (ev) {
      obsEvent = ev[1];
      cur = null;
      continue;
    }
    const sid = /session_id: '([^']+)'/.exec(line);
    if (sid && obsEvent === "core.task.dead_letter") {
      // 死信转储里 session_id 即 sessionKey（zcode-default / deepseek-harness）
      cur = { at: lastTs, session: sid[1] ?? "", source: sid[1] ?? "" };
      continue;
    }
    if (!cur) continue;
    const tt = /task_type: '([^']+)'/.exec(line);
    if (tt) { cur.taskType = tt[1]; continue; }
    const tid = /task_id: '([^']+)'/.exec(line);
    if (tid) { cur.taskId = tid[1] ?? ""; continue; }
    const err2 = /error: '([^']*)'/.exec(line);
    if (err2) { cur.error = err2[1] ?? ""; continue; }
    const rc = /retry_count: (\d+)/.exec(line);
    if (rc) { cur.retryCount = Number(rc[1]); continue; }
    if (/^\s*\}\s*$/.test(line)) {
      // 归属后缀 "(model=…, provider=…)" 必须在截断前提取（后缀在消息尾部，
      // 160 字符截断会把它切掉）；提取后从 error 剥离，避免污染下方中文翻译匹配
      let errText = cur.error ?? "";
      let dlModel: string | undefined;
      let dlProvider: string | undefined;
      const pm = PM_SUFFIX_RE.exec(errText);
      const dlSession = pm?.[3];
      if (pm) {
        dlModel = pm[1];
        dlProvider = pm[2];
        errText = errText.replace(PM_SUFFIX_RE, "");
      }
      const atMs = Date.parse(cur.at ?? "");
      const residue = Number.isFinite(startedMs) && Number.isFinite(atMs) ? atMs < startedMs : true;
      // 分层条目的残留判定：起点不可知时**不**标残留（否则计数恒 0 而条目还在，自相矛盾）；
      // 老字段 deadLetters 仍用保守口径（不冒充「本次启动」），两者语义分开。
      const layerResidue = Number.isFinite(startedMs) && Number.isFinite(atMs) ? atMs < startedMs : false;
      const layer = (cur.taskType === "L1" || cur.taskType === "L2" || cur.taskType === "L3")
        ? (cur.taskType as LayerKey)
        : undefined;
      if (layer) {
        // 分层条目（2026-10-21）：L2/L3 的死信此前被 L1 过滤挡掉，板面不可见
        // 去重：同一条死信在日志里有两处痕迹（「Dead letter: <层>」行 + 转储块），
        //       转储块带 session/task_id 更全 ⇒ 用它替换行派生的那条。
        const rich: LayerFailureEntry = {
          at: cur.at ?? "",
          layer,
          message: errText.slice(0, 160),
          retryCount: cur.retryCount ?? 0,
          deadLettered: true,
          residue: layerResidue,
          session: cur.session ?? "",
          source: cur.source,
          model: dlModel,
          provider: dlProvider,
          sid: dlSession,
          taskId: cur.taskId ?? "",
        };
        if (pendingDeadLetterEntry) {
          const idx = layerEntries.indexOf(pendingDeadLetterEntry);
          if (idx >= 0) layerEntries.splice(idx, 1);
          pendingDeadLetterEntry = null;
        }
        layerEntries.push(rich);
      }
      if (cur.taskType === "L1") {
        deadLetters.push({
          at: cur.at ?? "",
          session: cur.session ?? "",
          // 来源客户端（2026-10-20 修：此前解析出来了却没进 push 字面量 → 面板恒显 "—"）
          source: cur.source,
          taskId: cur.taskId ?? "",
          error: errText.slice(0, 160),
          retryCount: cur.retryCount ?? 0,
          // 启动时间不可知/时间戳解析失败 → 保守按残留处理（不冒充「本次启动」）
          residue,
          model: dlModel,
          provider: dlProvider,
        });
      }
      cur = null;
    }
  }

  // 分层汇总：entries 最新在前；failed 只数「失败尝试」，死信单独计。
  // 口径（2026-10-21 订正）：两个计数**只算本次启动以来的条目**（residue=false）——
  // 与 worker 的「自网关启动」计数同语义；上一进程写入的历史残留另在 UI 折叠区列出，
  // 不混进计数（否则又出现 10-12 那次「KPI 卡 0 vs 列表 20」的打架）。
  // 起点时间不可知（网关不在线）⇒ 无法区分残留 ⇒ 分层条目一律按窗口内计，
  // 与「不冒充本次启动」的旧 L1 死信字段（保守判残留）分开处理。
  const startedKnown = Number.isFinite(startedMs);
  const layerErrors: LayerErrorStats[] = LAYER_KEYS.map((layer) => {
    const entries = layerEntries
      .filter((e) => e.layer === layer)
      .sort((a, b) => b.at.localeCompare(a.at));
    const current = entries.filter((e) => !e.residue);
    return {
      layer,
      failed: current.filter((e) => !e.deadLettered).length,
      deadLettered: current.filter((e) => e.deadLettered).length,
      entries: entries.slice(0, 20),
    };
  });

  return {
    rounds: rounds.slice(-maxRounds).reverse(), // 最新在前
    deadLetters: deadLetters.slice(-20).reverse(),
    layerErrors,
  };
}

export function readRecentRounds(
  logOutPath: string,
  logErrPath: string | undefined,
  tailBytes = 512 * 1024,
  maxRounds = 50,
  gatewayStartedAtIso?: string,
): { rounds: DistillRound[]; deadLetters: DeadLetterEntry[]; layerErrors: LayerErrorStats[] } {
  const outLines = readLogTail(logOutPath, tailBytes).split("\n");
  const errLines = logErrPath && existsSync(logErrPath) ? readLogTail(logErrPath, tailBytes).split("\n") : [];
  return parseRecentRounds(outLines, errLines, maxRounds, gatewayStartedAtIso);
}
