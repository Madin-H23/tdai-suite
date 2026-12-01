// 数据视图后端（P4）：L3/L2 磁盘直读（只读），L1/L0 搜索走 Gateway 透传。
// 不使用 v2 session 过滤字段（已知失效）；v1 /search/* 返回格式化文本，适合运维视图。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, basename } from "node:path";
import { V2_HEADERS } from "./gatewayClient.js";
import { DEFAULT_SCENE_MAX, readSceneMax } from "./yamlStore.js";
import { sourceLabel as sourceLabelOf } from "./sessionSource.js";

// ── jsonl 按行读取（mtime+size 缓存）──
// 搜索与积压扫描高频全量读 append-only jsonl，解析成本随历史线性涨；
// 以 (mtimeMs:size) 做失效签名，文件追加/改写后自动重读。缓存的是原始行，
// 解析与匹配仍每次执行，损坏行语义不变。LRU 上限防目录膨胀。
const jsonlLineCache = new Map<string, { sig: string; lines: string[] }>();

export function readJsonlLines(path: string): string[] | null {
  try {
    const st = statSync(path);
    const sig = `${st.mtimeMs}:${st.size}`;
    const hit = jsonlLineCache.get(path);
    if (hit && hit.sig === sig) return hit.lines;
    const lines = readFileSync(path, "utf-8").split("\n");
    jsonlLineCache.set(path, { sig, lines });
    if (jsonlLineCache.size > 64) {
      const oldest = jsonlLineCache.keys().next().value;
      if (oldest) jsonlLineCache.delete(oldest);
    }
    return lines;
  } catch {
    jsonlLineCache.delete(path);
    return null; // 网关并发写/瞬时文件锁：调用方跳过该文件
  }
}

export interface PersonaView {
  profile: string;
  content: string;
  mtime: string;
}

export interface SceneView {
  profile: string;
  file: string;
  content: string;
  mtime: string;
}

function profilesDir(dataDir: string): string {
  return join(dataDir, "profiles");
}

export function readPersonas(dataDir: string): PersonaView[] {
  let entries: string[];
  try {
    entries = readdirSync(profilesDir(dataDir));
  } catch {
    return [];
  }
  const out: PersonaView[] = [];
  for (const profile of entries.sort()) {
    try {
      const p = join(profilesDir(dataDir), profile, "persona.md");
      out.push({
        profile,
        content: readFileSync(p, "utf-8"),
        mtime: statSync(p).mtime.toISOString(),
      });
    } catch {
      // 该 profile 无 persona.md，跳过
    }
  }
  return out;
}

// ── 归档识别（2026-11-19 归档计数补丁）──
// 只读归档 `<scene>-archive.md` 与活动场景同目录同后缀，语义是「只读·锚点守恒」，
// 不参与 maxScenes 计量。判据与网关 scene-format.isArchiveSceneFile 对齐：
// 文件名后缀，或 META 块内 archive: true（META 被 [DELETED] 覆盖时靠文件名兜底）。
const ARCHIVE_FILE_RE = /-archive\.md$/i;
const ARCHIVE_META_BLOCK_RE = /-----META-START-----([\s\S]*?)-----META-END-----/;
const ARCHIVE_META_FLAG_RE = /^archive:[ \t]*true[ \t]*$/m;

export function isArchiveSceneFile(file: string, content?: string | null): boolean {
  if (ARCHIVE_FILE_RE.test(file)) return true;
  if (!content) return false;
  const m = content.match(ARCHIVE_META_BLOCK_RE);
  return m ? ARCHIVE_META_FLAG_RE.test(m[1] ?? "") : false;
}

/**
 * 场景块计数：活动场景与只读归档分开统计。
 * 2026-11-19 事故：此前按「目录下所有 .md」计数，归档层拨 on 后 14 个归档被算作
 * 场景 → 面板「36/24 已满」红警，而真实活动场景 22/24。
 */
export function countSceneBlocks(dataDir: string): { active: number; archive: number } {
  let active = 0;
  let archive = 0;
  let profiles: string[];
  try {
    profiles = readdirSync(profilesDir(dataDir));
  } catch {
    return { active, archive };
  }
  for (const profile of profiles) {
    const blocksDir = join(profilesDir(dataDir), profile, "scene_blocks");
    let files: string[];
    try {
      files = readdirSync(blocksDir).filter((f) => f.endsWith(".md"));
    } catch {
      continue;
    }
    for (const f of files) {
      // 文件名判据零 I/O；仅文件名未命中时才读内容查 META archive 标记（旧归档兜底）
      if (isArchiveSceneFile(f)) {
        archive++;
        continue;
      }
      let content: string | null = null;
      try {
        content = readFileSync(join(blocksDir, f), "utf-8");
      } catch {
        /* 读失败按活动场景计（与磁盘实况一致） */
      }
      if (isArchiveSceneFile(f, content)) archive++;
      else active++;
    }
  }
  return { active, archive };
}

export function readScenes(dataDir: string): SceneView[] {
  let entries: string[];
  try {
    entries = readdirSync(profilesDir(dataDir));
  } catch {
    return [];
  }
  const out: SceneView[] = [];
  for (const profile of entries.sort()) {
    const blocksDir = join(profilesDir(dataDir), profile, "scene_blocks");
    let files: string[];
    try {
      files = readdirSync(blocksDir).filter((f) => f.endsWith(".md"));
    } catch {
      continue;
    }
    for (const f of files) {
      try {
        const full = join(blocksDir, f);
        out.push({ profile, file: basename(f), content: readFileSync(full, "utf-8"), mtime: statSync(full).mtime.toISOString() });
      } catch {
        // 单文件读取失败跳过
      }
    }
  }
  return out;
}

// ── L0 结构化搜索（直读 conversations/*.jsonl，按时间倒序）──
// 与 L1 搜索同因：Gateway v1 /search/conversations 只回格式化文本（无独立时间戳），
// conversations jsonl 每行带 timestamp(epoch ms) 且是 append-only 真相源，故面板侧直读。

export interface L0SearchResultItem {
  id: string;
  session_id: string;
  role: string;
  content: string;
  timestamp: number;
  /** 来源客户端 sessionKey（2026-10-20：L0 层也标来源） */
  source?: string;
  sourceLabel?: string;
}

export function searchL0Records(
  dataDir: string,
  query: string,
  limit: number,
  offset = 0,
): { items: L0SearchResultItem[]; total: number } {
  let files: string[];
  try {
    files = readdirSync(conversationsDir(dataDir)).filter((f) => f.endsWith(".jsonl")).sort();
  } catch {
    return { items: [], total: 0 }; // conversations 目录尚不存在 = 无对话
  }

  const needle = query.toLowerCase();
  const matched: L0SearchResultItem[] = [];

  for (const file of files) {
    const lines = readJsonlLines(join(conversationsDir(dataDir), file));
    if (!lines) continue; // 单文件读取失败跳过
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue; // 半行/损坏行跳过
      }
      const content = typeof rec.content === "string" ? rec.content : "";
      if (!content.toLowerCase().includes(needle)) continue;
      const sessionKey = typeof rec.sessionKey === "string" ? rec.sessionKey : "";
      matched.push({
        id: typeof rec.id === "string" ? rec.id : "",
        session_id: typeof rec.sessionId === "string" ? rec.sessionId : "",
        role: typeof rec.role === "string" ? rec.role : "",
        content,
        // 缺 timestamp 的记录沉底（排序键取 0）
        timestamp: typeof rec.timestamp === "number" ? rec.timestamp : 0,
        // 来源（2026-10-20）：L0 记录自带 sessionKey，逐条精确
        source: sessionKey || undefined,
        sourceLabel: sessionKey ? sourceLabelOf(sessionKey) : undefined,
      });
    }
  }

  matched.sort((a, b) => b.timestamp - a.timestamp); // 新 → 旧
  const off = Number.isFinite(offset) && offset > 0 ? Math.trunc(offset) : 0;
  return { items: matched.slice(off, off + limit), total: matched.length };
}
// Gateway v1 /search/memories 只返回格式化文本（无时间戳，无法排序），v2 的过滤参数
// 已知不生效；records jsonl 是 append-only 真相源且每行带 createdAt/updatedAt，
// 因此 L1 搜索在面板侧直读、按时间新→旧排序。注意这是「记录流」：merge/update 的
// 旧版本行仍保留在 jsonl（VDB 侧已删），搜索结果可能包含历史版本——对记录页是正确语义。

export interface L1SearchResultItem {
  id: string;
  type?: string;
  priority?: number;
  scene_name?: string;
  content: string;
  created_at?: string;
  updated_at?: string;
  /** 来源客户端 sessionKey（2026-10-20：L1 层也标来源） */
  source?: string;
  sourceLabel?: string;
}

function recordsDir(dataDir: string): string {
  return join(dataDir, "records");
}

function conversationsDir(dataDir: string): string {
  return join(dataDir, "conversations");
}

// ── 手动排空 L1 积压（网关 /v2/pipeline/l1/trigger，仅 standalone）──
// 场景：某会话 L0 游标之后仍有数据但自动触发已消耗（如计数竞态搁浅、批次失败），
// 面板「未蒸馏」页一键把该会话的 L1 任务立刻入队，不等 everyN/idle 阈值。
export async function drainL1(
  gatewayBaseUrl: string,
  sessionKey: string,
  fetchImpl: typeof fetch,
): Promise<{ queued: string[] }> {
  const res = await fetchImpl(`${gatewayBaseUrl}/v2/pipeline/l1/trigger`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...V2_HEADERS },
    body: JSON.stringify({ session_key: sessionKey }),
    signal: AbortSignal.timeout(30_000), // 排空只入队不等蒸馏，30s 足够；防网关挂死拖住请求
  });
  const body = (await res.json()) as V2Envelope<{ queued?: string[] }> & { message?: string };
  if (!res.ok || (typeof body.code === "number" && body.code !== 0)) {
    throw new Error(body.message ?? `Gateway /v2/pipeline/l1/trigger -> HTTP ${res.status}`);
  }
  return { queued: body.data?.queued ?? [] };
}

function asIsoString(v: unknown): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}

/** 排序键：updatedAt > createdAt > timestamps 末项；空串排最后（降序 = 沉底）。 */
function l1SortKey(rec: Record<string, unknown>): string {
  const direct = asIsoString(rec.updatedAt) ?? asIsoString(rec.createdAt);
  if (direct) return direct;
  const ts = rec.timestamps;
  if (Array.isArray(ts) && ts.length > 0) {
    const last = asIsoString(ts[ts.length - 1]);
    if (last) return last;
  }
  return "";
}

/**
 * 在 records/*.jsonl 中做大小写不敏感的子串匹配（content + scene_name），
 * 按时间新→旧排序返回前 limit 条，total 为全部匹配数。
 */
export function searchL1Records(
  dataDir: string,
  query: string,
  limit: number,
  offset = 0,
): { items: L1SearchResultItem[]; total: number } {
  let files: string[];
  try {
    files = readdirSync(recordsDir(dataDir)).filter((f) => f.endsWith(".jsonl")).sort();
  } catch {
    return { items: [], total: 0 }; // records 目录尚不存在 = 无记录
  }

  const needle = query.toLowerCase();
  const matched: Array<{ item: L1SearchResultItem; key: string }> = [];

  for (const file of files) {
    const lines = readJsonlLines(join(recordsDir(dataDir), file));
    if (!lines) continue; // 单文件读取失败跳过，不拖垮整次搜索
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue; // 半行/损坏行跳过（jsonl 追加写可产生）
      }
      const content = typeof rec.content === "string" ? rec.content : "";
      const scene = typeof rec.scene_name === "string" ? rec.scene_name : "";
      if (!content.toLowerCase().includes(needle) && !scene.toLowerCase().includes(needle)) {
        continue;
      }
      matched.push({
        item: {
          id: typeof rec.id === "string" ? rec.id : "",
          type: typeof rec.type === "string" ? rec.type : undefined,
          priority: typeof rec.priority === "number" ? rec.priority : undefined,
          scene_name: scene || undefined,
          content,
          created_at: asIsoString(rec.createdAt),
          updated_at: asIsoString(rec.updatedAt),
          // 来源（2026-10-20）：L1 记录自带 sessionKey，逐条精确
          source: (typeof rec.sessionKey === "string" ? rec.sessionKey : "") || undefined,
          sourceLabel: typeof rec.sessionKey === "string" && rec.sessionKey
            ? sourceLabelOf(rec.sessionKey)
            : undefined,
        },
        key: l1SortKey(rec),
      });
    }
  }

  // ISO 字符串字典序即时间序（同格式）；localeCompare 降序 = 新 → 旧
  matched.sort((a, b) => b.key.localeCompare(a.key));
  const off = Number.isFinite(offset) && offset > 0 ? Math.trunc(offset) : 0;
  return { items: matched.slice(off, off + limit).map((m) => m.item), total: matched.length };
}

// ── 按 id 批量查 L1 记录（票13「判定审计」展开对比用）──
// 判定审计流水行点击展开时，需要「新记录 + 被合并目标」的原文对比。records jsonl
// 是 append-only 记录流（merge/update 的旧版本行仍在），同一 id 可能多行——
// 正序遍历、后写覆盖先写，最后命中的即最新版本。查不到的 id 直接缺席结果
// （调用方据此标注「已合并删除·待快照回查」，快照回查本期不实现）。
export function readL1ByIds(
  dataDir: string,
  ids: string[],
): Record<string, L1SearchResultItem> {
  const wanted = new Set(ids.map(String).filter(Boolean));
  const out: Record<string, L1SearchResultItem> = {};
  if (wanted.size === 0) return out;
  let files: string[];
  try {
    files = readdirSync(recordsDir(dataDir)).filter((f) => f.endsWith(".jsonl")).sort();
  } catch {
    return out; // records 目录尚不存在 = 无记录
  }
  for (const file of files) {
    const lines = readJsonlLines(join(recordsDir(dataDir), file));
    if (!lines) continue; // 单文件读取失败跳过
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue; // 半行/损坏行跳过
      }
      const id = typeof rec.id === "string" ? rec.id : "";
      if (!id || !wanted.has(id)) continue;
      out[id] = {
        id,
        type: typeof rec.type === "string" ? rec.type : undefined,
        priority: typeof rec.priority === "number" ? rec.priority : undefined,
        scene_name: typeof rec.scene_name === "string" ? rec.scene_name : undefined,
        content: typeof rec.content === "string" ? rec.content : "",
        created_at: asIsoString(rec.createdAt),
        updated_at: asIsoString(rec.updatedAt),
        source: (typeof rec.sessionKey === "string" ? rec.sessionKey : "") || undefined,
        sourceLabel:
          typeof rec.sessionKey === "string" && rec.sessionKey
            ? sourceLabelOf(rec.sessionKey)
            : undefined,
      };
    }
  }
  return out;
}

// ── 默认列表（无搜索词时的展示）：走 v2 query 端点（按时间倒序，带 offset/limit 分页）──
// 响应为 v2 信封 { code, message, data: { items|messages, total } }，此处解包归一为 items+total。

export interface ListGatewayOptions {
  limit: number;
  offset?: number;
  /** 可选时间下界（ISO UTC），透传 v2 query 的 time_start（实测过滤生效） */
  timeStart?: string;
  fetchImpl: typeof fetch;
}

interface V2Envelope<T> {
  code?: number;
  data?: T;
}

export async function listL1(
  gatewayBaseUrl: string,
  opts: ListGatewayOptions,
): Promise<{ items: Array<Record<string, unknown>>; total: number }> {
  const res = await opts.fetchImpl(`${gatewayBaseUrl}/v2/atomic/query`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...V2_HEADERS },
    body: JSON.stringify({ limit: opts.limit, offset: opts.offset ?? 0, ...(opts.timeStart ? { time_start: opts.timeStart } : {}) }),
    signal: AbortSignal.timeout(10_000), // overview/列表轮询依赖：网关挂死时快速降级而非悬空
  });
  if (!res.ok) throw new Error(`Gateway /v2/atomic/query -> HTTP ${res.status}`);
  const body = (await res.json()) as V2Envelope<{ items?: Array<Record<string, unknown>>; total?: number }>;
  const data = body.data ?? {};
  return { items: data.items ?? [], total: data.total ?? 0 };
}

export async function listL0(
  gatewayBaseUrl: string,
  opts: ListGatewayOptions,
): Promise<{ items: Array<Record<string, unknown>>; total: number }> {
  const res = await opts.fetchImpl(`${gatewayBaseUrl}/v2/conversation/query`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...V2_HEADERS },
    body: JSON.stringify({ limit: opts.limit, offset: opts.offset ?? 0 }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Gateway /v2/conversation/query -> HTTP ${res.status}`);
  const body = (await res.json()) as V2Envelope<{ messages?: Array<Record<string, unknown>>; total?: number }>;
  const data = body.data ?? {};
  return { items: data.messages ?? [], total: data.total ?? 0 };
}

// ── 管线实况统计（活地图数据地基）：L0/L1 全量计数走 v2 query 的 total（limit=1 廉价取回），
// L2/L3 磁盘直读。单项失败独立降级（L0/L1 → null，L2 → 0），绝不拖垮 /api/overview。
export interface PipelineStats {
  l0Count: number | null;
  l1Count: number | null;
  l2Count: number;
  /** 只读归档文件数（-archive.md / META archive:true），不计入 l2Count 与 sceneMax 计量 */
  l2ArchiveCount: number;
  /** 场景块上限（读 yaml memory.persona.maxScenes，缺省 15；触及即强制 MERGE、新主题无法建档） */
  sceneMax: number;
  l3UpdatedAt: string | null;
}

export async function readPipelineStats(
  gatewayBaseUrl: string,
  dataDir: string,
  fetchImpl: typeof fetch,
  yamlPath?: string,
): Promise<PipelineStats> {
  const [l0, l1] = await Promise.allSettled([
    listL0(gatewayBaseUrl, { limit: 1, fetchImpl }),
    listL1(gatewayBaseUrl, { limit: 1, fetchImpl }),
  ]);
  const personas = readPersonas(dataDir);
  // 场景块上限读 yaml 真值（2026-10-16 修：曾硬编码 15，yaml 改 20 后误报「已满」）；
  // 读不到/解析失败回落 15，绝不拖垮 /api/overview
  let sceneMax = DEFAULT_SCENE_MAX;
  if (yamlPath) {
    try {
      sceneMax = readSceneMax(yamlPath);
    } catch {
      /* 回落缺省 */
    }
  }
  // 场景计数（2026-11-19 归档计数补丁）：活动场景与只读归档分开，
  // 归档不参与 maxScenes 计量（否则归档层拨 on 后误报「已满」）。
  const sceneCounts = countSceneBlocks(dataDir);
  return {
    l0Count: l0.status === "fulfilled" ? l0.value.total : null,
    l1Count: l1.status === "fulfilled" ? l1.value.total : null,
    l2Count: sceneCounts.active,
    l2ArchiveCount: sceneCounts.archive,
    sceneMax,
    l3UpdatedAt: personas[0]?.mtime ?? null,
  };
}
