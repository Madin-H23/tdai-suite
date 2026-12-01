import { useEffect, useState } from "react";
import {
  THINKING_LEVELS,
  THINKING_LEVEL_LABELS,
  THINKING_LEVEL_HINTS,
  levelTakesEffect,
  LEVEL_IGNORED_HINT,
  effectiveThinkingLevel,
  isThinkingOn,
  type ThinkingLevel,
} from "./lib/thinking.js";

interface LayerInfo {
  model: string;
  maxTokens: number;
  disableThinking: boolean;
  /** 思考等级（2026-10-20：思考改按等级；旧三态仍兼容读） */
  thinkingLevel?: string;
}

// ── 分层配置编辑对话框（PipelineFlow 节点点击弹出）──
// 保存写 yaml llm.layers.lN（三保险在 backend）；开思考而 maxTokens<16384
// 时显示软警告（reasoning 烧穿预算致 extracted=0 的纪律）。保存后需重启
// Gateway 生效——对话框内提供一键重启并轮询至健康。
export function LayerEditModal({
  layer,
  current,
  onClose,
  onSaved,
}: {
  layer: "l1" | "l2" | "l3";
  current?: LayerInfo;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [model, setModel] = useState(current?.model ?? "");
  const [maxTokens, setMaxTokens] = useState(String(current?.maxTokens ?? 4096));
  const [level, setLevel] = useState<ThinkingLevel>(effectiveThinkingLevel(current ?? undefined));
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [restartId, setRestartId] = useState<string | null>(null);
  const [restart, setRestart] = useState<{ state?: string; steps?: Array<{ name: string; status: string; detail?: string }> } | null>(null);
  const [options, setOptions] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelsNote, setModelsNote] = useState<string | null>(null);
  const dataListId = `layer-model-options-${layer}`;

  // 现拉模型清单（2026-10-16 审计 P1-3）：目录/预设法给出的是静态少数（内置）
  // 或空（自建）——用当前厂商 baseUrl+keyEnv 现场拉 GET /models，下拉立刻完整
  const fetchLiveModels = async () => {
    setFetchingModels(true);
    setModelsNote(null);
    try {
      const cfg = await fetch("/api/config").then((r) => r.json());
      const baseUrl = String(cfg?.current?.baseUrl ?? "");
      const apiKeyEnv = String(cfg?.current?.apiKeyEnv ?? "");
      if (!baseUrl || !apiKeyEnv) {
        setModelsNote("拿不到当前厂商 baseUrl/keyEnv（yaml 形态异常）");
        return;
      }
      const r = await fetch("/api/models/fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl, apiKeyEnv }),
      });
      const d = await r.json();
      if (d.ok && Array.isArray(d.models) && d.models.length > 0) {
        setOptions(d.models as string[]);
        setModelsNote(`已拉取 ${d.models.length} 个模型`);
      } else {
        setModelsNote(d.error ?? "拉取失败");
      }
    } catch (e) {
      setModelsNote(String(e));
    } finally {
      setFetchingModels(false);
    }
  };

  const RESTART_LABELS: Record<string, string> = {
    "stop-gateway": "停止 Gateway",
    "wait-stopped": "确认端口释放",
    "launch-gateway": "拉起 Gateway",
    "wait-healthy": "等待健康",
  };

  // 模型下拉选项：v2 形态从 providers[].models 取；v3 单厂商形态从 /api/llm/catalog
  // 的生效条目 models 取（2026-10-16 修：v3 无 providers[]，下拉曾恒为空只能手打）
  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json())
      .then((d) => {
        const p = (d.providers ?? []).find((x: { name: string }) => x.name === d.activeProvider);
        if (p?.models?.length) { setOptions(p.models as string[]); return; }
        // v3 回落：从目录取当前生效厂商的 models
        return fetch("/api/llm/catalog")
          .then((r2) => r2.json())
          .then((d2) => {
            const entry = (d2.catalog ?? []).find((x: { name: string }) => x.name === d2.active);
            if (entry?.models?.length) setOptions(entry.models as string[]);
          });
      })
      .catch(() => {});
  }, []);

  // current 异步到达/变化时同步表单（覆盖挂载时序问题）
  useEffect(() => {
    if (current) {
      setModel(current.model ?? "");
      setMaxTokens(String(current.maxTokens ?? 4096));
      setLevel(effectiveThinkingLevel(current));
    }
  }, [current]);

  async function save(andRestart: boolean) {
    setSaving(true);
    setErr(null);
    try {
      const res = await fetch(`/api/layers/${layer}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, maxTokens: Number(maxTokens), thinkingLevel: level }),
      });
      const d = await res.json();
      if (!res.ok) {
        setErr(d.error ?? `HTTP ${res.status}`);
        setSaving(false);
        return;
      }
      if (andRestart) {
        const rs = await fetch("/api/gateway/restart", { method: "POST" });
        const rd = await rs.json();
        if (!rs.ok) {
          // yaml 已写入但重启失败：留在表单视图让错误可见（saved 视图不渲染 err）
          setErr(`yaml 已保存，但重启失败：${rd.error ?? `HTTP ${rs.status}`}`);
          setSaving(false);
          return;
        }
        setRestartId(rd.restartId);
        setSaved(true);
        setSaving(false);
        onSaved(); // 让管线流刷新一次配置读取
        return;
      }
      setSaved(true);
      setSaving(false);
      onSaved();
    } catch (e) {
      setErr(String(e));
      setSaving(false);
    }
  }

  // 重启轮询（终态自停：完成/失败后不再每 1.5s 打接口）
  useEffect(() => {
    if (!restartId) return;
    const t = setInterval(async () => {
      try {
        const r = await fetch(`/api/gateway/restart/${restartId}`);
        const d = await r.json();
        if (d.state !== "running") {
          setRestart(d);
          clearInterval(t);
        }
      } catch {
        /* 重试 */
      }
    }, 1_500);
    return () => clearInterval(t);
  }, [restartId]);

  const input =
    // 2026-11-05 精修：bg-panel → bg-input（补齐后的表单控件 token，与全站输入框同词汇——
    // 此前弹层输入框与页面输入框底色不同源，属同组件双配方）
    "w-full rounded-lg bg-input ring-1 ring-line px-3 py-2 text-sm text-ink-hi";
  const label = "block text-xs text-ink-lo mb-1";
  const budgetWarn = isThinkingOn(level) && Number(maxTokens) < 16384;
  // 该模型是否忽略思考强度档（与网关同口径：minimax 推理型 M 系）
  const levelIgnored = !levelTakesEffect({ thinkingLevel: level }, model);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="mx-4 w-full max-w-md rounded-lg bg-panel ring-1 ring-line p-5 shadow-xl">
        {/* 2026-11-05 精修：弹层标题由 text-phos 收敛为 text-ink-hi——accent 只用于主操作/选中/状态，
            且 App 壳两处弹层标题均为中性墨色（跨表面组件词汇一致） */}
        <h3 className="font-mono text-sm uppercase tracking-[0.2em] text-ink-hi">{layer} 层参数</h3>
        {!saved ? (
          <>
            <div className="mt-4 space-y-3">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label className={label}>模型（下拉选择或手动输入，留空回落全局）</label>
                  <button
                    onClick={() => void fetchLiveModels()}
                    disabled={fetchingModels}
                    className="mb-1 shrink-0 rounded px-1.5 py-px text-[10px] ring-1 ring-line text-ink-lo enabled:hover:bg-panel-2 enabled:hover:text-ink disabled:opacity-50"
                    title="向当前厂商代发 GET /models，刷新下拉候选"
                  >
                    {fetchingModels ? "拉取中…" : "↻ 拉取最新清单"}
                  </button>
                </div>
                <input className={input} value={model} onChange={(e) => setModel(e.target.value)} list={dataListId} placeholder="留空=当前厂商模型" />
                <datalist id={dataListId}>
                  {options.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
                {modelsNote && <div className="mt-1 text-[10px] text-ink-lo">{modelsNote}</div>}
              </div>
              <div>
                <label className={label}>maxTokens</label>
                <input className={input} value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} inputMode="numeric" />
              </div>
              <div>
                <div className="mb-1 flex items-center gap-1.5">
                  <label className="text-xs text-ink-lo">思考等级（从低到高）</label>
                  <span className="text-[10px] text-ink-lo/70" title={THINKING_LEVEL_HINTS[level]}>
                    {THINKING_LEVEL_HINTS[level]}
                  </span>
                </div>
                {/* 2026-10-20：模型要求 adaptive thinking 时强度档会被忽略——当场说清楚，
                    免得用户以为「最高档已生效」。 */}
                {levelIgnored && (
                  <div className="mb-1.5 rounded-lg bg-warn-soft px-2 py-1 text-[10px] text-warn" title={LEVEL_IGNORED_HINT}>
                    ⚠ {LEVEL_IGNORED_HINT}（当前模型 {model || "（沿用全局）"}）
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {THINKING_LEVELS.map((lv) => (
                    <button
                      key={lv}
                      type="button"
                      onClick={() => setLevel(lv)}
                      title={THINKING_LEVEL_HINTS[lv]}
                      className={`rounded-lg px-3 py-1 text-xs ring-1 transition ${
                        level === lv ? "bg-phos text-bg font-medium ring-phos" : "text-ink ring-line hover:bg-panel-2"
                      }`}
                    >
                      {THINKING_LEVEL_LABELS[lv]}
                    </button>
                  ))}
                </div>
              </div>
              {budgetWarn && (
                <div className="rounded-lg bg-warn-soft ring-1 ring-warn/60 p-2 text-xs text-warn">
                  ⚠ 开思考时建议 maxTokens ≥ 16384——否则 reasoning 烧穿预算导致 content 为空、extracted=0。
                </div>
              )}
            </div>
            {err && <div className="mt-3 rounded-lg bg-alert-soft ring-1 ring-alert/40 p-2 text-sm text-alert">{err}</div>}
            <div className="mt-5 flex items-center justify-between gap-2">
              <button onClick={onClose} className="text-xs text-ink-lo hover:underline">
                {saved ? "关闭" : "取消"}
              </button>
              <button
                onClick={() => save(true)}
                disabled={saving}
                className="rounded-lg bg-phos px-3 py-2 text-xs font-medium text-bg hover:opacity-90 disabled:opacity-50"
                title="写 yaml 后自动重启 Gateway 使配置生效"
              >
                {saving ? "处理中…" : "保存并重启生效"}
              </button>
            </div>
            <div className="mt-2 text-right">
              <button onClick={() => save(false)} disabled={saving} className="text-[11px] text-ink-lo hover:underline">
                仅保存（稍后手动重启）
              </button>
            </div>
          </>
        ) : (
          <div className="mt-4 space-y-3 text-sm">
            {err && <div className="rounded-lg bg-alert-soft ring-1 ring-alert/40 p-2 text-xs text-alert">{err}</div>}
            {restart ? (
              <>
                <div className={restart.state === "ok" ? "text-phos" : restart.state === "error" ? "text-alert" : "text-ink"}>
                  {restart.state === "ok"
                    ? "✅ Gateway 已重启，新配置生效"
                    : restart.state === "error"
                      ? "❌ 重启失败，请查看 err 日志"
                      : "重启进行中…"}
                </div>
                <ol className="space-y-1 text-xs">
                  {(restart.steps ?? []).map((s) => (
                    <li key={s.name}>
                      <span className={s.status === "ok" ? "text-phos" : s.status === "failed" ? "text-alert" : "text-ink-lo"}>
                        {s.status === "ok" ? "✓" : s.status === "failed" ? "✗" : "○"} {RESTART_LABELS[s.name] ?? s.name}
                      </span>
                      {s.detail && <span className="text-ink-lo"> — {s.detail}</span>}
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <>
                <div className="text-phos">✅ 已写入 yaml llm.layers.{layer}（自动备份）</div>
                <div className="text-xs text-ink-lo">需重启 Gateway 生效。可点击下方按钮，或稍后在厂商卡片处整体重启。</div>
                <button
                  onClick={() => {
                    fetch("/api/gateway/restart", { method: "POST" })
                      .then((r) => r.json())
                      .then((d) => setRestartId(d.restartId))
                      .catch((e) => setErr(String(e)));
                  }}
                  className="w-full rounded-lg bg-phos px-3 py-2 text-xs font-medium text-bg hover:opacity-90"
                >
                  立即重启 Gateway
                </button>
              </>
            )}
            {restart?.state && (
              <button onClick={onClose} className="w-full rounded-lg px-3 py-2 text-xs ring-1 ring-line text-ink hover:bg-panel-2">
                完成
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
