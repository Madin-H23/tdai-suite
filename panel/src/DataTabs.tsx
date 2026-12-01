import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fmtBj as fmt, yearOf } from "./time.js";
import { emptyReasonLabel, isEmptyFailure, deadErrorLabel } from "./lib/distillReason.js";
import { layerErrorAttribution } from "./lib/errorRow.js";
import { sourceBadgeClass } from "./lib/sourceBadge.js";
import { parseSceneContent, splitSummaryEntries, utcMarkersToBj, sceneCardTone } from "./lib/scene.js";
import { sortScenes, parseSceneSortKey, SCENE_SORT_LABELS, type SceneSortKey, filterScenesByKind, parseSceneKindFilter, SCENE_KIND_LABELS, type SceneKindFilter, countScenesByKind } from "./lib/sceneSort.js";

const TABS = ["L3 画像", "L2 场景块", "L1 记录", "L0 对话", "最近蒸馏", "未蒸馏", "蒸馏记录", "判定审计"] as const;
export type PanelTab = (typeof TABS)[number];

// 各 Tab 简述：这一层是什么、存什么数据（文案对应 MemoryCore 真实分层语义）
const TAB_INFO: Record<PanelTab, string> = {
  "L3 画像": "L3 = 长期画像。系统跨会话对你的整体认知：核心原型、长期偏好、交互协议。由 L2 场景每 50 轮低频合成一次，此处直读 persona.md 原文。",
  "L2 场景块": "L2 = 场景块。按主题（技术研究 / 副业 / 学习…）组织的阶段性总结，由 L1 记忆延迟合并产出（L1 完成后 90s），是 L3 画像的原料。",
  "L1 记录": "L1 = 原子记忆。从对话中提取的单条事实 / 偏好 / 约定（带类型与优先级标注），是关键词检索 recall 的主要数据源。",
  "L0 对话": "L0 = 原始对话。每轮对话的原文落库（按日 jsonl 存储），是 L1 提取的原料；可按关键词回查历史对话原文。正文里带 Z 的 UTC 时间标记按北京时间显示（存储仍为原文）。",
  "最近蒸馏": "最近一轮 L1 提取的产出明细。读取 gateway 日志中最近一条 Extraction complete 的时间窗，展示该时间点之后新产出的记忆。",
  "未蒸馏": "已捕获（L0）但尚未被蒸馏成 L1 记忆的对话轮。每累计 everyN 轮自动触发一次蒸馏；也可在上方手动触发。",
  "蒸馏记录": "最近蒸馏轮次历史（成功/空产出/延后重试）与 L1/L2/L3 分层错误。数据来自 gateway 日志尾解析 + worker 计数——管线停摆/上游不可用在此可见。",
  // 票13：判定审计 = L1 查重「合并/更新决策」的误合观测面（金标难负例条件误合 60%，
  // D2 重复率只测漏合方向，merge/update 静默误合此前不可回溯）
  "判定审计": "L1 查重判定审计（误合观测）：合并/更新决策流水（新记录 → 被合并目标，行展开新旧原文对比）+ 拦截与异常事件（fallback 免检=查重空转、指纹同文拦截）+ 今日/累计 KPI。数据来自 gateway 日志的判定锚点（只读当前日志窗口，轮转后历史不可见，审计历史覆盖由审计快照后续接入）。只读展示，不做编辑/回滚。",
};

interface L1Item {
  id: string;
  type?: string;
  content: string;
  created_at?: string;
  updated_at?: string;
}

interface L0Item {
  id: string;
  session_id?: string;
  /** 会话名（服务端读本机库 session 表注名）；库里无此 id 时缺省 */
  sessionTitle?: string;
  role?: string;
  content: string;
  timestamp?: number;
}

// 搜索态双形态：L0 走 Gateway 返回格式化文本（results），L1 直读 records 返回结构化
// items（含时间戳，服务端已按时间倒序）——按响应形状自动选渲染方式。
// offset=当前搜索结果页的起始下标（分页用，与列表态分页同构）。
type ListState<T> =
  | { kind: "idle" }
  | { kind: "list"; loading: boolean; items: T[]; total: number; error?: string }
  | { kind: "search"; loading: boolean; results?: string; items?: T[]; total: number; offset: number; error?: string };

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data as T;
}

// 时间显示统一走 src/time.ts 的 fmtBj（北京时间，精确到秒）

/* 类型/角色徽章（dense-dashboard Color：状态/类别色只上文字，徽章底保持中性） */
const TYPE_COLORS: Record<string, string> = {
  instruction: "bg-panel-2 text-phos",
  persona: "bg-panel-2 text-violet",
  episodic: "bg-panel-2 text-warn",
};

const ROLE_COLORS: Record<string, string> = {
  user: "bg-panel-2 text-phos",
  assistant: "bg-panel-2 text-ink",
};

/**
 * 来源徽标（2026-10-20，2026-10-22 改色）：会话来源客户端。
 * ZCode=品红（pink）、DSH=蓝（blue）、未知 key 原样显示、中性灰底。
 * 三处共用（蒸馏记录 / L0 对话 / L1 记录），避免各写一套颜色。
 */
function SourceBadge({ label, source }: { label?: string; source?: string }) {
  const text = label && label !== "—" ? label : "—";
  const cls = sourceBadgeClass(text);
  return (
    <span
      className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${cls}`}
      title={source ? `来源 sessionKey：${source}` : "来源未知（旧日志/记录无 sessionKey）"}
    >
      {text}
    </span>
  );
}

function SearchBox({ onSearch, busy }: { onSearch: (q: string) => void; busy: boolean }) {
  const [q, setQ] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (q.trim()) onSearch(q.trim());
      }}
      className="flex gap-2"
    >
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="输入关键词搜索…"
        className="flex-1 rounded-lg bg-panel ring-1 ring-line px-3 py-2 text-sm"
      />
      <button
        type="submit"
        disabled={busy || !q.trim()}
        className="rounded-lg bg-phos px-4 py-2 text-sm font-medium text-bg hover:opacity-90 disabled:opacity-50"
      >
        {busy ? "搜索中…" : "搜索"}
      </button>
    </form>
  );
}

function RefreshButton({ onClick, busy }: { onClick: () => void; busy?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={busy}
      className="rounded-md px-3 py-1 text-xs ring-1 ring-line text-ink enabled:hover:bg-panel-2 disabled:opacity-50"
    >
      {busy ? "刷新中…" : "↻ 刷新"}
    </button>
  );
}

// 记忆/对话条目卡片列表：默认列表与结构化搜索结果共用（类型徽章 + 时间 + 内容折叠）
function ItemCards({
  items,
  renderItem,
  expanded,
  setExpanded,
}: {
  items: Array<Record<string, unknown>>;
  renderItem: (item: Record<string, unknown>) => React.ReactNode;
  expanded: string | null;
  setExpanded: (id: string | null) => void;
}) {
  return (
    <div className="space-y-2">
      {items.map((it, idx) => {
        const id = String(it.id ?? "");
        const key = `${id}-${idx}`; // jsonl 记录流可能出现同 id 多版本行
        const open = expanded === key;
        return (
          <div key={key} className="rounded-lg bg-panel ring-1 ring-line">
            <button
              onClick={() => setExpanded(open ? null : key)}
              className="w-full px-4 py-3 text-left text-sm hover:bg-row-hover transition-colors duration-[80ms]"
            >
              {renderItem(it)}
              {/* 内容里的 UTC 时间标记转北京（10-23 全局统一）：年份锚点取记录自身
                  的 updated_at（跨年批次时月日归属正确） */}
              <div className={`mt-1 text-ink ${open ? "" : "line-clamp-2"}`}>
                {utcMarkersToBj(
                  String(it.content ?? ""),
                  yearOf((it.updated_at as string | undefined) ?? (it.created_at as string | undefined)),
                )}
              </div>
            </button>
          </div>
        );
      })}
      {items.length === 0 && <div className="text-sm text-ink-lo">无结果</div>}
    </div>
  );
}

function ListGatewayTab({
  listEndpoint,
  searchEndpoint,
  searchPlaceholder,
  searchNote,
  renderItem,
  registerRefresh,
}: {
  listEndpoint: "/api/data/l1-list" | "/api/data/l0-list";
  searchEndpoint: "/api/data/l1-search" | "/api/data/l0-search";
  searchPlaceholder: string;
  /** 结构化搜索结果的说明后缀（各 Tab 语义不同：L1 为记录流含历史版本，L0 即对话原文） */
  searchNote: string;
  renderItem: (item: Record<string, unknown>) => React.ReactNode;
  /** 向父级注册本 Tab 的刷新函数（顶栏 ↻ 分发用；卸载时注销） */
  registerRefresh?: (fn: (() => void) | null) => void;
}) {
  const PAGE = 20;
  const [st, setSt] = useState<ListState<Record<string, unknown>>>({ kind: "list", loading: true, items: [], total: 0 });
  const [offset, setOffset] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  // 当前搜索词（翻页时按同一关键词重新查询，不带表单状态）
  const [searchQ, setSearchQ] = useState("");
  // 过期守卫：列表/搜索慢响应返回时若用户已发起更新的请求，旧响应必须丢弃，
  // 否则会覆盖新状态（点「返回默认列表」后被旧搜索结果顶掉等）
  const seqRef = useRef(0);

  const loadList = useCallback(async (off: number) => {
    const seq = ++seqRef.current;
    setSt({ kind: "list", loading: true, items: [], total: 0 });
    try {
      const r = await postJson<{ items: Array<Record<string, unknown>>; total: number }>(listEndpoint, { limit: PAGE, offset: off });
      if (seq !== seqRef.current) return;
      setSt({ kind: "list", loading: false, items: r.items, total: r.total });
      setOffset(off);
    } catch (e) {
      if (seq !== seqRef.current) return;
      setSt({ kind: "list", loading: false, items: [], total: 0, error: e instanceof Error ? e.message : String(e) });
    }
  }, [listEndpoint]);

  // 打开 Tab 即拉默认列表（与 L2/L3 直读展示行为对齐）
  useEffect(() => {
    void loadList(0);
  }, [loadList]);

  // 顶栏 ↻ 分发注册
  useEffect(() => {
    registerRefresh?.(() => void loadList(0));
    return () => registerRefresh?.(null);
  }, [registerRefresh, loadList]);

  // 搜索（含翻页）：off=0 为新搜索，>0 为同词翻页；过期守卫同列表
  async function search(q: string, off = 0) {
    const seq = ++seqRef.current;
    setSearchQ(q);
    setSt({ kind: "search", loading: true, total: 0, offset: off });
    try {
      const r = await postJson<{ results?: string; items?: Array<Record<string, unknown>>; total: number }>(
        searchEndpoint,
        { query: q, limit: PAGE, offset: off },
      );
      if (seq !== seqRef.current) return;
      setSt({ kind: "search", loading: false, results: r.results, items: r.items, total: r.total, offset: off });
    } catch (e) {
      if (seq !== seqRef.current) return;
      setSt({ kind: "search", loading: false, total: 0, offset: off, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <SearchBox onSearch={search} busy={st.kind === "search" && st.loading} />
        <RefreshButton onClick={() => void loadList(0)} busy={st.kind === "list" && st.loading} />
      </div>
      <div className="text-xs text-ink-lo">
        {searchPlaceholder}
        {st.kind === "search" && (
          <>
            {" · "}
            <button onClick={() => void loadList(0)} className="text-phos hover:underline">
              返回默认列表
            </button>
          </>
        )}
      </div>

      {st.kind === "search" ? (
        <>
          {st.error && <div className="rounded-lg bg-alert-soft ring-1 ring-alert/40 p-3 text-sm">{st.error}</div>}
          {st.loading && <div className="text-sm text-ink-lo">搜索中…</div>}
          {!st.loading && !st.error && st.items !== undefined && (
            <>
              <div className="text-xs text-ink-lo">共 {st.total} 条匹配（{searchNote}）</div>
              <ItemCards items={st.items} renderItem={renderItem} expanded={expanded} setExpanded={setExpanded} />
              {st.total > PAGE && (
                <div className="flex items-center justify-between text-xs text-ink-lo">
                  <button
                    onClick={() => void search(searchQ, Math.max(0, st.offset - PAGE))}
                    disabled={st.offset === 0}
                    className="rounded-md px-2 py-1 ring-1 ring-line enabled:hover:bg-panel-2 disabled:opacity-50"
                  >
                    上一页
                  </button>
                  <span>
                    第 {st.offset / PAGE + 1} 页 / 共 {Math.ceil(st.total / PAGE)} 页
                  </span>
                  <button
                    onClick={() => void search(searchQ, st.offset + PAGE)}
                    disabled={st.offset + PAGE >= st.total}
                    className="rounded-md px-2 py-1 ring-1 ring-line enabled:hover:bg-panel-2 disabled:opacity-50"
                  >
                    下一页
                  </button>
                </div>
              )}
            </>
          )}
          {!st.loading && !st.error && st.items === undefined && (
            <div className="rounded-lg bg-panel ring-1 ring-line p-4">
              <div className="text-xs text-ink-lo mb-2">共 {st.total} 条结果</div>
              <pre className="whitespace-pre-wrap text-sm font-sans">{st.results || "（无结果）"}</pre>
            </div>
          )}
        </>
      ) : st.kind === "list" ? (
        <>
          {st.error && <div className="rounded-lg bg-alert-soft ring-1 ring-alert/40 p-3 text-sm">{st.error}</div>}
          {st.loading && <div className="text-sm text-ink-lo">加载列表中…</div>}
          {!st.loading && !st.error && (
            <>
              <div className="text-xs text-ink-lo">最近 {st.items.length} 条 / 共 {st.total} 条（按时间倒序）</div>
              <ItemCards items={st.items} renderItem={renderItem} expanded={expanded} setExpanded={setExpanded} />
              {st.total > PAGE && (
                <div className="flex items-center justify-between text-xs text-ink-lo">
                  <button
                    onClick={() => void loadList(Math.max(0, offset - PAGE))}
                    disabled={offset === 0}
                    className="rounded-md px-2 py-1 ring-1 ring-line enabled:hover:bg-panel-2 disabled:opacity-50"
                  >
                    上一页
                  </button>
                  <span>
                    第 {offset / PAGE + 1} 页 / 共 {Math.ceil(st.total / PAGE)} 页
                  </span>
                  <button
                    onClick={() => void loadList(offset + PAGE)}
                    disabled={offset + PAGE >= st.total}
                    className="rounded-md px-2 py-1 ring-1 ring-line enabled:hover:bg-panel-2 disabled:opacity-50"
                  >
                    下一页
                  </button>
                </div>
              )}
            </>
          )}
        </>
      ) : null}
    </div>
  );
}

interface LayerInfo {
  model: string;
  maxTokens: number;
  disableThinking: boolean;
}

export default function DataTabs({ tab, onTabChange, allowedTabs }: { tab: PanelTab; onTabChange: (t: PanelTab) => void; /** 2026-10-30：页签白名单（记忆面板瘦身——蒸馏记录/判定审计迁往记忆观测台后，由 MemoryPage 传入不含二者的子集） */ allowedTabs?: readonly PanelTab[] }) {
  const [personas, setPersonas] = useState<Array<{ profile: string; content: string; mtime: string }> | null>(null);
  const [scenes, setScenes] = useState<Array<{ profile: string; file: string; content: string; mtime: string }> | null>(null);
  const [filter, setFilter] = useState("");
  // L2 场景块排序（2026-11-05 用户需求）：键持久化本机；非法值回落 default
  const [sceneSort, setSceneSort] = useState<SceneSortKey>(() => parseSceneSortKey(localStorage.getItem("d_scene_sort")));
  // L2 场景块分类筛选（2026-11-19 用户要求）：全部/活动/归档，与排序正交可叠加；键持久化本机
  const [sceneKind, setSceneKind] = useState<SceneKindFilter>(() => parseSceneKindFilter(localStorage.getItem("d_scene_kind")));
  const [openScene, setOpenScene] = useState<string | null>(null);
  const [refreshingFiles, setRefreshingFiles] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [filesErr, setFilesErr] = useState<string | null>(null);
  // L1/L0 Tab 的刷新函数由子组件注册上来（顶栏 ↻ 不再对这两页失效）
  const listRefreshRef = useRef<(() => void) | null>(null);
  const registerListRefresh = useCallback((fn: (() => void) | null) => {
    listRefreshRef.current = fn;
  }, []);
  // Tab 切换时内容高度变化会触发浏览器滚动钳制/锚定（用户实测切 Tab 回到页面顶部），
  // 这里记住切换前滚动位置，DOM 提交后立即恢复。
  const scrollYBeforeSwitch = useRef(0);

  useLayoutEffect(() => {
    window.scrollTo(0, scrollYBeforeSwitch.current);
  }, [tab]);

  function loadPersonas() {
    fetch("/api/data/persona")
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => {
        setPersonas(d.personas);
        setFilesErr(null);
      })
      .catch((e) => setFilesErr(`画像加载失败：${e instanceof Error ? e.message : String(e)}`));
  }
  function loadScenes() {
    fetch("/api/data/scenes")
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => {
        setScenes(d.scenes);
        setFilesErr(null);
      })
      .catch((e) => setFilesErr(`场景块加载失败：${e instanceof Error ? e.message : String(e)}`));
  }

  function refreshFiles() {
    setRefreshingFiles(true);
    setFilesErr(null);
    Promise.all([
      fetch("/api/data/persona").then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      }).then((d) => setPersonas(d.personas)),
      fetch("/api/data/scenes").then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      }).then((d) => setScenes(d.scenes)),
    ])
      .catch((e) => setFilesErr(`刷新失败：${e instanceof Error ? e.message : String(e)}`))
      .finally(() => setRefreshingFiles(false));
  }

  // 按需加载：首次进入某 Tab 或点击切换时，若数据未加载则拉取
  function ensureLoaded(t: PanelTab) {
    if (t === "L3 画像" && !personas) loadPersonas();
    if (t === "L2 场景块" && !scenes) loadScenes();
  }

  // 首屏：初始选中的 Tab（默认 L3）也要自动加载，无需先点一下
  useEffect(() => {
    ensureLoaded(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅挂载时执行一次
  }, []);

  function switchTab(t: PanelTab) {
    scrollYBeforeSwitch.current = window.scrollY; // 切换前记录位置
    onTabChange(t);
    setFilter("");
    ensureLoaded(t);
  }

  // 搜索词过滤结果（分类过滤之前）：分类按钮的数量徽标按此统计——空搜索=库存分布，输入搜索词=命中分布。
  const searchedScenes = useMemo(() => {
    if (!scenes) return [];
    const f = filter.trim().toLowerCase();
    return f ? scenes.filter((s) => s.file.toLowerCase().includes(f) || s.content.toLowerCase().includes(f)) : scenes;
  }, [scenes, filter]);

  // 分类数量徽标（2026-11-20 用户需求）：基数=搜索命中，恒满足 all = active + archive。
  const kindCounts = useMemo(() => countScenesByKind(searchedScenes), [searchedScenes]);

  const filteredScenes = useMemo(() => {
    // 先按分类筛选（全部/活动/归档），再套排序——二者正交可叠加
    return sortScenes(filterScenesByKind(searchedScenes, sceneKind), sceneSort);
  }, [searchedScenes, sceneKind, sceneSort]);

  const filteredPersonas = useMemo(() => {
    if (!personas) return [];
    if (!filter.trim()) return personas;
    return personas.filter((p) => p.content.toLowerCase().includes(filter.toLowerCase()));
  }, [personas, filter]);

  return (
    <section className="mt-8">
      <div className="no-scrollbar flex items-center gap-1 border-b border-line overflow-x-auto">
        {(allowedTabs ?? TABS).map((t) => (
          <button
            key={t}
            onClick={() => switchTab(t)}
            className={`px-4 py-2 text-sm font-medium -mb-px border-b-2 transition ${
              tab === t
                ? "border-phos text-phos"
                : "border-transparent text-ink-lo hover:text-ink-hi"
            }`}
          >
            {t}
          </button>
        ))}
        <span className="flex-1" />
        <RefreshButton
          onClick={() => {
            // 按 Tab 分发刷新：L1/L0 走子组件注册的列表刷新（此前点了无任何反应），
            // 蒸馏两页靠 key 重挂载，L3/L2 直读刷新
            if (tab === "L1 记录" || tab === "L0 对话") {
              listRefreshRef.current?.();
              return;
            }
            setRefreshKey((k) => k + 1);
            if (tab === "L3 画像" || tab === "L2 场景块") refreshFiles();
          }}
          busy={refreshingFiles}
        />
      </div>

      <div className="mt-4 min-h-[80vh]">
        {/* 页签说明条（2026-11-05 精修）：中性 panel-2 面——accent 只留给主操作/选中/状态，说明文字不再染 phos */}
        <div className="mb-4 rounded-lg bg-panel-2/50 ring-1 ring-line px-3 py-2 text-xs text-ink leading-relaxed">
          {TAB_INFO[tab]}
        </div>
        {filesErr && <div className="mb-3 rounded-lg bg-alert-soft ring-1 ring-alert/40 px-3 py-2 text-xs text-alert">{filesErr}</div>}
        {tab === "L3 画像" && (
          <div className="space-y-3">
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="过滤画像内容…"
              className="w-72 rounded-lg bg-panel ring-1 ring-line px-3 py-2 text-sm"
            />
            {filteredPersonas.length === 0 && <div className="text-sm text-ink-lo">无画像数据</div>}
            {filteredPersonas.map((p) => (
              <div key={p.profile} className="rounded-lg bg-panel ring-1 ring-line p-4">
                <div className="text-xs font-mono text-ink-lo mb-2" title={p.profile}>{(() => { try { return decodeURIComponent(p.profile); } catch { return p.profile; } })()} · 更新于 {fmt(p.mtime)}</div>
                <div className="max-h-[60vh] overflow-auto">
                  {/* 正文里的 UTC 时间标记转北京（10-23 全局统一：与行头「更新于」同口径） */}
                  <MarkdownLite text={utcMarkersToBj(p.content, yearOf(p.mtime))} />
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === "L2 场景块" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="过滤场景块（文件名/内容）…"
                className="w-72 rounded-lg bg-panel ring-1 ring-line px-3 py-2 text-sm"
              />
              {/* 分类筛选（2026-11-19 用户需求）：全部/活动/归档，与排序正交可叠加；选择持久化本机 */}
              <div className="inline-flex items-center gap-2">
                <span className="text-xs text-ink-lo">分类</span>
                <div className="inline-flex rounded-lg ring-1 ring-line overflow-hidden">
                  {SCENE_KIND_LABELS.map((o) => (
                    <button
                      key={o.key}
                      onClick={() => {
                        setSceneKind(o.key);
                        localStorage.setItem("d_scene_kind", o.key);
                      }}
                      aria-pressed={sceneKind === o.key}
                      title={o.title}
                      className={`px-2.5 py-1.5 text-xs transition ${
                        sceneKind === o.key ? "bg-warn text-bg font-medium" : "text-ink hover:bg-panel-2"
                      } ${o.key !== "all" ? "border-l border-line" : ""}`}
                    >
                      {o.label}
                      <span className={`ml-1 tabular-nums ${sceneKind === o.key ? "opacity-90" : "text-ink-lo"}`}>
                        {kindCounts[o.key]}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
              {/* 排序（2026-11-05 用户需求）：与过滤同行的分段条；选择持久化本机 */}
              <div className="inline-flex items-center gap-2">
                <span className="text-xs text-ink-lo">排序</span>
                <div className="inline-flex rounded-lg ring-1 ring-line overflow-hidden">
                  {SCENE_SORT_LABELS.map((o) => (
                    <button
                      key={o.key}
                      onClick={() => {
                        setSceneSort(o.key);
                        localStorage.setItem("d_scene_sort", o.key);
                      }}
                      aria-pressed={sceneSort === o.key}
                      title={o.title}
                      className={`px-2.5 py-1.5 text-xs transition ${
                        sceneSort === o.key ? "bg-phos text-bg font-medium" : "text-ink hover:bg-panel-2"
                      } ${o.key !== "default" ? "border-l border-line" : ""}`}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {filteredScenes.length === 0 && <div className="text-sm text-ink-lo">无场景块数据</div>}
            {filteredScenes.map((s) => {
              // 元数据外显（2026-10-10 用户要求）：创建/最近更新/热度直接显示在
              // 列表行头（收起态可见），展开详情只留变更摘要；无 META 的存量
              // 文件行头不显示该行。
              const parsed = parseSceneContent(s.content);
              const metaGet = (k: string) => parsed.meta.find((m) => m.key === k)?.value;
              const created = metaGet("created");
              const updated = metaGet("updated");
              const heat = metaGet("heat");
              // 只读归档（2026-11-19 归档计数补丁）：-archive.md 与活动场景同目录同后缀，
              // 不参与 maxScenes 计量；列表里单独打标，避免被误当成第 37/38 个活动场景。
              const isArchive = /-archive\.md$/i.test(s.file);
              // 归档 vs 活动视觉对比（2026-11-19 用户要求）：整卡+文件名+徽标三档配色
              const tone = sceneCardTone(isArchive ? "archive" : "active");
              // 展开内容里的 UTC 批次标记转北京（2026-10-23 方案 A）：行头已由
              // fmtBj 转北京，这里把 summary/正文也转齐，避免同一个文件里两种口径
              // 差 8 小时。年份取 updated（标记不带年，仅影响跨年时的月日归属）。
              const updatedYear = yearOf(updated || created);
              const summaryEntries = parsed.meta
                .filter((m) => m.key === "summary" || m.key === "summary-note")
                .flatMap((m) => splitSummaryEntries(m.value))
                .map((e) => utcMarkersToBj(e, updatedYear));
              return (
              <div key={s.file} className={tone.card}>
                <button
                  onClick={() => setOpenScene(openScene === s.file ? null : s.file)}
                  className="w-full flex items-center justify-between gap-3 px-4 py-2 text-left text-sm font-medium hover:bg-row-hover transition-colors duration-[80ms]"
                >
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate ${tone.filename}`}>{s.file}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] font-mono font-normal text-ink-lo">
                      <span className={tone.badge} title={tone.title}>
                        {tone.label}
                      </span>
                      {created && <span title={`原始 UTC：${created}`}>创建 {fmt(created)}</span>}
                      {updated && <span title={`原始 UTC：${updated}`}>最近更新 {fmt(updated)}</span>}
                      {heat && (
                        <span className="rounded-full bg-panel-2 px-1.5 py-px text-warn" title="场景热度（访问频次加权）">
                          热度 {heat}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-ink-lo">{openScene === s.file ? "收起" : "展开"}</span>
                </button>
                {openScene === s.file && (
                  // 展开详情：变更摘要（拆条折叠）+ 剥离 META 的正文；时间/热度已在行头外显
                  <div className="px-4 pb-4 max-h-[60vh] overflow-auto">
                    {summaryEntries.length > 0 && (
                      <details className="mb-3 rounded-lg bg-panel-2/50 ring-1 ring-line px-3 py-2">
                        <summary className="cursor-pointer select-none text-[11px] text-ink hover:text-ink-hi">
                          变更摘要（{summaryEntries.length} 批）
                        </summary>
                        <ul className="mt-1.5 space-y-1">
                          {summaryEntries.map((e, i) => (
                            <li key={i} className="border-l-2 border-line pl-2 text-[11px] leading-relaxed text-ink-lo">
                              {e}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                    <MarkdownLite text={utcMarkersToBj(parsed.body, updatedYear)} />
                  </div>
                )}
              </div>
              );
            })}
          </div>
        )}

        {tab === "L1 记录" && (
          <ListGatewayTab
            listEndpoint="/api/data/l1-list"
            searchEndpoint="/api/data/l1-search"
            searchPlaceholder="搜索 L1 原子记忆（偏好/事实/约定）—— 直读 records 记录流，按时间新→旧"
            searchNote="按时间新→旧；记录流含 merge/update 前的历史版本"
            registerRefresh={registerListRefresh}
            renderItem={(it) => (
              <div className="flex items-center gap-2 text-xs">
                {it.type ? (
                  <span className={`rounded-full px-2 py-0.5 font-medium ${TYPE_COLORS[String(it.type)] ?? "bg-panel-2 text-ink"}`}>
                    {String(it.type)}
                  </span>
                ) : null}
                {/* 来源（2026-10-20）：L1 记录来源客户端（ZCode/DSH） */}
                <SourceBadge
                  label={it.sourceLabel as string | undefined}
                  source={it.source as string | undefined}
                />
                <span className="font-mono text-ink-lo">{String(it.id ?? "")}</span>
                <span className="text-ink-lo">{fmt((it.updated_at as string | undefined) ?? (it.created_at as string | undefined))}</span>
              </div>
            )}
          />
        )}

        {tab === "L0 对话" && (
          <ListGatewayTab
            listEndpoint="/api/data/l0-list"
            searchEndpoint="/api/data/l0-search"
            searchPlaceholder="搜索 L0 原始对话（按关键词回查）—— 直读 conversations 记录流，按时间新→旧"
            searchNote="按时间新→旧"
            registerRefresh={registerListRefresh}
            renderItem={(it) => {
              const sid = String(it.session_id ?? "");
              const label = it.sessionTitle ? `${it.sessionTitle} · ${sid.slice(0, 13)}…` : sid;
              return (
                <div className="flex items-center gap-2 text-xs">
                  {it.role ? (
                    <span className={`rounded-full px-2 py-0.5 font-medium ${ROLE_COLORS[String(it.role)] ?? "bg-panel-2 text-ink"}`}>
                      {String(it.role)}
                    </span>
                  ) : null}
                  {/* 来源（2026-10-20）：L0 会话来源客户端（ZCode/DSH） */}
                  <SourceBadge
                    label={it.sourceLabel as string | undefined}
                    source={it.source as string | undefined}
                  />
                  <span
                    className="max-w-[42ch] truncate font-mono text-ink-lo"
                    title={it.sessionTitle ? `${it.sessionTitle}（${sid}）` : sid}
                  >
                    {label}
                  </span>
                  <span className="text-ink-lo">{fmt(it.timestamp as number | undefined)}</span>
                </div>
              );
            }}
          />
        )}

        {tab === "最近蒸馏" && <LastDistillTab key={refreshKey} />}

        {tab === "未蒸馏" && <PendingTab key={refreshKey} />}

        {tab === "蒸馏记录" && <RoundsTab key={refreshKey} />}

        {tab === "判定审计" && <DecisionAuditTab key={refreshKey} />}
      </div>
    </section>
  );
}

// ── 轻量 Markdown 渲染（无第三方库，纯 React 元素防 XSS）：支持 #/##/### 标题、
//    > 引用、- 列表、**粗体**、`行内代码`。覆盖 L3/L2 md 的实际形态。──
function inlineMd(text: string, keyPrefix: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) parts.push(text.slice(last, idx));
    const tok = m[0];
    if (tok.startsWith("**")) {
      parts.push(
        <strong key={`${keyPrefix}-b${i}`} className="font-semibold text-ink-hi">
          {tok.slice(2, -2)}
        </strong>,
      );
    } else {
      parts.push(
        <code key={`${keyPrefix}-c${i}`} className="rounded bg-panel-2 px-1 py-0.5 font-mono text-[0.85em]">
          {tok.slice(1, -1)}
        </code>,
      );
    }
    last = idx + tok.length;
    i++;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function MarkdownLite({ text }: { text: string }) {
  const blocks = useMemo(() => {
    const lines = text.split("\n");
    const out: React.ReactNode[] = [];
    let listBuf: string[] = [];
    const flushList = (k: number) => {
      if (listBuf.length === 0) return;
      out.push(
        <ul key={`ul${k}`} className="my-1 ml-5 list-disc space-y-1">
          {listBuf.map((li, j) => (
            <li key={j}>{inlineMd(li, `li${k}-${j}`)}</li>
          ))}
        </ul>,
      );
      listBuf = [];
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      const t = line.trim();
      if (t.startsWith("- ")) {
        listBuf.push(t.slice(2));
        continue;
      }
      flushList(i);
      if (!t) continue;
      if (t.startsWith("### ")) {
        out.push(
          <h4 key={i} className="mt-3 mb-1 font-semibold text-sm text-ink-hi">
            {inlineMd(t.slice(4), `h${i}`)}
          </h4>,
        );
      } else if (t.startsWith("## ")) {
        out.push(
          <h3 key={i} className="mt-4 mb-1 font-bold text-base text-ink-hi border-b border-line pb-1">
            {inlineMd(t.slice(3), `h${i}`)}
          </h3>,
        );
      } else if (t.startsWith("# ")) {
        out.push(
          <h2 key={i} className="mt-4 mb-2 font-bold text-lg text-ink-hi">
            {inlineMd(t.slice(2), `h${i}`)}
          </h2>,
        );
      } else if (t.startsWith("> ")) {
        // 引用块（2026-11-05 精修）：中性 2px 引线 + 凹陷面——accent 纪律（引用非交互/选中/状态，不染 phos）
        out.push(
          <blockquote key={i} className="my-1 border-l-2 border-line bg-panel-2 pl-3 pr-2 py-1.5 text-sm text-ink">
            {inlineMd(t.slice(2), `q${i}`)}
          </blockquote>,
        );
      } else if (t === "---") {
        out.push(<hr key={i} className="my-3 border-line" />);
      } else {
        out.push(
          <p key={i} className="my-1 text-sm leading-relaxed">
            {inlineMd(t, `p${i}`)}
          </p>,
        );
      }
    }
    flushList(lines.length);
    return out;
  }, [text]);
  return <div>{blocks}</div>;
}

// ── 最近蒸馏 Tab：日志最近一轮蒸馏时间窗内产出的 L1 记忆 ──
function LastDistillTab() {
  const [st, setSt] = useState<{ loading: boolean; ok?: boolean; reason?: string; extracted?: number; stored?: number; at?: string; emptyReason?: string; items: Array< Record<string, unknown>>; error?: string }>({
    loading: true,
    items: [],
  });
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/data/last-distill-items")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
        setSt({ loading: false, ...d, items: d.items ?? [] });
      })
      .catch((e) => setSt({ loading: false, items: [], error: String(e) }));
  }, []);

  if (st.loading) return <div className="text-sm text-ink-lo">加载中…</div>;
  if (st.error) return <div className="rounded-lg bg-alert-soft ring-1 ring-alert/40 p-3 text-sm">{st.error}</div>;
  if (!st.ok) return <div className="text-sm text-ink-lo">{st.reason ?? "暂无蒸馏记录"}</div>;

  // 空列表时的说明文案（守卫式分支，避免链式三元）：空原因标签 > 本机零产出 > 窗口滚动
  let emptyNote: React.ReactNode = null;
  if (st.items.length === 0) {
    if (st.emptyReason && isEmptyFailure(st.emptyReason)) {
      emptyNote = (
        <>
          该轮<b>未产出</b>（原因：{emptyReasonLabel(st.emptyReason)}）——失败类原因，不代表真的没有新记忆；
          可在「未蒸馏」页对积压会话点 ⚡ 排空重试。
        </>
      );
    } else if (st.emptyReason) {
      emptyNote = (
        <>
          该轮为<b>合法空产出</b>（原因：{emptyReasonLabel(st.emptyReason)}）：已正常蒸馏完毕、游标已推进。
        </>
      );
    } else if (st.extracted === 0) {
      emptyNote = (
        <>
          该轮为<b>合法空产出</b>：已正常蒸馏完毕、游标已推进，但模型判定这批对话无新记忆可记（轻量问答 / 纯工具操作 / 与已有记忆重复时属正常）。
        </>
      );
    } else {
      emptyNote = <>该轮产出已滚出查询窗口或时间戳无匹配项</>;
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-lg bg-phos-soft ring-phos/50 ring-1 p-3 text-sm">
        最近一轮蒸馏：<b>{st.extracted}</b> 条产出（stored {st.stored}）· 完成于 {fmt(st.at)}
        {st.emptyReason && <span className="text-xs text-ink"> · 原因：{emptyReasonLabel(st.emptyReason)}</span>}
        <span className="text-xs text-ink-lo"> · 下方为该时间点之后新产出的 L1 记忆</span>
      </div>
      {st.items.length >= 50 && <div className="text-xs text-ink-lo">该轮产出较多，仅显示前 50 条</div>}
      {emptyNote && <div className="text-sm text-ink-lo">{emptyNote}</div>}
      <div className="space-y-2">
        {st.items.map((it, idx) => {
          const id = String(it.id ?? "");
          const key = `${id}-${idx}`; // 同 id 多版本行（merge/update）不撞 key
          const isOpen = open === key;
          return (
            <div key={key} className="rounded-lg bg-panel ring-1 ring-line">
              <button onClick={() => setOpen(isOpen ? null : key)} className="w-full px-4 py-3 text-left text-sm hover:bg-row-hover transition-colors duration-[80ms]">
                <div className="flex items-center gap-2 text-xs">
                  {it.type ? (
                    <span className={`rounded-full px-2 py-0.5 font-medium ${TYPE_COLORS[String(it.type)] ?? "bg-panel-2 text-ink"}`}>
                      {String(it.type)}
                    </span>
                  ) : null}
                  {/* 来源（2026-10-20）：本轮产出由哪个客户端的会话蒸馏而来 */}
                  <SourceBadge
                    label={it.sourceLabel as string | undefined}
                    source={it.source as string | undefined}
                  />
                  <span className="text-ink-lo">{fmt(it.created_at as string | undefined)}</span>
                  <span className="ml-auto text-ink-lo">{isOpen ? "收起" : "展开全文"}</span>
                </div>
                <div className={`mt-1 text-ink ${isOpen ? "" : "line-clamp-3"}`}>
                  {utcMarkersToBj(String(it.content ?? ""), yearOf(it.created_at as string | undefined))}
                </div>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── 未蒸馏 Tab：逐会话积压 + 具体未蒸馏对话行 + 立即触发蒸馏 ──
function PendingTab() {
  const [st, setSt] = useState<{
    loading: boolean;
    total?: number;
    everyN?: number;
    sessions: Array<{ key: string; pending: number; roundsToNext: number; cursor?: number; rows: Array<{ role: string; content: string; timestamp: number; sessionId?: string; sessionTitle?: string }> }>;
    error?: string;
  }>({ loading: true, sessions: [] });
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [trigger, setTrigger] = useState<{ id?: string; state?: "running" | "ok" | "error"; extracted?: number; error?: string } | null>(null);
  const [draining, setDraining] = useState<Record<string, "running" | "ok" | "error">>({});
  const [drainMsg, setDrainMsg] = useState<string | null>(null);
  // 排空后的两拨延迟刷新：卸载时必须清掉，否则切走 Tab 后仍触发 setState
  const drainTimers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  useEffect(() => {
    const timers = drainTimers.current;
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, []);

  const load = useCallback(() => {
    fetch("/api/data/pending-detail")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
        setSt({ loading: false, total: d.total, everyN: d.everyN, sessions: d.sessions ?? [] });
      })
      .catch((e) => setSt({ loading: false, sessions: [], error: String(e) }));
  }, []);

  // 手动排空积压：对单个会话转调网关 /v2/pipeline/l1/trigger，随后轮询积压刷新。
  const drainSession = useCallback((key: string) => {
    setDraining((d) => ({ ...d, [key]: "running" }));
    setDrainMsg(null);
    fetch("/api/data/drain-l1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_key: key }),
    })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
        setDraining((s) => ({ ...s, [key]: "ok" }));
        setDrainMsg(`已入队 ${key} 的 L1 任务，约 10-150s 完成后此处自动刷新`);
        // 蒸馏需要时间（LLM 往返），分两拨轮询把结果带回来（句柄留档，卸载时清理）
        drainTimers.current.push(setTimeout(load, 8000), setTimeout(load, 25000));
      })
      .catch((e) => {
        setDraining((s) => ({ ...s, [key]: "error" }));
        setDrainMsg(`排空失败：${e instanceof Error ? e.message : String(e)}`);
      });
  }, [load]);

  useEffect(() => {
    load();
  }, [load]);

  // 触发蒸馏后轮询状态（后台任务模式，同切换）
  useEffect(() => {
    if (!trigger?.id || trigger.state !== "running") return;
    const t = setInterval(async () => {
      try {
        const r = await fetch(`/api/distill/${trigger.id}`);
        const d = await r.json();
        if (d.state !== "running") {
          setTrigger({ state: d.state, extracted: d.extracted, error: d.error });
          load(); // 蒸馏完成后刷新积压
        }
      } catch {
        /* 下一轮重试 */
      }
    }, 2_000);
    return () => clearInterval(t);
  }, [trigger?.id, trigger?.state, load]);

  function triggerDistill() {
    fetch("/api/distill/trigger", { method: "POST" })
      .then((r) => r.json())
      .then((d) => setTrigger({ id: d.distillId, state: "running" }))
      .catch((e) => setTrigger({ state: "error", error: String(e) }));
  }

  if (st.loading) return <div className="text-sm text-ink-lo">加载中…</div>;
  if (st.error) return <div className="rounded-lg bg-alert-soft ring-1 ring-alert/40 p-3 text-sm">{st.error}</div>;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <button
          onClick={triggerDistill}
          disabled={trigger?.state === "running"}
          className="rounded-lg bg-phos px-3 py-1.5 text-xs font-medium text-bg hover:opacity-90 disabled:opacity-50"
        >
          {trigger?.state === "running" ? "蒸馏进行中…" : "▶ 立即触发蒸馏（capture 一轮 + 等待验收）"}
        </button>
        {trigger?.state === "running" && <span className="text-xs text-ink-lo">约 10-150s，完成后自动刷新积压</span>}
        {trigger?.state === "ok" && (
          <span className="text-xs text-phos">✅ 完成：extracted={trigger.extracted}</span>
        )}
        {trigger?.state === "error" && (
          <span className="text-xs text-alert">❌ 失败：{trigger.error}</span>
        )}
      </div>
      <div className="text-xs text-ink-lo">
        行动指引：未蒸馏 = L0 游标之后尚未提取的对话轮。每累计 {st.everyN ?? 5} 轮自动触发一次 L1
        蒸馏。想立即蒸馏可继续对话凑满轮数、使用厂商切换的验收 capture 触发，或对积压会话点「⚡ 排空」直接入队蒸馏。
      </div>
      {drainMsg && <div className="rounded-lg bg-phos-soft ring-phos/50 ring-1 p-2 text-xs">{drainMsg}</div>}
      {st.sessions.length === 0 && (
        <div className="rounded-lg bg-panel ring-1 ring-line p-4 text-sm text-phos">
          ✅ 无未蒸馏积压（全部会话已蒸馏至游标）
        </div>
      )}
      {st.sessions.map((s) => {
        const isOpen = openKey === s.key;
        const pct = Math.min(100, Math.round((s.pending / (st.everyN ?? 5)) * 100));
        return (
          <div key={s.key} className="rounded-lg bg-panel ring-1 ring-line">
            <button onClick={() => setOpenKey(isOpen ? null : s.key)} className="w-full flex items-center justify-between px-4 py-3 text-left text-sm hover:bg-row-hover transition-colors duration-[80ms]">
              <span className="flex items-center gap-2 flex-wrap">
                <span className="font-mono text-xs">{s.key}</span>
                <span className="rounded-full bg-panel-2 text-warn px-2 py-0.5 text-xs font-medium">
                  {s.pending} 轮未蒸馏
                </span>
                <span className="text-xs text-ink-lo">
                  {s.roundsToNext === 0 ? "已达标 · 等待/正在蒸馏" : `距下轮自动蒸馏还差 ${s.roundsToNext} 轮`}
                </span>
                {typeof s.cursor === "number" && (
                  <span className="text-[10px] text-ink-lo" title="已蒸馏到的位置（L1 游标）">
                    · 游标 {fmt(new Date(s.cursor).toISOString())}
                  </span>
                )}
              </span>
              <span className="text-xs text-ink-lo">{isOpen ? "收起明细" : "查看明细"}</span>
            </button>
            {/* 手动排空：不等 everyN/idle，直接让网关给该会话入队一次 L1 */}
            <div className="px-4 pb-2 flex items-center gap-2">
              <button
                onClick={() => drainSession(s.key)}
                disabled={draining[s.key] === "running"}
                className="rounded-md px-2 py-1 text-xs ring-1 ring-line text-ink enabled:hover:bg-panel-2 disabled:opacity-50"
                title="立即蒸馏该会话的未蒸馏积压（转调网关 /v2/pipeline/l1/trigger）"
              >
                {draining[s.key] === "running" ? "排空中…" : "⚡ 排空"}
              </button>
              {draining[s.key] === "ok" && <span className="text-xs text-phos">✅ 已入队</span>}
              {draining[s.key] === "error" && <span className="text-xs text-alert">❌ 失败</span>}
            </div>
            {/* 蒸馏进度条：pending/everyN，满格=已达标 */}
            <div className="px-4 pb-2">
              <div className="flex items-center gap-2">
                <div className="flex-1 h-1.5 rounded-full bg-line overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${pct >= 100 ? "bg-phos" : "bg-warn"}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span className="text-[10px] font-mono text-ink-lo">
                  {s.pending}/{st.everyN}
                </span>
              </div>
            </div>
            {isOpen && (
              <div className="px-4 pb-4 space-y-2">
                {(() => {
                  // 按会话线子统计（多线程口径）：仅统计展示的前 50 行
                  const counts = new Map<string, number>();
                  for (const r of s.rows) {
                    const k = r.sessionTitle ?? r.sessionId ?? "(无 sid 旧行)";
                    counts.set(k, (counts.get(k) ?? 0) + 1);
                  }
                  if (counts.size <= 1) return null;
                  return (
                    <div className="text-[11px] text-ink-lo">
                      按会话线：{[...counts.entries()].map(([k, n]) => `${k.slice(0, 20)} ${n} 行`).join(" · ")}
                    </div>
                  );
                })()}
                {s.rows.map((row, i) => (
                  <div key={i} className="rounded-lg bg-panel-2 p-3">
                    <div className="flex items-center gap-2 text-xs mb-1">
                      <span className={`rounded-full px-2 py-0.5 font-medium ${ROLE_COLORS[row.role] ?? "bg-panel-2 text-ink"}`}>
                        {row.role}
                      </span>
                      <span className="text-ink-lo">{fmt(row.timestamp)}</span>
                      {row.sessionId && (
                        <span
                          className="max-w-[46ch] truncate font-mono text-[10px] text-ink-lo"
                          title={`来源会话：${row.sessionTitle ?? "(未知名)"}（${row.sessionId}）`}
                        >
                          {row.sessionTitle
                            ? `${row.sessionTitle} · ${row.sessionId.length > 13 ? row.sessionId.slice(0, 12) + "…" : row.sessionId}`
                            : row.sessionId.length > 24
                              ? row.sessionId.slice(0, 23) + "…"
                              : row.sessionId}
                        </span>
                      )}
                    </div>
                    <div className="text-sm text-ink whitespace-pre-wrap line-clamp-4">
                      {utcMarkersToBj(String(row.content ?? ""), yearOf(row.timestamp as string | number | undefined))}
                    </div>
                  </div>
                ))}
                {s.rows.length >= 50 && <div className="text-xs text-ink-lo">行数较多，仅显示最近 50 行</div>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}


// ── 蒸馏记录：轮次历史（成功/空产出/延后）+ L1 死信 + worker 计数 ──
// 数据源 /api/data/distill-rounds（gateway.out/.err 尾解析 + 网关 /health 计数）。
// 2026-10-09 事故驱动：停摆/死信此前在面板不可见，只能上机查日志。
export function RoundsTab() {
  const [st, setSt] = useState<{
    loading: boolean;
    rounds?: Array<{ at: string; session: string; status: "ok" | "empty" | "deferred"; extracted?: number; stored?: number; reason?: string; model?: string; provider?: string; sessionTitle?: string; source?: string; sourceLabel?: string }>;
    deadLetters?: Array<{ at: string; session: string; taskId: string; error: string; retryCount: number; residue: boolean; model?: string; provider?: string; sessionTitle?: string; source?: string; sourceLabel?: string }>;
    // 分层错误（2026-10-21 用户需求「L2/L3 的错误也要显示，参考蒸馏记录的形式」）：
    // L1/L2/L3 分列，failed=日志尾窗口内的失败尝试数、deadLettered=死信条数。
    layerErrors?: Array<{
      layer: "L1" | "L2" | "L3";
      failed: number;
      deadLettered: number;
      entries: Array<{ at: string; layer: string; message: string; retryCount?: number; deadLettered?: boolean; residue?: boolean; session?: string; sid?: string; source?: string; sourceLabel?: string; model?: string; provider?: string; taskId?: string; sessionTitle?: string }>;
    }>;
    worker?: Record<string, number> | null;
    error?: string;
  }>({ loading: true });
  const [reload, setReload] = useState(0);

  // 30s 轮询（2026-10-12 用户反馈：等积压排干要人肉刷新）；页签挂载才活，切走即停
  useEffect(() => {
    const t = setInterval(() => setReload((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let alive = true;
    setSt((s) => ({ ...s, loading: true }));
    fetch("/api/data/distill-rounds")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
        if (alive) setSt({ loading: false, rounds: d.rounds ?? [], deadLetters: d.deadLetters ?? [], layerErrors: d.layerErrors ?? [], worker: d.worker ?? null });
      })
      .catch((e) => { if (alive) setSt({ loading: false, error: String(e) }); });
    return () => { alive = false; };
  }, [reload]);

  const badge = (r: { status: string; extracted?: number; stored?: number; reason?: string }) => {
    if (r.status === "deferred") return <span className="rounded-full bg-panel-2 px-2 py-0.5 text-xs text-warn" title={r.reason}>延后重试</span>;
    if (r.status === "ok") {
      if ((r.stored ?? 0) === 0 && (r.extracted ?? 0) > 0) {
        // 抽到了但全被去重合并——去重健康度观测点，与「成功入库」性质不同
        return <span className="rounded-full bg-panel-2 px-2 py-0.5 text-xs text-ink" title="抽取的记忆全部被去重合并（未新增入库）">成功 · 全合并</span>;
      }
      return <span className="rounded-full bg-panel-2 px-2 py-0.5 text-xs text-phos">成功入库</span>;
    }
    const failish = r.reason ? /llm_error|no_json|parse_fail|not_array|Endpoint|failed|unavailable/i.test(r.reason) : false;
    return <span className={`rounded-full px-2 py-0.5 text-xs ${failish ? "bg-panel-2 text-alert" : "bg-panel-2 text-ink"}`}>{failish ? "失败空轮" : "空产出"}</span>;
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-ink-lo">
          作用：看记忆蒸馏管线每一轮的执行结果——哪些会话被处理、抽出/入库多少条、失败与死信各多少，回答「记忆有没有在正常沉淀」。
          最近 {st.rounds?.length ?? 0} 轮（日志尾解析）。成功=正常完成（提取/入库 分列；「全合并」=抽到但全被去重吸收）；
          空产出=正常完成但无可记；延后重试=失败已延后、游标未动（数据不丢）；死信=重试耗尽、等待端点恢复后随 idle 自动重跑。
          下方「层错误」按 L1/L2/L3 分列逐层列出失败与死信（L2/L3 此前完全不可见）。
        </p>
        <button onClick={() => setReload((n) => n + 1)} className="rounded-md px-2 py-1 text-xs ring-1 ring-line text-ink hover:bg-panel-2">刷新</button>
      </div>

      {st.worker && (
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {[
            ["失败", st.worker.tasksFailed ?? 0, (st.worker.tasksFailed ?? 0) > 0],
            ["重试", st.worker.tasksRetried ?? 0, false],
            ["死信", st.worker.tasksDeadLettered ?? 0, (st.worker.tasksDeadLettered ?? 0) > 0],
            ["锁冲突", st.worker.lockConflicts ?? 0, (st.worker.lockConflicts ?? 0) > 0],
          ].map(([label, v, bad]) => (
            <div key={String(label)} className={`rounded-lg px-3 py-2 ring-1 ${bad ? "bg-alert-soft ring-alert/40" : "bg-panel ring-line"}`}>
              <div className="font-mono text-lg font-bold">{String(v ?? 0)}</div>
              <div className="text-[10px] uppercase tracking-wider text-ink-lo">{String(label)}（管线全局 · 自网关启动）</div>
            </div>
          ))}
        </div>
      )}

      {st.loading && <div className="text-sm text-ink-lo">加载中…</div>}
      {st.error && <div className="rounded-lg bg-alert-soft ring-1 ring-alert/40 p-3 text-sm text-alert">{st.error}</div>}

      {/* 分层错误（2026-10-21 用户需求「L2/L3 的错误也要显示，参考蒸馏记录的形式」）：
          L1/L2/L3 三列同构。口径与上方 worker 计数**不同**：worker 计数是跨层全局数，
          本区按层统计，口径＝gateway 日志尾解析窗口（文件滚动即只看到窗口内的）。
          此前死信只解析 task_type==='L1'，L2/L3 的失败与死信在面板完全不可见。 */}
      {!!st.layerErrors?.length && (() => {
        // 行形态（2026-10-21 用户反馈「超出的信息写到第二行」）：
        //   首行＝会话 · 来源 + 时间 · 重试 N（标题过长则自然换行，**不再裁切**）
        //   次行＝(厂商: 模型) 整段 + 错误正文（红）
        // 旧实现把三者拼进一个 truncate 的 span，标题一长就整串被裁——
        // 被裁掉的正是 (厂商: 模型) 的尾巴（截图里 `minimax…`），归属信息静默丢失。
        const entryRow = (e: NonNullable<typeof st.layerErrors>[number]["entries"][number]) => {
          const { who, model } = layerErrorAttribution(e);
          return (
            <div className="px-2 py-1.5 text-xs">
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 break-words font-mono text-ink-hi" title={who || e.message}>
                  {who || "—"}
                </span>
                <span className="shrink-0 font-mono text-ink-lo">
                  {e.at ? fmt(e.at) : ""} · 重试 {e.retryCount ?? 0}
                </span>
              </div>
              {/* 次行：厂商:模型（旧版挤在首行尾巴被裁掉的那段）+ 错误正文 */}
              <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
                {model && (
                  <span className="break-all font-mono text-ink-lo" title={model}>
                    {model}
                  </span>
                )}
                <span className="break-all text-alert" title={e.message}>{deadErrorLabel(e.message)}</span>
              </div>
            </div>
          );
        };
        // 红框＝「这是错误卡」的信号（沿用旧「死信队列」卡的 bg-alert-soft/40 + ring-alert/30）。
        // 旧卡是「有死信才渲染」；本卡还含失败尝试与各层计数，故改为**卡内确有错误内容才红**
        // （当前失败/死信，或残留里有死信），全空时保持中性，避免"假红"。
        const residueLayers = st.layerErrors!
          .map((l) => ({ layer: l.layer, items: l.entries.filter((e) => e.residue) }))
          .filter((x) => x.items.length > 0);
        const totalResidue = residueLayers.reduce((n, x) => n + x.items.length, 0);
        const hasAlert =
          st.layerErrors!.some((l) => l.failed > 0 || l.deadLettered > 0) ||
          residueLayers.some((x) => x.items.some((e) => e.deadLettered));
        return (
          <div className={`rounded-lg p-3 ring-1 ${hasAlert ? "bg-alert-soft/40 ring-alert/30" : "bg-panel ring-line"}`}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">
                层错误 · L1 / L2 / L3（日志尾解析窗口内）
              </span>
              <span className="text-[10px] text-ink-lo">
                悬停看英文原文 · 计数＝自网关启动以来（与上方「管线全局」同语义；网关不在线时退回日志尾窗口全量）
              </span>
            </div>
            {/* 整幅分层 + 单一有界滚动区（2026-10-21 用户反馈「排布太紧凑、信息显示不全、展开历史残留
                会把下边界下移并把右列拉长」）：
                ① 每行占满整幅 → 归属串「(厂商: 模型)」不再折成三行；
                ② 三层上下堆叠、不再是等高三列 → 展开一层的残留不会拉长别的层；
                ③ 滚动区高度固定，折叠展开只在区内追加行 → 页面下边界不动；
                ④ 残留是「上一进程的存量、仅供参考」，统一收在**底部独立区**，
                   不插在实时错误中间 → 展开它也不会把 L2/L3 顶出视野。
                滚动区用不透明 bg-panel：红色只留在卡框与页边，条目底色保持中性（同旧死信卡）。 */}
            <div className="max-h-[340px] overflow-y-auto rounded-lg border border-line bg-panel">
              {st.layerErrors!.map((l, li) => {
                const cur = l.entries.filter((e) => !e.residue);
                const hasDead = l.deadLettered > 0;
                return (
                  <section key={l.layer} className={li === st.layerErrors!.length - 1 ? "" : "border-b border-line"}>
                    <header className="sticky top-0 z-10 flex items-baseline gap-2 bg-panel-2 px-2 py-1.5">
                      <span className={`font-mono text-xs font-semibold ${hasDead ? "text-alert" : "text-ink-hi"}`}>
                        {l.layer}
                      </span>
                      <span className="font-mono text-[10px] text-ink-lo">
                        失败 {l.failed} · 死信 {l.deadLettered}
                      </span>
                      {hasDead && (
                        <span className="rounded-full bg-alert-soft px-1.5 py-px text-[10px] text-alert">有死信</span>
                      )}
                    </header>
                    {cur.length === 0 && (
                      <div className="px-2 py-1.5 text-xs text-ink-lo">本次启动以来无失败记录。</div>
                    )}
                    {cur.length > 0 && (
                      <div className="divide-y divide-line/60">
                        {cur.map((e, i) => <div key={i}>{entryRow(e)}</div>)}
                      </div>
                    )}
                  </section>
                );
              })}
              {totalResidue > 0 && (
                <details className="border-t border-line">
                  <summary className="cursor-pointer select-none px-2 py-1.5 text-[11px] text-ink-lo hover:text-ink">
                    历史残留（{totalResidue} 条，上一网关进程写入，仅供参考）
                  </summary>
                  {residueLayers.map((x) => (
                    <div key={x.layer} className="pb-1">
                      <div className="px-2 py-1 font-mono text-[10px] text-ink-lo">{x.layer} · {x.items.length} 条</div>
                      <div className="divide-y divide-line/60 rounded-lg bg-panel-2/40">
                        {x.items.map((e, i) => <div key={i}>{entryRow(e)}</div>)}
                      </div>
                    </div>
                  ))}
                </details>
              )}
            </div>
          </div>
        );
      })()}

      {/* 表格卡与上方死信卡同构（外层 p-3 + 内层圆角滚动），两处内层滚动条位置对齐 */}
      {/* 边框用面板绿（对照死信卡的 alert 边框），与死信卡同构区分内容区 */}
      <div className="rounded-lg bg-panel ring-1 ring-phos/30 p-3">
        <div className="max-h-[420px] overflow-y-auto overflow-x-auto rounded-lg">
          <table className="w-full text-sm sticky top-0">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wider text-ink-lo">
              <th className="px-3 py-2">时间（北京）</th>
              <th className="px-3 py-2">来源</th>
              <th className="px-3 py-2">会话</th>
              <th className="px-3 py-2">状态</th>
              <th className="px-3 py-2 text-right">提取/入库</th>
              <th className="px-3 py-2">原因/说明</th>
            </tr>
          </thead>
          <tbody>
            {(st.rounds ?? []).map((r, i) => (
              <tr key={i} className="border-t border-line">
                <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{fmt(r.at)}</td>
                {/* 来源（2026-10-20 用户要求）：日志里的 sessionKey → ZCode / DSH */}
                <td className="whitespace-nowrap px-3 py-2">
                  <SourceBadge label={r.sourceLabel} source={r.source} />
                </td>
                <td className="max-w-[240px] px-3 py-2 font-mono text-xs">
                  {/* 两行结构（2026-10-13 修复）：sid 过长时「(厂商: 模型)」不能再和 sid
                      挤同一个 truncate 字符串被整体切掉——归属独立成行，各自带 title。
                      2026-10-13 会话名注显：有 title 时主显示会话名（悬停看 名·sid 全称），
                      无 title（sessionKey/未命中）时原样显示 sid */}
                  <div
                    className="truncate"
                    title={
                      r.session === "?"
                        ? "并行轮次未记录归属会话（旧日志格式，网关重启后自愈）"
                        : r.sessionTitle
                          ? `${r.sessionTitle} · ${r.session}`
                          : r.session
                    }
                  >
                    {r.sessionTitle ?? r.session}
                  </div>
                  {r.provider && r.model ? (
                    <div className="truncate text-[10px] text-ink-lo" title={`${r.provider}: ${r.model}`}>
                      ({r.provider}: {r.model})
                    </div>
                  ) : null}
                </td>
                <td className="px-3 py-2">{badge(r)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                  {r.extracted !== undefined ? `${r.extracted}/${r.stored ?? 0}` : "—"}
                </td>
                <td className="max-w-[320px] truncate px-3 py-2 text-xs text-ink-lo" title={r.reason}>{r.reason ?? ""}</td>
              </tr>
            ))}
            {!st.loading && !st.rounds?.length && (
              <tr><td colSpan={6} className="px-3 py-6 text-center text-ink-lo">日志尾部未见蒸馏轮次</td></tr>
            )}
          </tbody>
        </table>
        </div>
      </div>
    </div>
  );
}

// ── 判定审计 Tab（票13，2026-10-24）：L1 查重「合并/更新决策」误合观测前端化 ──
// 数据源 /api/data/decision-audit（gateway.out/.err 尾部窗口解析，票11 锚点）；
// 行展开对比走 /api/data/l1-by-ids（records 记录流最新版本；查不到 = 已合并删除，
// 快照回查待票12 审计快照落盘后接入，UI 占位先行）。只读，无编辑/回滚操作。
interface DecisionAuditRow {
  at: string;
  action: "merge" | "update";
  recordId: string;
  targets: string[];
  contentLen?: number;
  source?: string;
  sourceLabel?: string;
  /** 票20：锚点直带的会话与模型（旧格式行缺省→app.ts 反查兜底） */
  sessionKey?: string;
  sessionId?: string;
  /** 2026-10-28：sessionId → 会话名（ZCode session 表翻译；库里无此 id 不注） */
  sessionTitle?: string;
  model?: string;
  /** 审计结果预留（票12 审计快照接入后渲染；本期结构预留、不渲染） */
  audit?: { verdict?: string; note?: string };
}

interface DecisionIncidentRow {
  at: string;
  kind: "fallback" | "fingerprint";
  reason?: string;
  recordId?: string;
  twin?: string;
  source?: string;
  sourceLabel?: string;
  /** 票19：fallback 锚点直带的会话与模型（旧格式行缺省） */
  sessionKey?: string;
  sessionId?: string;
  /** 2026-10-28：sessionId → 会话名（同上） */
  sessionTitle?: string;
  model?: string;
}

interface DecisionAuditKpi {
  today: { merge: number; update: number; fallback: number; fingerprint: number };
  total: { merge: number; update: number; fallback: number; fingerprint: number };
  fallbackAlert: boolean;
  todayBj: string;
}

/** records 记录流里的 L1 记录（展开对比用，字段与 L1 记录页同构） */
interface RecordDetail {
  id: string;
  type?: string;
  content: string;
  created_at?: string;
  updated_at?: string;
}

// action 徽标（票13）：merge=蓝 / update=青——文字带语义色，底保持中性（dense-dashboard Color）
const ACTION_BADGE: Record<string, string> = {
  merge: "bg-panel-2 text-blue",
  update: "bg-panel-2 text-cyan",
};

// 展开对比的单条记录面板：库里有内容出原文（UTC 标记转北京，与 L1 记录页同口径）；
// 查不到出占位说明。missingNote 解释「为什么查不到」。
function AuditRecordPanel({
  title,
  rec,
  missingLabel,
  missingNote,
}: {
  title: string;
  rec?: RecordDetail;
  missingLabel: string;
  missingNote: string;
}) {
  return (
    <div className="rounded-lg bg-panel-2/50 ring-1 ring-line p-3 min-w-0">
      <div className="mb-1.5 text-[10px] font-mono uppercase tracking-wider text-ink-lo">{title}</div>
      {rec ? (
        <>
          <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono text-ink-lo">{rec.id}</span>
            {rec.type && <span className="rounded-full bg-panel-2 px-1.5 py-px text-[10px] text-ink">{rec.type}</span>}
            {rec.updated_at && <span className="text-ink-lo">{fmt(rec.updated_at)}</span>}
          </div>
          <div className="whitespace-pre-wrap text-sm text-ink leading-relaxed">
            {utcMarkersToBj(String(rec.content ?? ""), yearOf(rec.updated_at ?? rec.created_at))}
          </div>
        </>
      ) : (
        <div className="rounded-md bg-warn-soft px-2 py-1.5 text-xs text-warn" title={missingNote}>
          {missingLabel}
        </div>
      )}
    </div>
  );
}

export function DecisionAuditTab() {
  const [st, setSt] = useState<{
    loading: boolean;
    entries?: DecisionAuditRow[];
    incidents?: DecisionIncidentRow[];
    kpi?: DecisionAuditKpi;
    windowEvents?: number;
    error?: string;
  }>({ loading: true });
  const [reload, setReload] = useState(0);
  // 筛选：action + 北京日期范围（存 YYYY-MM-DD；空 = 不限）
  const [actionFilter, setActionFilter] = useState<"all" | "merge" | "update">("all");
  // 票21 追改：日期默认当日（北京日历日）
  const bjToday = () => fmt(new Date().toISOString()).slice(0, 10);
  const [dateFrom, setDateFrom] = useState(bjToday());
  const [dateTo, setDateTo] = useState(bjToday());
  // 展示条数（客户端「显示更多」分批；数据窗口 500 条由服务端截）
  const [shown, setShown] = useState(50);
  const [expanded, setExpanded] = useState<string | null>(null);
  // 展开行的记录内容缓存：key → 拉取态。切换筛选/刷新后 key 变化自然失效。
  const [detail, setDetail] = useState<Record<string, { loading: boolean; byId?: Record<string, RecordDetail> }>>({});

  // 30s 轮询（与蒸馏记录同节奏：观测页要能看着日志滚出新决策）
  useEffect(() => {
    const t = setInterval(() => setReload((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let alive = true;
    setSt((s) => ({ ...s, loading: true }));
    fetch("/api/data/decision-audit")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
        if (alive)
          setSt({
            loading: false,
            entries: d.entries ?? [],
            incidents: d.incidents ?? [],
            kpi: d.kpi,
            windowEvents: d.windowEvents ?? 0,
          });
      })
      .catch((e) => {
        if (alive) setSt({ loading: false, error: String(e) });
      });
    return () => {
      alive = false;
    };
  }, [reload]);

  // 展开一行（首次展开拉取该行涉及的记录内容并缓存）
  async function toggleRow(key: string, ids: string[]) {
    if (expanded === key) {
      setExpanded(null);
      return;
    }
    setExpanded(key);
    if (detail[key] || ids.length === 0) return;
    setDetail((d) => ({ ...d, [key]: { loading: true } }));
    try {
      const res = await postJson<{ items: Record<string, RecordDetail> }>("/api/data/l1-by-ids", { ids });
      setDetail((d) => ({ ...d, [key]: { loading: false, byId: res.items } }));
    } catch {
      // 拉取失败：按「全部查不到」渲染（占位说明仍在，不崩）
      setDetail((d) => ({ ...d, [key]: { loading: false, byId: {} } }));
    }
  }

  const kpi = st.kpi;
  const entries = st.entries ?? [];
  const incidents = st.incidents ?? [];
  // 北京日历日（fmtBj 输出 YYYY-MM-DD HH:mm:ss，取前 10 位）供筛选比对
  const bjDayOf = (at: string) => fmt(at).slice(0, 10);
  // 票21：快捷区间（近 N 天，北京日历日；纯日期串运算，避免时区偏移）
  const presetFrom = (days: number) => {
    const [y, m, d] = bjToday().split("-").map(Number);
    return new Date(Date.UTC(y!, m! - 1, d! - (days - 1))).toISOString().slice(0, 10);
  };
  const applyPreset = (days: number) => {
    setDateFrom(presetFrom(days));
    setDateTo(bjToday());
    setShown(50);
  };
  const activePreset = (() => {
    const today = bjToday();
    if (dateFrom === presetFrom(1) && dateTo === today) return 1;
    if (dateFrom === presetFrom(7) && dateTo === today) return 7;
    if (dateFrom === presetFrom(30) && dateTo === today) return 30;
    return 0;
  })();
  const filtered = entries.filter((e) => {
    if (actionFilter !== "all" && e.action !== actionFilter) return false;
    const day = bjDayOf(e.at);
    if (dateFrom && day < dateFrom) return false;
    if (dateTo && day > dateTo) return false;
    return true;
  });
  const visible = filtered.slice(0, shown);

  // KPI 四组（今日/累计 × merge/update/fallback/指纹拦截）；fallback>0 标红告警
  const kpiGroups: Array<{ label: string; today: number; total: number; bad: boolean }> = kpi
    ? [
        { label: "合并 merge", today: kpi.today.merge, total: kpi.total.merge, bad: false },
        { label: "更新 update", today: kpi.today.update, total: kpi.total.update, bad: false },
        {
          label: "fallback 免检（查重空转）",
          today: kpi.today.fallback,
          total: kpi.total.fallback,
          bad: kpi.fallbackAlert,
        },
        { label: "指纹同文拦截", today: kpi.today.fingerprint, total: kpi.total.fingerprint, bad: false },
      ]
    : [];

  // 展开行渲染（决策流水专用：新记录 vs 被合并目标并排；指纹拦截行另有专用渲染，见下）
  const renderExpand = (key: string, recordId: string, targets: string[]) => {
    const d = detail[key];
    if (!d || d.loading) return <div className="mt-2 text-xs text-ink-lo">记录内容加载中…</div>;
    const byId = d.byId ?? {};
    return (
      <div className="mt-2 grid gap-2 md:grid-cols-2">
        <AuditRecordPanel
          title="新记录（判定落库）"
          rec={recordId ? byId[recordId] : undefined}
          missingLabel="库中未查到该记录"
          missingNote={`records 记录流中无 id=${recordId} 的行（异常：判定锚点在但记录不在，值得排查）`}
        />
        {targets.length > 0 ? (
          targets.map((t) => (
            <AuditRecordPanel
              key={t}
              title="被合并目标"
              rec={byId[t]}
              missingLabel="已合并删除·待快照回查"
              missingNote={`id=${t} 已不在 L1 库（被合并删除）；备份快照回查待审计快照（票12）接入后实现`}
            />
          ))
        ) : (
          <AuditRecordPanel
            title="被合并目标"
            missingLabel="（none）无目标"
            missingNote="该决策锚点未携带被合并目标（update 直改本记录时 targets=(none)）"
          />
        )}
      </div>
    );
  };

  // 指纹拦截行专用展开（票17，收口票13 审查 P2-4 的内容侧语义失真）：拦截≠合并——
  // 被拦截记录未落库、无合并目标，不渲染「（none）无目标」幻影面板；审计对比对象是
  // 「被拦截记录 vs 同文孪生」（孪生 id 在上方 ids 计算时已随行拉取，twin=in-flight 除外）。
  const renderFingerprintExpand = (key: string, recordId: string, twin?: string) => {
    const d = detail[key];
    if (!d || d.loading) return <div className="mt-2 text-xs text-ink-lo">记录内容加载中…</div>;
    const byId = d.byId ?? {};
    return (
      <div className="mt-2 grid gap-2 md:grid-cols-2">
        <AuditRecordPanel
          title="被拦截记录（未落库）"
          rec={recordId ? byId[recordId] : undefined}
          missingLabel="未落库·指纹命中被拦截"
          missingNote={`id=${recordId} 因指纹命中被拦截，未写入 L1 库（属预期，非异常）；若后续重试入库则此处可见其原文`}
        />
        {!twin || twin === "in-flight" ? (
          <AuditRecordPanel
            title="同文孪生"
            missingLabel="并发组在途（in-flight）"
            missingNote="孪生记录与被拦截记录同属一个并发组，此刻尚未落库（twin=in-flight）；落库后可在 L1 记录页追溯"
          />
        ) : (
          <AuditRecordPanel
            title="同文孪生"
            rec={byId[twin]}
            missingLabel="库中未查到孪生记录"
            missingNote={`id=${twin} 已不在 L1 库（可能已被后续合并删除）；备份快照回查待审计快照（票12）接入后实现`}
          />
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* KPI 计数行（页签顶部）：今日/累计 × 四组；fallback>0 标红（对齐蒸馏记录告警口径） */}
      {kpi && (
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {kpiGroups.map((g) => (
            <div
              key={g.label}
              className={`rounded-lg px-3 py-2 ring-1 ${g.bad ? "bg-alert-soft ring-alert/40" : "bg-panel ring-line"}`}
            >
              <div className="font-mono text-lg font-bold">
                {g.today}
                <span className="ml-2 text-xs font-normal text-ink-lo">今日</span>
              </div>
              <div className="text-[10px] text-ink-lo">
                累计 {g.total} · {g.label}
              </div>
            </div>
          ))}
        </div>
      )}
      {kpi?.fallbackAlert && (
        <div className="rounded-lg bg-alert-soft ring-1 ring-alert/40 px-3 py-2 text-xs text-alert">
          ⚠ 出现 fallback 免检入库：查重层在该轮空转，记忆未经查重直接落库（kill-switch 事件，票11 观测口径）。
        </div>
      )}

      <div className="flex items-start justify-between gap-3">
        <p className="text-xs text-ink-lo leading-relaxed">
          作用：逐条回看记忆的合并/更新/拦截决策——这条决策动了哪些记录、为什么，用于核查入库质量与异常（指纹误拦、fallback 免检等）。
          口径：数据来自当前 gateway 日志尾部窗口（自日志轮转点起 <b>{st.windowEvents ?? 0}</b> 条锚点事件）。
          日志轮转后历史决策不可见，审计历史覆盖由审计快照（票12）后续接入。仅展示与回溯，不做编辑/回滚。
        </p>
        <button onClick={() => setReload((n) => n + 1)} className="shrink-0 rounded-md px-2 py-1 text-xs ring-1 ring-line text-ink hover:bg-panel-2">
          刷新
        </button>
      </div>

      {st.loading && <div className="text-sm text-ink-lo">加载中…</div>}
      {st.error && <div className="rounded-lg bg-alert-soft ring-1 ring-alert/40 p-3 text-sm text-alert">{st.error}</div>}

      {/* 主列表：合并/更新决策流水（默认倒序最新在前；筛选 + 分批展示） */}
      <div className="rounded-lg bg-panel ring-1 ring-line p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">
            合并/更新决策流水（{filtered.length} 条）
          </span>
          <span className="flex-1" />
          <select
            value={actionFilter}
            onChange={(e) => {
              setActionFilter(e.target.value as "all" | "merge" | "update");
              setShown(50);
            }}
            className="rounded-md bg-panel ring-1 ring-line px-2 py-1 text-xs"
          >
            <option value="all">全部动作</option>
            <option value="merge">仅 merge</option>
            <option value="update">仅 update</option>
          </select>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setShown(50);
            }}
            title="起始日期（北京）"
            className="rounded-md bg-panel ring-1 ring-line px-2 py-1 text-xs"
          />
          <span className="text-xs text-ink-lo">→</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setShown(50);
            }}
            title="截止日期（北京）"
            className="rounded-md bg-panel ring-1 ring-line px-2 py-1 text-xs"
          />
          {/* 票21：快捷区间（近 N 天，北京日历日；激活态 cyan） */}
          {[1, 7, 30].map((days) => (
            <button
              key={days}
              onClick={() => applyPreset(days)}
              title={`最近 ${days} 天（北京日历日，截止=今天）`}
              className={`rounded-md px-2 py-1 text-xs ring-1 ${
                activePreset === days
                  ? "bg-cyan-soft text-cyan ring-cyan"
                  : "bg-panel text-ink ring-line hover:bg-panel-2"
              }`}
            >
              {/* 票21 追改：1天 → 当日（与本地用量页按钮文字一致） */}
              {days === 1 ? "当日" : `${days}天`}
            </button>
          ))}
        </div>
        <div className="max-h-[520px] overflow-y-auto divide-y divide-line/60 rounded-lg">
          {visible.map((e, idx) => {
            const key = `${e.recordId}-${e.at}-${idx}`;
            const ids = [e.recordId, ...e.targets.filter((t) => t !== e.recordId)];
            const open = expanded === key;
            return (
              <div key={key}>
                <button
                  onClick={() => void toggleRow(key, ids)}
                  className="w-full px-2 py-2 text-left text-xs hover:bg-row-hover transition-colors duration-[80ms]"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full px-2 py-0.5 font-medium ${ACTION_BADGE[e.action] ?? "bg-panel-2 text-ink"}`}
                    >
                      {e.action}
                    </span>
                    <span className="font-mono text-ink-lo">{fmt(e.at)}</span>
                    <span className="font-mono text-ink-hi" title={`新记录 id：${e.recordId}`}>
                      {e.recordId}
                    </span>
                    <span className="text-ink-lo">→</span>
                    <span className="min-w-0 break-all font-mono text-ink-lo" title={e.targets.join(", ") || "（none）无目标"}>
                      {e.targets.length > 0 ? e.targets.join(", ") : "（none）"}
                    </span>
                    {e.contentLen !== undefined && <span className="text-[10px] text-ink-lo">len {e.contentLen}</span>}
                    <SourceBadge label={e.sourceLabel} source={e.source} />
                    {/* 票20：锚点直带会话/模型（旧格式行缺省不注）；2026-10-28 会话 id 翻译为会话名 */}
                    {e.sessionId && (
                      <span
                        className="font-mono text-ink-lo"
                        title={`来源会话：${e.sessionTitle ?? "（未知名）"}（${e.sessionId}）`}
                      >
                        {e.sessionTitle
                          ? `${e.sessionTitle.length > 18 ? e.sessionTitle.slice(0, 17) + "…" : e.sessionTitle} · ${e.sessionId.slice(0, 12)}…`
                          : e.sessionId.length > 24
                            ? e.sessionId.slice(0, 23) + "…"
                            : e.sessionId}
                      </span>
                    )}
                    {e.model && (
                      <span className="font-mono text-ink-lo" title="判定层生效模型（(default)=层默认）">
                        {e.model}
                      </span>
                    )}
                    <span className="ml-auto shrink-0 text-ink-lo">{open ? "收起" : "展开对比"}</span>
                  </div>
                </button>
                {open && renderExpand(key, e.recordId, e.targets)}
              </div>
            );
          })}
          {!st.loading && filtered.length === 0 && (
            <div className="px-2 py-6 text-center text-sm text-ink-lo">
              当前窗口内无决策流水（锚点由蒸馏时产生：出现 merge/update 判定后此处可见）
            </div>
          )}
        </div>
        {filtered.length > shown && (
          <div className="mt-2 text-center">
            <button
              onClick={() => setShown((n) => n + 50)}
              className="rounded-md px-3 py-1 text-xs ring-1 ring-line text-ink hover:bg-panel-2"
            >
              显示更多（已显示 {shown}/{filtered.length}）
            </button>
          </div>
        )}
      </div>

      {/* 第二区：拦截与异常事件（fallback 免检标红；指纹拦截为守卫流水） */}
      <div className="rounded-lg bg-panel ring-1 ring-line p-3">
        <div className="mb-2 font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">
          拦截与异常事件（{incidents.length} 条）
        </div>
        <div className="max-h-[320px] overflow-y-auto divide-y divide-line/60 rounded-lg">
          {incidents.map((i, idx) => {
            const key = `inc-${i.kind}-${i.at}-${idx}`;
            const open = expanded === key;
            // 指纹拦截可展开看被拦截记录与孪生；fallback 无 id 不可展开
            const ids =
              i.kind === "fingerprint"
                ? [i.recordId ?? "", i.twin && i.twin !== "in-flight" ? i.twin : ""].filter(Boolean)
                : [];
            return (
              <div key={key}>
                {i.kind === "fingerprint" ? (
                  <button
                    onClick={() => void toggleRow(key, ids)}
                    className="w-full px-2 py-2 text-left text-xs hover:bg-row-hover transition-colors duration-[80ms]"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-panel-2 px-2 py-0.5 text-warn">指纹拦截</span>
                      <span className="font-mono text-ink-lo">{fmt(i.at)}</span>
                      <span className="font-mono text-ink-hi" title="被拦截记录 id">{i.recordId}</span>
                      <span className="text-ink-lo">≈</span>
                      <span className="font-mono text-ink-lo" title="同文孪生记录 id（in-flight=并发组在途）">
                        {i.twin}
                      </span>
                      <SourceBadge label={i.sourceLabel} source={i.source} />
                      {/* 票20：锚点直带会话/模型（旧格式行缺省不注）；2026-10-28 会话 id 翻译为会话名 */}
                      {i.sessionId && (
                        <span
                          className="font-mono text-ink-lo"
                          title={`拦截发生会话：${i.sessionTitle ?? "（未知名）"}（${i.sessionId}）`}
                        >
                          {i.sessionTitle
                            ? `${i.sessionTitle.length > 18 ? i.sessionTitle.slice(0, 17) + "…" : i.sessionTitle} · ${i.sessionId.slice(0, 12)}…`
                            : i.sessionId.length > 24
                              ? i.sessionId.slice(0, 23) + "…"
                              : i.sessionId}
                        </span>
                      )}
                      {i.model && (
                        <span className="font-mono text-ink-lo" title="判定层生效模型（(default)=层默认）">
                          {i.model}
                        </span>
                      )}
                      <span className="ml-auto shrink-0 text-ink-lo">{open ? "收起" : "展开"}</span>
                    </div>
                  </button>
                ) : (
                  <div className="px-2 py-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-panel-2 px-2 py-0.5 text-alert" title="kill-switch：该轮查重空转，记忆未经查重直接落库">
                        fallback 免检
                      </span>
                      <span className="font-mono text-ink-lo">{fmt(i.at)}</span>
                      <span className="rounded bg-panel-2 px-1.5 py-px font-mono text-[10px] text-ink" title="fallback 原因标签">
                        {i.reason}
                      </span>
                      <span className="text-alert">该轮记忆未经查重直接入库</span>
                      {/* 票19：锚点直带来源（旧格式行三字段缺省不注）；2026-10-28 会话 id 翻译 */}
                      <SourceBadge label={i.sourceLabel} source={i.source} />
                      {i.sessionId && (
                        <span
                          className="font-mono text-ink-lo"
                          title={`来源会话：${i.sessionTitle ?? "（未知名）"}（${i.sessionId}）`}
                        >
                          {i.sessionTitle
                            ? `${i.sessionTitle.length > 18 ? i.sessionTitle.slice(0, 17) + "…" : i.sessionTitle} · ${i.sessionId.slice(0, 12)}…`
                            : i.sessionId.length > 24
                              ? i.sessionId.slice(0, 23) + "…"
                              : i.sessionId}
                        </span>
                      )}
                      {i.model && (
                        <span className="font-mono text-ink-lo" title="判定层生效模型（(default)=层默认）">
                          {i.model}
                        </span>
                      )}
                    </div>
                  </div>
                )}
                {open && i.kind === "fingerprint" && renderFingerprintExpand(key, i.recordId ?? "", i.twin)}
              </div>
            );
          })}
          {!st.loading && incidents.length === 0 && (
            <div className="px-2 py-6 text-center text-sm text-ink-lo">
              当前窗口内无拦截/异常事件（fallback 无=查重健康，指纹拦截无=无同文竞态）
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
