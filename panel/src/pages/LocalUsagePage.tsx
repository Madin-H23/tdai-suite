// 本地用量页：ZCode 本地库只读明细（自 quota-tool「本地用量」页 React 重写，口径零漂移）。
// 五卡片 + 统计窗口 + 会话排行 + 模型分布 + 工具调用 + workspace 聚合。
import { useCallback, useEffect, useState } from "react";
import { StatCard } from "../components/StatCard.js";
import { fmtTok, fmtNum, fmtDur, fmtShortIso, dirTail, paginate } from "../lib/quota.js";

interface LocalUsage {
  ok: boolean;
  reason?: string;
  error?: string;
  rangeDays?: number;
  /** 已完成请求汇总（随 range 窗口切换） */
  window?: { requests: number; input: number; output: number; cacheRead: number; total: number };
  sessions?: Array<{ sid: string; title: string; directory: string; requests: number; total: number; lastActive: number }>;
  current?: { title: string; ctxInput: number; active: boolean; lastActive: number } | null;
  speed?: { model: string; tps: number; ttftMs: number; output: number } | null;
  models?: Array<{ provider: string; providerName: string | null; model: string; requests: number; total: number }>;
  tools?: { allTime: { calls: number; errors: number }; window: Array<{ name: string; calls: number; errors: number; durationMs: number }> };
}

// 统计窗口四档：数值档位走后端白名单，all=全期合计（后端内部 days=0）
const RANGES = [
  { value: "1", label: "当日" },
  { value: "7", label: "近 7 天" },
  { value: "30", label: "近 30 天" },
  { value: "all", label: "全期合计" },
] as const;

// 会话排行每页条数（2026-10-30：原 Top 12 硬截断改为每页 10 条 + 分页翻完）
const SESS_PAGE_SIZE = 10;

export default function LocalUsagePage({ role = "admin" }: { role?: "admin" | "guest" }) {
  const [luRange, setLuRange] = useState(() => {
    const v = localStorage.getItem("lu_range");
    return RANGES.some((r) => r.value === v) ? (v as string) : "7";
  });
  const [data, setData] = useState<LocalUsage | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // 三张排行表各自页码（切统计窗口/刷新后数据量变化，页码在渲染侧由 paginate 钳制）
  const [sessPage, setSessPage] = useState(1);
  const [modelPage, setModelPage] = useState(1);
  const [toolPage, setToolPage] = useState(1);
  const [wsKw, setWsKw] = useState("");
  const [ws, setWs] = useState<Record<string, unknown> | null>(null);
  const [wsBusy, setWsBusy] = useState(false);

  const load = useCallback((range: string) => {
    return fetch(`/api/quota/local?range=${range}`)
      .then((r) => r.json())
      .then(setData)
      .catch(() => setData({ ok: false, reason: "fetch" }));
  }, []);

  useEffect(() => {
    load(luRange);
  }, [luRange, load]);

  // 手动刷新（2026-10-20 用户需求）：本地库随 ZCode 会话持续写入，页面无自动轮询，
  // 按钮重读当前窗口数据
  async function refresh() {
    setRefreshing(true);
    try {
      await load(luRange);
    } finally {
      setRefreshing(false);
    }
  }

  async function queryWorkspace(kwOverride?: string) {
    // kwOverride：建议项点击时同步传参——setState 后闭包里读到的还是旧关键词
    const kw = (kwOverride ?? wsKw).trim();
    if (!kw) return;
    setWsBusy(true);
    try {
      const r = await fetch(`/api/quota/local/workspace?kw=${encodeURIComponent(kw)}`);
      setWs(await r.json());
    } catch (e) {
      setWs({ ok: false, error: String(e) });
    } finally {
      setWsBusy(false);
    }
  }

  // 档位文案（按钮用 RANGES 的「全期合计」；此处拼进"按X合计/工具·X Top10"等句式，用「全期」避免"合计合计"）
  let rangeLabel = `近 ${luRange} 天`;
  if (luRange === "all") {
    rangeLabel = "全期";
  } else if (luRange === "1") {
    rangeLabel = "当日";
  }
  const ok = data?.ok === true;
  const t = data?.window;
  const c = data?.current;
  const sp = data?.speed;
  const models = data?.models ?? [];
  const maxModel = models.length ? (models[0]?.total ?? 0) : 0;
  const tools = data?.tools;
  // 三张排行表分页（客户端切片；服务端全量下发，不再 limit 截断）
  const sessAll = role === "guest" ? [] : (data?.sessions ?? []);
  const sessPg = paginate(sessAll, sessPage, SESS_PAGE_SIZE);
  const modelsPg = paginate(models, modelPage, SESS_PAGE_SIZE);
  const toolsPg = paginate(tools?.window ?? [], toolPage, SESS_PAGE_SIZE);
  const wsTyped = ws as
    | {
        ok?: boolean;
        reason?: string;
        error?: string;
        matched?: boolean;
        query?: string;
        existingWorkspaces?: Array<{ directory: string; n: number }>;
        matchedDirs?: string[];
        mainCount?: number;
        subCount?: number;
        requests?: { main: number; sub: number; total: number };
        input?: number;
        cacheRead?: number;
        total?: number;
        span?: { first: number | null; last: number | null };
        sessions?: Array<{ sid: string; title: string; kind: string; requests: number; total: number; lastActive: number }>;
        models?: Array<{ model: string; requests: number; total: number }>;
      }
    | null;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">
          Statistics Window · 会话排行 / 模型分布 / 工具调用三卡随窗口切换
        </span>
        <div className="inline-flex items-center gap-2">
          <div className="inline-flex rounded-lg ring-1 ring-line overflow-hidden">
            {RANGES.map((r) => (
              <button
                key={r.value}
                onClick={() => {
                  setLuRange(r.value);
                  // 换窗口=换数据集，三张排行表页码一律回第 1 页（否则可能落在不存在页上）
                  setSessPage(1);
                  setModelPage(1);
                  setToolPage(1);
                  localStorage.setItem("lu_range", r.value);
                }}
                className={`px-3 py-1.5 text-xs transition ${
                  luRange === r.value ? "bg-phos text-bg font-medium" : "text-ink hover:bg-panel-2"
                } ${r.value !== "1" ? "border-l border-line" : ""}`}
              >
                {r.label}
              </button>
            ))}
          </div>
          <button
            onClick={() => void refresh()}
            disabled={refreshing}
            title="重新读取本地库（页面不自动轮询）"
            className={`rounded-lg ring-1 ring-line px-3 py-1.5 text-xs text-ink enabled:hover:bg-panel-2 disabled:opacity-50 ${refreshing ? "animate-spin" : ""}`}
          >
            ↻
          </button>
        </div>
      </div>

      {!ok && data && (
        <div className="mt-4 rounded-lg bg-panel ring-1 ring-line p-6 text-center text-sm text-ink-lo">
          {data.reason === "db-not-found"
            ? "ZCode 本地库不存在（本机未安装 ZCode 或数据目录变化）"
            : `ZCode 本地库暂不可读（${data.error ?? data.reason}），稍后重试`}
        </div>
      )}

      {ok && (
        <>
          <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-3">
            <StatCard
              eyebrow={`已完成请求 · ${rangeLabel}`}
              value={fmtTok(t?.total)}
              unit="tok"
              sub={`${fmtNum(t?.requests)} 次请求 · input ${fmtTok(t?.input)} · 缓存读 ${fmtTok(t?.cacheRead)}`}
            />
            <StatCard
              eyebrow="Context · 当前会话上下文容量"
              value={fmtTok(c?.ctxInput)}
              unit="tok"
              sub={`${c?.title ?? "暂无会话"} · 窗口按 1M 兜底口径`}
              tone={c?.active ? "good" : "neutral"}
              hint={c?.active ? "活跃中" : c ? `最近 ${fmtShortIso(c.lastActive)}` : undefined}
            />
            <StatCard
              eyebrow="Speed · 最近一次请求"
              value={sp && sp.tps ? String(sp.tps) : "—"}
              unit={sp && sp.tps ? "tok/s" : undefined}
              sub={sp ? `${sp.model} · 首字 ${(sp.ttftMs / 1000).toFixed(1)}s · 输出 ${fmtTok(sp.output)}` : undefined}
            />
          </div>

          {/* 会话排行（游客不展示会话名，管理员可见；每页 10 条，翻页看全量） */}
          <div className="mt-4 rounded-lg bg-panel ring-1 ring-line p-4 overflow-x-auto">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">
                Sessions · 每页 {SESS_PAGE_SIZE} 条{role === "admin" ? `（按${rangeLabel}合计 token）` : "（游客仅显示汇总，明细仅管理员可见）"}
              </div>
              <TablePager page={sessPg.page} totalPages={sessPg.totalPages} total={sessPg.total} onChange={setSessPage} />
            </div>
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-[11px] text-ink-lo">
                  <th className="py-2 px-3 text-left font-medium">#</th>
                  <th className="py-2 px-3 text-left font-medium">会话</th>
                  <th className="py-2 px-3 text-left font-medium">工作区</th>
                  <th className="py-2 px-3 text-right font-medium tabular-nums">请求</th>
                  <th className="py-2 px-3 text-right font-medium tabular-nums">合计</th>
                  <th className="py-2 px-3 text-right font-medium tabular-nums">最近活动</th>
                </tr>
              </thead>
              <tbody>
                {sessPg.slice.map((s, i) => (
                  <tr key={s.sid} className="border-t border-line hover:bg-panel-2/60">
                    <td className="py-2 px-3 text-ink-lo tabular-nums">{sessPg.offset + i + 1}</td>
                    <td className="py-2 px-3 text-ink-hi" title={s.title}>{s.title}</td>
                    <td className="py-2 px-3 text-ink" title={s.directory}>{dirTail(s.directory)}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{fmtNum(s.requests)}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{fmtTok(s.total)}</td>
                    <td className="py-2 px-3 text-right text-ink-lo tabular-nums">{fmtShortIso(s.lastActive)}</td>
                  </tr>
                ))}
                {!sessPg.total && (
                  <tr><td colSpan={6} className="py-6 text-center text-ink-lo">暂无数据</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {/* 模型分布 */}
          <div className="mt-4 rounded-lg bg-panel ring-1 ring-line p-4 overflow-x-auto">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">
                Models / Providers · {rangeLabel}
              </div>
              <TablePager page={modelsPg.page} totalPages={modelsPg.totalPages} total={modelsPg.total} onChange={setModelPage} />
            </div>
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-[11px] text-ink-lo">
                  <th className="py-2 px-3 text-left font-medium">模型</th>
                  <th className="py-2 px-3 text-left font-medium">供应商</th>
                  <th className="py-2 px-3 text-right font-medium tabular-nums">请求</th>
                  <th className="py-2 px-3 text-right font-medium tabular-nums">合计</th>
                  <th className="w-[30%]" />
                </tr>
              </thead>
              <tbody>
                {modelsPg.slice.map((m) => (
                  <tr key={m.provider + m.model} className="border-t border-line hover:bg-panel-2/60">
                    <td className="py-2 px-3 text-ink-hi" title={m.provider}>{m.model}</td>
                    <td className="py-2 px-3 text-ink" title={m.provider}>{m.providerName ?? m.provider}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{fmtNum(m.requests)}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{fmtTok(m.total)}</td>
                    <td>
                      <div className="h-1.5 rounded bg-line/60 overflow-hidden">
                        <div
                          className={`h-full ${maxModel ? "bg-phos" : ""}`}
                          style={{ width: maxModel ? `${Math.max(2, Math.round((m.total / maxModel) * 100))}%` : "0%" }}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
                {!modelsPg.total && <tr><td colSpan={5} className="py-6 text-center text-ink-lo">暂无数据</td></tr>}
              </tbody>
            </table>
          </div>

          {/* 工具调用 */}
          <div className="mt-4 rounded-lg bg-panel ring-1 ring-line p-4 overflow-x-auto">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">
                Tools · {rangeLabel}
                {luRange !== "all" && `（全历史 ${fmtTok(tools?.allTime.calls)} 次 / 错误 ${fmtTok(tools?.allTime.errors)}）`}
              </div>
              <TablePager page={toolsPg.page} totalPages={toolsPg.totalPages} total={toolsPg.total} onChange={setToolPage} />
            </div>
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-[11px] text-ink-lo">
                  <th className="py-2 px-3 text-left font-medium">工具</th>
                  <th className="py-2 px-3 text-right font-medium tabular-nums">次数</th>
                  <th className="py-2 px-3 text-right font-medium tabular-nums">错误</th>
                  <th className="py-2 px-3 text-right font-medium tabular-nums">总耗时</th>
                </tr>
              </thead>
              <tbody>
                {toolsPg.slice.map((r) => (
                  <tr key={r.name} className="border-t border-line hover:bg-panel-2/60">
                    <td className="py-2 px-3 text-ink-hi break-all">{r.name}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{fmtNum(r.calls)}</td>
                    <td className={`py-2 px-3 text-right tabular-nums ${r.errors > 0 ? "text-warn" : ""}`}>{r.errors}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{fmtDur(r.durationMs)}</td>
                  </tr>
                ))}
                {!toolsPg.total && (
                  <tr><td colSpan={4} className="py-6 text-center text-ink-lo">暂无数据</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {/* 工作区聚合 */}
          <div className="mt-4 rounded-lg bg-panel ring-1 ring-line p-4">
            <div className="mb-2 font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">
              Workspace · 主会话+子代理归并（子代理只按父会话归并，不重复计数）
            </div>
            <div className="flex gap-2">
              <input
                value={wsKw}
                onChange={(e) => setWsKw(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && queryWorkspace()}
                placeholder="如 ZCodeProject / AwardIE / 实习"
                className="flex-1 rounded-lg bg-input px-3 py-1.5 text-sm ring-1 ring-line focus:ring-phos focus:outline-none text-ink-hi"
              />
              <button
                onClick={() => queryWorkspace()}
                disabled={wsBusy}
                className="rounded-lg bg-phos px-4 py-1.5 text-sm font-medium text-bg hover:opacity-90 disabled:opacity-50"
              >
                {wsBusy ? "聚合中…" : "聚合"}
              </button>
            </div>
            <div className="mt-3 text-sm">
              {!ws && <div className="text-ink-lo text-xs">输入关键词后聚合该工作区的全部主会话与子代理消耗</div>}
              {ws && !wsTyped?.ok && <div className="text-alert text-xs">本地库不可读（{String(wsTyped?.error ?? wsTyped?.["reason"] ?? "unknown")}）</div>}
              {ws && wsTyped?.ok && wsTyped.matched === false && (
                <div>
                  <div className="text-xs text-ink-lo mb-2">
                    未找到目录含「{wsTyped.query}」的工作区。现有工作区（按会话数 Top 10）：
                  </div>
                  <ul className="space-y-1">
                    {(wsTyped.existingWorkspaces ?? []).map((w) => (
                      <li key={w.directory} className="flex justify-between gap-3 text-xs font-mono">
                        <button
                          className="text-phos hover:underline truncate"
                          onClick={() => {
                            setWsKw(dirTail(w.directory));
                            void queryWorkspace(dirTail(w.directory));
                          }}
                        >
                          {dirTail(w.directory)}
                        </button>
                        <span className="text-ink-lo truncate" title={w.directory}>{w.directory} · {w.n} 会话</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {ws && wsTyped?.ok && wsTyped.matched && (
                <div>
                  <div className="mb-2 text-xs text-ink-lo">
                    匹配 {wsTyped.matchedDirs?.length} 个目录 · 主会话 {wsTyped.mainCount} 个 + 子代理 {wsTyped.subCount} 个 ｜
                    请求 {fmtNum(wsTyped.requests?.total)}（主 {fmtNum(wsTyped.requests?.main)} / 子 {fmtNum(wsTyped.requests?.sub)}）·
                    input {fmtTok(wsTyped.input)}（缓存读 {fmtTok(wsTyped.cacheRead)}）· 合计 {fmtTok(wsTyped.total)} tok
                    {wsTyped.span?.first && ` · ${fmtShortIso(wsTyped.span.first)} ~ ${fmtShortIso(wsTyped.span.last ?? 0)}`}
                  </div>
                  <table className="w-full text-[13px]">
                    <thead>
                      <tr className="text-[11px] text-ink-lo">
                        <th className="py-2 px-3 text-left font-medium">#</th>
                        <th className="py-2 px-3 text-left font-medium">会话（按合计 Top 15）</th>
                        <th className="py-2 px-3 text-left font-medium"></th>
                        <th className="py-2 px-3 text-right font-medium tabular-nums">请求</th>
                        <th className="py-2 px-3 text-right font-medium tabular-nums">合计</th>
                        <th className="py-2 px-3 text-right font-medium tabular-nums">最近</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(wsTyped.sessions ?? []).map((s, i) => (
                        <tr key={s.sid} className="border-t border-line hover:bg-panel-2/60">
                          <td className="py-2 px-3 text-ink-lo tabular-nums">{i + 1}</td>
                          <td className="py-2 px-3 text-ink-hi" title={s.title}>{s.title}</td>
                          <td className={`py-2 px-3 text-xs ${s.kind === "main" ? "" : "text-ink-lo"}`}>{s.kind === "main" ? "主" : "子"}</td>
                          <td className="py-2 px-3 text-right tabular-nums">{fmtNum(s.requests)}</td>
                          <td className="py-2 px-3 text-right tabular-nums">{fmtTok(s.total)}</td>
                          <td className="py-2 px-3 text-right text-ink-lo tabular-nums">{fmtShortIso(s.lastActive)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {(wsTyped.models ?? []).length > 0 && (
                    <table className="w-full text-[13px] mt-2">
                      <thead>
                        <tr className="text-[11px] text-ink-lo">
                          <th className="py-2 px-3 text-left font-medium">按模型</th>
                          <th className="py-2 px-3 text-right font-medium tabular-nums">请求</th>
                          <th className="py-2 px-3 text-right font-medium tabular-nums">合计</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(wsTyped.models ?? []).map((m) => (
                          <tr key={m.model} className="border-t border-line">
                            <td className="py-2 px-3">{m.model}</td>
                            <td className="py-2 px-3 text-right tabular-nums">{fmtNum(m.requests)}</td>
                            <td className="py-2 px-3 text-right tabular-nums">{fmtTok(m.total)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** 排行表通用翻页器：上一页/下一页 + 页码与总数；仅一页时整体隐藏（无噪音） */
function TablePager({
  page,
  totalPages,
  total,
  onChange,
}: {
  page: number;
  totalPages: number;
  total: number;
  onChange: (p: number) => void;
}) {
  if (totalPages <= 1) return null;
  // 2026-11-05 精修：disabled 统一档 opacity-50 + 光标 not-allowed（全局 CSS）；
  // hover 用 enabled: 收口（原 disabled:pointer-events-none 会连 title 提示一起禁掉）
  const btn = "rounded-md px-2 py-1 text-xs ring-1 ring-line text-ink enabled:hover:bg-panel-2 disabled:opacity-50";
  return (
    <div className="flex items-center gap-2">
      <span className="font-mono text-[10px] text-ink-lo tabular-nums">
        第 {page} / {totalPages} 页 · 共 {total} 个
      </span>
      <button className={btn} disabled={page <= 1} onClick={() => onChange(page - 1)} title="上一页">
        ‹
      </button>
      <button className={btn} disabled={page >= totalPages} onClick={() => onChange(page + 1)} title="下一页">
        ›
      </button>
    </div>
  );
}
