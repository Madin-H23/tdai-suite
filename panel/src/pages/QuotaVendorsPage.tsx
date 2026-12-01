// 厂商额度页：quota-tool 核心能力 React 重写——填凭证→查询→窗口卡片→明细。
// 布局（2026-10-30 重设计）：顶部横向厂商页签 + 单列主区（原左侧 220px 列表因高度
// 远低于右栏留下大片空白，改页签后无列绑定即无空洞）。
// 凭证/结果存本机 localStorage（q_creds_<id> / q_result_<id>），服务端零落盘。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ModelUsagePanel from "../components/ModelUsagePanel.js";
import {
  fmtNum, fmtShortIso, getStoredCreds, saveStoredCreds, cachedResult, storeResult,
  pctColor, barColor, applyProviderOrder, appendSample, clearSamples, readFrames,
  windowSeries, predictWindow, ALERT_THRESHOLD,
  type QuotaResult, type QuotaWindow, type QuotaField, type QuotaSample, type WindowPrediction,
} from "../lib/quota.js";

interface ProviderMeta {
  id: string;
  name: string;
  fields: QuotaField[];
  /** 自定义实例：实际查询使用的内置后端 id */
  backendId?: string;
}

interface CustomInstance {
  backendId: string;
  label: string;
  createdAt: string;
}

interface Status {
  html: string;
  type: "ok" | "error";
}

// 迷你趋势线：纯内联 SVG（不引图表库）。>=2 帧才画；颜色随最新水位。
function Sparkline({ series }: { series: QuotaSample[] }) {
  if (series.length < 2) return null;
  const w = 100;
  const h = 22;
  const pts = series
    .map((s, i) => {
      const x = (i / (series.length - 1)) * w;
      const y = h - (Math.max(0, Math.min(100, s.pct)) / 100) * h;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const last = series[series.length - 1]?.pct ?? 0;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={`mt-1.5 h-6 w-full ${pctColor(last)}`} preserveAspectRatio="none" aria-hidden>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth={1} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function WindowCard({ w, series, prediction }: { w: QuotaWindow; series: QuotaSample[]; prediction: WindowPrediction | null }) {
  const p = Number(w.percentage);
  const pct = Number.isFinite(p) ? Math.max(0, Math.min(100, p)) : null;
  const color = pct !== null ? pctColor(pct) : "text-ink-lo";
  const bar = pct !== null ? barColor(pct) : "bg-line";
  const reset = w.resetAt ? ` · 重置 ${fmtShortIso(w.resetAt)}` : "";
  // 撞线标注：pct 已 ≥ 预警线 → 红；仅预测撞线 → 黄
  const burnout = prediction?.exhaustsBeforeReset === true;
  return (
    <div className="rounded-lg bg-panel ring-1 ring-line p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] text-ink">{w.label}{reset}</span>
        <span className={`font-mono text-lg font-semibold tabular-nums ${color}`}>{pct !== null ? `${pct.toFixed(1)}%` : "—"}</span>
      </div>
      <div className="mt-2 h-1.5 rounded bg-line/60 overflow-hidden">
        <div className={`h-full ${bar}`} style={{ width: `${pct ?? 0}%` }} />
      </div>
      <Sparkline series={series} />
      {burnout && (
        <div
          className={`mt-1.5 rounded-md px-2 py-1 text-[11px] ${
            (pct ?? 0) >= ALERT_THRESHOLD ? "bg-alert-soft text-alert" : "bg-warn-soft text-warn"
          }`}
          title={
            prediction?.ratePerHour != null
              ? `耗速 ${prediction.ratePerHour.toFixed(2)}%/h${prediction?.etaHours != null ? ` · 约 ${prediction.etaHours.toFixed(1)}h 后撞 100%` : ""}`
              : undefined
          }
        >
          ⚠ 按当前耗速，重置前耗尽
        </div>
      )}
    </div>
  );
}

function fmtValue(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "number") return Number.isInteger(v) ? fmtNum(v) : String(v);
  return String(v);
}

/** 总览厂商卡跳转焦点：id=目标实例；n=跳转序号（App 每次跳转自增）——
 *  重复跳同一厂商时 n 变化仍能触发本页 focus effect（纯 id 同值会被 React 去重） */
export interface VendorFocus {
  id: string;
  n: number;
}

export default function QuotaVendorsPage({ focus, active }: { focus?: VendorFocus; active?: boolean }) {
  const [providers, setProviders] = useState<ProviderMeta[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [result, setResult] = useState<QuotaResult | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [querying, setQuerying] = useState(false);
  const [savedTag, setSavedTag] = useState(false);
  // 服务端已存凭证（providerId → 字段名列表）；表单留空时查询自动落服务端凭证
  const [serverKeys, setServerKeys] = useState<Record<string, string[]>>({});
  // 设置：显示开关与排序（localStorage：q_quota_hidden / q_quota_order）
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [hidden, setHidden] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("q_quota_hidden") ?? "[]") as string[]; } catch { return []; }
  });
  const [order, setOrder] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("q_quota_order") ?? "[]") as string[]; } catch { return []; }
  });
  const [autoRefresh, setAutoRefresh] = useState(() => Number(localStorage.getItem("q_autorefresh") || 0));
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const busyIdsRef = useRef<Set<string>>(new Set());
  // queryInstance（useCallback 空依赖）内据此判断刷新的是否当前选中实例
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  // 服务端凭证最新态（focus/激活 effect 只依赖各自触发器，用 ref 读最新值）
  const serverKeysRef = useRef<Record<string, string[]>>({});
  serverKeysRef.current = serverKeys;
  // 自定义实例（同后端多账号/新账号）：localStorage q_quota_custom
  const [customs, setCustoms] = useState<Record<string, CustomInstance>>(() => {
    try { return JSON.parse(localStorage.getItem("q_quota_custom") ?? "{}") as Record<string, CustomInstance>; } catch { return {}; }
  });
  const [addForm, setAddForm] = useState<{ backendId: string; label: string } | null>(null);
  // 重命名覆盖（内置厂商显示名）：localStorage q_quota_labels
  const [labels, setLabels] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem("q_quota_labels") ?? "{}") as Record<string, string>; } catch { return {}; }
  });
  // 已删除内置厂商（可经「恢复默认」找回）：localStorage q_quota_deleted
  const [deleted, setDeleted] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("q_quota_deleted") ?? "[]") as string[]; } catch { return []; }
  });
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  useEffect(() => {
    fetch("/api/quota/providers")
      .then((r) => r.json())
      .then((list: ProviderMeta[]) => {
        setProviders(list);
        setSelectedId((cur) => cur || list[0]?.id || "");
      })
      .catch(() => setStatus({ html: "本地服务不可达", type: "error" }));
    fetch("/api/quota/keys")
      .then((r) => r.json())
      .then((infos: Array<{ providerId: string; fields: string[] }>) => {
        setServerKeys(Object.fromEntries(infos.map((i) => [i.providerId, i.fields])));
      })
      .catch(() => setServerKeys({}));
  }, []);

  // 实例列表 = 内置厂商 + 自定义实例（自定义沿用其 backend 的凭证字段）；useMemo 稳定引用，
  // 否则 selected 每次渲染都是新对象，会触发「切厂商」effect 无限重跑
  const instances: ProviderMeta[] = useMemo(() => [
    ...providers.filter((p) => !deleted.includes(p.id)).map((p) => ({ ...p, name: labels[p.id] ?? p.name })),
    ...Object.entries(customs).map(([id, c]) => {
      const backend = providers.find((p) => p.id === c.backendId);
      return { id, name: labels[id] ?? c.label, fields: backend?.fields ?? [], backendId: c.backendId };
    }),
  ], [providers, customs, labels, deleted]);
  const selected = instances.find((p) => p.id === selectedId);

  // 未保存的表单草稿（切厂商后保留，避免重打）
  const draftRef = useRef<Record<string, Record<string, string>>>({});
  // 当前表单值（兜底清理时用来判断"用户是否刚改过这个字段"）——2026-10-20
  const credsRef = useRef<Record<string, string>>({});
  useEffect(() => {
    credsRef.current = creds;
  }, [creds]);
  // 各实例最近一次查询失败的原始错误（列表 ⚠ 红点 + 悬停原文；成功时清除）
  const [queryErrors, setQueryErrors] = useState<Record<string, string>>({});
  // 查询单个实例：写入结果缓存（手动查询与全局自动刷新共用）
  const queryInstance = useCallback(async (inst: ProviderMeta, values: Record<string, string>) => {
    try {
      const res = await fetch("/api/quota/query", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: inst.backendId ?? inst.id, instanceId: inst.id, credentials: values }),
      });
      const body = await res.json();
      if (body.ok) {
        setQueryErrors((m) => { const n = { ...m }; delete n[inst.id]; return n; });
        storeResult(inst.id, body as QuotaResult);
        // 燃尽历史采样（手动与自动刷新都算）：与结果缓存同帧写入
        appendSample(inst.id, body as QuotaResult);
        // 查询成功即推送厂商窗口快照（多端总览同源展示；凭证永不入快照）
        void fetch("/api/quota/snapshot", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            instanceId: inst.id,
            name: inst.name,
            windows: (body as QuotaResult).windows.map((w) => ({ label: w.label, percentage: w.percentage })),
          }),
        }).catch(() => {});
        // 服务端兜底命中（2026-10-20）：本机凭证副本失效（key 轮换/过期），服务端
        // 已存凭证顶上并成功 → 把本机那份失效副本清掉，否则它会一直盖住服务端。
        //
        // 2026-10-20 修正（凭据丢失风险）：**只在当前值仍等于本次提交值时才删**。
        // 用户可能刚手填了新 key（还没保存）就点了查询——那种情况下新值不能被抹掉。
        const serverFields = (body as { serverCredsFields?: string[] }).serverCredsFields ?? [];
        if (body.serverCredsUsed && serverFields.length > 0) {
          const local = getStoredCreds(inst.id);
          const draft = draftRef.current[inst.id];
          const stale: string[] = [];   // 确认为失效副本 → 可删
          const kept: string[] = [];    // 与提交值不同（用户新填的）→ 不动
          for (const f of serverFields) {
            const submitted = String(values[f] ?? "");
            const current = String(
              inst.id === selectedIdRef.current ? (credsRef.current[f] ?? "") : (local[f] ?? ""),
            );
            if (current && current === submitted) stale.push(f);
            else if (current) kept.push(f);
            else stale.push(f);
          }
          if (stale.length) {
            const nextLocal: Record<string, string> = { ...local };
            for (const f of stale) delete nextLocal[f];
            saveStoredCreds(inst.id, nextLocal);
            if (draft) {
              const nextDraft = { ...draft };
              for (const f of stale) delete nextDraft[f];
              draftRef.current[inst.id] = nextDraft;
            }
            if (inst.id === selectedIdRef.current) {
              setCreds((c) => { const n = { ...c }; for (const f of stale) delete n[f]; return n; });
            }
          }
          setStatus({
            html:
              `✓ 查询成功（本机凭证副本已失效，已改用服务端已存凭证` +
              (stale.length ? `并清除本机副本：${stale.join("、")}` : "") +
              (kept.length ? `；你填的 ${kept.join("、")} 未被采纳，已保留` : "") +
              "）",
            type: "ok",
          });
        }
        // 周期刷新当前选中实例时同步界面（此前只有手动查询会 setResult）
        if (inst.id === selectedIdRef.current) setResult(cachedResult(inst.id));
        return { ok: true, serverCredsUsed: Boolean(body.serverCredsUsed), serverCredsFields: serverFields };
      }
      // 原始错误透出（2026-10-12 PM 评审 P0-3）：17 家新适配器首用排障靠它。
      // 2026-10-20：服务端兜底**也失败**时，把 serverCredsRetryError 一并透出——
      // 它是唯一可行动的信息（"服务端那份也失败"），此前只有后端产出、前端丢弃。
      const retryErr = String((body as { serverCredsRetryError?: string }).serverCredsRetryError ?? "");
      const errText = String(body.error ?? "接口返回异常") + (retryErr ? `（服务端已存凭证也不可用：${retryErr}）` : "");
      setQueryErrors((m) => ({ ...m, [inst.id]: errText }));
      return { ok: false, error: errText };
    } catch (e) {
      setQueryErrors((m) => ({ ...m, [inst.id]: String(e) }));
      return { ok: false, error: String(e) };
    }
  }, []);

  // 切换厂商：恢复草稿或已存凭证 + 恢复缓存结果；有凭证（本机或服务端）则立即刷新该实例
  useEffect(() => {
    if (!selected) return;
    const stored = getStoredCreds(selected.id);
    setCreds(draftRef.current[selected.id] ?? stored);
    setResult(cachedResult(selected.id));
    setStatus(null);
    const localHas = selected.fields.some((f) => f.required && (stored[f.key] ?? "").trim() !== "");
    const serverHas = (serverKeys[selected.id]?.length ?? 0) > 0;
    if (localHas || serverHas) void queryInstance(selected, stored);
  }, [selectedId, selected, serverKeys, queryInstance]);

  // 实例列表引用（focus effect 只依赖 focus，避免 instances 变化导致重复跳转查询）
  const instancesRef = useRef<ProviderMeta[]>([]);
  instancesRef.current = instances;

  // 总览厂商卡定位：焦点变化时选中该厂商（若被设置隐藏则自动恢复显示）。
  // 查询分工（2026-10-30 用户报障「跳转后不更新查询」修复）：
  //   - 跳往**不同**厂商 → 只切选中，由上方「切厂商」effect 负责查询（避免双查）；
  //   - 跳往**已选中**的同值厂商 → 切厂商 effect 不重跑（selectedId 没变），由此处补查，
  //     否则落地看到的是旧缓存，用户必须手点厂商页签或查询额度才更新。
  //   n（跳转序号）每次自增，保证重复跳同一厂商也能走到这里（纯 id 同值被 React 去重）。
  useEffect(() => {
    if (!focus) return;
    const id = focus.id;
    const sameAsCurrent = selectedIdRef.current === id;
    setSelectedId(id);
    setHidden((h) => {
      if (!h.includes(id)) return h;
      const next = h.filter((x) => x !== id);
      localStorage.setItem("q_quota_hidden", JSON.stringify(next));
      return next;
    });
    if (!sameAsCurrent) return;
    const inst = instancesRef.current.find((p) => p.id === id);
    if (!inst) return; // providers 未加载完：切厂商 effect 会在 selected 就绪后接力查询
    if (busyIdsRef.current.has(inst.id)) return;
    const stored = getStoredCreds(inst.id);
    const localHas = inst.fields.some((f) => f.required && (stored[f.key] ?? "").trim() !== "");
    const serverHas = (serverKeysRef.current[inst.id]?.length ?? 0) > 0;
    if (!localHas && !serverHas) return;
    busyIdsRef.current.add(inst.id);
    void queryInstance(inst, stored).finally(() => busyIdsRef.current.delete(inst.id));
  }, [focus, queryInstance]);

  function save() {
    if (!selected) return;
    const values: Record<string, string> = {};
    for (const f of selected.fields) values[f.key] = creds[f.key] ?? "";
    draftRef.current[selected.id] = values;
    saveStoredCreds(selected.id, values);
    setSavedTag(true);
    setTimeout(() => setSavedTag(false), 2000);
  }

  // keep-alive 复入刷新：页面 隐藏→激活 沿刷新当前选中实例。此前进页只认「切厂商」effect，
  // 复入同一页（侧栏再点/从总览返回）不重选不查询 → 显示旧缓存（2026-10-30 用户报障）。
  // 首挂载时 active 已为 true（prevActive 初值=active），不重复刷——切厂商 effect 已覆盖。
  const prevActiveRef = useRef(active);
  useEffect(() => {
    const wasActive = prevActiveRef.current;
    prevActiveRef.current = active;
    if (active !== true || wasActive === true) return;
    if (!selected) return;
    if (busyIdsRef.current.has(selected.id)) return; // 同帧 focus 跳转已在查，不重复
    const stored = getStoredCreds(selected.id);
    const localHas = selected.fields.some((f) => f.required && (stored[f.key] ?? "").trim() !== "");
    const serverHas = (serverKeys[selected.id]?.length ?? 0) > 0;
    if (!localHas && !serverHas) return;
    busyIdsRef.current.add(selected.id);
    void queryInstance(selected, stored).finally(() => busyIdsRef.current.delete(selected.id));
  }, [active, selected, serverKeys, queryInstance]);

  // 全局自动刷新：按设置周期顺序刷新所有已配凭证的实例（本机凭证或服务端凭证任一存在），
  // 切到任何厂商看到的都是周期内的新数据；顺序执行避免并发打爆厂商接口。
  // keep-alive：页面隐藏时暂停周期刷新，激活时重建。
  useEffect(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (active === false) return;
    if (autoRefresh <= 0 || !instances.length) return;
    timerRef.current = setInterval(() => {
      void (async () => {
        for (const inst of instances) {
          if (busyIdsRef.current.has(inst.id)) continue;
          const stored = getStoredCreds(inst.id);
          const localHas = inst.fields.some((f) => f.required && (stored[f.key] ?? "").trim() !== "");
          const serverHas = (serverKeys[inst.id]?.length ?? 0) > 0;
          if (!localHas && !serverHas) continue;
          busyIdsRef.current.add(inst.id);
          try {
            await queryInstance(inst, stored);
          } finally {
            busyIdsRef.current.delete(inst.id);
          }
        }
      })();
    }, autoRefresh * 60 * 1000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [autoRefresh, instances, serverKeys, queryInstance, active]);

  async function refreshAll() {
    // 与自动刷新共用 busyIdsRef：防止手动全刷与周期刷新并发打爆厂商接口
    for (const inst of instances) {
      if (busyIdsRef.current.has(inst.id)) continue;
      const stored = getStoredCreds(inst.id);
      const localHas = inst.fields.some((f) => f.required && (stored[f.key] ?? "").trim() !== "");
      const serverHas = (serverKeys[inst.id]?.length ?? 0) > 0;
      if (!localHas && !serverHas) continue;
      busyIdsRef.current.add(inst.id);
      try {
        await queryInstance(inst, stored);
      } finally {
        busyIdsRef.current.delete(inst.id);
      }
    }
  }

  function fieldValue(f: QuotaField): string {
    return creds[f.key] ?? "";
  }

  const orderedProviders = applyProviderOrder(instances, order, hidden);

  // 燃尽历史帧：选中实例切换或新结果到达时重读（appendSample 先于 setResult 落盘）
  const frames = useMemo(() => (selected ? readFrames(selected.id) : []), [selectedId, selected, result?.updatedAt]);

  function persistSettings(nextOrder: string[], nextHidden: string[]) {
    setOrder(nextOrder);
    setHidden(nextHidden);
    localStorage.setItem("q_quota_order", JSON.stringify(nextOrder));
    localStorage.setItem("q_quota_hidden", JSON.stringify(nextHidden));
  }

  function move(id: string, delta: number) {
    const ids = orderedProviders.map((p) => p.id);
    const i = ids.indexOf(id);
    const j = i + delta;
    const a = ids[i];
    const b = ids[j];
    if (i < 0 || j < 0 || j >= ids.length || a === undefined || b === undefined) return;
    ids[i] = b;
    ids[j] = a;
    persistSettings(ids, hidden);
  }

  // 拖动调序（2026-11-11 用户需求）：设置弹窗列表行 HTML5 DnD。
  // 语义：把 fromId 行移到 toId 行的位置（其余顺延）；↑↓ 按钮保留作键盘兜底
  // （DnD 不可键盘达，a11y 双通道）。隐藏行不可拖（draggable=false，与 ↑↓ 禁用一致）。
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  function reorderRows(fromId: string, toId: string) {
    if (!fromId || !toId || fromId === toId) return;
    const ids = orderedProviders.map((p) => p.id);
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    if (from < 0 || to < 0) return;
    const [moved] = ids.splice(from, 1);
    if (moved === undefined) return;
    ids.splice(to, 0, moved);
    persistSettings(ids, hidden);
  }

  function persistLabels(next: Record<string, string>) {
    setLabels(next);
    localStorage.setItem("q_quota_labels", JSON.stringify(next));
  }

  function persistDeleted(next: string[]) {
    setDeleted(next);
    localStorage.setItem("q_quota_deleted", JSON.stringify(next));
  }

  function renameInstance(id: string, name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    if (customs[id]) {
      const next = { ...customs, [id]: { ...customs[id], label: trimmed } };
      setCustoms(next);
      localStorage.setItem("q_quota_custom", JSON.stringify(next));
    } else {
      persistLabels({ ...labels, [id]: trimmed });
    }
    setRenamingId(null);
  }

  function deleteProvider(id: string) {
    const inst = instances.find((x) => x.id === id);
    if (!inst) return;
    if (!window.confirm(`确认从列表删除「${inst.name}」？本机凭证与查询缓存将清除；服务端适配器保留，可经「恢复默认」找回（凭证需重填）。`)) return;
    if (customs[id]) {
      deleteCustom(id);
      return;
    }
    localStorage.removeItem(`q_creds_${id}`);
    localStorage.removeItem(`q_result_${id}`);
    clearSamples(id); // 燃尽历史一并清（恢复默认后重新累计）
    persistSettings(order.filter((x) => x !== id), hidden.filter((x) => x !== id));
    persistDeleted([...deleted, id]);
    if (selectedId === id) setSelectedId("");
  }

  function addCustom() {
    const label = (addForm?.label ?? "").trim();
    if (!addForm || !addForm.backendId || !label) return;
    const id = `custom-${Date.now().toString(36)}`;
    const next = { ...customs, [id]: { backendId: addForm.backendId, label, createdAt: new Date().toISOString() } };
    setCustoms(next);
    localStorage.setItem("q_quota_custom", JSON.stringify(next));
    setAddForm(null);
    setSelectedId(id);
  }

  function deleteCustom(id: string) {
    const inst = customs[id];
    if (!inst) return;
    if (!window.confirm(`确认删除自定义实例「${inst.label}」？其本机凭证、查询缓存与服务端凭证将一并清除，不可恢复。`)) return;
    const next = { ...customs };
    delete next[id];
    setCustoms(next);
    localStorage.setItem("q_quota_custom", JSON.stringify(next));
    localStorage.removeItem(`q_creds_${id}`);
    localStorage.removeItem(`q_result_${id}`);
    clearSamples(id); // 燃尽历史一并清（同 deleteProvider 语义）
    persistSettings(order.filter((x) => x !== id), hidden.filter((x) => x !== id));
    void fetch(`/api/quota/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
    setServerKeys((s) => {
      const n = { ...s };
      delete n[id];
      return n;
    });
    if (selectedId === id) setSelectedId(providers[0]?.id ?? "");
  }

  return (
    <div className="space-y-4">
      {/* 厂商页签（2026-10-30 重设计）：原左侧 220px 列表改顶部横向页签——列表高度远低于
          右栏（少可见厂商时差 10 倍+），列绑定留下大片空白；页签随可见厂商数换行，
          无列绑定即无空洞。状态点保留原列表的真实信息：绿=有缓存/红=查询失败/🔒=服务端凭证 */}
      <div className="flex flex-wrap items-center gap-1.5">
        {orderedProviders.map((p) => (
          <button
            key={p.id}
            onClick={() => setSelectedId(p.id)}
            aria-pressed={p.id === selectedId}
            className={`flex max-w-[13rem] items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition focus-visible:ring-1 focus-visible:ring-phos focus-visible:outline-none ${
              p.id === selectedId ? "bg-phos-soft ring-1 ring-phos/50 text-ink-hi" : "ring-1 ring-line text-ink hover:bg-panel-2"
            }`}
          >
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${cachedResult(p.id) ? "bg-phos" : "bg-line"}`} />
            <span className="truncate">{p.name}</span>
            {queryErrors[p.id] && (
              <span
                className="shrink-0 h-1.5 w-1.5 rounded-full bg-alert"
                title={`最近一次查询失败：${queryErrors[p.id]}`}
              />
            )}
            {(serverKeys[p.id]?.length ?? 0) > 0 && (
              <span className="shrink-0 text-[10px] text-phos" title="服务端已存凭证，表单留空可直接查询">🔒</span>
            )}
          </button>
        ))}
        {!providers.length && <span className="text-xs text-ink-lo">加载中…</span>}
        <span className="flex-1" />
        <button
          onClick={() => setSettingsOpen(true)}
          className="rounded-md px-1.5 py-1 text-xs ring-1 ring-line text-ink hover:bg-panel-2"
          title="显示/排序设置"
        >
          ⚙ 设置
        </button>
      </div>

      {/* 主区：表单 + 结果（单列，随内容自然增高） */}
      <div className="min-w-0">
        <div className="rounded-lg bg-panel ring-1 ring-line p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">
              {selected?.name ?? "—"} · 凭证仅存本机
            </span>
            {(serverKeys[selected?.id ?? ""]?.length ?? 0) > 0 && (
              <span className="rounded-md bg-phos-soft px-2 py-0.5 text-[10px] text-phos">
                🔒 服务端已存凭证 · 表单留空可直接查询
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {(selected?.fields ?? []).map((f) => (
              <div key={f.key} className={f.type === "select" ? "" : "md:col-span-1"}>
                <label htmlFor={`qf-${selected?.id}-${f.key}`} className="mb-1 block text-xs text-ink">
                  {f.label} {f.required && <span className="text-alert">*</span>}
                </label>
                {f.type === "select" ? (
                  <select
                    id={`qf-${selected?.id}-${f.key}`}
                    value={creds[f.key] || f.options?.[0]?.value || ""}
                    onChange={(e) => setCreds({ ...creds, [f.key]: e.target.value })}
                    className="w-full rounded-lg bg-input px-3 py-1.5 text-sm ring-1 ring-line focus:ring-phos focus:outline-none text-ink-hi"
                  >
                    {(f.options ?? []).map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={`qf-${selected?.id}-${f.key}`}
                    type={f.type === "password" ? "password" : "text"}
                    placeholder={f.placeholder}
                    value={creds[f.key] ?? ""}
                    onChange={(e) => setCreds({ ...creds, [f.key]: e.target.value })}
                    className="w-full rounded-lg bg-input px-3 py-1.5 text-sm ring-1 ring-line focus:ring-phos focus:outline-none text-ink-hi"
                  />
                )}
              </div>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              onClick={() => {
                if (!selected || busyIdsRef.current.has(selected.id)) return;
                busyIdsRef.current.add(selected.id);
                setQuerying(true);
                const values: Record<string, string> = {};
                for (const f of selected.fields) values[f.key] = creds[f.key] ?? "";
                draftRef.current[selected.id] = values;
                queryInstance(selected, values)
                  .then((r) => {
                    if (r.ok) {
                      setResult(cachedResult(selected.id));
                      // 服务端兜底命中时 queryInstance 已给出更具体的提示，不覆盖
                      if (!r.serverCredsUsed) setStatus({ html: "✓ 查询成功", type: "ok" });
                    } else {
                      setStatus({ html: `查询失败：${r.error ?? "接口返回异常"}`, type: "error" });
                    }
                  })
                  .catch((e) => setStatus({ html: `本地服务不可达：${String(e)}`, type: "error" }))
                  .finally(() => {
                    busyIdsRef.current.delete(selected.id);
                    setQuerying(false);
                  });
              }}
              disabled={querying}
              className="rounded-lg bg-phos px-4 py-1.5 text-sm font-medium text-bg hover:opacity-90 disabled:opacity-50"
            >
              {querying ? "查询中…" : "查询额度"}
            </button>
            <button
              onClick={save}
              className="rounded-lg px-4 py-1.5 text-sm ring-1 ring-line text-ink hover:bg-panel-2"
            >
              保存到本机
            </button>
            <button
              onClick={() => {
                if (!selected) return;
                const values: Record<string, string> = {};
                for (const f of selected.fields) values[f.key] = creds[f.key] ?? "";
                void fetch(`/api/quota/keys/${encodeURIComponent(selected.id)}`, {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(values),
                })
                  .then((r) => (r.ok ? fetch("/api/quota/keys") : Promise.reject(new Error(`HTTP ${r.status}`))))
                  .then((r) => r.json())
                  .then((infos: Array<{ providerId: string; fields: string[] }>) => {
                    setServerKeys(Object.fromEntries(infos.map((i) => [i.providerId, i.fields])));
                    setStatus({ html: "✓ 已存服务端（自动刷新将带此凭证）", type: "ok" });
                  })
                  .catch((e) => setStatus({ html: `存服务端失败：${String(e)}`, type: "error" }));
              }}
              className="rounded-lg px-3 py-1.5 text-sm ring-1 ring-line text-ink hover:bg-panel-2"
              title="把表单当前值存到服务端 keyStore（~/.zcode/quota-keys.json），自动刷新/多端均可直接查询"
            >
              存服务端
            </button>
            {savedTag && <span className="text-xs text-phos">✓ 已保存</span>}
            <span className="flex-1" />
            <button
              onClick={() => void refreshAll()}
              className="rounded-lg px-3 py-1 text-xs ring-1 ring-line text-ink hover:bg-panel-2"
              title="刷新所有已配凭证的厂商"
            >
              全部刷新
            </button>
            <label className="flex items-center gap-1.5 text-xs text-ink-lo">
              自动刷新
              <select
                value={autoRefresh}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setAutoRefresh(v);
                  localStorage.setItem("q_autorefresh", String(v));
                  // 启用/改周期当场先刷一次：此前要等满一个整周期才见第一次刷新，
                  // 短于周期的等待完全看不出生效（2026-10-30 用户报障「自动刷新没生效」）
                  if (v > 0) void refreshAll();
                }}
                className="rounded-md bg-input px-2 py-1 ring-1 ring-line text-ink-hi"
              >
                {[0, 1, 2, 5, 15, 30].map((m) => (
                  <option key={m} value={m}>{m === 0 ? "关" : `${m} 分钟`}</option>
                ))}
              </select>
            </label>
          </div>
          {status && (
            <div className={`mt-3 rounded-lg px-3 py-2 text-sm ${status.type === "ok" ? "bg-phos-soft text-phos" : "bg-alert-soft text-alert"}`}>
              {status.html}
            </div>
          )}
        </div>

        {result && (
          <div className="mt-4">
            <div className="mb-2 text-xs text-ink-lo">
              更新于 {fmtShortIso(result.updatedAt)}
              {(result.summary ?? []).map((s) => (
                <span key={s.label} className="ml-3 rounded-md bg-panel-2 px-2 py-0.5 font-mono text-[11px] text-ink">
                  {s.label}: {s.value}
                </span>
              ))}
            </div>
            {result.windows.length > 0 && (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {result.windows.map((w) => {
                  const series = windowSeries(frames, w.label);
                  const prediction = predictWindow(w.label, series, w.resetAt ?? null, Date.now());
                  return <WindowCard key={w.label} w={w} series={series} prediction={prediction} />;
                })}
              </div>
            )}
            {result.windows.length === 0 && (
              <div className="rounded-lg bg-panel ring-1 ring-line p-4 text-center text-xs text-ink-lo">
                暂无额度窗口数据
              </div>
            )}
            {(result.details ?? []).map((d) => (
              <div key={d.title} className="mt-3 rounded-lg bg-panel ring-1 ring-line p-4 overflow-x-auto">
                <div className="mb-2 font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">{d.title}</div>
                <table className="w-full text-[13px]">
                  <tbody>
                    {d.rows.map(([label, v]) => (
                      <tr key={label} className="border-t border-line">
                        <td className="py-1.5 px-2 text-ink">{label}</td>
                        <td className="py-1.5 px-2 text-right tabular-nums text-ink-hi">{fmtValue(v)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 按模型用量（本地库口径）：厂商额度页新增的模型粒度明细——
          上游厂商 API（如 opencode go 公开 Usage API）只回整数百分比，
          Usage-by-Model 走其内部 billing 接口不可服务端直连；本机用量库
         对全部厂商都有模型粒度（含网关蒸馏调用），故以此补齐。 */}
      <ModelUsagePanel />

      {settingsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setSettingsOpen(false)}>
          <div className="mx-4 flex max-h-[85vh] w-full max-w-md flex-col rounded-lg bg-panel ring-1 ring-line p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">额度监控设置</h3>
              <button onClick={() => setSettingsOpen(false)} className="text-xs text-ink-lo hover:underline">关闭</button>
            </div>
            <p className="mt-2 text-xs text-ink-lo">控制厂商页签的显示与顺序（本机浏览器保存）；内置厂商仅显隐/排序，自定义实例可删除。隐藏的厂商不占页签位。<span className="text-ink">拖动行首 ⣿ 调整顺序</span>，↑↓ 按钮为键盘兜底。</p>
            <ul className="mt-3 min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
              {applyProviderOrder(instances, order, []).map((p) => {
                const isHidden = hidden.includes(p.id);
                const isCustom = p.id.startsWith("custom-");
                return (
                  <li
                    key={p.id}
                    data-testid={`quota-settings-row-${p.id}`}
                    draggable={!isHidden && renamingId !== p.id}
                    onDragStart={(e) => {
                      if (isHidden) return;
                      setDragId(p.id);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragEnd={() => { setDragId(null); setOverId(null); }}
                    onDragOver={(e) => {
                      if (!dragId || dragId === p.id || isHidden) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      setOverId(p.id);
                    }}
                    onDragLeave={() => setOverId((v) => (v === p.id ? null : v))}
                    onDrop={(e) => {
                      e.preventDefault();
                      reorderRows(dragId ?? "", p.id);
                      setDragId(null);
                      setOverId(null);
                    }}
                    className={`flex items-center gap-2 rounded-lg px-3 py-2 ${
                      dragId === p.id ? "opacity-50" : ""
                    } ${
                      overId === p.id ? "bg-phos-soft ring-2 ring-phos" : "bg-panel-2/40"
                    }`}
                  >
                    {/* 拖动手柄（视觉示能）；↑↓ 按钮=键盘兜底通道 */}
                    <span
                      className="shrink-0 cursor-grab text-ink-lo select-none"
                      title={isHidden ? "隐藏的行不可拖动" : "拖动调整顺序"}
                      aria-hidden
                    >
                      ⣿
                    </span>
                    {renamingId === p.id ? (
                      <span className="flex min-w-0 flex-1 items-center gap-1">
                        <input
                          autoFocus
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") renameInstance(p.id, renameValue);
                            if (e.key === "Escape") setRenamingId(null);
                          }}
                          className="min-w-0 flex-1 rounded bg-input px-2 py-1 text-xs ring-1 ring-phos text-ink-hi focus:outline-none"
                        />
                        <button onClick={() => renameInstance(p.id, renameValue)} className="rounded px-1 text-xs text-phos ring-1 ring-phos/60" title="确认">✓</button>
                        <button onClick={() => setRenamingId(null)} className="rounded px-1 text-xs text-ink-lo ring-1 ring-line" title="取消">✕</button>
                      </span>
                    ) : (
                      <span
                        className="min-w-0 flex-1 cursor-text truncate text-sm text-ink-hi"
                        title={`${p.name}（双击重命名）`}
                        onDoubleClick={() => { setRenamingId(p.id); setRenameValue(p.name); }}
                      >
                        {p.name}
                        {isCustom && <span className="ml-1.5 rounded bg-panel-2 px-1 py-px text-[9px] text-ink-lo">自定义</span>}
                      </span>
                    )}
                    <label className="flex shrink-0 items-center gap-1 text-xs text-ink">
                      <input
                        type="checkbox"
                        checked={!isHidden}
                        onChange={(e) => persistSettings(order, e.target.checked ? hidden.filter((x) => x !== p.id) : [...hidden, p.id])}
                      />
                      显示
                    </label>
                    <span className="flex shrink-0 gap-1">
                      <button
                        onClick={() => { setRenamingId(p.id); setRenameValue(p.name); }}
                        disabled={isHidden}
                        className="rounded px-1.5 text-xs ring-1 ring-line text-ink enabled:hover:bg-panel-2 disabled:opacity-50"
                        title="重命名"
                      >
                        ✎
                      </button>
                      <button onClick={() => move(p.id, -1)} disabled={isHidden} className="rounded px-1.5 text-xs ring-1 ring-line enabled:hover:bg-panel-2 disabled:opacity-50">↑</button>
                      <button onClick={() => move(p.id, 1)} disabled={isHidden} className="rounded px-1.5 text-xs ring-1 ring-line enabled:hover:bg-panel-2 disabled:opacity-50">↓</button>
                      <button
                        onClick={() => deleteProvider(p.id)}
                        className="rounded px-1.5 text-xs ring-1 ring-alert/60 text-alert hover:bg-alert-soft"
                        title={isCustom ? "删除实例（清凭证与缓存）" : "从列表删除（恢复默认可找回）"}
                      >
                        删
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
            <div className="mt-4 border-t border-line pt-3">
              <div className="mb-2 font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">
                Custom Instances · 新增自定义实例（同厂商多账号：如第二个火山账号）
              </div>
              {addForm ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                    <select
                      value={addForm.backendId}
                      onChange={(e) => setAddForm({ ...addForm, backendId: e.target.value })}
                      className="w-full rounded-lg bg-input px-3 py-1.5 text-sm ring-1 ring-line text-ink-hi"
                    >
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                    <input
                      value={addForm.label}
                      onChange={(e) => setAddForm({ ...addForm, label: e.target.value })}
                      placeholder="实例名称（如：火山账号 3 / 智谱备用）"
                      className="w-full rounded-lg bg-input px-3 py-1.5 text-sm ring-1 ring-line text-ink-hi"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button onClick={() => setAddForm(null)} className="rounded-lg px-3 py-1.5 text-xs ring-1 ring-line text-ink hover:bg-panel-2">取消</button>
                    <button onClick={addCustom} disabled={!addForm.label.trim()} className="rounded-lg bg-phos px-3 py-1.5 text-xs font-medium text-bg hover:opacity-90 disabled:opacity-50">添加</button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => setAddForm({ backendId: providers[0]?.id ?? "", label: "" })}
                  className="rounded-lg px-3 py-1.5 text-xs ring-1 ring-phos/60 text-phos hover:bg-phos-soft"
                >
                  + 新增实例
                </button>
              )}
            </div>
            <div className="mt-4 flex justify-end">
              <button
                onClick={() => {
                  persistSettings([], []);
                  persistLabels({});
                  persistDeleted([]);
                }}
                className="rounded-lg px-3 py-1.5 text-xs ring-1 ring-line text-ink hover:bg-panel-2"
              >
                恢复默认
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
