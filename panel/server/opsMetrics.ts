// 记忆观测台（2026-10-30）：L2 治理指标解析。
// 数据源= gateway.out/.err 尾部窗口（与判定审计 readLogTail 同模式），解析纯函数化。
// 覆盖的锚点（2026-10-30 S1 部署后在役）：
//   gateway.out DEBUG  read-budget path= chars= run_chars= over_file= over_run= crossed_run= task_id=
//   gateway.out DEBUG  read-cache-metrics would_hit= path= chars= hash= entries= task_id=
//   gateway.out metric l2_scenes_created/updated/deleted（连续三元组=一轮 L2 产出）
//   gateway.err  WARN  (write|edit) rejected (over_scene_char_cap): "path" chars/cap chars
//   gateway.err  WARN  l2-noop-processed instance=… created=0 updated=0 deleted=0
//   gateway.err  WARN  run() hit tool-iteration cap: steps=N >= maxIterations=M …
//   gateway.err  ERROR  run() failed / Task failed（失败分类，按分钟+类别去重）
// 锚点流失监控（2026-10-31 用户拍板④）：场景块的记忆锚点 id（m_<ts>_<hash>）是 L2 引用
// L1 事实行的唯一线索——10-30 实测在役自压把三大场景锚点行打掉 82~87% 且零 C 拒绝事件
// （帽只拦超帽写，拦不住帽下有损压缩）。本模块对「现役 scene_blocks vs .backup 各快照」
// 做锚点 id 集合 diff，让流失当日可见。数据源=文件系统（deps.dataDir），只读。
import { readLogTail } from "./distill.js";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export interface OpsTaskRow {
  taskId: string;
  chars: number;
  reads: number;
}
export interface OpsCapRejection {
  at: string;
  kind: "write" | "edit";
  path: string;
  chars: number;
  cap: number;
}
export interface OpsNoopItem {
  at: string;
  instance: string;
}

export interface OpsL2Snapshot {
  readBudget: {
    events: number;
    overFile: number;
    overRun: number;
    byTask: OpsTaskRow[];
  };
  cache: { events: number; hits: number; distinctPaths: number };
  l2Triples: { runs: number; noop: number };
  capRejections: { count: number; items: Array<Omit<OpsCapRejection, "at"> & { at: string }> };
  noop: { count: number; items: OpsNoopItem[] };
  iterationCapWarn: { count: number; items: Array<{ at: string; steps: number; max: number }> };
  failures: Record<string, number>;
  gates?: OpsGatesSnapshot;
}

/** P1 四闸观测（2026-11-01）：各锚点在日志尾窗口的事件计数 */
export interface OpsGatesSnapshot {
  /** ④ capture_dedup_shortcircuit：捕获去重短路次数（每次=一批内容免蒸馏） */
  captureShortcircuit: { events: number };
  /** ⑥ l2_supersede：失效标记事件数与累计标记行数（value=该次 delta） */
  supersede: { events: number; lines: number };
  /** ⑤ l2_format_v2：v2 格式写入次数 */
  formatV2: { events: number };
  /** ⑦ l2_recall_rank：多信号排序激活次数 */
  recallRank: { events: number };
}

const READ_BUDGET_RE =
  /^(2026-\d{2}-\d{2}T[^\s]+).*read-budget path="([^"]+)" chars=(\d+) run_chars=(\d+) over_file=(true|false) over_run=(true|false) crossed_run=(true|false)(?: task_id=(\S+))?/;
const CACHE_RE =
  /^(2026-\d{2}-\d{2}T[^\s]+).*read-cache-metrics would_hit=(true|false) path="([^"]+)" chars=(\d+)/;
const CAP_RE =
  /^(2026-\d{2}-\d{2}T[^\s]+).*?(write|edit) rejected \(over_scene_char_cap\): "([^"]+)" (\d+)\/(\d+) chars/;
const NOOP_RE = /^(2026-\d{2}-\d{2}T[^\s]+).*l2-noop-processed instance=(\S+)/;
const ITER_CAP_RE =
  /^(2026-\d{2}-\d{2}T[^\s]+).*run\(\) hit tool-iteration cap: steps=(\d+) >= maxIterations=(\d+)/;
const METRIC_RE = /metric=l2_scenes_(created|updated|deleted) .*?value=(\d+)/;
const FAIL_LINE_RE = /^(\S+?)\+08:00 .*(run\(\) failed|Task failed)/;
// 能力闸观测锚点（2026-11-01）：P1 四闸（全部默认 off——off 时零日志行，读数=启用后的效果面）。
// 格式出处=v3-wt 合流代码：auto-capture.ts:191 / llm-runner.ts:454,462 / recall-ranking.ts:205。
const CAPTURE_GATE_RE = /metric=capture_dedup_shortcircuit value=1/;
const SUPERSEDE_RE = /metric=l2_supersede value=(-?\d+)/;
const FORMAT_V2_RE = /metric=l2_format_v2 value=1/;
const RECALL_RANK_RE = /metric=l2_recall_rank value=(-?\d+)/;

export function classifyFailure(line: string): string {
  if (/Rate limit exceeded|rate.?limit/i.test(line)) return "rate_limit";
  if (/concurrency reached/i.test(line)) return "concurrency";
  if (/5 小时的使用上限|code":"1308"|status=429/.test(line)) return "quota_5h";
  if (/UND_ERR_CONNECT_TIMEOUT|connect timeout/i.test(line)) return "connect_timeout";
  if (/UND_ERR_HEADERS_TIMEOUT|headers timeout/i.test(line)) return "headers_timeout";
  if (/exceeded overall deadline/i.test(line)) return "deadline_exceeded";
  if (/aborted|AbortError|execution aborted/i.test(line)) return "aborted";
  if (/Prompt exceeds max length|maximum context length|context length/i.test(line)) return "context_length";
  return "other_error";
}

// ── L2 蒸馏失败分类（面板 issue #1，票1） ──
// 独立于 classifyFailure：后者输出被既有 failures 容器消费（FAIL_LINE_RE 驱动），
// 直接改动会令既有 fields 计数变化=线上回归。本分类器仅供新的 L2 扫描路径使用。

/** L2 蒸馏失败独立行匹配器：补齐 L2_FAIL_RE 未覆盖的 Connect Timeout / 响应解析失败 / 死信形态。 */
export const L2_DISTILL_FAIL_RE =
  /Connect Timeout|No output generated|Failed to process successful response|parked (?:lock-conflict )?retry limit(?: reached)?|dead letter|extract\(\) LLM runner failed|run\(\) failed/i;

/** L2 蒸馏失败细分类（复用既有类别名 connect_timeout，其余为 L2 专属）。 */
export function classifyL2Failure(line: string): string {
  if (/Connect Timeout/i.test(line)) return "connect_timeout";
  if (/No output generated/i.test(line)) return "l2_no_output";
  if (/Failed to process successful response/i.test(line)) return "l2_response_parse";
  if (/parked (?:lock-conflict )?retry limit(?: reached)?|dead letter/i.test(line)) return "l2_dead_letter";
  return "l2_unclassified";
}

export interface L2FailureCN { label: string; impact: string; advice: string }

/** 中文说明固定枚举——label/impact/advice 均为写死常量，绝不含原始错误文本子串（防回显）。 */
export function l2FailureCN(kind: string): L2FailureCN {
  switch (kind) {
    case "connect_timeout": return { label: "厂商网络超时", impact: "该轮未蒸馏、原始对话未丢", advice: "可观察，频繁则查网络/代理" };
    case "l2_no_output": return { label: "LLM 返回空内容", impact: "该轮未蒸馏、原始对话未丢", advice: "偶发可观察，频繁查模型" };
    case "l2_response_parse": return { label: "LLM 响应解析失败", impact: "该轮未蒸馏、原始对话未丢", advice: "查模型/提示词兼容性" };
    case "l2_dead_letter": return { label: "任务锁冲突重试耗尽转死信", impact: "该会话该轮蒸馏跳过、原始对话未丢", advice: "查并发/锁竞争" };
    default: return { label: "未分类错误", impact: "保留原文", advice: "请查日志" };
  }
}

/** 面板仓无现成 redact 工具，自建最小凭据脱敏（合成低熵 fixture 测试，零回显）。 */
export function redactForDisplay(s: string): string {
  let out = s;
  // 具名凭据：Bearer/Authorization 头 + (api[-_]?key|access[-_]?token|token|key|apiKey)\s*[:=]
  // + URL query 的 key/token 参数——值整段掩码。'=' 与 ':' 两种分隔符、camel/连字符变体全覆盖（安全审 P1-1）。
  out = out.replace(/(Bearer\s+|Authorization\s+|(?:api[-_]?key|access[-_]?token|token|key|apiKey)\s*[:=]\s*|[?&](?:key|token)\s*=)([^\s&"'<>]+)/gi,
    (_m, prefix: string) => `${prefix}[REDACTED]`);
  // URL userinfo（RFC 3986 https://user:password@host）——复审 P1：凭据零回显，整段掩码
  out = out.replace(/(https?:\/\/)[^/@\s]+@/gi, "$1[REDACTED]@");
  // sk- 形态：去词边界（覆盖 xsk-/前缀粘连），后缀 ≥4（覆盖短键 sk-1234）（安全审 P1-2）。
  out = out.replace(/sk-[A-Za-z0-9_-]{4,}/g, "[REDACTED]");
  // 长 base64/hex blob（≥16 连续字符）掩码
  out = out.replace(/\b[A-Fa-f0-9]{16,}\b/g, "[REDACTED]");
  out = out.replace(/\b[A-Za-z0-9+/]{16,}={0,2}\b/g, "[REDACTED]");
  return out;
}

/** 从命中错误行抽取「错误短语 + URL 的 scheme://host/path（去 query）」——样本采集源头去暴露面。 */
export function l2SampleSnippet(line: string): string {
  // 取时间戳之后的正文（去掉行首时间戳与日志级别前缀噪声）
  const body = line.replace(/^\S+\+\d{2}:\d{2}\s+/, "").replace(/^\d{4}-\d{2}-\d{2}T\S+\s+/, "");
  // URL 去 query：scheme://host/path 后遇 ? 截断
  const safeUrl = body.replace(/(https?:\/\/[^\s"'<>?]+)(\?[^\s"'<>]*)?/gi,
    (_m, base: string) => base);
  // 只保留「命中的错误短语本身」+「去 query 的 URL」，不保留短语后的任意尾随文本
  // （防整行 PII/对话片段回显——安全审 P1-3）。用 matchAll 取短语，不吞其后的内容。
  const phraseRe = /(?:run\(\) failed|extract\(\) LLM runner failed|connect timeout|no output generated|failed to process successful response|parked lock-conflict retry limit|dead letter|cannot connect to api)/gi;
  const phrases = [...safeUrl.matchAll(phraseRe)].map((m) => m[0]);
  const urlMatch = safeUrl.match(/https?:\/\/[^\s"'<>]+/i);
  const parts = [...new Set([...phrases, ...(urlMatch ? [urlMatch[0]] : [])])];
  const core = parts.length ? parts.join(" | ").slice(0, 300) : "[L2 失败]";
  return redactForDisplay(core);
}

/** 从 .err 尾部文本解析 L2 治理指标（纯函数；畸形行静默跳过）。 */
export function parseOpsFromLogs(outText: string, errText: string): OpsL2Snapshot {
  const reads: Array<{ taskId: string | null; chars: number; overFile: boolean; overRun: boolean }> = [];
  const cache = { events: 0, hits: 0, paths: new Set<string>() };
  const capItems: OpsCapRejection[] = [];
  const noopItems: OpsNoopItem[] = [];
  const iterItems: Array<{ at: string; steps: number; max: number }> = [];
  const failures: Record<string, number> = {};
  const seenFail = new Set<string>();

  let triple: Record<string, number> = {};
  const triples: Array<{ created: number; updated: number; deleted: number }> = [];

  const outLines = outText.split("\n");
  for (const line of outLines) {
    let m = READ_BUDGET_RE.exec(line);
    if (m) {
      reads.push({
        taskId: m[8] && m[8] !== "(none)" ? m[8] : null,
        chars: Number(m[3]),
        overFile: m[5] === "true",
        overRun: m[6] === "true",
      });
      continue;
    }
    m = CACHE_RE.exec(line);
    if (m) {
      cache.events += 1;
      if (m[2] === "true") cache.hits += 1;
      cache.paths.add(m[3]!);
      continue;
    }
    m = METRIC_RE.exec(line);
    if (m) {
      triple[m[1]!] = Number(m[2]!);
      if (
        triple.created !== undefined &&
        triple.updated !== undefined &&
        triple.deleted !== undefined
      ) {
        triples.push({
          created: triple.created,
          updated: triple.updated,
          deleted: triple.deleted,
        });
        triple = {};
      }
    }
  }

  const errLines = errText.split("\n");
  for (const line of errLines) {
    let m = CAP_RE.exec(line);
    if (m) {
      capItems.push({ at: m[1]!, kind: m[2] as "write" | "edit", path: m[3]!, chars: Number(m[4]!), cap: Number(m[5]!) });
      continue;
    }
    m = NOOP_RE.exec(line);
    if (m) {
      noopItems.push({ at: m[1]!, instance: m[2]! });
      continue;
    }
    m = ITER_CAP_RE.exec(line);
    if (m) {
      iterItems.push({ at: m[1]!, steps: Number(m[2]!), max: Number(m[3]!) });
      continue;
    }
    const f = FAIL_LINE_RE.exec(line);
    if (f) {
      const cat = classifyFailure(line);
      const key = `${f[1]!.slice(0, 16)}|${cat}`;
      if (!seenFail.has(key)) {
        seenFail.add(key);
        failures[cat] = (failures[cat] ?? 0) + 1;
      }
    }
  }

  // task 分组：有 task_id 的按 id 聚合（无 task_id 的旧行不计入分组，单列 events）
  const byTaskMap = new Map<string, OpsTaskRow>();
  for (const r of reads) {
    if (!r.taskId) continue;
    const cur = byTaskMap.get(r.taskId) ?? { taskId: r.taskId, chars: 0, reads: 0 };
    cur.chars += r.chars;
    cur.reads += 1;
    byTaskMap.set(r.taskId, cur);
  }
  const byTask = [...byTaskMap.values()].sort((a, b) => b.chars - a.chars).slice(0, 10);

  // 能力闸锚点：out/err 双流都扫（report 通道与各层 logger 落点不同流）
  const gates: OpsGatesSnapshot = {
    captureShortcircuit: { events: 0 },
    supersede: { events: 0, lines: 0 },
    formatV2: { events: 0 },
    recallRank: { events: 0 },
  };
  for (const line of [...outLines, ...errLines]) {
    if (!line.includes("metric=")) continue;
    if (CAPTURE_GATE_RE.test(line)) gates.captureShortcircuit.events += 1;
    else if (SUPERSEDE_RE.test(line)) {
      gates.supersede.events += 1;
      gates.supersede.lines += Math.abs(Number(SUPERSEDE_RE.exec(line)?.[1] ?? 0));
    } else if (FORMAT_V2_RE.test(line)) gates.formatV2.events += 1;
    else if (RECALL_RANK_RE.test(line)) gates.recallRank.events += 1;
  }

  return {
    readBudget: {
      events: reads.length,
      overFile: reads.filter((r) => r.overFile).length,
      overRun: reads.filter((r) => r.overRun).length,
      byTask,
    },
    cache: { events: cache.events, hits: cache.hits, distinctPaths: cache.paths.size },
    l2Triples: { runs: triples.length, noop: triples.filter((t) => t.created + t.updated + t.deleted === 0).length },
    capRejections: { count: capItems.length, items: capItems.slice(-20).reverse() },
    noop: { count: noopItems.length, items: noopItems.slice(-20).reverse() },
    iterationCapWarn: { count: iterItems.length, items: iterItems.slice(-10).reverse() },
    failures,
    gates,
  };
}

/** 观测台尾窗字节数（.out/.err 同窗；REVIEW §1.2 实测 .out 2MB ≈8.13h、.err ≈12 天） */
export const OPS_TAIL_BYTES = 2 * 1024 * 1024;

// ============================
// 趋势小时桶 + 近 24h 聚合（2026-11-04 观测台批1）
// ============================
// 事实边界（REVIEW §1.2/§6 实测）：
//   - .out 2MB 尾窗仅 ≈8h，.err ≈12 天——同一「尾窗」两流跨度差 ~35 倍，窗口按实测行标注；
//   - metric=l2_scenes_* 三元组行无时间戳，不能进趋势桶，runs 用 read-budget 行
//     task_id=scene-extract- 去重作代理（实测 178/178 带时间戳）；
//   - 所有无时间戳行（observability SEND / EXCEPTION trace / 续行）静默跳过、不报错；
//   - failopen 双落点（.out 批次汇总行 failopen=N 字段 + .err 事件行）——只认 .err 事件行，防双计。

/** 行首 ISO 时间戳（^2026 锚定，天然免疫尾窗切断的残缺首行）；无时区按本地时区解析 */
const TS_RE = /^(2026-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/;
/** 语义闸 .out 批次汇总行（mode=shadow …，每次=一次门控评估） */
const SEMANTIC_GATE_MARK = "metric=capture_semantic_gate";
/** failopen 事件行唯一形态（.err）：metric=capture_semantic_gate status=failopen … */
const FAILOPEN_RE = /metric=capture_semantic_gate status=failopen/;
/** L2 管线失败四形态（.err；一行命中多形态按行去重，事件按分钟去重——09:24 的
 * run() failed 与 Task failed 重试行为同一次失败） */
const L2_FAIL_RE =
  /extract\(\) LLM runner failed|run\(\) failed|No output generated|run\(\) completed: \d+ms, steps=\d+, output=0 chars/;
/** runs 代理的 task_id 值前缀（L2 场景抽取轮；READ_BUDGET_RE 捕获组 8 = task_id 的值） */
const SCENE_EXTRACT_PREFIX = "scene-extract-";

export interface OpsTrendBucket {
  /** 桶键=ISO 小时（行时间戳自身墙钟，如 "2026-11-03T16:00"；UTC 行按 UTC 小时） */
  hour: string;
  capRejections: number;
  readEvents: number;
  overRun: number;
  /** 该小时内去重 scene-extract- task 数（runs 代理） */
  l2Runs: number;
  /** 语义闸批次评估次数（.out mode=shadow 行） */
  captureGate: number;
  l2Supersede: number;
  l2FormatV2: number;
  l2RecallRank: number;
}

export interface OpsTrends {
  /** 仅含有事件的小时桶，升序；批2 sparkline 需要连续轴时前端补零即可 */
  buckets: OpsTrendBucket[];
  /** 实测趋势窗口（小时，1 位小数）：最旧→最新带时间戳贡献行跨度；无贡献行=0 */
  trendWindowHours: number;
  /** 近 24h 聚合（窗口=各自行时间戳 ∩ now-24h；与 computeHealth 规则一一对应） */
  capRejections24h: number;
  failopen24h: number;
  /** noop 行数（窗口对齐 runs 代理：now-24h ∩ .out 最旧 read-budget 行之后——
   *  防分子 24h/分母 8h 错位虚大；out 侧无 read-budget 行时回退纯 24h） */
  noop24h: number;
  l2Runs24h: number;
  readEvents24h: number;
  overRun24h: number;
  iterationCapWarn24h: number;
  l2Failures24h: number;
  /** L2 蒸馏失败细分类计数（独立扫描，不改既有 failures/l2Failures24h） */
  l2FailureKinds24h: Record<string, number>;
  /** 最近 L2 蒸馏失败样本（≤10，24h 窗内，倒序，已脱敏） */
  l2FailureSamples: Array<{ at: string; kind: string; cn: L2FailureCN; redacted: string }>;
}

interface TrendBucketAcc {
  capRejections: number;
  readEvents: number;
  overRun: number;
  taskIds: Set<string>;
  captureGate: number;
  l2Supersede: number;
  l2FormatV2: number;
  l2RecallRank: number;
}

/** 从行首提取时间戳：ms（Date.parse，NaN 视为无时间戳）+ 小时桶键 + 分钟键 */
function extractTs(line: string): { ms: number; hour: string; minute: string } | null {
  const m = TS_RE.exec(line);
  if (!m) return null;
  const raw = m[1]!;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  return { ms, hour: `${raw.slice(0, 13)}:00`, minute: raw.slice(0, 16) };
}

/**
 * 趋势与近 24h 聚合（纯函数；now 可注入以便测试定窗）。
 * 与 parseOpsFromLogs 独立扫描、互不改写——旧字段形状零改动（ops-gates 4 例回归锚）。
 */
export function parseOpsTrends(outText: string, errText: string, now: Date = new Date()): OpsTrends {
  const cutoff = now.getTime() - 24 * 60 * 60 * 1000;
  const buckets = new Map<string, TrendBucketAcc>();
  const bucket = (hour: string): TrendBucketAcc => {
    let b = buckets.get(hour);
    if (!b) {
      b = {
        capRejections: 0, readEvents: 0, overRun: 0, taskIds: new Set(),
        captureGate: 0, l2Supersede: 0, l2FormatV2: 0, l2RecallRank: 0,
      };
      buckets.set(hour, b);
    }
    return b;
  };

  let minMs = Infinity;
  let maxMs = -Infinity;
  let oldestReadBudgetMs = Infinity;
  let capRejections24h = 0;
  let failopen24h = 0;
  let noop24h = 0;
  let iterationCapWarn24h = 0;
  let readEvents24h = 0;
  let overRun24h = 0;
  let l2Failures24h = 0;
  const runs24 = new Set<string>();
  const failMinutes = new Set<string>();
  // L2 蒸馏失败独立扫描（issue #1 票1）：独立分区，不改上面的 failures/l2Failures24h。
  const l2Kinds: Record<string, number> = {};
  const l2Samples: Array<{ at: string; kind: string; cn: L2FailureCN; redacted: string }> = [];
  const l2Seen = new Set<string>(); // 去重键 = `${minute}|${kind}`（分钟+类别，防同分钟异类互吞）

  const noteTs = (ms: number) => {
    if (ms < minMs) minMs = ms;
    if (ms > maxMs) maxMs = ms;
  };
  const isRunTask = (taskId: string | null): taskId is string =>
    !!taskId && taskId.startsWith(SCENE_EXTRACT_PREFIX);

  for (const line of outText.split("\n")) {
    const ts = extractTs(line);
    if (!ts) continue;
    let m = READ_BUDGET_RE.exec(line);
    if (m) {
      noteTs(ts.ms);
      if (ts.ms < oldestReadBudgetMs) oldestReadBudgetMs = ts.ms;
      const bk = bucket(ts.hour);
      bk.readEvents += 1;
      const overRun = m[6] === "true";
      if (overRun) bk.overRun += 1;
      const taskId = m[8] && m[8] !== "(none)" ? m[8] : null;
      if (isRunTask(taskId)) bk.taskIds.add(taskId);
      if (ts.ms >= cutoff) {
        readEvents24h += 1;
        if (overRun) overRun24h += 1;
        if (isRunTask(taskId)) runs24.add(taskId);
      }
      continue;
    }
    if (line.includes(SEMANTIC_GATE_MARK)) {
      noteTs(ts.ms);
      bucket(ts.hour).captureGate += 1; // .out 批次汇总行的 failopen=N 字段不计 failopen（.err 唯一源）
      continue;
    }
    if (SUPERSEDE_RE.test(line)) {
      noteTs(ts.ms);
      bucket(ts.hour).l2Supersede += 1;
    } else if (FORMAT_V2_RE.test(line)) {
      noteTs(ts.ms);
      bucket(ts.hour).l2FormatV2 += 1;
    } else if (RECALL_RANK_RE.test(line)) {
      noteTs(ts.ms);
      bucket(ts.hour).l2RecallRank += 1;
    }
  }

  // noop 分子窗口对齐（REVIEW §1.2/§2⑥）：runs 分母只覆盖 .out 尾窗（≈8h）∩ 24h，
  // 分子若用完整 24h err 窗会虚大（实测 12/16=75% 假观察，真实 ≈25%）——
  // 对齐到 max(24h 截点, 最旧 read-budget 行)；out 侧无行时回退纯 24h（规则另有 runs>0 闸）。
  const noopCutoff = Number.isFinite(oldestReadBudgetMs) ? Math.max(cutoff, oldestReadBudgetMs) : cutoff;

  for (const line of errText.split("\n")) {
    const ts = extractTs(line);
    if (!ts) continue;
    let m = CAP_RE.exec(line);
    if (m) {
      noteTs(ts.ms);
      bucket(ts.hour).capRejections += 1;
      if (ts.ms >= cutoff) capRejections24h += 1;
      continue;
    }
    m = NOOP_RE.exec(line);
    if (m) {
      noteTs(ts.ms);
      if (ts.ms >= noopCutoff) noop24h += 1;
      continue;
    }
    m = ITER_CAP_RE.exec(line);
    if (m) {
      noteTs(ts.ms);
      if (ts.ms >= cutoff) iterationCapWarn24h += 1;
      continue;
    }
    if (FAILOPEN_RE.test(line)) {
      noteTs(ts.ms);
      if (ts.ms >= cutoff) failopen24h += 1;
      continue;
    }
    if (L2_FAIL_RE.test(line)) {
      noteTs(ts.ms);
      if (ts.ms >= cutoff && !failMinutes.has(ts.minute)) {
        failMinutes.add(ts.minute);
        l2Failures24h += 1;
      }
      continue;
    }
    if (SUPERSEDE_RE.test(line)) {
      noteTs(ts.ms);
      bucket(ts.hour).l2Supersede += 1;
    } else if (FORMAT_V2_RE.test(line)) {
      noteTs(ts.ms);
      bucket(ts.hour).l2FormatV2 += 1;
    } else if (RECALL_RANK_RE.test(line)) {
      noteTs(ts.ms);
      bucket(ts.hour).l2RecallRank += 1;
    }
  }

  // L2 蒸馏失败独立扫描（issue #1 票1）：完整四形态 + 24h cutoff + (分钟,kind) 去重。
  // 与上面的 L2_FAIL_RE/failures 分区独立——互不改写、不双计漏计。
  for (const line of errText.split("\n")) {
    if (!L2_DISTILL_FAIL_RE.test(line)) continue;
    const ts = extractTs(line);
    if (!ts || ts.ms < cutoff) continue;
    const kind = classifyL2Failure(line);
    const key = `${ts.minute}|${kind}`;
    if (l2Seen.has(key)) continue;
    l2Seen.add(key);
    l2Kinds[kind] = (l2Kinds[kind] ?? 0) + 1;
    l2Samples.push({ at: line.slice(0, 19), kind, cn: l2FailureCN(kind), redacted: l2SampleSnippet(line) });
  }
  l2Samples.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

  const sorted = [...buckets.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return {
    buckets: sorted.map(([hour, b]) => ({
      hour,
      capRejections: b.capRejections,
      readEvents: b.readEvents,
      overRun: b.overRun,
      l2Runs: b.taskIds.size,
      captureGate: b.captureGate,
      l2Supersede: b.l2Supersede,
      l2FormatV2: b.l2FormatV2,
      l2RecallRank: b.l2RecallRank,
    })),
    trendWindowHours:
      Number.isFinite(minMs) && maxMs > minMs
        ? Math.round(((maxMs - minMs) / 3.6e6) * 10) / 10
        : 0,
    capRejections24h,
    failopen24h,
    noop24h,
    l2Runs24h: runs24.size,
    readEvents24h,
    overRun24h,
    iterationCapWarn24h,
    l2Failures24h,
    l2FailureKinds24h: l2Kinds,
    l2FailureSamples: l2Samples.slice(0, 10),
  };
}

// ============================
// 场景帽余量（2026-11-04 观测台批1；治理待办⑦）
// ============================

export interface SceneFileRow {
  name: string;
  /** content.length（UTF-16 码元）——与网关帽判定同源（supersede.ts:194 / scene-char-cap.ts:39）。
   *  红线：禁止用字节数（实测字节 ≈ chars × 2，拿字节算占比会虚高一倍误判超帽） */
  chars: number;
  /** chars / sceneCharCap（帽值由路由层从 yaml 注入） */
  ratio: number;
}

/**
 * 读现役 scene_blocks 全部 .md 的帽占比（默认 scope，与 /api/ops/l2 snapshots 同目录口径）。
 * 目录读不到 → null（前端降级）；单文件读取失败跳过不拖垮整体。按 chars 降序（最大在前）。
 * TODO(⑥ supersede 闸启用后)：磁盘文件将出现 [SUPERSEDED] 折叠段，届时 ratio 应按
 * liveChars = content.length − 折叠段字符 计算才等于网关眼中的余量。
 */
export function readSceneFiles(sceneDir: string, cap: number): SceneFileRow[] | null {
  let names: string[];
  try {
    names = readdirSync(sceneDir).filter((f) => f.endsWith(".md"));
  } catch {
    return null;
  }
  const rows: SceneFileRow[] = [];
  for (const name of names) {
    try {
      const content = readFileSync(join(sceneDir, name), "utf-8");
      rows.push({ name, chars: content.length, ratio: cap > 0 ? content.length / cap : 0 });
    } catch {
      /* 单文件损坏/目录项异常跳过 */
    }
  }
  return rows.sort((a, b) => b.chars - a.chars);
}

// ============================
// 锚点流失监控（2026-10-31 拍板④）
// ============================

/** 场景块记忆锚点 id：m_<13位时间戳>_<8位hex>（词边界防吞相邻字符） */
const ANCHOR_RE = /m_\d+_[0-9a-f]{8}\b/g;

/** 快照环上限（与网关 writeSceneSnapshot keep=10 对齐；目录名时间戳序=时间序） */
const ANCHOR_SNAPSHOT_LIMIT = 10;

export interface AnchorSnapshotRow {
  /** 快照目录名（scene_blocks_<ts>_<offset>-…）或 "现役" */
  name: string;
  /** 该状态下的唯一锚点 id 数 */
  anchors: number;
  /** 相对前一份状态丢失的锚点数（首份=0，无前序可比） */
  lost: number;
  /** 相对前一份状态新增的锚点数 */
  gained: number;
}

export interface AnchorWatch {
  /** 现役 scene_blocks 唯一锚点 id 总数（全 scope 聚合） */
  current: number;
  /** 现役场景文件数 */
  scenes: number;
  /** 最近一份快照 → 现役 的丢失数（当日可见性的核心读数） */
  latestLost: number;
  latestGained: number;
  /** 流失轨迹：各快照（旧→新）+ 末行现役；lost>0 即该步发生过流失 */
  track: AnchorSnapshotRow[];
  /** true=现役/快照目录都不存在（网关尚未产生数据），前端显示占位 */
  empty: boolean;
}

/** 从场景块文本提取唯一锚点 id 集合（纯函数；非破坏性正则，畸形行自然跳过） */
export function extractAnchorIds(content: string): Set<string> {
  return new Set(String(content ?? "").match(ANCHOR_RE) ?? []);
}

/** 两状态锚点差集（纯函数）：lost=prev 有而 cur 无（流失）、gained=cur 有而 prev 无 */
export function diffAnchorSets(prev: Set<string>, cur: Set<string>): { lost: number; gained: number } {
  let lost = 0;
  for (const id of prev) if (!cur.has(id)) lost += 1;
  let gained = 0;
  for (const id of cur) if (!prev.has(id)) gained += 1;
  return { lost, gained };
}

/** 读一个场景目录（现役或快照）的全部 .md 并聚合锚点集合；目录不存在返回 undefined */
function readSceneDirAnchorSet(dir: string): Set<string> | undefined {
  if (!existsSync(dir)) return undefined;
  let ids: Set<string> | undefined;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".md")) continue;
    try {
      const s = readFileSync(join(dir, f), "utf-8");
      const set = extractAnchorIds(s);
      if (!ids) ids = new Set();
      for (const id of set) ids.add(id);
    } catch {
      /* 单文件损坏跳过，不拖垮整体 */
    }
  }
  return ids ?? new Set();
}

/**
 * 锚点流失监控入口：扫 <dataDir> 下各 profile 作用域（现役 scene_blocks + .backup 快照环）。
 * 多 scope 聚合（锚点 id 含毫秒时间戳，跨 scope 碰撞概率可忽略）；全目录缺失=empty。
 * 只读；任何异常降级为能读到多少算多少。
 */
export function readAnchorWatch(dataDir: string): AnchorWatch {
  const profilesDir = join(dataDir, "profiles");
  const states: Array<{ name: string; ids: Set<string> }> = [];
  let currentIds = new Set<string>();
  let scenes = 0;

  let scopes: string[] = [];
  try {
    scopes = readdirSync(profilesDir).filter((s) => !s.startsWith("."));
  } catch {
    /* profiles 不存在 */
  }

  for (const scope of scopes) {
    const liveDir = join(profilesDir, scope, "scene_blocks");
    const live = readSceneDirAnchorSet(liveDir);
    if (live) {
      for (const id of live) currentIds.add(id);
      try {
        scenes += readdirSync(liveDir).filter((f) => f.endsWith(".md")).length;
      } catch {
        /* 同上 */
      }
    }
    const snapRoot = join(profilesDir, scope, ".backup", "scene_blocks");
    let snaps: string[] = [];
    try {
      snaps = readdirSync(snapRoot).filter((d) => !d.startsWith("."));
    } catch {
      /* 无快照 */
    }
    // 目录名 scene_blocks_<YYYYMMDD_HHMMSS>_…：字典序=时间序；只取最近 N 份
    snaps.sort();
    for (const snap of snaps.slice(-ANCHOR_SNAPSHOT_LIMIT)) {
      const ids = readSceneDirAnchorSet(join(snapRoot, snap));
      if (ids) states.push({ name: snap, ids });
    }
  }

  if (states.length === 0 && scenes === 0) {
    return { current: 0, scenes: 0, latestLost: 0, latestGained: 0, track: [], empty: true };
  }

  // 轨迹：快照（旧→新）相邻 diff，末尾补「现役 vs 最新快照」行
  const track: AnchorSnapshotRow[] = [];
  let prev: Set<string> | undefined;
  for (const st of states) {
    const d = prev ? diffAnchorSets(prev, st.ids) : { lost: 0, gained: 0 };
    track.push({ name: st.name, anchors: st.ids.size, lost: d.lost, gained: d.gained });
    prev = st.ids;
  }
  const lastDiff = prev ? diffAnchorSets(prev, currentIds) : { lost: 0, gained: 0 };
  track.push({ name: "现役", anchors: currentIds.size, lost: lastDiff.lost, gained: lastDiff.gained });

  return {
    current: currentIds.size,
    scenes,
    latestLost: lastDiff.lost,
    latestGained: lastDiff.gained,
    track,
    empty: false,
  };
}
