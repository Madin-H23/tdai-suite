// 判定审计（票13，2026-10-24）：L1 查重「合并/更新决策」与「拦截/异常事件」的日志尾解析。
// 数据源（票11 锚点，在役 09ebc40 起；格式以 MemoryCore src/core/record/l1-extractor.ts /
// l1-dedup.ts 的真实打点为准）：
//   gateway.out  INFO  `l1-dedup-merge-decision record=<id> action=<merge|update> targets=<ids|(none)> contentLen=<n>`
//   gateway.err  WARN  `l1-dedup-fallback-silent reason=<闭集标签> — N memory(ies) stored without dedup judgment`
//   gateway.err  WARN  `l1-dedup-fingerprint-skip record=<id> twin=<id|in-flight> len=<n>`
// 口径约束（票13 设计约束）：
//   - 只读当前 gateway.out/.err 尾部窗口（复用蒸馏记录的 readLogTail 模式），
//     **不跨轮转拼接**——INFO 锚点会被轮转清掉，页面只展示「当前日志窗口内」的决策；
//   - 锚点解析失败（畸形行/缺字段）静默跳过该行，绝不抛错拖垮端点；
//   - KPI「今日」按北京时区日历日归一（log 时间戳自带 +08:00 偏移，UTC 深夜的行
//     也要归到北京次日）；累计＝当前日志窗口内的全量（非数据库历史）。
import { readLogTail } from "./distill.js";
import { sourceLabel } from "./sessionSource.js";

export interface DecisionEntry {
  at: string; // 日志时间戳原文
  action: "merge" | "update";
  /** 新记录 id（decision.record_id） */
  recordId: string;
  /** 被合并/更新目标 ids（targets=(none) → 空数组） */
  targets: string[];
  /** 新内容字符数（锚点里的 contentLen；畸形缺省 undefined） */
  contentLen?: number;
  /** 来源 sessionKey（app.ts 用 L1 库 id→sessionKey 反查注显；查不到缺省） */
  source?: string;
  /** 来源显示名（ZCode / DSH / key 原样） */
  sourceLabel?: string;
  /** 审计结果预留位（票12 审计快照 JSON 落盘后接入；本期结构预留、UI 不渲染） */
  audit?: { verdict?: string; note?: string };
  /** 票20：锚点直带的会话与模型（票20 新格式行有值；旧格式行缺省→app.ts 反查兜底） */
  sessionKey?: string;
  sessionId?: string;
  model?: string;
}

export interface DecisionIncident {
  at: string; // 日志时间戳原文
  kind: "fallback" | "fingerprint";
  /** fallback 的 reason 闭集标签（parse_error / no_json_array…） */
  reason?: string;
  /** fingerprint 的 record id（fallback 事件无 id） */
  recordId?: string;
  /** fingerprint 的孪生记录 id（并发组在途时为字面量 in-flight） */
  twin?: string;
  /** 来源 sessionKey（fingerprint 的 record 可反查；fallback 由锚点行直带，票19） */
  source?: string;
  sourceLabel?: string;
  /** 票19：fallback 锚点直带的会话与模型（旧格式行无此三字段，缺省 undefined） */
  sessionKey?: string;
  sessionId?: string;
  model?: string;
}

export interface DecisionKpi {
  today: { merge: number; update: number; fallback: number; fingerprint: number };
  total: { merge: number; update: number; fallback: number; fingerprint: number };
  /** fallback 免检 >0 = 该轮查重空转（kill-switch 事件），前端据此标红告警 */
  fallbackAlert: boolean;
  /** 「今日」的北京日历日（YYYY-MM-DD；nowIso 注入便于测试） */
  todayBj: string;
}

export interface DecisionAuditResult {
  /** 决策流水（最新在前；展示列表按 maxEntries 截窗） */
  entries: DecisionEntry[];
  /** 拦截与异常事件（最新在前） */
  incidents: DecisionIncident[];
  kpi: DecisionKpi;
  /** 解析窗口口径：日志尾窗口内命中的事件总数（页签顶部「自日志轮转点起 N 条」） */
  windowEvents: number;
}

// 三个锚点正则：时间戳 + logger 级别段 + [tdai-gateway] 前缀 + 事件名 + 字段。
// 逐字段收口（action 只认 merge|update、contentLen 只认数字）——畸形行（缺字段/
// 非法值/别的 action）匹配不上即静默跳过，与 distill.ts 既有解析同一姿态。
const MERGE_DECISION_RE =
  /^(\d{4}-\d{2}-\d{2}T[^\s]+)\s+\S+\s+\[tdai-gateway\].*\bl1-dedup-merge-decision record=(\S+) action=(merge|update) targets=(\S+) contentLen=(\d+)(?: sessionKey=(\S+))?(?: sessionId=(\S+))?(?: model=(\S+))?/;
const FALLBACK_SILENT_RE =
  /^(\d{4}-\d{2}-\d{2}T[^\s]+)\s+\S+\s+\[tdai-gateway\].*\bl1-dedup-fallback-silent reason=(\S+)(?: sessionKey=(\S+))?(?: sessionId=(\S+))?(?: model=(\S+))?/;
const FINGERPRINT_SKIP_RE =
  /^(\d{4}-\d{2}-\d{2}T[^\s]+)\s+\S+\s+\[tdai-gateway\].*\bl1-dedup-fingerprint-skip record=(\S+) twin=(\S+)(?: len=\d+)?(?: sessionKey=(\S+))?(?: sessionId=(\S+))?(?: model=(\S+))?/;

/** targets 字段值 → 目标 id 数组：(none) → 空数组；逗号分隔逐个去空 */
function parseTargets(raw: string): string[] {
  if (!raw || raw === "(none)") return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 北京时区日历日（YYYY-MM-DD）；en-CA 输出即 ISO 日期形。非法输入返回空串。 */
const BJ_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function bjDateOf(at: string): string {
  const ms = Date.parse(String(at ?? ""));
  if (!Number.isFinite(ms)) return "";
  return BJ_DATE_FMT.format(new Date(ms));
}

/**
 * 解析 out/err 行数组为判定审计数据。任何一行解析失败都只是「这一行不算」，
 * 不影响其余行，也绝不抛错。
 */
export function parseDecisionAudit(
  outLines: string[],
  errLines: string[],
  opts: { maxEntries?: number; maxIncidents?: number; nowIso?: string } = {},
): DecisionAuditResult {
  const entries: DecisionEntry[] = [];
  const incidents: DecisionIncident[] = [];

  // merge/update 决策流水：out 侧 INFO 锚点（l1-extractor 只往 stdout 打）
  for (const line of outLines) {
    const m = MERGE_DECISION_RE.exec(line);
    if (!m) continue;
    // 票20：新格式行直带来源三元组（旧格式行缺省→app.ts L1 反查兜底）
    const sk = m[6] ?? undefined;
    entries.push({
      at: m[1] ?? "",
      action: m[3] === "update" ? "update" : "merge",
      recordId: m[2] ?? "",
      targets: parseTargets(m[4] ?? ""),
      contentLen: m[5] !== undefined ? Number(m[5]) : undefined,
      sessionKey: sk,
      sessionId: m[7] ?? undefined,
      model: m[8] ?? undefined,
      source: sk,
      sourceLabel: sk ? sourceLabel(sk) : undefined,
    });
  }

  // 拦截/异常事件：err 侧 WARN 锚点（fallback 来自 l1-dedup、fingerprint 来自 l1-extractor）
  for (const line of errLines) {
    const fb = FALLBACK_SILENT_RE.exec(line);
    if (fb) {
      // 票19：新格式锚点直带 sessionKey/sessionId/model（旧格式行三组缺省 undefined，
      // 渲染为不注）；source 按 sessionSource 已知客户端映射（ZCode / DSH / key 原样）。
      const sk = fb[3] ?? undefined;
      incidents.push({
        at: fb[1] ?? "",
        kind: "fallback",
        reason: fb[2] ?? "",
        sessionKey: sk,
        sessionId: fb[4] ?? undefined,
        model: fb[5] ?? undefined,
        source: sk,
        sourceLabel: sk ? sourceLabel(sk) : undefined,
      });
      continue;
    }
    const fp = FINGERPRINT_SKIP_RE.exec(line);
    if (fp) {
      // 票20：新格式行直带来源三元组（被拦截记录从未入库、recordId 反查恒失败，
      // 锚点直带是唯一语义正确来源；旧格式行缺省→app.ts 反查兜底恒 miss，无害）。
      const sk = fp[4] ?? undefined;
      incidents.push({
        at: fp[1] ?? "",
        kind: "fingerprint",
        recordId: fp[2] ?? "",
        twin: fp[3] ?? "",
        sessionKey: sk,
        sessionId: fp[5] ?? undefined,
        model: fp[6] ?? undefined,
        source: sk,
        sourceLabel: sk ? sourceLabel(sk) : undefined,
      });
    }
  }

  // 同一 logger 时间格式 → 字典序即时间序（distill.ts 同款口径）；倒序 = 最新在前
  entries.sort((a, b) => b.at.localeCompare(a.at));
  incidents.sort((a, b) => b.at.localeCompare(a.at));

  // KPI：按「窗口内全量」计数（截窗只影响展示列表，不影响 KPI 与 windowEvents）
  const todayBj = bjDateOf(opts.nowIso ?? new Date().toISOString());
  const today = { merge: 0, update: 0, fallback: 0, fingerprint: 0 };
  const total = { merge: 0, update: 0, fallback: 0, fingerprint: 0 };
  for (const e of entries) {
    total[e.action] += 1;
    if (todayBj && bjDateOf(e.at) === todayBj) today[e.action] += 1;
  }
  for (const i of incidents) {
    total[i.kind] += 1;
    if (todayBj && bjDateOf(i.at) === todayBj) today[i.kind] += 1;
  }

  const maxEntries = opts.maxEntries ?? 500;
  const maxIncidents = opts.maxIncidents ?? 200;
  return {
    entries: entries.slice(0, maxEntries),
    incidents: incidents.slice(0, maxIncidents),
    kpi: { today, total, fallbackAlert: total.fallback > 0, todayBj },
    windowEvents: entries.length + incidents.length,
  };
}

/** 端点便捷入口：读当前 gateway.out/.err 尾部窗口并解析（不跨轮转拼接）。 */
export function readDecisionAudit(
  logOutPath: string,
  logErrPath: string | undefined,
  tailBytes = 512 * 1024,
): DecisionAuditResult {
  const outLines = readLogTail(logOutPath, tailBytes).split("\n");
  const errLines = logErrPath ? readLogTail(logErrPath, tailBytes).split("\n") : [];
  return parseDecisionAudit(outLines, errLines);
}

/**
 * 会话 id → 会话名翻译（2026-10-28，用户令「把会话id进行翻译」）。
 * 与蒸馏/未蒸馏页同源：sessionId → ZCode 库 session 表 title（loadSessionTitles）。
 * 库里无此 id 不注，前端按裸 id 降级展示；命中即覆盖（以最新库为准）。
 * 纯函数、原地修改；空映射（库缺失/损坏/无表）整体 no-op。
 */
export function annotateSessionTitles<T extends { sessionId?: string; sessionTitle?: string }>(
  rows: T[],
  titles: Map<string, string>,
): void {
  if (!titles.size) return;
  for (const row of rows) {
    if (row.sessionId) {
      const t = titles.get(row.sessionId);
      if (t) row.sessionTitle = t;
    }
  }
}
