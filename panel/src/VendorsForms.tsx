import { useState } from "react";
import { defaultEnvName } from "./ProviderForm.js";

// v3 厂商表单弹窗（2026-10-18 布局对齐 v2）：此前三个表单（新增目录/编目录/
// 编在役）以内联形式挤在 340px 侧栏卡片里，与 v2 的 ProviderFormModal 弹窗
// 形态不一致。本文件把三者统一为弹窗——外壳（遮罩/圆角/标题/底部按钮/错误块）、
// 字段布局（label 在上）、input/label 类名逐类照抄 v2 ProviderFormModal。

export const inputCls =
  "w-full rounded-lg bg-panel ring-1 ring-line px-3 py-2 text-sm text-ink-hi";
export const labelCls = "block text-xs text-ink-lo mb-1";

/** headers 对象 ↔ 文本域（每行 `key: value`）互转——原在 MemoryPage 组件内，随弹窗迁来 */
export function headersToText(h?: Record<string, string>): string {
  return Object.entries(h ?? {})
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}
export function textToHeaders(t: string): Record<string, string> {
  return Object.fromEntries(
    t
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const i = l.indexOf(":");
        return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1).trim()] : [l, ""];
      })
      .filter(([k]) => k),
  );
}

function parseModels(s: string): string[] {
  return s.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
}

/** headers 文本域校验（2026-10-19 巡检⑦）：无冒号行曾静默写成空值头发往上游（厂商 400）。
 *  返回第一处错误提示；合法返回 null。 */
function validateHeadersText(t: string): string | null {
  const lines = t.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    if (!line.includes(":")) {
      return `请求头第 ${i + 1} 行缺少冒号：「${line.slice(0, 24)}」（每行须为 名称: 值 格式）`;
    }
  }
  return null;
}

/** 并发上限解析（2026-10-19 巡检⑧）：typo 曾经 Number("1a")→NaN→JSON null→服务端当
 *  「显式清除」，静默删掉条目级并发设定。空串=null（清除/未设定）；非法返回 "invalid"。 */
function parseMaxConcurrency(s: string): number | null | "invalid" {
  const t = s.trim();
  if (t === "") return null;
  if (!/^\d+$/.test(t)) return "invalid";
  const n = Number(t);
  if (!Number.isInteger(n) || n < 1 || n > 64) return "invalid";
  return n;
}

/** 弹窗外壳：与 v2 ProviderFormModal 同款（遮罩/卡片/标题/err 块/底部按钮排布） */
function Shell({
  title,
  onClose,
  err,
  footer,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  err?: string | null;
  footer: React.ReactNode;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className={`mx-4 w-full ${wide ? "max-w-lg" : "max-w-md"} rounded-lg bg-panel ring-1 ring-line p-5 shadow-xl max-h-[90vh] overflow-auto`}>
        <h3 className="text-lg font-bold">{title}</h3>
        <div className="mt-4 space-y-3">{children}</div>
        {err && (
          <div className="mt-3 rounded-lg bg-alert-soft ring-1 ring-alert/50 p-2 text-sm text-alert">{err}</div>
        )}
        <div className="mt-5 flex justify-end gap-3">{footer}</div>
      </div>
    </div>
  );
}

const cancelBtn = "rounded-lg px-4 py-2 text-sm ring-1 ring-line text-ink hover:bg-panel-2";
const saveBtn = "rounded-lg bg-phos px-4 py-2 text-sm font-medium text-bg hover:opacity-90 disabled:opacity-50";

/** 「可用模型」字段（v2 同款）：逗号分隔输入 + ↻拉取最新清单（canFetch 门控+反馈） */
function ModelsField({
  baseUrl,
  apiKeyEnv,
  value,
  onChange,
}: {
  baseUrl: string;
  apiKeyEnv: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const [fetchState, setFetchState] = useState<{ busy: boolean; ok?: boolean; count?: number; error?: string }>({ busy: false });
  const canFetch = /^https?:\/\//.test(baseUrl.trim()) && apiKeyEnv.trim().length > 0;
  async function fetchLatestModels() {
    setFetchState({ busy: true });
    try {
      const res = await fetch("/api/models/fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl, apiKeyEnv }),
      });
      const d = await res.json();
      if (!res.ok || d.ok === false) {
        setFetchState({ busy: false, ok: false, error: d.error ?? `HTTP ${res.status}` });
        return;
      }
      const models: string[] = d.models ?? [];
      onChange(models.join(", "));
      setFetchState({ busy: false, ok: true, count: models.length });
    } catch (e) {
      setFetchState({ busy: false, ok: false, error: String(e) });
    }
  }
  return (
    <div>
      <div className="flex items-center justify-between">
        <label className={labelCls}>可用模型（逗号分隔，作为下拉选项来源）</label>
        <button
          type="button"
          onClick={fetchLatestModels}
          disabled={!canFetch || fetchState.busy}
          className="mb-1 rounded-md px-2 py-0.5 text-[11px] ring-1 ring-phos/60 text-phos enabled:hover:bg-phos-soft disabled:opacity-50"
          title={canFetch ? "代发 GET baseUrl/models（key 走环境变量）" : "需先填写 Base URL 与 API Key 环境变量名"}
        >
          {fetchState.busy ? "拉取中…" : "↻ 拉取最新清单"}
        </button>
      </div>
      <input className={inputCls} value={value} onChange={(e) => onChange(e.target.value)} />
      {fetchState.ok && <div className="mt-1 text-[11px] text-phos">✅ 已拉取 {fetchState.count} 个模型并填充可用清单</div>}
      {fetchState.error && <div className="mt-1 text-[11px] text-alert">拉取失败：{fetchState.error}</div>}
    </div>
  );
}

/** 保存 key（非空时）→ 写启动脚本 set 行；失败返回错误消息，成功返回 null */
async function saveKeyIfFilled(apiKeyEnv: string, keyValue: string): Promise<string | null> {
  if (!keyValue.trim()) return null;
  const kr = await fetch("/api/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apiKeyEnv, keyValue: keyValue.trim() }),
  });
  const kb = await kr.json();
  return kr.ok ? null : `key 保存失败: ${kb.error ?? `HTTP ${kr.status}`}`;
}

// ── 新增目录厂商 ──
export function CatalogAddModal({
  onClose,
  onDone,
}: {
  onClose: () => void;
  /** hint 非空时父级显示到卡片顶部（成功类消息）；表单内错误自显 */
  onDone: (hint: string | null) => void;
}) {
  const [v, setV] = useState({ name: "", baseUrl: "", apiKeyEnv: "", model: "", models: "", headersText: "", note: "", maxConcurrency: "" });
  const [keyValue, setKeyValue] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof v, val: string) => setV((s) => ({ ...s, [k]: val }));
  const resolvedEnvName = v.apiKeyEnv.trim() || defaultEnvName(v.name);

  async function save() {
    if (!v.name.trim() || !v.baseUrl.trim() || !v.model.trim()) {
      setErr("名称/Base URL/默认模型 均必填");
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      const herr = validateHeadersText(v.headersText);
      if (herr) { setErr(herr); return; }
      const mc = parseMaxConcurrency(v.maxConcurrency);
      if (mc === "invalid") { setErr("并发上限须为 1-64 的整数"); return; }
      const res = await fetch("/api/llm/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: v.name.trim(),
          baseUrl: v.baseUrl.trim(),
          apiKeyEnv: resolvedEnvName,
          model: v.model.trim(),
          models: parseModels(v.models),
          headers: textToHeaders(v.headersText),
          note: v.note.trim() || undefined,
          maxConcurrency: mc ?? undefined,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setErr(body.error ?? `HTTP ${res.status}`);
        return;
      }
      const keyErr = await saveKeyIfFilled(resolvedEnvName, keyValue);
      if (keyErr) {
        setErr(keyErr);
        return;
      }
      onDone(`✅ 目录条目「${v.name.trim()}」已新增（点条目即可切换）`);
    } catch (e) {
      setErr(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Shell
      wide
      title="新增厂商到目录"
      onClose={onClose}
      err={err}
      footer={
        <>
          <button onClick={onClose} className={cancelBtn}>取消</button>
          <button onClick={save} disabled={saving} className={saveBtn}>{saving ? "保存中…" : "保存"}</button>
        </>
      }
    >
      <div>
        <label className={labelCls}>名称（唯一标识，如 new-vendor）</label>
        <input className={inputCls} value={v.name} onChange={(e) => set("name", e.target.value)} />
      </div>
      <div>
        <label className={labelCls}>Base URL（OpenAI 兼容端点）</label>
        <input className={inputCls} value={v.baseUrl} onChange={(e) => set("baseUrl", e.target.value)} placeholder="https://api.example.com/v1" />
      </div>
      <div>
        <label className={labelCls}>API Key 环境变量名（留空自动生成 TDAI_KEY_&lt;厂商名&gt;）</label>
        <input className={inputCls} value={v.apiKeyEnv} onChange={(e) => set("apiKeyEnv", e.target.value)} placeholder={defaultEnvName(v.name)} />
        {v.apiKeyEnv.trim() === "" && v.name.trim() !== "" && (
          <div className="mt-1 text-[11px] text-ink-lo">将使用：{resolvedEnvName}</div>
        )}
      </div>
      <div>
        <label className={labelCls}>API Key 值（留空=沿用已保存的 key；保存后写入本地启动脚本，零提交）</label>
        <input className={inputCls} type="password" autoComplete="off" value={keyValue} onChange={(e) => setKeyValue(e.target.value)} placeholder="填写后保存即可测连通/切换" />
      </div>
      <div>
        <label className={labelCls}>默认模型（可下拉选择或手动输入）</label>
        <input
          className={inputCls}
          value={v.model}
          onChange={(e) => set("model", e.target.value)}
          list="catalog-add-model-options"
          placeholder={parseModels(v.models)[0] ?? "输入或从下拉选择"}
        />
        <datalist id="catalog-add-model-options">
          {parseModels(v.models).map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>
      <ModelsField baseUrl={v.baseUrl} apiKeyEnv={resolvedEnvName} value={v.models} onChange={(x) => set("models", x)} />
      <div>
        <label className={labelCls}>附加请求头（逐行 "key: value"，可空；切换时随条目写入 yaml llm.headers）</label>
        <textarea className={`${inputCls} font-mono`} rows={2} value={v.headersText} onChange={(e) => set("headersText", e.target.value)} />
      </div>
      <div>
        <label className={labelCls}>备注 note（可空）</label>
        <input className={inputCls} value={v.note} onChange={(e) => set("note", e.target.value)} placeholder="免费档 · …" />
      </div>
      <div>
        <label className={labelCls}>并发上限（可空；切换时写入 llm.maxConcurrency，网关闸门生效。易拥堵的厂商设 1 最稳）</label>
        <input className={inputCls} value={v.maxConcurrency} onChange={(e) => set("maxConcurrency", e.target.value)} inputMode="numeric" placeholder="如 1；留空=保留 yaml 现值" />
      </div>
    </Shell>
  );
}

// ── 编辑目录条目预设（不动在役配置）──
export interface CatalogEntrySeed {
  originalName: string;
  baseUrl: string;
  apiKeyEnv: string;
  model: string;
  headersText: string;
  models: string;
  note: string;
  maxConcurrency: string;
}

export function CatalogEditModal({
  seed,
  onClose,
  onDone,
}: {
  seed: CatalogEntrySeed;
  onClose: () => void;
  onDone: (hint: string | null) => void;
}) {
  const [v, setV] = useState({ ...seed });
  const [keyValue, setKeyValue] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof v, val: string) => setV((s) => ({ ...s, [k]: val }));

  async function save() {
    setSaving(true);
    setErr(null);
    try {
      const herr = validateHeadersText(v.headersText);
      if (herr) { setErr(herr); return; }
      const mc = parseMaxConcurrency(v.maxConcurrency);
      if (mc === "invalid") { setErr("并发上限须为 1-64 的整数"); return; }
      const keyErr = await saveKeyIfFilled(v.apiKeyEnv.trim(), keyValue);
      if (keyErr) {
        setErr(keyErr);
        return;
      }
      const res = await fetch(`/api/llm/catalog/${encodeURIComponent(v.originalName)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: v.baseUrl.trim(),
          apiKeyEnv: v.apiKeyEnv.trim(),
          model: v.model.trim(),
          note: v.note.trim(),
          models: parseModels(v.models),
          headers: textToHeaders(v.headersText),
          maxConcurrency: mc,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setErr(body.error ?? `HTTP ${res.status}`);
        return;
      }
      onDone(`✅ 目录条目「${v.originalName}」已更新（只改预设不切换；点击该条目即按新预设切换）`);
    } catch (e) {
      setErr(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Shell
      wide
      title={`编辑目录条目：${seed.originalName}`}
      onClose={onClose}
      err={err}
      footer={
        <>
          <button onClick={onClose} className={cancelBtn}>取消</button>
          <button onClick={save} disabled={saving} className={saveBtn}>{saving ? "保存中…" : "保存"}</button>
        </>
      }
    >
      <div className="text-xs text-ink-lo">只改目录预设（下次切换写入 yaml 的值），不影响在役配置、不重启网关。</div>
      <div>
        <label className={labelCls}>Base URL（OpenAI 兼容端点）</label>
        <input className={inputCls} value={v.baseUrl} onChange={(e) => set("baseUrl", e.target.value)} />
      </div>
      <div>
        <label className={labelCls}>API Key 环境变量名</label>
        <input className={inputCls} value={v.apiKeyEnv} onChange={(e) => set("apiKeyEnv", e.target.value)} />
      </div>
      <div>
        <label className={labelCls}>API Key 值（留空=不改；写入启动脚本该变量名的 set 行，零提交）</label>
        <input className={inputCls} type="password" autoComplete="off" value={keyValue} onChange={(e) => setKeyValue(e.target.value)} placeholder={`写入 ${v.apiKeyEnv || "环境变量"}（留空保持现值）`} />
      </div>
      <div>
        <label className={labelCls}>默认模型（可下拉选择或手动输入）</label>
        <input
          className={inputCls}
          value={v.model}
          onChange={(e) => set("model", e.target.value)}
          list="catalog-edit-model-options"
          placeholder={parseModels(v.models)[0] ?? "输入或从下拉选择"}
        />
        <datalist id="catalog-edit-model-options">
          {parseModels(v.models).map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>
      <ModelsField baseUrl={v.baseUrl} apiKeyEnv={v.apiKeyEnv} value={v.models} onChange={(x) => set("models", x)} />
      <div>
        <label className={labelCls}>附加请求头（逐行 "key: value"，可空）</label>
        <textarea className={`${inputCls} font-mono`} rows={2} value={v.headersText} onChange={(e) => set("headersText", e.target.value)} />
      </div>
      <div>
        <label className={labelCls}>备注 note（可空）</label>
        <input className={inputCls} value={v.note} onChange={(e) => set("note", e.target.value)} />
      </div>
      <div>
        <label className={labelCls}>并发上限（切换该厂商时写入 llm.maxConcurrency；易拥堵设 1 最稳。清空=不设定，保留 yaml 现值）</label>
        <input className={inputCls} value={v.maxConcurrency} onChange={(e) => set("maxConcurrency", e.target.value)} inputMode="numeric" placeholder="如 1；留空=不设定" />
      </div>
    </Shell>
  );
}

// ── 编辑当前在役厂商参数（写 yaml llm 块 + 重启）──
export function LiveEditModal({
  seed,
  catalogModels,
  onClose,
  onDone,
}: {
  seed: { name: string; baseUrl: string; model: string; headersText: string; apiKeyEnv: string; currentMaxConcurrency: number | null };
  catalogModels: string[];
  onClose: () => void;
  onDone: (hint: string | null) => void;
}) {
  const [v, setV] = useState({
    baseUrl: seed.baseUrl,
    model: seed.model,
    providerLabel: seed.name,
    headersText: seed.headersText,
    maxConcurrency: seed.currentMaxConcurrency != null ? String(seed.currentMaxConcurrency) : "",
  });
  const [keyValue, setKeyValue] = useState("");
  const [options, setOptions] = useState<string[]>(catalogModels);
  const [err, setErr] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof v, val: string) => setV((s) => ({ ...s, [k]: val }));
  const dataListId = "live-edit-model-options";

  // 拉取 live 清单进下拉（对齐 v2 ProviderForm 的「拉取最新清单」）
  async function fetchLive() {
    setErr(null);
    try {
      const r = await fetch("/api/models/fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: v.baseUrl, apiKeyEnv: seed.apiKeyEnv }),
      });
      const d = await r.json();
      if (d.ok && Array.isArray(d.models) && d.models.length > 0) {
        setOptions(d.models as string[]);
        setStatus(`已拉取 ${d.models.length} 个模型到下拉`);
      } else {
        setErr(d.error ?? "拉取失败");
      }
    } catch (e) {
      setErr(String(e));
    }
  }

  async function save() {
    setSaving(true);
    setErr(null);
    try {
      const herr = validateHeadersText(v.headersText);
      if (herr) { setErr(herr); return; }
      const mc = parseMaxConcurrency(v.maxConcurrency);
      if (mc === "invalid") { setErr("并发上限须为 1-64 的整数"); return; }
      const keyErr = await saveKeyIfFilled(seed.apiKeyEnv, keyValue);
      if (keyErr) {
        setErr(keyErr);
        return;
      }
      const r = await fetch("/api/llm/current", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: v.baseUrl.trim(),
          model: v.model.trim(),
          providerLabel: v.providerLabel.trim(),
          apiKey: "", // 空=后端保留 yaml 现有 ${VAR} 插值
          headers: textToHeaders(v.headersText),
          maxConcurrency: mc ?? undefined,
        }),
      });
      const body = await r.json();
      if (!r.ok && r.status !== 202) {
        setErr(body.error ?? `HTTP ${r.status}`);
        return;
      }
      if (!body.restartId) {
        onDone(body.note ?? "✅ yaml 已保存（无重启句柄，需手动重启网关）");
        return;
      }
      // 轮询重启至终态（同 LayerEditModal 模式：结果显示在弹窗内）
      setStatus("yaml 已写入，网关重启中…");
      for (let i = 0; i < 15; i++) {
        await new Promise((res) => setTimeout(res, 2000));
        const st = await fetch(`/api/gateway/restart/${body.restartId}`).then((x) => x.json()).catch(() => null);
        if (st && st.state !== "running") {
          if (st.state === "error") {
            setStatus(null);
            setErr(`yaml 已保存，但重启失败：${st.error ?? "请查看 err 日志"}`);
          } else {
            onDone("✅ 当前厂商参数已更新（yaml+重启完成）");
          }
          return;
        }
      }
      setStatus(null);
      setErr("重启超时未收到终态，请查看网关日志");
    } catch (e) {
      setErr(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Shell
      title={`编辑当前生效厂商：${seed.name || "custom"}`}
      onClose={onClose}
      err={err}
      footer={
        <>
          <button onClick={onClose} className={cancelBtn}>取消</button>
          <button onClick={save} disabled={saving || !!status?.includes("重启中")} className={saveBtn}>
            {saving ? "处理中…" : "保存并重启"}
          </button>
        </>
      }
    >
      <div className="text-xs text-ink-lo">直接改写 yaml llm 块（写前自动备份），保存后自动重启网关（约 10–60 秒）。</div>
      <div>
        <label className={labelCls}>Base URL（OpenAI 兼容端点）</label>
        <input className={inputCls} value={v.baseUrl} onChange={(e) => set("baseUrl", e.target.value)} />
      </div>
      <div>
        <div className="flex items-center justify-between">
          <label className={labelCls}>当前使用模型（可下拉选择或手动输入）</label>
          <button
            type="button"
            onClick={fetchLive}
            disabled={!seed.apiKeyEnv}
            className="mb-1 rounded-md px-2 py-0.5 text-[11px] ring-1 ring-phos/60 text-phos enabled:hover:bg-phos-soft disabled:opacity-50"
            title="代发 GET baseUrl/models 刷新下拉候选"
          >
            ↻ 拉取最新清单
          </button>
        </div>
        <input className={inputCls} value={v.model} onChange={(e) => set("model", e.target.value)} list={dataListId} />
        <datalist id={dataListId}>
          {options.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>
      <div>
        <label className={labelCls}>显示名（providerLabel，纯展示与日志归属）</label>
        <input className={inputCls} value={v.providerLabel} onChange={(e) => set("providerLabel", e.target.value)} />
      </div>
      <div>
        <label className={labelCls}>附加请求头（逐行 "key: value"；清空=删除 headers 键）</label>
        <textarea className={`${inputCls} font-mono`} rows={2} value={v.headersText} onChange={(e) => set("headersText", e.target.value)} />
      </div>
      <div>
        <label className={labelCls}>API Key 值（留空=不改；yaml 仍只存 ${"{VAR}"} 插值，零明文）</label>
        <input className={inputCls} type="password" autoComplete="off" value={keyValue} onChange={(e) => setKeyValue(e.target.value)} placeholder={seed.apiKeyEnv ? `写入 ${seed.apiKeyEnv}（留空保持现值）` : "留空保持现值"} />
      </div>
      <div>
        <label className={labelCls}>并发上限（llm.maxConcurrency，网关闸门生效；1-64。留空=保留现值）</label>
        <input className={inputCls} value={v.maxConcurrency} onChange={(e) => setV((s) => ({ ...s, maxConcurrency: e.target.value }))} inputMode="numeric" placeholder={seed.currentMaxConcurrency != null ? `现值 ${seed.currentMaxConcurrency}` : "留空=保留现值"} />
      </div>
      {status && <div className="mt-3 text-sm text-ink">{status}</div>}
    </Shell>
  );
}
