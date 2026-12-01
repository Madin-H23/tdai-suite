// 记忆运维模块页：tdai-panel 原有全部能力（总览读数/管线图/数据视图/厂商切换/备份/日志）。
// 自原 App.tsx 原样迁入，行为零变化（98 用例覆盖其 API 层）。
import { useCallback, useEffect, useRef, useState } from "react";
import { ProviderFormModal, toFormValues, type ProviderFormValues } from "../ProviderForm.js";
import { CatalogAddModal, CatalogEditModal, LiveEditModal, headersToText, type CatalogEntrySeed } from "../VendorsForms.js";
import DataTabs, { type PanelTab } from "../DataTabs.js";
import { StatCard } from "../components/StatCard.js";
import { fmtBj } from "../time.js";
import PipelineFlow from "../PipelineFlow.js";
import { GATEWAY_PORT } from "../lib/endpoints.js";
import { emptyReasonLabel, isEmptyFailure } from "../lib/distillReason.js";
import { levelTag, levelTakesEffect, LEVEL_IGNORED_HINT } from "../lib/thinking.js";

// yaml 备份管理面板：列出 bak-*（严格匹配文件名），清理保留最近 N 个 / 删单个
function BackupsPanel() {
  const [items, setItems] = useState<Array<{ name: string; size: number; mtime: string }> | null>(null);
  const [busy, setBusy] = useState(false);

  function load() {
    fetch("/api/backups")
      .then((r) => r.json())
      .then((d) => setItems(d.backups ?? []))
      .catch(() => setItems([]));
  }

  useEffect(load, []);

  async function cleanup() {
    if (!window.confirm("清理备份：保留最近 3 个，删除其余。确认？")) return;
    setBusy(true);
    try {
      await fetch("/api/backups", { method: "DELETE" });
      load();
    } finally {
      setBusy(false);
    }
  }

  async function removeOne(name: string) {
    if (!window.confirm(`删除备份 ${name}？此操作不可恢复。`)) return;
    setBusy(true);
    try {
      await fetch(`/api/backups/${encodeURIComponent(name)}`, { method: "DELETE" });
      load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg bg-panel ring-1 ring-line p-4">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">Backups · yaml</span>
        <div className="flex items-center gap-2">
          <button
            onClick={cleanup}
            disabled={busy || !items || items.length <= 3}
            className="rounded-md px-2 py-1 text-xs ring-1 ring-warn/60 text-warn enabled:hover:bg-warn-soft disabled:opacity-50"
            title={items && items.length <= 3 ? "不超过 3 个，无需清理" : "保留最近 3 个，删除其余"}
          >
            清理（保留最近 3 个）
          </button>
          <RefreshMini onClick={() => load()} busy={busy} />
        </div>
      </div>
      {items === null && <div className="text-xs text-ink-lo">加载中…</div>}
      {items?.length === 0 && <div className="text-xs text-ink-lo">暂无备份（每次写 yaml 前会自动生成）</div>}
      {items !== null && items.length > 0 && (
        <ul className="space-y-1">
          {items.map((b) => (
            <li key={b.name} className="flex items-center justify-between text-xs font-mono">
              <span className="text-ink truncate">{b.name}</span>
              <span className="flex items-center gap-3 shrink-0">
                <span className="text-ink-lo">{(b.size / 1024).toFixed(1)} KB · {fmtBj(b.mtime)}</span>
                <button onClick={() => removeOne(b.name)} disabled={busy} className="text-alert enabled:hover:underline disabled:opacity-50">
                  删除
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RefreshMini({ onClick, busy }: { onClick: () => void; busy?: boolean }) {
  return (
    <button onClick={onClick} disabled={busy} className="rounded-md px-2 py-1 text-xs ring-1 ring-line text-ink enabled:hover:bg-panel-2 disabled:opacity-50">
      {busy ? "…" : "↻"}
    </button>
  );
}

// ── 后端类型镜像 ──
interface Overview {
  gateway: { healthy: boolean; error?: string; gateway?: { status: string; uptime?: number } };
  provider: { active: string; model: string };
  lastDistill: { extracted: number; stored: number; at: string; emptyReason?: string } | null;
  pending: {
    total: number;
    everyN: number;
    sessions: Array<{ key: string; pending: number; roundsToNext: number }>;
    activeSessions?: number;
    bySid?: Array<{ sid: string; pending: number }>;
  };
  pipeline: { l0Count: number | null; l1Count: number | null; l2Count: number; l2ArchiveCount?: number; sceneMax: number; l3UpdatedAt: string | null };
  // admin=原始错误消息；游客侧服务端只回布尔（本页 admin-only，布尔兜底防泄露语义回退）
  configError?: string | boolean;
  generatedAt: string;
}

interface ProviderView {
  name: string;
  baseUrl: string;
  apiKeyEnv: string;
  model: string;
  models: string[];
  disableThinking?: boolean;
}

interface SwitchStep {
  name: string;
  status: "ok" | "skipped" | "failed";
  detail?: string;
}

interface SwitchResult {
  target: string;
  state: "running" | "green" | "red";
  steps?: SwitchStep[];
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

const STEP_LABELS: Record<string, string> = {
  "write-yaml": "写入 yaml",
  "stop-gateway": "停止 Gateway",
  "wait-stopped": "确认端口释放",
  "launch-gateway": "拉起 Gateway",
  "wait-healthy": "等待健康",
  acceptance: "蒸馏验收",
};

export default function MemoryPage({ active: pageActive }: { active?: boolean }) {
  const [ov, setOv] = useState<Overview | null>(null);
  const [config, setConfig] = useState<{
    activeProvider: string;
    current?: { name: string; model: string; baseUrl: string; apiKeyEnv: string; headers?: Record<string, string> };
    providers: ProviderView[];
    paths?: { yamlPath?: string; batPath?: string | null };
    maxConcurrency?: number | null;
    layers?: {
      l1: { disableThinking: boolean; thinkingLevel?: string };
      l2: { disableThinking: boolean; thinkingLevel?: string };
      l3: { disableThinking: boolean; thinkingLevel?: string };
    };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ProviderView | null>(null);
  const [switchId, setSwitchId] = useState<string | null>(null);
  const [switchResult, setSwitchResult] = useState<SwitchResult | null>(null);
  const [formState, setFormState] = useState<{ originalName?: string; initial: ProviderFormValues } | null>(null);
  const [connTest, setConnTest] = useState<Record<string, { ok: boolean; models?: string[]; error?: string; testing?: boolean; at?: string }>>({});
  // v3 单厂商形态下「+新增」的指引（v2 的 providers 管理 UI 在 v3 无对应物，
  // 点击给可操作提示而非开一个写进去也是死配置的表单）
  const [vendorHint, setVendorHint] = useState<string | null>(null);
  // v3 目录模式「+新增」：true=打开新增弹窗（弹窗自管表单态，对齐 v2 ProviderFormModal）
  const [catalogForm, setCatalogForm] = useState<boolean>(false);
  // v3 编辑当前生效厂商参数：弹窗种子（弹窗自管表单态；保存 = PUT /api/llm/current+重启）
  const [editLlm, setEditLlm] = useState<{
    name: string; baseUrl: string; model: string; headersText: string; apiKeyEnv: string; currentMaxConcurrency: number | null;
  } | null>(null);
  // v3 目录条目编辑：弹窗种子（只改目录预设，保存 = PUT /api/llm/catalog/:name，不切换不重启）
  const [editCatalog, setEditCatalog] = useState<CatalogEntrySeed | null>(null);
  // v3 一键切换前的两步确认（2026-10-16 审计 P1-4：曾点行即切+重启，误点即中断服务）
  const [confirmLlm, setConfirmLlm] = useState<string | null>(null);
  // 面板/网关版本（/api/version，挂 VENDORS 卡头部小字）
  const [versionInfo, setVersionInfo] = useState<{ panel?: string | null; gateway?: string | null } | null>(null);
    const [sysLog, setSysLog] = useState<{ kind: "out" | "err"; text: string; tail: number } | null>(null);
  const [sysLogTail, setSysLogTail] = useState(16 * 1024);
  const [logFilter, setLogFilter] = useState("");
  const [dataTab, setDataTab] = useState<PanelTab>("L3 画像");
  const dataSectionRef = useRef<HTMLDivElement>(null);

  function jumpToTab(t: PanelTab) {
    setDataTab(t);
    dataSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function openSysLog(kind: "out" | "err", tail = sysLogTail) {
    if (sysLog?.kind === kind && sysLog.tail === tail) {
      setSysLog(null);
      return;
    }
    try {
      const res = await fetch(`/api/logs/${kind}?tail=${tail}`);
      setSysLog({ kind, text: await res.text(), tail });
    } catch (e) {
      setSysLog({ kind, text: `日志读取失败: ${String(e)}`, tail });
    }
  }

  async function testConnection(name: string) {
    setConnTest((s) => ({ ...s, [name]: { ok: false, testing: true } }));
    try {
      const res = await fetch(`/api/providers/${encodeURIComponent(name)}/test-connection`, { method: "POST" });
      const body = await res.json();
      setConnTest((s) => ({
        ...s,
        [name]: {
          ok: !!body.ok,
          models: body.models,
          error: body.error ?? (body.httpStatus ? `HTTP ${body.httpStatus}` : undefined),
          at: new Date().toISOString(), // 留痕：结果挂行上（PM 评审 P2-13）
        },
      }));
    } catch (e) {
      setConnTest((s) => ({ ...s, [name]: { ok: false, error: String(e) } }));
    }
  }

  async function deleteProvider(name: string) {
    if (!window.confirm(`确认删除厂商「${name}」？写入 yaml 前会自动备份。`)) return;
    try {
      const res = await fetch(`/api/providers/${encodeURIComponent(name)}`, { method: "DELETE" });
      const body = await res.json();
      if (!res.ok) window.alert(body.error ?? `HTTP ${res.status}`);
      refreshConfig();
    } catch (e) {
      window.alert(String(e));
    }
  }

  const refresh = useCallback(() => {
    getJson<Overview>("/api/overview")
      .then((d) => {
        setOv(d);
        setError(null);
      })
      .catch((e) => setError(String(e)));
  }, []);

  const refreshConfig = useCallback(() => {
    getJson<{
      activeProvider: string;
      current?: { name: string; model: string; baseUrl: string; apiKeyEnv: string; headers?: Record<string, string> };
      providers: ProviderView[];
      paths?: { yamlPath?: string; batPath?: string | null };
      maxConcurrency?: number | null;
      layers?: {
      l1: { disableThinking: boolean; thinkingLevel?: string };
      l2: { disableThinking: boolean; thinkingLevel?: string };
      l3: { disableThinking: boolean; thinkingLevel?: string };
    };
    }>("/api/config")
      .then(setConfig)
      .catch(() => setConfig(null));
  }, []);

  // v3 快捷切换目录（方案1）：/api/llm/catalog 返回面板内置候选+当前生效名
  const [catalog, setCatalog] = useState<{
    catalog: Array<{ name: string; baseUrl: string; model: string; apiKeyEnv?: string; models?: string[]; headers?: Record<string, string>; maxConcurrency?: number; note?: string; custom?: boolean }>;
    active: string | null;
  } | null>(null);
  const refreshCatalog = useCallback(() => {
    getJson<{
      catalog: Array<{ name: string; baseUrl: string; model: string; apiKeyEnv?: string; models?: string[]; headers?: Record<string, string>; maxConcurrency?: number; note?: string; custom?: boolean }>;
      active: string | null;
    }>("/api/llm/catalog")
      .then(setCatalog)
      .catch(() => setCatalog(null));
  }, []);

  // v3 单厂商形态判定：providers 列表为空但合成了 current（v2 yaml 有 providers
  // 列表时走原管理 UI，行为不变）——VENDORS 卡据此切信息卡/列表两种形态
  const isV3SingleVendor = !!config && config.providers.length === 0 && !!config.current?.name;

  useEffect(() => {
    if (pageActive === false) return; // 隐藏页暂停 10s 轮询，激活时重拉
    refresh();
    refreshConfig();
    const t = setInterval(refresh, 10_000);
    return () => clearInterval(t);
  }, [refresh, refreshConfig, pageActive]);

  // 目录只拉一次（静态候选+生效名；切换完成后 doLlmSwitch 回调重拉）
  useEffect(() => {
    if (isV3SingleVendor) refreshCatalog();
  }, [isV3SingleVendor, refreshCatalog]);

  // 版本信息只拉一次（面板 package.json version + 网关 /health version）
  useEffect(() => {
    getJson<{ panel?: string | null; gateway?: string | null }>("/api/version").then(setVersionInfo).catch(() => {});
  }, []);

  // 分层思考状态（对齐 v2 行内「· 思考开/关」；v3 思考在 layers——逐层显示）
  const thinkingSummary = (() => {
    const l = config?.layers;
    if (!l) return null;
    // 思考等级（2026-10-20：思考改按等级，逐层显示）
    return `l1${levelTag(l.l1)}·l2${levelTag(l.l2)}·l3${levelTag(l.l3)}`;
  })();

  // 思考等级对当前模型是否真的生效（2026-10-20）：MiniMax 推理型 M 系要求
  // adaptive thinking，会忽略 low/high/max 的强度参数 → 显式提示，别让用户误以为已生效。
  const thinkingIgnoredNote = (() => {
    const l = config?.layers;
    const model = config?.current?.model ?? "";
    if (!l || !model) return null;
    const ignored = (["l1", "l2", "l3"] as const).filter((k) => !levelTakesEffect(l[k], model));
    if (!ignored.length) return null;
    const lv = ignored.map((k) => `l${k.slice(1)}=${levelTag(l[k])}`).join("、");
    return `${lv} 对 ${model} 无效（该模型自适应思考）`;
  })();

  // 目录条目测连通结果（方案1：POST /api/llm/test）；at=测试时间（对齐 v2 行内 ✓HH:MM）
  const [catTest, setCatTest] = useState<Record<string, { ok: boolean; models?: string[]; error?: string; testing?: boolean; at?: string }>>({});
  async function testCatalogEntry(name: string) {
    setCatTest((p) => ({ ...p, [name]: { ok: false, models: undefined, error: undefined, testing: true } }));
    try {
      const r = await fetch("/api/llm/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const body = await r.json();
      setCatTest((p) => ({ ...p, [name]: { ok: !!body.ok, models: body.models as string[] | undefined, error: body.error as string | undefined, testing: false, at: new Date().toISOString() } }));
    } catch (e) {
      setCatTest((p) => ({ ...p, [name]: { ok: false, models: undefined, error: String(e), testing: false } }));
    }
  }

  // 目录外当前厂商测连通（2026-10-16 审计 P2-4：yaml baseUrl 被手改成目录外时，
  // 目录全部失活、编/测按钮消失死路径——伪卡用它直接按 baseUrl+env 探测）
  async function testLlmDirect(key: string, baseUrl: string, apiKeyEnv: string) {
    setCatTest((p) => ({ ...p, [key]: { ok: false, models: undefined, error: undefined, testing: true } }));
    try {
      const r = await fetch("/api/models/fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl, apiKeyEnv }),
      });
      const body = await r.json();
      setCatTest((p) => ({ ...p, [key]: { ok: !!body.ok, models: body.models as string[] | undefined, error: body.error as string | undefined, testing: false, at: new Date().toISOString() } }));
    } catch (e) {
      setCatTest((p) => ({ ...p, [key]: { ok: false, models: undefined, error: String(e), testing: false } }));
    }
  }

  // 删除用户追加的目录条目（内置预设服务端拒绝，前端只对 custom 显示按钮）
  async function deleteCatalogEntry(name: string) {
    if (!window.confirm(`确认从目录删除「${name}」？（只删目录候选，不动 yaml）`)) return;
    try {
      const r = await fetch(`/api/llm/catalog/${encodeURIComponent(name)}`, { method: "DELETE" });
      const body = await r.json();
      if (!r.ok) { setVendorHint(body.error ?? `HTTP ${r.status}`); return; }
      refreshCatalog();
    } catch (e) {
      setVendorHint(String(e));
    }
  }

  // 一键切换：POST /api/llm/switch → switchId 交给徽章轮询（:414 effect，含蒸馏验收步骤）
  // REQ-2026-003: v3 切换走 runSwitch（写→重启→capture→蒸馏→回读），绿/红徽章由 switchRuns
  // 单一真相源驱动；不再本地轮询 restartId（会报「重启完成」假成功，看不到蒸馏验收结果）。
  const [switching, setSwitching] = useState<string | null>(null);
  async function doLlmSwitch(name: string, model?: string) {
    setConfirmLlm(null);
    setSwitching(name);
    try {
      const r = await fetch("/api/llm/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, model: model || undefined }),
      });
      const body = await r.json();
      if (!r.ok && r.status !== 202) {
        setVendorHint(body.error ?? `切换失败: HTTP ${r.status}`);
        return;
      }
      if (body.switchId) {
        setSwitchId(body.switchId); // 徽章轮询接管（effect 到终态后自动 refresh + 绿/红）
      } else if (r.status === 202) {
        // 半态：写已落地但无进程句柄，无法重启/验收——如实提示手动介入
        setVendorHint(`⚠️ ${body.note ?? "配置已写入但进程句柄未配置，请手动重启网关后确认蒸馏"}`);
      }
      refreshConfig();
    } finally {
      setSwitching(null);
    }
  }

  // 切换进度轮询（REQ-2026-003：验收闭环可能较久；2min 兜底防 accept 挂起致无限轮询）
  useEffect(() => {
    if (!switchId) return;
    let polls = 0;
    const t = setInterval(async () => {
      try {
        const r = await getJson<SwitchResult>(`/api/switches/${switchId}`);
        if (r.state !== "running") {
          setSwitchResult(r);
          setSwitchId(null);
          refresh();
          refreshConfig();
          refreshCatalog(); // REQ-2026-003: 切换后重拉 catalog.active，避免 UI 仍高亮旧厂商（P1-1）
        } else if (++polls > 120) {
          // 2min 仍未终态：停止轮询并提示（不假装成功），避免无限请求
          setSwitchId(null);
          setSwitchResult({ target: r.target, state: "red", steps: [{ name: "acceptance", status: "failed", detail: "验收超时（>2min），请查 Gateway 日志" }] });
        } else {
          setSwitchResult(r);
        }
      } catch {
        /* 下一轮重试 */
      }
    }, 1_000);
    return () => clearInterval(t);
  }, [switchId, refresh, refreshConfig, refreshCatalog]);

  async function doSwitch(p: ProviderView) {
    setConfirming(null);
    setSwitchResult(null);
    try {
      const r = await fetch(`/api/providers/${encodeURIComponent(p.name)}/activate`, { method: "POST" });
      const body = await r.json();
      if (!r.ok) {
        setSwitchResult({ target: p.name, state: "red", steps: [{ name: "write-yaml", status: "failed", detail: body.error }] });
        return;
      }
      setSwitchId(body.switchId);
    } catch (e) {
      setSwitchResult({ target: p.name, state: "red", steps: [{ name: "write-yaml", status: "failed", detail: String(e) }] });
    }
  }

  const active = config?.activeProvider ?? ov?.provider.active ?? "";
  // 最近蒸馏读数：空轮按原因区分严重度（失败类=bad；合法空产出=neutral，不再一律标红）
  const ld = ov?.lastDistill;
  let ldTone: "good" | "bad" | "neutral" = "neutral";
  if (ld) {
    if (ld.extracted > 0) {
      ldTone = "good";
    } else if (isEmptyFailure(ld.emptyReason)) {
      ldTone = "bad";
    }
  }
  const ldHint = ld
    ? [ld.at ? fmtBj(ld.at) : null, ld.emptyReason ? `空轮原因：${emptyReasonLabel(ld.emptyReason)}` : null].filter(Boolean).join(" · ") || undefined
    : undefined;

  return (
    <div className="min-h-screen bg-bg text-ink-hi">
      <div className="mx-auto max-w-[1440px] p-6">
      <header className="mb-6">
        <div className="flex items-center gap-3">
          <h1 className="font-mono text-xl font-bold tracking-tight text-ink-hi">
            tdai-panel<span className="text-phos">_</span>
          </h1>
          <span className="font-mono text-[10px] uppercase tracking-[0.25em] text-ink-lo hidden sm:inline">
            Memory Distillation Observatory
          </span>
          <span className="flex-1" />
        </div>
        <p className="mt-1 font-mono text-[11px] text-ink-lo">TDAI Gateway 本地运维 · {window.location.host || "127.0.0.1"} · yaml 唯一事实源</p>
      </header>

      {error && (
        <div className="mb-4 rounded-lg bg-alert-soft ring-1 ring-alert/40 p-3 text-sm">
          面板门面不可达：{error}
        </div>
      )}
      {ov?.configError && (
        <div className="mb-4 rounded-lg bg-warn-soft ring-1 ring-warn/60 p-3 text-sm">
          配置读取失败：{typeof ov.configError === "string" ? ov.configError : "yaml 不可读（详情见服务端日志）"}
        </div>
      )}

      {/* 一屏总览：仪器读数 */}
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard
          eyebrow="Gateway"
          value={ov ? (ov.gateway.healthy ? "● 正常" : "● 异常") : "探测中…"}
          tone={ov?.gateway.healthy ? "good" : "bad"}
          hint={ov?.gateway.gateway ? `status=${ov.gateway.gateway.status} · uptime ${Math.round(ov.gateway.gateway.uptime ?? 0)}s` : ov?.gateway.error}
          sub={ov?.gateway.healthy ? `${GATEWAY_PORT} · loopback` : "服务不可达"}
          onClick={() => openSysLog("err")}
          clickHint="err 日志 →"
        />

        <StatCard
          eyebrow="Active Provider"
          value={ov?.provider.active || "—"}
          sub={ov?.provider.model}
          hint="生效厂商 · yaml llm 块"
        />

        <StatCard
          eyebrow="Last Distill"
          value={ld ? String(ld.extracted) : "—"}
          unit={ld ? "条" : undefined}
          tone={ldTone}
          sub={ld ? `stored ${ld.stored}` : undefined}
          hint={ldHint}
          onClick={() => jumpToTab("最近蒸馏")}
        />

        <StatCard
          eyebrow="Pending"
          value={ov ? String(ov.pending.total) : "—"}
          unit="轮"
          tone={ov && ov.pending.total >= ov.pending.everyN ? "bad" : ov && ov.pending.total > 0 ? "neutral" : "good"}
          sub={ov ? `everyN=${ov.pending.everyN} · ${ov.pending.sessions.length} 流${ov.pending.activeSessions != null ? ` · 活跃会话 ${ov.pending.activeSessions}` : ""}` : undefined}
          hint={ov ? `每 ${ov.pending.everyN} 轮自动蒸馏` : undefined}
          onClick={() => jumpToTab("未蒸馏")}
        />
      </div>

      {/* Signature：蒸馏管线活地图（节点实况数字 + 点击直达） */}
      <div className="mt-4">
        <PipelineFlow lastDistill={ov?.lastDistill ?? null} stats={ov?.pipeline ?? null} onJump={jumpToTab} />
      </div>

      {/* 厂商表单 */}
      {formState && (
        <ProviderFormModal
          initial={formState.initial}
          originalName={formState.originalName}
          onClose={() => setFormState(null)}
          onSaved={() => {
            setFormState(null);
            refreshConfig();
          }}
        />
      )}

      {/* 切换进度 / 徽章 */}
      {(switchId || switchResult) && (
        <section className="mt-6">
          {(() => {
            const r = switchResult;
            if (!r) return null;
            const isGreen = r.state === "green";
            return (
              <div
                className={`rounded-lg ring-1 p-4 ${
                  r.state === "running"
                    ? "ring-phos/50 bg-phos-soft"
                      : isGreen
                        ? "ring-phos/50 bg-phos-soft"
                        : "ring-alert/50 bg-alert-soft"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold">
                    切换 → {r.target}：{"running" === r.state ? "进行中…" : isGreen ? "✅ 验收通过" : "❌ 验收失败"}
                  </span>
                  {r.state !== "running" && (
                    <button onClick={() => setSwitchResult(null)} className="text-xs text-ink-lo hover:underline">
                      关闭
                    </button>
                  )}
                </div>
                {r.steps && (
                  <ol className="mt-3 space-y-1 text-sm">
                    {r.steps.map((s) => (
                      <li key={s.name} className="flex gap-2">
                        <span
                          className={
                            s.status === "ok"
                              ? "text-phos"
                              : s.status === "failed"
                                ? "text-alert"
                                : "text-ink-lo"
                          }
                        >
                          {s.status === "ok" ? "✓" : s.status === "failed" ? "✗" : "○"}
                        </span>
                        <span className="font-medium">{STEP_LABELS[s.name] ?? s.name}</span>
                        {s.detail && <span className="text-ink-lo">— {s.detail}</span>}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            );
          })()}
        </section>
      )}

      {/* 双栏工作台：主栏=数据视图（高频阅读区）；右侧栏=厂商/备份/日志（低频管理区）。
          窄于 lg 回落单列（侧栏内容堆叠在主栏之后）。 */}
      <div ref={dataSectionRef} className="mt-8 grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section className="min-w-0">
          <div className="mb-2 font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">Data View</div>
          {ov && (
            <DataTabs
              tab={dataTab}
              onTabChange={setDataTab}
              // 2026-10-30：蒸馏记录/判定审计 迁往新页「记忆观测台」（记忆运维分区下），
              // 本页页签白名单剔除二者（跳转入口见 OverviewPage 的记忆运维 →）。
              allowedTabs={["L3 画像", "L2 场景块", "L1 记录", "L0 对话", "最近蒸馏", "未蒸馏"]}
            />
          )}
        </section>

        <aside className="space-y-4">
          {/* 厂商紧凑行：一行一家，行点击=两步切换；动作钮悬停/聚焦显现，触屏常显。
              v3 单厂商形态（providers 为空但有 current）：改为单厂商信息卡——
              v2 的 providers[] 管理 UI 在 v3 yaml 无对应物，切换=改 yaml llm 块。 */}
          <div className="rounded-lg bg-panel ring-1 ring-line p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">
                Vendors
                {versionInfo?.panel && (
                  <span className="ml-2 normal-case tracking-normal opacity-70" title={`网关 ${versionInfo.gateway ?? "未知"}`}>
                    v{versionInfo.panel}·gw {versionInfo.gateway ?? "?"}
                  </span>
                )}
              </span>
              <button
                onClick={() => {
                  if (isV3SingleVendor) {
                    // v3 目录模式：打开新增弹窗（对齐 v2 ProviderFormModal 形态）
                    setCatalogForm(!catalogForm);
                    setVendorHint(null);
                  } else {
                    setVendorHint(null);
                    setFormState({ initial: toFormValues({ name: "", baseUrl: "", apiKeyEnv: "", model: "", models: [] }) });
                  }
                }}
                className="rounded-md bg-ink-hi px-2 py-1 text-[11px] font-medium text-bg hover:opacity-80"
                title={isV3SingleVendor ? "新增厂商到目录" : "新增厂商"}
              >
                {isV3SingleVendor && catalogForm ? "关闭" : "+ 新增"}
              </button>
            </div>
            {vendorHint && (
              <div className="mb-2 rounded-md bg-panel-2 px-2 py-1.5 text-[11px] leading-relaxed text-ink-lo ring-1 ring-line">
                {vendorHint}
              </div>
            )}
            <ul className="space-y-1.5">
              {isV3SingleVendor ? (
                /* 方案1（2026-10-16）：面板内置目录+一键切换——点非生效条目=两步确认
                   后写 yaml llm 块+后台重启网关（POST /api/llm/switch），目录存面板侧
                   server/vendorCatalog.ts（不在 yaml 里引入 providers[] 结构）。 */
                <>
                  {/* 目录外伪卡（2026-10-16 审计 P2-4）：yaml baseUrl 被手改成目录外
                      厂商时目录全部失活、「编」按钮只渲染在 isActive 条目上=死路径。
                      给出当前生效伪卡，测/编仍可用（切换仍走目录条目）。 */}
                  {catalog && catalog.active === null && config?.current && (() => {
                    const cur = config.current;
                    const ct = catTest["__current__"];
                    return (
                      <li className="rounded-lg ring-1 ring-warn/50 bg-warn-soft/30">
                        <div className="flex items-center gap-2 px-3 py-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-sm font-medium text-ink-hi">{cur.name || "custom"}</span>
                              <span className="shrink-0 rounded-full bg-phos px-1.5 py-px text-[9px] font-medium text-bg">生效</span>
                              <span className="shrink-0 rounded-full px-1.5 py-px text-[9px] ring-1 ring-warn/60 text-warn">目录外</span>
                            </div>
                            <div className="truncate font-mono text-[11px] text-ink-lo">
                              {cur.model}
                            </div>
                            <div className="truncate font-mono text-[10px] text-ink-lo/70">{cur.baseUrl}</div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              onClick={(e) => { e.stopPropagation(); testLlmDirect("__current__", cur.baseUrl, cur.apiKeyEnv); }}
                              className="rounded-md px-1.5 py-0.5 text-[11px] ring-1 ring-phos/60 text-phos hover:bg-phos-soft"
                              title="测连通（代发 GET /models）"
                            >
                              {ct?.testing ? "…" : "测"}
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditLlm({
                                  name: cur.name,
                                  baseUrl: cur.baseUrl,
                                  model: cur.model,
                                  headersText: headersToText(cur.headers),
                                  apiKeyEnv: cur.apiKeyEnv,
                                  currentMaxConcurrency: config?.maxConcurrency ?? null,
                                });
                              }}
                              className="rounded-md px-1.5 py-0.5 text-[11px] ring-1 ring-line text-ink hover:bg-panel-2"
                              title="编辑当前厂商参数（baseUrl/model/headers/key）"
                            >
                              编
                            </button>
                          </div>
                        </div>
                        {/* 测连通结果整行显示在卡片下方（2026-10-18 用户要求：模型名过长时
                            行内右侧的结果会被截断不可见——与 v2 厂商行同款式） */}
                        {ct && !ct.testing && (
                          <div
                            className={`mx-3 mb-2 truncate rounded-md px-2 py-1 text-[11px] ring-1 ${
                              ct.ok ? "bg-phos-soft ring-phos/50 text-phos" : "bg-alert-soft ring-alert/50 text-alert"
                            }`}
                            title={ct.ok ? `可用模型 ${ct.models?.length ?? 0} 个` : ct.error}
                          >
                            {ct.ok ? `连通正常 · 模型 ${ct.models?.length ?? 0} 个${ct.at ? ` · ${ct.at.slice(11, 16)}` : ""}` : `连通失败：${ct.error}`}
                          </div>
                        )}
                      </li>
                    );
                  })()}
                  {(catalog?.catalog ?? []).map((v) => {
                  const isActive = v.name === catalog?.active;
                  const ct = catTest[v.name];
                  // 并发回显（2026-10-19 P1 修残留）：生效行显 yaml 现值（真实生效，
                  // 含上家残留——切走 zhipu-free 后别家行能看到被钳的 1）；非生效行显
                  // 条目级设定（切换时将写入的值；无设定=保留现值，确认弹窗有详情）
                  const shownMc = isActive ? (config?.maxConcurrency ?? null) : (v.maxConcurrency ?? null);
                  return (
                    <li
                      key={v.name}
                      className={`group rounded-lg ring-1 transition-colors ${
                        isActive ? "ring-phos/50 bg-phos-soft/40" : "ring-line bg-panel-2/40 hover:ring-phos/40"
                      }`}
                    >
                      <div className="flex items-center gap-2 px-3 py-2">
                        <button
                          disabled={isActive || switching !== null}
                          onClick={() => setConfirmLlm(v.name)}
                          className="min-w-0 flex-1 text-left"
                          title={isActive ? "当前生效厂商" : switching === v.name ? "切换中（写 yaml+重启网关）…" : "点击切换到此厂商（会先确认）"}
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-ink-hi">{v.name}</span>
                            {isActive && (
                              <span className="shrink-0 rounded-full bg-phos px-1.5 py-px text-[9px] font-medium text-bg">
                                {switching === v.name ? "切换中…" : "生效"}
                              </span>
                            )}
                          </div>
                          <div className="truncate font-mono text-[11px] text-ink-lo">
                            {v.model}
                          </div>
                          {isActive && thinkingSummary && (
                            <div className="truncate font-mono text-[10px] text-ink-lo/70" title="分层思考等级（l1 提取/l2 合并/l3 画像）——修改走管线图各层节点弹窗">
                              思考 {thinkingSummary}
                            </div>
                          )}
                          {/* 2026-10-20：模型要求 adaptive thinking 时，强度档会被忽略——
                              面板必须说出来，否则用户以为「最高档已生效」而实际六档等价。 */}
                          {isActive && thinkingIgnoredNote && (
                            <div className="truncate text-[10px] text-warn" title={LEVEL_IGNORED_HINT}>
                              ⚠ {thinkingIgnoredNote}
                            </div>
                          )}
                          <div className="truncate font-mono text-[10px] text-ink-lo/70">{v.baseUrl}</div>
                          {(v.note || shownMc != null) && (
                            <div
                              className="truncate text-[10px] text-ink-lo/60"
                              title={isActive ? "当前生效并发上限（yaml llm.maxConcurrency 现值；上家残留时会持续显示，可经「编」修改）" : "切换该厂商时将写入的并发上限"}
                            >
                              {[v.note, shownMc != null ? `并发${shownMc}${isActive ? "（生效）" : ""}` : null].filter(Boolean).join(" · ")}
                            </div>
                          )}
                        </button>
                        <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
                          <button
                            onClick={(e) => { e.stopPropagation(); testCatalogEntry(v.name); }}
                            className="rounded-md px-1.5 py-0.5 text-[11px] ring-1 ring-phos/60 text-phos hover:bg-phos-soft"
                            title="测连通（代发 GET /models）"
                          >
                            {catTest[v.name]?.testing ? "…" : "测"}
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              if (isActive) {
                                // 生效条目：编=改在役参数（写 yaml+重启）
                                const cur = config?.current;
                                setEditLlm({
                                  name: cur?.name ?? v.name,
                                  baseUrl: cur?.baseUrl ?? v.baseUrl,
                                  model: cur?.model ?? v.model,
                                  headersText: headersToText(cur?.headers ?? v.headers),
                                  apiKeyEnv: cur?.apiKeyEnv ?? v.apiKeyEnv ?? "",
                                  currentMaxConcurrency: config?.maxConcurrency ?? null,
                                });
                              } else {
                                // 非生效条目（2026-10-18 用户需求）：编=改目录预设，
                                // 只影响下次切换写入的值，不切不重启
                                setEditCatalog({
                                  originalName: v.name,
                                  baseUrl: v.baseUrl,
                                  apiKeyEnv: v.apiKeyEnv ?? "",
                                  model: v.model,
                                  headersText: headersToText(v.headers),
                                  models: (v.models ?? []).join(", "),
                                  note: v.note ?? "",
                                  maxConcurrency: v.maxConcurrency != null ? String(v.maxConcurrency) : "",
                                });
                              }
                            }}
                            className="rounded-md px-1.5 py-0.5 text-[11px] ring-1 ring-line text-ink hover:bg-panel-2"
                            title={isActive ? "编辑当前生效参数（baseUrl/model/headers/key，保存后写 yaml+重启）" : "编辑此目录条目预设（baseUrl/model/headers/models，保存后不切换不重启）"}
                          >
                            编
                          </button>
                          {!isActive && (
                            <button
                              onClick={(e) => { e.stopPropagation(); setConfirmLlm(v.name); }}
                              className="rounded-md px-1.5 py-0.5 text-[11px] ring-1 ring-line text-ink hover:bg-panel-2"
                              title="切换到此厂商（会先确认）"
                            >
                              切
                            </button>
                          )}
                          {!isActive && v.custom && (
                            <button
                              onClick={(e) => { e.stopPropagation(); deleteCatalogEntry(v.name); }}
                              className="rounded-md px-1.5 py-0.5 text-[11px] ring-1 ring-alert/60 text-alert hover:bg-alert-soft"
                              title="从目录删除（仅用户追加条目，不动 yaml）"
                            >
                              删
                            </button>
                          )}
                        </div>
                      </div>
                      {/* 测连通结果整行显示在卡片下方（2026-10-18 用户要求：OpenRouter 模型名
                          过长时行内右侧的结果被截断不可见——与 v2 厂商行同款式） */}
                      {ct && !ct.testing && (
                        <div
                          className={`mx-3 mb-2 truncate rounded-md px-2 py-1 text-[11px] ring-1 ${
                            ct.ok ? "bg-phos-soft ring-phos/50 text-phos" : "bg-alert-soft ring-alert/50 text-alert"
                          }`}
                          title={ct.ok ? `可用模型 ${ct.models?.length ?? 0} 个` : ct.error}
                        >
                          {ct.ok ? `连通正常 · 模型 ${ct.models?.length ?? 0} 个${ct.at ? ` · ${ct.at.slice(11, 16)}` : ""}` : `连通失败：${ct.error}`}
                        </div>
                      )}
                    </li>
                  );
                })}
                </>
              ) : (
                (config?.providers ?? []).map((p) => {
                const isActive = p.name === active;
                const ct = connTest[p.name];
                return (
                  <li
                    key={p.name}
                    className={`group rounded-lg ring-1 transition-colors ${
                      isActive ? "ring-phos/50 bg-phos-soft/40" : "ring-line bg-panel-2/40 hover:ring-phos/40"
                    }`}
                  >
                    <div className="flex items-center gap-2 px-3 py-2">
                      <button
                        disabled={isActive}
                        onClick={() => setConfirming(p)}
                        className="min-w-0 flex-1 text-left"
                        title={isActive ? "当前生效厂商" : "点击切换到此厂商"}
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-ink-hi" title={p.name}>{p.name}</span>
                          {isActive && (
                            <span className="shrink-0 rounded-full bg-phos px-1.5 py-px text-[9px] font-medium text-bg">生效</span>
                          )}
                        </div>
                        {/* 思考状态只对**在役**条目有意义（思考是分层配置，目录条目没有该键）。
                            此前这里恒显「思考开」——既错（目录条目本无 disableThinking）
                            又误导（真实等级看下面的分层摘要）。2026-10-20 修。 */}
                        <div className="truncate font-mono text-[11px] text-ink-lo" title={p.model}>
                          {p.model || "—"}
                          {isActive && thinkingSummary ? ` · 思考 ${thinkingSummary}` : ""}
                          {ct && !ct.testing && (
                            ct.ok ? (
                              <span className="ml-1.5 text-phos" title={`测连通通过（${Object.keys(ct.models ?? {}).length ? "模型清单已拉取" : "无模型清单"}）`}>
                                ✓ {ct.at ? ct.at.slice(11, 16) : ""}
                              </span>
                            ) : (
                              <span className="ml-1.5 text-alert" title={ct.error}>
                                ✗ {(ct.error ?? "失败").slice(0, 24)}
                              </span>
                            )
                          )}
                        </div>
                      </button>
                      <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
                        <button
                          onClick={() => testConnection(p.name)}
                          className="rounded-md px-1.5 py-0.5 text-[11px] ring-1 ring-phos/60 text-phos hover:bg-phos-soft"
                          title="测连通（代发 GET /models）"
                        >
                          {ct?.testing ? "…" : "测"}
                        </button>
                        <button
                          onClick={() => setFormState({ originalName: p.name, initial: toFormValues(p) })}
                          className="rounded-md px-1.5 py-0.5 text-[11px] ring-1 ring-line text-ink hover:bg-panel-2"
                          title="编辑厂商"
                        >
                          编
                        </button>
                        {!isActive && (
                          <button
                            onClick={() => deleteProvider(p.name)}
                            className="rounded-md px-1.5 py-0.5 text-[11px] ring-1 ring-alert/60 text-alert hover:bg-alert-soft"
                            title="删除厂商"
                          >
                            删
                          </button>
                        )}
                      </div>
                    </div>
                    {ct && !ct.testing && (
                      <div
                        className={`mx-3 mb-2 truncate rounded-md px-2 py-1 text-[11px] ring-1 ${
                          ct.ok ? "bg-phos-soft ring-phos/50 text-phos" : "bg-alert-soft ring-alert/50 text-alert"
                        }`}
                        title={ct.ok ? `可用模型 ${ct.models?.length ?? 0} 个` : ct.error}
                      >
                        {ct.ok ? `连通正常 · 模型 ${ct.models?.length ?? 0} 个` : `连通失败：${ct.error}`}
                      </div>
                    )}
                  </li>
                );
              }))}
            </ul>
            {/* 编辑表单已弹窗化（2026-10-18 布局对齐 v2 ProviderFormModal）：
                新增目录/编目录/编在役三个弹窗见 src/VendorsForms.tsx，卡片内只留行级信息与操作钮 */}
            {isV3SingleVendor && catalogForm && (
              <CatalogAddModal
                onClose={() => setCatalogForm(false)}
                onDone={(hint) => {
                  setCatalogForm(false);
                  setVendorHint(hint);
                  refreshCatalog();
                }}
              />
            )}
            {isV3SingleVendor && editLlm && (
              <LiveEditModal
                seed={{
                  name: editLlm.name,
                  baseUrl: editLlm.baseUrl,
                  model: editLlm.model,
                  headersText: editLlm.headersText,
                  apiKeyEnv: editLlm.apiKeyEnv,
                  currentMaxConcurrency: editLlm.currentMaxConcurrency,
                }}
                catalogModels={catalog?.catalog.find((x) => x.name === editLlm.name)?.models ?? []}
                onClose={() => setEditLlm(null)}
                onDone={(hint) => {
                  setEditLlm(null);
                  if (hint) setVendorHint(hint);
                  refreshConfig();
                  refreshCatalog();
                }}
              />
            )}
            {isV3SingleVendor && editCatalog && (
              <CatalogEditModal
                seed={editCatalog}
                onClose={() => setEditCatalog(null)}
                onDone={(hint) => {
                  setEditCatalog(null);
                  setVendorHint(hint);
                  refreshCatalog();
                }}
              />
            )}
          </div>

          <BackupsPanel />

          {/* Gateway 日志：out/err 入口常驻侧栏，内容内联展开 */}
          <div className="rounded-lg bg-panel ring-1 ring-line p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">Gateway Log</span>
              <div className="flex gap-1.5">
                <button
                  onClick={() => openSysLog("out")}
                  className={`font-mono text-xs rounded-md px-2 py-0.5 ring-1 transition ${sysLog?.kind === "out" ? "bg-phos text-bg ring-phos" : "ring-line text-ink hover:bg-panel-2"}`}
                >
                  out
                </button>
                <button
                  onClick={() => openSysLog("err")}
                  className={`font-mono text-xs rounded-md px-2 py-0.5 ring-1 transition ${sysLog?.kind === "err" ? "bg-alert text-bg ring-alert" : "ring-line text-ink hover:bg-panel-2"}`}
                >
                  err
                </button>
              </div>
            </div>
            {sysLog && (
              <div className="mt-2">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[10px] text-ink-lo">{sysLog.kind === "out" ? "gateway.out" : "gateway.err"} · 尾部 {sysLog.tail / 1024}KB</span>
                    {[16 * 1024, 256 * 1024].map((t) => (
                      <button
                        key={t}
                        onClick={() => void openSysLog(sysLog.kind, t)}
                        className={`font-mono text-[10px] rounded px-1 py-px ring-1 ${sysLog.tail === t ? "bg-phos text-bg ring-phos" : "ring-line text-ink-lo hover:bg-panel-2"}`}
                      >
                        {t / 1024}KB
                      </button>
                    ))}
                    <input
                      value={logFilter}
                      onChange={(e) => setLogFilter(e.target.value)}
                      placeholder="过滤关键字（l1-deferred / rate-limit…）"
                      className="w-48 rounded bg-input px-1.5 py-0.5 text-[11px] ring-1 ring-line text-ink-hi focus:outline-none focus:ring-phos"
                    />
                  </div>
                  <button onClick={() => setSysLog(null)} className="text-[11px] text-ink-lo hover:text-ink hover:underline">
                    关闭
                  </button>
                </div>
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-[11px] leading-4 font-mono text-ink">{logFilter ? sysLog.text.split("\n").filter((l) => l.toLowerCase().includes(logFilter.toLowerCase())).join("\n") || "（无匹配行）" : sysLog.text || "（空）"}</pre>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* 两步切换确认对话框 */}
      {confirming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="mx-4 w-full max-w-lg rounded-lg bg-panel ring-1 ring-line p-5 shadow-xl">
            <h3 className="text-lg font-bold">确认切换厂商</h3>
            <div className="mt-3 space-y-2 text-sm">
              <div>
                将修改 <code className="rounded bg-panel-2 px-1">tdai-gateway.yaml</code> 中的一行：
              </div>
              <div className="font-mono text-xs bg-panel-2 rounded p-2">
                llm.activeProvider: "{active}" → "<span className="text-phos font-bold">{confirming.name}</span>"
              </div>
              <div>随后面板将自动：<b>重启 Gateway</b>（写 yaml 前自动备份）→ capture → 等蒸馏 → extracted&gt;0 验收。</div>
              <div className="text-xs text-ink-lo">全程约 10–60 秒（蒸馏耗时主导），期间 Gateway 短暂不可用。</div>
            </div>
            <div className="mt-5 flex justify-end gap-3">
              <button onClick={() => setConfirming(null)} className="rounded-lg px-4 py-2 text-sm ring-1 ring-line hover:bg-panel-2">
                取消
              </button>
              <button onClick={() => doSwitch(confirming)} className="rounded-lg bg-phos px-4 py-2 text-sm font-medium text-bg hover:opacity-90">
                确认切换
              </button>
            </div>
          </div>
        </div>
      )}

      {/* v3 目录切换两步确认（2026-10-16 审计 P1-4：曾点行即写 yaml+重启，
          误点即触发 10-60s 服务中断且无回头路） */}
      {confirmLlm && (() => {
        const v = catalog?.catalog.find((x) => x.name === confirmLlm);
        if (!v) return null;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
            <div className="mx-4 w-full max-w-lg rounded-lg bg-panel ring-1 ring-line p-5 shadow-xl">
              <h3 className="text-lg font-bold">确认切换厂商</h3>
              <div className="mt-3 space-y-2 text-sm">
                <div>将改写 <code className="rounded bg-panel-2 px-1">tdai-gateway.yaml</code> 的 llm 块（写前自动备份）：</div>
                <div className="rounded bg-panel-2 p-2 font-mono text-xs">
                  <div>providerLabel: "{config?.current?.name || "?"}" → "<span className="font-bold text-phos">{v.name}</span>"</div>
                  <div>baseUrl: {v.baseUrl}</div>
                  <div>model: {v.model}</div>
                  <div>并发上限: {v.maxConcurrency != null ? v.maxConcurrency : `保留现值（现为 ${config?.maxConcurrency ?? "未限"}${config?.maxConcurrency != null ? "，上家残留可切后在「编」中修改" : ""}）`}</div>
                  {v.headers && Object.keys(v.headers).length > 0 && <div>headers: {Object.keys(v.headers).join(", ")}</div>}
                  <div>apiKey: $&#123;{v.apiKeyEnv ?? "?"}&#125;（插值，零明文）</div>
                </div>
                <div>随后面板将自动 <b>重启 Gateway</b> 使其生效。</div>
                <div className="text-xs text-ink-lo">各分层的 model 覆盖将回落全局模型（旧厂商模型名在新厂商侧必 400）；maxTokens/思考/超时保留，需要分层异模型可在切换后经管线图重新指定。约 10–60 秒，期间 Gateway 短暂不可用（蒸馏暂停、面板 KPI 停更）。</div>
              </div>
              <div className="mt-5 flex justify-end gap-3">
                <button onClick={() => setConfirmLlm(null)} className="rounded-lg px-4 py-2 text-sm ring-1 ring-line hover:bg-panel-2">
                  取消
                </button>
                <button
                  disabled={switching !== null}
                  onClick={() => doLlmSwitch(v.name)}
                  className="rounded-lg bg-phos px-4 py-2 text-sm font-medium text-bg hover:opacity-90 disabled:opacity-50"
                >
                  {switching === v.name ? "切换中…" : "确认切换"}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      <footer className="mt-10 text-xs text-ink-lo">
        KPI 卡每 10 秒自动刷新 · 数据视图手动/蒸馏记录 30 秒 · yaml 是唯一事实源，面板只是它的图形编辑器 · key 全程不过面板
      </footer>
      </div>
    </div>
  );
}
