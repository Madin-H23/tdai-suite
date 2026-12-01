// 总览首页：基建一屏读数。数据全部来自既有 API（/api/quota/local、/api/health）
// 与本机缓存（厂商最近一次查询窗口）∪ 服务端快照（多端同源），KPI 卡点击直达对应模块页。
import { useEffect, useState } from "react";
import { StatCard } from "../components/StatCard.js";
import { fmtShortIso } from "../lib/quota.js";
import {
  fmtTok, fmtNum, readVendorCacheViews, readHiddenProviderIds, pctColor, barColor, readFrames,
  collectAlerts, collectStaleCaches, mergeVendorViews, pendingAlerts, markNotified, readNotified,
  type VendorCacheView, type QuotaAlert,
} from "../lib/quota.js";
import { GATEWAY_PORT } from "../lib/endpoints.js";

interface LocalToday {
  ok: boolean;
  /** /api/quota/local 的窗口汇总字段名是 window（此前接口名误写 today，tsc 早红、vite 不校验故未暴露） */
  window?: { requests: number; input: number; total: number; cacheRead: number };
  current?: { title: string; ctxInput: number; active: boolean; sid?: string } | null;
  tools?: { allTime: { calls: number; errors: number } };
}

export default function OverviewPage({
  onNavigate,
  active,
}: {
  onNavigate: (page: "memory" | "quota-vendors" | "quota-local", opts?: { vendorId?: string }) => void;
  /** keep-alive 场景：非当前页时暂停轮询（首次挂载或重新激活时拉一次） */
  active?: boolean;
}) {
  const [today, setToday] = useState<LocalToday | null>(null);
  const [gateway, setGateway] = useState<{ healthy: boolean; error?: string } | null>(null);
  const [activeProvider, setActiveProvider] = useState<{ active: string; model: string } | null>(null);
  const [vendors, setVendors] = useState<VendorCacheView[]>([]);
  // 额度告警：≥90% 或预测重置前撞线（去重键含 instanceId+窗口+resetAt）
  const [alerts, setAlerts] = useState<QuotaAlert[]>([]);
  // 过期缓存（凭证未存/长期未查询）：灰色中性提示，不混入红告警
  const [staleCaches, setStaleCaches] = useState<Array<{ instanceId: string; name: string; ageMs: number }>>([]);

  function refresh() {
    fetch("/api/quota/local?range=1").then((r) => r.json()).then(setToday).catch(() => setToday({ ok: false }));
    fetch("/api/overview")
      .then((r) => r.json())
      .then((d) => {
        setGateway(d.gateway ?? { healthy: false, error: "不可达" });
        setActiveProvider(d.provider ?? null);
      })
      .catch(() => setGateway({ healthy: false, error: "不可达" }));
    // 与额度页同一显示模型：隐藏/改名/自定义标签/排序四类设置在此同步生效。
    // 2026-10-12：∪ 服务端快照（多端同源）按 updatedAt 取新；告警输入带
    // updatedAt 过时效闸（resetAt 已过/超 24h 不告警，改走灰色过期提示）。
    // 2026-10-13：快照独有厂商同样受隐藏开关与幽灵过滤约束（mergeVendorViews 内）。
    const views = readVendorCacheViews();
    const hidden = readHiddenProviderIds();
    fetch("/api/quota/snapshot")
      .then((r) => r.json())
      .then((snap: { updatedAt: string; vendors: Array<{ instanceId: string; name: string; windows: Array<{ label: string; percentage: number | null }> }> }) => {
        const merged = mergeVendorViews(views, snap, hidden);
        setVendors(merged);
        recomputeAlerts(merged);
      })
      .catch(() => {
        setVendors(views);
        recomputeAlerts(views);
      });
  }

  function recomputeAlerts(views: VendorCacheView[]) {
    const inputs = views.map((v) => ({
      instanceId: v.instanceId,
      name: v.name,
      windows: v.windows,
      frames: readFrames(v.instanceId),
      updatedAt: v.updatedAt,
    }));
    setAlerts(collectAlerts(inputs, Date.now()));
    setStaleCaches(collectStaleCaches(inputs, Date.now()));
  }

  useEffect(() => {
    if (active === false) return; // 隐藏页暂停 60s 轮询，激活时重拉
    refresh();
    const t = setInterval(refresh, 60_000);
    return () => clearInterval(t);
  }, [active]);

  // 浏览器 Notification：授权一次，之后只推未提醒过的告警（去重键含
  // instanceId+窗口+resetAt，换窗口期才会再推；已提醒集合落 localStorage）
  useEffect(() => {
    if (active === false) return;
    const pending = pendingAlerts(alerts, readNotified());
    if (!pending.length) return;
    if (typeof Notification !== "undefined") {
      if (Notification.permission === "default") void Notification.requestPermission().catch(() => {});
      if (Notification.permission === "granted") {
        for (const a of pending.slice(0, 5)) {
          new Notification(`额度告警 · ${a.name}`, { body: `${a.label} — ${a.message}` });
        }
      }
    }
    markNotified(pending.map((a) => a.key));
  }, [alerts, active]);

  return (
    <div>
      {/* 2026-11-05 精修：条内纵向 padding 归一 4/8 网格（py-2.5=10px 离网 → py-2=8px） */}
      {alerts.length > 0 && (
        <div className="mb-4 rounded-lg bg-alert-soft ring-1 ring-alert/40 px-4 py-2">
          <div className="text-sm font-medium text-alert">⚠ 额度告警（{alerts.length}）</div>
          <ul className="mt-1 space-y-0.5 text-xs text-alert">
            {alerts.map((a) => (
              <li key={a.key}>
                {a.name} · {a.label}（{a.pct.toFixed(1)}%）— {a.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 过期缓存灰条：不作为告警，只提示「该去重新查一次/存凭证了」 */}
      {staleCaches.length > 0 && (
        <div className="mb-4 rounded-lg bg-panel-2/60 ring-1 ring-line px-4 py-2 text-xs text-ink-lo">
          <span className="font-medium text-ink">数据过期（不参与告警）：</span>
          {staleCaches
            .map((s) => `${s.name} · 缓存 ${s.ageMs === Infinity ? "无时间戳" : fmtShortIso(Date.now() - s.ageMs)}`)
            .join("；")}
          。凭证未存的厂商不会被自动刷新——到厂商额度页查询一次并「存服务端」。
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatCard
          eyebrow="TDAI Gateway · 记忆网关状态"
          value={gateway ? (gateway.healthy ? "● 正常" : "● 异常") : "探测中…"}
          tone={gateway?.healthy ? "good" : "bad"}
          sub={`${GATEWAY_PORT} · loopback · 记忆蒸馏`}
          hint={gateway?.error}
          onClick={() => onNavigate("memory")}
          clickHint="记忆运维 →"
        />
        <StatCard
          eyebrow="TDAI Active Provider · 当前生效厂商"
          value={activeProvider?.active || "—"}
          sub={activeProvider?.model}
          hint="生效厂商 · yaml llm 块"
          onClick={() => onNavigate("memory")}
          clickHint="记忆运维 →"
        />
        <StatCard
          eyebrow="Context · 当前会话上下文容量"
          value={fmtTok(today?.current?.ctxInput)}
          unit="tok"
          sub={(() => {
            const ctx = today?.current?.ctxInput;
            const pct = ctx != null && ctx > 0 ? Math.min(100, Math.round((ctx / 1e6) * 100)) : null;
            const title = today?.current?.title ?? "";
            return pct != null ? `${title || "当前会话"} · 约 ${pct}% / 1M` : title || undefined;
          })()}
          tone={today?.current?.active ? "good" : "neutral"}
          hint="窗口按 1M 兜底口径"
          onClick={() => onNavigate("quota-local")}
          clickHint="本地用量 →"
        />
        <StatCard
          eyebrow="Today Tokens · 今日消耗（本地）"
          value={fmtTok(today?.window?.total)}
          unit="tok"
          sub={`${fmtNum(today?.window?.requests)} 次请求 · input ${fmtTok(today?.window?.input)} · 缓存读 ${fmtTok(today?.window?.cacheRead)}`}
          hint="ZCode 本地库 · 当日"
          onClick={() => onNavigate("quota-local")}
          clickHint="本地用量 →"
        />
      </div>

      <div className="mt-6 rounded-lg bg-panel ring-1 ring-line p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">Vendor Quota · 最近一次查询缓存</span>
          <button onClick={() => onNavigate("quota-vendors")} className="font-mono text-[10px] text-phos hover:underline">
            去查询 →
          </button>
        </div>
        {vendors.length === 0 ? (
          <div className="text-xs text-ink-lo">
            暂无缓存。到「额度监控 → 厂商额度」填凭证查询后，这里会显示各厂商全部额度窗口的用量百分比。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {vendors.map((v) => (
              <button
                key={v.instanceId}
                onClick={() => onNavigate("quota-vendors", { vendorId: v.instanceId })}
                className="rounded-lg bg-panel-2/50 ring-1 ring-line p-3 text-left hover:ring-phos/40 transition"
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-ink-hi" title={v.instanceId}>{v.name}</span>
                  {/* 数据龄角标：一眼看出这条缓存有多旧（多端快照/本地缓存统一口径） */}
                  {v.updatedAt && (
                    <span className="shrink-0 font-mono text-[9px] text-ink-lo" title={`数据截至 ${v.updatedAt}`}>
                      截至 {fmtShortIso(v.updatedAt)}
                    </span>
                  )}
                </div>
                <ul className="space-y-1.5">
                  {v.windows.map((w) => {
                    const p = Number(w.percentage);
                    const pct = Number.isFinite(p) ? Math.round(p) : null;
                    return (
                      <li key={w.label} className="flex items-center gap-2 text-xs">
                        <span className="w-20 shrink-0 truncate text-ink-lo" title={w.label}>{w.label}</span>
                        <div className="h-1.5 flex-1 rounded bg-line/60 overflow-hidden">
                          <div
                            className={`h-full ${pct !== null ? barColor(pct) : "bg-line"}`}
                            style={{ width: `${pct ?? 0}%` }}
                          />
                        </div>
                        <span className={`w-10 shrink-0 text-right font-mono tabular-nums ${pct !== null ? pctColor(pct) : "text-ink-lo"}`}>
                          {pct !== null ? `${pct}%` : "—"}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="mt-4 rounded-lg bg-panel ring-1 ring-line p-4 text-xs text-ink-lo">
        模块导航：左侧「记忆运维」= TDAI Gateway 运维面板（厂商切换/数据视图/备份/日志）；「额度监控」= 厂商套餐额度与 ZCode 本地用量明细。
        总览数据 60 秒自动刷新；厂商窗口为最近一次查询缓存。
      </div>
    </div>
  );
}
