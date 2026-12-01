// ZCode 本地用量只读查询（自 quota-tool/local_usage.mjs 以 TS 重新落盘，口径与其一致）：
// input_tokens 已含 cache_read；轮数一律 count(distinct turn_id)；上下文水位取最近一次
// completed 请求的 input_tokens（不能用 max：会话压缩后需回落）；时间字段为 epoch 毫秒。
// dbPath 可注入（测试 seam）；默认读本机 ZCode 活动库（只读打开，零写入）。
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export const DEFAULT_DB_PATH = join(homedir(), ".zcode", "cli", "db", "db.sqlite");
const CONTEXT_WINDOW_FALLBACK = 1_000_000; // 第三方模型无目录查表，spec 定为 1M 兜底并标注
const SESSION_ACTIVE_MS = 30 * 60 * 1000; // 与 zusage 一致：30 分钟内有请求视为活跃

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

function openReadOnly(dbPath: string): DatabaseSync | null {
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null; // 文件缺失/WAL shm 不可用：走空态，不崩进程
  }
}

// ZCode 厂商 id→名称映射：**两个**来源（显示名的权威来源是 ①）。
//   ① provider_config.json → config.providerConfigRules.providerRules[]
//      的 { providerId, providerName }（ZCode 的 provider 登记处，带 providerOrder；
//      StepFun-1/2、OpenCode Zen Free 等**只**登记在这里）。
//      2026-10-22 补读：此前只读 ②，导致本地用量表把 provider 显示成裸 id
//      （new-provider-2 / new-provider-3 / zen-free-relay）。
//   ② config.json 的 provider 段（单数、以 id 为键）：builtin:* 与命名 provider。
// dataBaseDir 可能被改到 home 之外，先读 ~/.zcode/v2/setting.json 推导；只取 id→name，
// 该文件其余字段（含 apiKey）不进内存不外传。60s 缓存。
const PROVIDER_NAME_TTL = 60_000;
let providerNameCache = { at: 0, map: new Map<string, string>() };

// 账号直连型 id 不在 config.json 的 provider 段，静态补充；未知 id 前端回退显示原始值。
// `account:bigmodel-*` 是**账户** id（provider_config.json 里 providerName 为 null），
// 后两条按账户 id 语义派生（offpeak-idle＝闲时计划、highspeed-card＝高速卡），
// 非厂商官方产品名；要改称谓直接改这里。
const PROVIDER_NAME_FALLBACK: Record<string, string> = {
  "account:bigmodel-individual-coding-plan": "BigModel 个人 Coding Plan",
  "account:bigmodel-start-plan": "BigModel Coding Plan",
  "account:bigmodel-offpeak-idle-plan": "BigModel 闲时计划",
  "account:bigmodel-highspeed-card": "BigModel 高速卡",
};

/**
 * 从 ZCode 的 provider 配置文件解析 id→显示名（纯函数，便于单测）。
 * 支持两种形状：①provider_config.json 的 providerConfigRules.providerRules[];
 * ②config.json 的 provider 字典。①优先于②；providerName 为 null/空名一律跳过
 * （账户 id 的显示名走 PROVIDER_NAME_FALLBACK）。
 */
export function parseProviderNames(doc: unknown): Map<string, string> {
  const map = new Map<string, string>();
  if (!doc || typeof doc !== "object") return map;
  const d = doc as {
    config?: { providerConfigRules?: { providerRules?: Array<{ providerId?: unknown; providerName?: unknown }> } };
    provider?: Record<string, { name?: unknown } | string>;
  };
  const rules = d.config?.providerConfigRules?.providerRules;
  if (Array.isArray(rules)) {
    for (const r of rules) {
      const id = typeof r?.providerId === "string" ? r.providerId : "";
      const name = typeof r?.providerName === "string" ? r.providerName.trim() : "";
      if (id && name) map.set(id, name);
    }
  }
  const prov = d.provider;
  if (prov && typeof prov === "object") {
    for (const [id, v] of Object.entries(prov)) {
      if (map.has(id)) continue;
      const raw = typeof v === "string" ? v : typeof v?.name === "string" ? v.name : "";
      if (id && raw.trim()) map.set(id, raw.trim());
    }
  }
  return map;
}

/** 显示名取用顺序：权威映射 → 兜底表 → null（前端退回显示原始 id） */
export function providerDisplayName(
  id: string,
  names: Map<string, string>,
  fallback: Record<string, string> = PROVIDER_NAME_FALLBACK,
): string | null {
  return names.get(id) ?? fallback[id] ?? null;
}

/** ZCode 配置目录候选：dataBaseDir 优先，其次 home */
function providerConfigDirs(): string[] {
  const home = homedir();
  const dirs: string[] = [];
  try {
    const setting = JSON.parse(readFileSync(join(home, ".zcode", "v2", "setting.json"), "utf-8")) as {
      dataBaseDir?: string;
      settings?: { dataBaseDir?: string };
    };
    const base = setting?.dataBaseDir ?? setting?.settings?.dataBaseDir;
    if (base) dirs.push(join(base, ".zcode", "v2"));
  } catch {
    /* setting.json 不存在或无 dataBaseDir，用默认候选 */
  }
  dirs.push(join(home, ".zcode", "v2"));
  return dirs;
}

export function loadProviderNames(): Map<string, string> {
  if (Date.now() - providerNameCache.at < PROVIDER_NAME_TTL) return providerNameCache.map;
  const map = new Map<string, string>();
  for (const dir of providerConfigDirs()) {
    for (const file of ["provider_config.json", "config.json"]) {
      try {
        const parsed = parseProviderNames(JSON.parse(readFileSync(join(dir, file), "utf-8")));
        for (const [id, name] of parsed) {
          if (!map.has(id)) map.set(id, name); // 先命中的来源优先（dataBaseDir 在前）
        }
      } catch {
        /* 文件不存在或损坏：跳过，继续下一个候选 */
      }
    }
  }
  providerNameCache = { at: Date.now(), map };
  return map;
}

export interface LocalUsageResult {
  ok: boolean;
  reason?: string;
  error?: string;
  dbPath?: string;
  updatedAt?: string;
  rangeDays?: number;
  contextWindow?: number;
  contextWindowFallback?: boolean;
  /**
   * 已完成请求汇总——随统计窗口（range=1|7|30|all）切换，与 models/tools/sessions
   * 同一口径（completed_at >= 窗界，全期不加过滤）。2026-09-29 前该字段固定当日
   * 口径（between 今日零点~+24h），卡片标题写死 "Today"，与页面其余窗口口径不齐。
   */
  window?: { requests: number; input: number; output: number; cacheRead: number; total: number };
  sessions?: Array<{
    sid: string;
    title: string;
    directory: string;
    requests: number;
    input: number;
    output: number;
    total: number;
    lastActive: number;
  }>;
  current?: {
    sid?: string;
    title?: string;
    directory?: string;
    requests: number;
    input: number;
    output: number;
    total: number;
    ctxInput: number;
    turns: number;
    active: boolean;
    lastActive?: number;
  } | null;
  speed?: { model: string; output: number; tps: number; ttftMs: number; completedAt: number } | null;
  models?: Array<{
    provider: string;
    providerName: string | null;
    model: string;
    requests: number;
    input: number;
    /** 缓存读（cache_read_input_tokens 之和；已含在 input 口径内） */
    cacheRead: number;
    /** 缓存写（cache_creation_input_tokens 之和；anthropic 族计费口径） */
    cacheWrite: number;
    output: number;
    total: number;
  }>;
  tools?: { allTime: { calls: number; errors: number }; window: Array<{ name: string; calls: number; errors: number; durationMs: number }> };
}

export function getLocalUsage(rangeDays = 7, dbPath = DEFAULT_DB_PATH): LocalUsageResult {
  if (!existsSync(dbPath)) return { ok: false, reason: "db-not-found", dbPath };
  let con: DatabaseSync | null = null;
  try {
    con = openReadOnly(dbPath);
    if (!con) return { ok: false, reason: "db-unavailable", dbPath };
    return collect(con, rangeDays);
  } catch (e) {
    return { ok: false, reason: "db-error", error: String(e instanceof Error ? e.message : e).slice(0, 200) };
  } finally {
    try {
      con?.close();
    } catch {
      /* 已只读 */
    }
  }
}

function collect(con: DatabaseSync, rangeDays: number): LocalUsageResult {
  const now = Date.now();
  const d0 = dayStart(new Date(now));
  // 统计窗口（日历语义，含今日）：1=当日（今日零点起），N=近 N 个自然日，
  // 0=全期合计（不加时间过滤；URL 侧由 range=all 表达，见 router）
  let startMs = 0;
  if (rangeDays === 1) {
    startMs = d0;
  } else if (rangeDays > 1) {
    startMs = d0 - (rangeDays - 1) * 86400e3;
  }

  // 已完成请求汇总：与 sessions/models 同一窗界（startMs=0 即全期，不加过滤）
  const t = con
    .prepare(
      `select count(*) as requests, coalesce(sum(input_tokens),0) as input,
              coalesce(sum(output_tokens),0) as output,
              coalesce(sum(cache_read_input_tokens),0) as cacheRead,
              coalesce(sum(computed_total_tokens),0) as total
       from model_usage where status='completed' and completed_at >= ?`,
    )
    .get(startMs) as { requests: number; input: number; output: number; cacheRead: number; total: number };

  // 会话排行随统计窗口（1/7/30/全期）；startMs=0 时等价于不加过滤
  const sessions = con
    .prepare(
      `select m.session_id as sid, coalesce(s.title,'(无标题)') as title,
              coalesce(s.directory,'') as directory,
              count(m.id) as requests, coalesce(sum(m.input_tokens),0) as input,
              coalesce(sum(m.output_tokens),0) as output,
              coalesce(sum(m.computed_total_tokens),0) as total,
              max(m.completed_at) as lastActive
       from model_usage m left join session s on s.id = m.session_id
       where m.status='completed' and m.completed_at >= ?
       group by m.session_id order by total desc`,
    )
    .all(startMs) as Array<{ sid: string; title: string; directory: string; requests: number; input: number; output: number; total: number; lastActive: number }>;

  const cur = con
    .prepare("select session_id as sid, max(completed_at) as m from model_usage group by session_id order by m desc limit 1")
    .get() as { sid: string; m: number } | undefined;

  let current: LocalUsageResult["current"] = null;
  let speed: LocalUsageResult["speed"] = null;
  if (cur?.sid) {
    const sid = cur.sid;
    const srow = con.prepare("select title, directory from session where id=?").get(sid) as
      | { title: string; directory: string }
      | undefined;
    const u = con
      .prepare(
        `select count(*) as requests, coalesce(sum(input_tokens),0) as input,
                coalesce(sum(output_tokens),0) as output,
                coalesce(sum(computed_total_tokens),0) as total,
                (select m2.input_tokens from model_usage m2
                  where m2.session_id = m.session_id and m2.status = 'completed'
                  order by m2.completed_at desc, m2.id desc limit 1) as ctxInput,
                count(distinct turn_id) as turns
         from model_usage m where m.session_id=? and status='completed'`,
      )
      .get(sid) as { requests: number; input: number; output: number; total: number; ctxInput: number | null; turns: number };
    current = {
      sid,
      title: srow?.title ?? "(无标题)",
      directory: srow?.directory ?? "",
      requests: u.requests,
      input: u.input,
      output: u.output,
      total: u.total,
      ctxInput: u.ctxInput ?? 0,
      turns: u.turns,
      active: now - cur.m < SESSION_ACTIVE_MS,
      lastActive: cur.m,
    };

    const last = con
      .prepare(
        `select duration_ms, completed_at, turn_id, model_id, output_tokens, first_token_at
         from model_usage where session_id=? and status='completed'
         order by completed_at desc limit 1`,
      )
      .get(sid) as { duration_ms: number; completed_at: number; turn_id: string; model_id: string; output_tokens: number; first_token_at: number | null };
    if (last) {
      let genMs: number | null = null;
      if (last.first_token_at && last.completed_at > last.first_token_at) genMs = last.completed_at - last.first_token_at;
      else if (last.duration_ms) genMs = last.duration_ms;
      let ttftMs = 0;
      try {
        const ttftRow = con
          .prepare(
            `select coalesce(time_to_first_token_ms,0) as ttftMs from turn_usage
             where session_id=? and turn_id=? and status='completed'`,
          )
          .get(sid, last.turn_id) as { ttftMs: number } | undefined;
        ttftMs = ttftRow?.ttftMs ?? 0;
      } catch {
        /* turn_usage 缺失/损坏时容忍：ttft 置 0，不影响其余字段 */
      }
      speed = {
        model: last.model_id,
        output: last.output_tokens || 0,
        tps: genMs ? Math.round(((last.output_tokens || 0) / genMs) * 1000 * 10) / 10 : 0,
        ttftMs,
        completedAt: last.completed_at,
      };
    }
  }

  const providerNames = loadProviderNames();
  const models = (
    con
      .prepare(
        `select provider_id as provider, model_id as model, count(*) as requests,
                coalesce(sum(input_tokens),0) as input, coalesce(sum(output_tokens),0) as output,
                coalesce(sum(cache_read_input_tokens),0) as cacheRead,
                coalesce(sum(cache_creation_input_tokens),0) as cacheWrite,
                coalesce(sum(computed_total_tokens),0) as total
         from model_usage where status='completed' and completed_at >= ?
         group by provider_id, model_id order by total desc`,
      )
      .all(startMs) as Array<{ provider: string; model: string; requests: number; input: number; cacheRead: number; cacheWrite: number; output: number; total: number }>
  ).map((r) => ({ ...r, providerName: providerDisplayName(r.provider, providerNames) }));

  const toolAll = con
    .prepare(
      `select count(*) as calls, coalesce(sum(case when status='error' then 1 else 0 end),0) as errors from tool_usage`,
    )
    .get() as { calls: number; errors: number };
  const toolWindow = con
    .prepare(
      `select tool_name as name, count(*) as calls,
              coalesce(sum(case when status='error' then 1 else 0 end),0) as errors,
              coalesce(sum(duration_ms),0) as durationMs
       from tool_usage where started_at >= ?
       group by tool_name order by calls desc`,
    )
    .all(startMs) as Array<{ name: string; calls: number; errors: number; durationMs: number }>;

  return {
    ok: true,
    updatedAt: new Date().toISOString(),
    rangeDays,
    contextWindow: CONTEXT_WINDOW_FALLBACK,
    contextWindowFallback: true,
    window: { requests: t.requests, input: t.input, output: t.output, cacheRead: t.cacheRead, total: t.total },
    sessions,
    current,
    speed,
    models,
    tools: { allTime: { calls: toolAll.calls, errors: toolAll.errors }, window: toolWindow },
  };
}

export interface WorkspaceResult {
  ok: boolean;
  reason?: string;
  error?: string;
  dbPath?: string;
  matched?: boolean;
  query?: string;
  existingWorkspaces?: Array<{ directory: string; n: number }>;
  matchedDirs?: string[];
  mainCount?: number;
  subCount?: number;
  span?: { first: number | null; last: number | null };
  requests?: { main: number; sub: number; total: number };
  input?: number;
  cacheRead?: number;
  output?: number;
  total?: number;
  sessions?: Array<{ sid: string; title: string; kind: "main" | "sub"; requests: number; total: number; lastActive: number }>;
  models?: Array<{ model: string; requests: number; input: number; output: number; total: number }>;
}

// workspace 聚合（口径照抄上游 zusage.py render_workspace：主会话按目录圈定、
// 子代理仅经 parent_id 归并——子代理会话 directory 与主会话相同，按目录直聚
// 会主/子双计；与上游唯一差异=匹配只做子串、不做首字母缩写）
export function getWorkspaceUsage(kw: string, dbPath = DEFAULT_DB_PATH): WorkspaceResult {
  if (!existsSync(dbPath)) return { ok: false, reason: "db-not-found", dbPath };
  let con: DatabaseSync | null = null;
  try {
    con = openReadOnly(dbPath);
    if (!con) return { ok: false, reason: "db-unavailable", dbPath };
    return collectWorkspace(con, String(kw ?? "").trim());
  } catch (e) {
    return { ok: false, reason: "db-error", error: String(e instanceof Error ? e.message : e).slice(0, 200) };
  } finally {
    try {
      con?.close();
    } catch {
      /* 已只读 */
    }
  }
}

function collectWorkspace(con: DatabaseSync, kw: string): WorkspaceResult {
  const dirs = con
    .prepare("select directory, count(*) as n from session where directory like ? collate nocase group by directory order by n desc")
    .all(`%${kw}%`) as Array<{ directory: string; n: number }>;
  if (!dirs.length) {
    const existing = con
      .prepare("select directory, count(*) as n from session group by directory order by n desc limit 10")
      .all() as Array<{ directory: string; n: number }>;
    return { ok: true, matched: false, query: kw, existingWorkspaces: existing };
  }

  const dirNames = dirs.map((d) => d.directory);
  const qd = dirNames.map(() => "?").join(",");
  const mains = con
    .prepare(`select id, title from session where directory in (${qd}) and parent_id is null and id not like 'sess_subagent%'`)
    .all(...dirNames) as Array<{ id: string; title: string }>;
  const mainIds = mains.map((m) => m.id);

  let subs: Array<{ id: string; title: string; parent_id: string }> = [];
  if (mainIds.length) {
    const qm = mainIds.map(() => "?").join(",");
    subs = con.prepare(`select id, title, parent_id from session where parent_id in (${qm})`).all(...mainIds) as typeof subs;
  }
  const allIds = [...new Set([...mainIds, ...subs.map((s) => s.id)])];

  const per = new Map<string, { n: number; input: number; output: number; cacheRead: number; total: number; firstAt: number | null; lastAt: number | null }>();
  if (allIds.length) {
    const qa = allIds.map(() => "?").join(",");
    const rows = con
      .prepare(
        `select session_id as sid, count(*) as n,
                coalesce(sum(input_tokens),0) as input,
                coalesce(sum(output_tokens),0) as output,
                coalesce(sum(cache_read_input_tokens),0) as cacheRead,
                coalesce(sum(computed_total_tokens),0) as total,
                min(completed_at) as firstAt, max(completed_at) as lastAt
         from model_usage where status='completed' and session_id in (${qa})
         group by session_id`,
      )
      .all(...allIds) as Array<{ sid: string; n: number; input: number; output: number; cacheRead: number; total: number; firstAt: number | null; lastAt: number | null }>;
    for (const r of rows) per.set(r.sid, r);
  }

  const subIds = subs.map((s) => s.id);
  const agg = (ids: string[]) => {
    const rows = ids.map((i) => per.get(i)).filter((r): r is NonNullable<typeof r> => !!r);
    return {
      requests: rows.reduce((a, r) => a + r.n, 0),
      input: rows.reduce((a, r) => a + r.input, 0),
      output: rows.reduce((a, r) => a + r.output, 0),
      cacheRead: rows.reduce((a, r) => a + r.cacheRead, 0),
      total: rows.reduce((a, r) => a + r.total, 0),
    };
  };
  const tm = agg(mainIds);
  const ts = agg(subIds);
  const ta = agg(allIds);

  const mainSet = new Set(mainIds);
  const sessionRows = allIds
    .map((i) => {
      const r = per.get(i);
      if (!r) return null;
      const isMain = mainSet.has(i);
      const meta = isMain ? mains.find((m) => m.id === i) : subs.find((s) => s.id === i);
      return {
        sid: i,
        title: meta?.title ?? "(无标题)",
        kind: (isMain ? "main" : "sub") as "main" | "sub",
        requests: r.n,
        total: r.total,
        lastActive: r.lastAt ?? 0,
      };
    })
    .filter((r): r is NonNullable<typeof r> => !!r)
    .sort((a, b) => b.total - a.total)
    .slice(0, 15);

  let models: WorkspaceResult["models"] = [];
  if (allIds.length) {
    const qa = allIds.map(() => "?").join(",");
    models = con
      .prepare(
        `select model_id as model, count(*) as requests,
                coalesce(sum(input_tokens),0) as input, coalesce(sum(output_tokens),0) as output,
                coalesce(sum(computed_total_tokens),0) as total
         from model_usage where status='completed' and session_id in (${qa})
         group by model_id order by total desc limit 10`,
      )
      .all(...allIds) as WorkspaceResult["models"];
  }

  const times = [...per.values()].map((r) => r.lastAt).filter((v): v is number => !!v);
  const firsts = [...per.values()].map((r) => r.firstAt).filter((v): v is number => !!v);

  return {
    ok: true,
    matched: true,
    query: kw,
    matchedDirs: dirNames,
    mainCount: mainIds.length,
    subCount: subs.length,
    span: { first: firsts.length ? Math.min(...firsts) : null, last: times.length ? Math.max(...times) : null },
    requests: { main: tm.requests, sub: ts.requests, total: ta.requests },
    input: ta.input,
    cacheRead: ta.cacheRead,
    output: ta.output,
    total: ta.total,
    sessions: sessionRows,
    models,
  };
}
