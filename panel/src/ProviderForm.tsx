import { useState } from "react";

export interface ProviderFormValues {
  name: string;
  baseUrl: string;
  apiKeyEnv: string;
  model: string;
  models: string;
  disableThinking: boolean;
  headersText: string; // 逐行 "key: value"
}

// 表单提交时的 key 值（独立于 yaml 字段，不进入 fromFormValues）
export interface KeyFieldValue {
  apiKeyEnv: string;
  keyValue: string;
}

// 生成默认环境变量名（apiKeyEnv 留空时用）：TDAI_KEY_<厂商名>（大写、非字母数字→_）
export function defaultEnvName(name: string): string {
  const clean = name.trim().replace(/[^a-zA-Z0-9]/g, "_").toUpperCase();
  return `TDAI_KEY_${clean}`;
}

export function toFormValues(p: {
  name: string;
  baseUrl: string;
  apiKeyEnv: string;
  model: string;
  models: string[];
  disableThinking?: boolean;
  extraHeaders?: Record<string, string>;
}): ProviderFormValues {
  return {
    name: p.name,
    baseUrl: p.baseUrl,
    apiKeyEnv: p.apiKeyEnv,
    model: p.model,
    models: p.models.join(", "),
    disableThinking: p.disableThinking ?? false,
    headersText: Object.entries(p.extraHeaders ?? {})
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n"),
  };
}

export function fromFormValues(f: ProviderFormValues): Record<string, unknown> {
  const headers: Record<string, string> = {};
  for (const line of f.headersText.split("\n")) {
    const m = line.match(/^([^:]+):\s*(.+)$/);
    if (m) headers[m[1]!.trim()] = m[2]!.trim();
  }
  return {
    name: f.name,
    baseUrl: f.baseUrl,
    apiKeyEnv: f.apiKeyEnv,
    model: f.model,
    models: f.models.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
    disableThinking: f.disableThinking,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  };
}

export function ProviderFormModal({
  initial,
  originalName,
  onClose,
  onSaved,
}: {
  initial: ProviderFormValues;
  originalName?: string; // 给定=编辑
  onClose: () => void;
  onSaved: () => void;
}) {
  const [v, setV] = useState<ProviderFormValues>(initial);
  const [keyValue, setKeyValue] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [fetchState, setFetchState] = useState<{ busy: boolean; ok?: boolean; count?: number; error?: string }>({ busy: false });
  const set = (k: keyof ProviderFormValues, val: string | boolean) => setV((s) => ({ ...s, [k]: val }));
  const dataListId = `model-options-${originalName ?? "new"}`;

  // 保存时最终使用的环境变量名（留空自动生成）；展示在 key 输入框旁提示
  const resolvedEnvName = v.apiKeyEnv.trim() || defaultEnvName(v.name);

  // "可用模型"字段的实时解析结果 = datalist 下拉选项来源（手动编辑即时生效）
  const modelOptions = v.models
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);

  const canFetch = /^https?:\/\//.test(v.baseUrl.trim()) && v.apiKeyEnv.trim().length > 0;

  // 代发 GET {baseUrl}/models：成功自动填充"可用模型"并更新下拉
  async function fetchLatestModels() {
    setFetchState({ busy: true });
    try {
      const res = await fetch("/api/models/fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: v.baseUrl, apiKeyEnv: v.apiKeyEnv }),
      });
      const d = await res.json();
      if (!res.ok || d.ok === false) {
        setFetchState({ busy: false, ok: false, error: d.error ?? `HTTP ${res.status}` });
        return;
      }
      const models: string[] = d.models ?? [];
      setV((s) => ({
        ...s,
        models: models.join(", "),
        model: s.model || models[0] || "",
      }));
      setFetchState({ busy: false, ok: true, count: models.length });
    } catch (e) {
      setFetchState({ busy: false, ok: false, error: String(e) });
    }
  }

  async function save() {
    setSaving(true);
    setErr(null);
    try {
      // 提交时用最终 env 名（留空自动生成），并在需要时一并保存 key
      const body = fromFormValues(v);
      body.apiKeyEnv = resolvedEnvName;
      const url = originalName
        ? `/api/providers/${encodeURIComponent(originalName)}`
        : "/api/providers";
      const res = await fetch(url, {
        method: originalName ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const bodyRes = await res.json();
      if (!res.ok) {
        setErr(bodyRes.error ?? `HTTP ${res.status}`);
        return;
      }
      // 若填了 key 值 → 写入本地启动脚本（备份+替换）并同步面板内存，立即可用
      if (keyValue) {
        const kres = await fetch("/api/keys", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ apiKeyEnv: resolvedEnvName, keyValue }),
        });
        const kbody = await kres.json();
        if (!kres.ok) {
          setErr(kbody.error ?? `HTTP ${kres.status}`);
          return;
        }
      }
      onSaved();
    } catch (e) {
      setErr(String(e));
    } finally {
      setSaving(false);
    }
  }

  const input =
    "w-full rounded-lg bg-panel ring-1 ring-line px-3 py-2 text-sm text-ink-hi";
  const label = "block text-xs text-ink-lo mb-1";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="mx-4 w-full max-w-lg rounded-lg bg-panel ring-1 ring-line p-5 shadow-xl max-h-[90vh] overflow-auto">
        <h3 className="text-lg font-bold">{originalName ? `编辑厂商：${originalName}` : "新增厂商"}</h3>
        <div className="mt-4 space-y-3">
          <div>
            <label className={label}>名称（唯一标识，如 new-vendor）</label>
            <input className={input} value={v.name} onChange={(e) => set("name", e.target.value)} disabled={!!originalName} />
          </div>
          <div>
            <label className={label}>Base URL（OpenAI 兼容端点）</label>
            <input className={input} value={v.baseUrl} onChange={(e) => set("baseUrl", e.target.value)} placeholder="https://api.example.com/v1" />
          </div>
          <div>
            <label className={label}>API Key 环境变量名（留空自动生成 TDAI_KEY_&lt;厂商名&gt;）</label>
            <input className={input} value={v.apiKeyEnv} onChange={(e) => set("apiKeyEnv", e.target.value)} placeholder={defaultEnvName(v.name)} />
            {v.apiKeyEnv.trim() === "" && v.name.trim() !== "" && (
              <div className="mt-1 text-[11px] text-ink-lo">将使用：{resolvedEnvName}</div>
            )}
          </div>
          <div>
            <label className={label}>
              API Key 值（留空=沿用已注入/已保存的 key；保存后写入本地启动脚本，零提交）
            </label>
            <input
              className={input}
              type="password"
              value={keyValue}
              onChange={(e) => setKeyValue(e.target.value)}
              placeholder={originalName ? "已配置的 key 不回显，如需更换才填写" : "填写后保存即可测连通/蒸馏"}
              autoComplete="off"
            />
          </div>
          <div>
            <label className={label}>当前使用模型（可下拉选择或手动输入）</label>
            <input
              className={input}
              value={v.model}
              onChange={(e) => set("model", e.target.value)}
              list={dataListId}
              placeholder={modelOptions[0] ?? "输入或从下拉选择"}
            />
            <datalist id={dataListId}>
              {modelOptions.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </div>
          <div>
            <div className="flex items-center justify-between">
              <label className={label}>可用模型（逗号分隔，作为下拉选项来源）</label>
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
            <input className={input} value={v.models} onChange={(e) => set("models", e.target.value)} />
            {fetchState.ok && (
              <div className="mt-1 text-[11px] text-phos">✅ 已拉取 {fetchState.count} 个模型并填充可用清单</div>
            )}
            {fetchState.error && <div className="mt-1 text-[11px] text-alert">拉取失败：{fetchState.error}</div>}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={v.disableThinking} onChange={(e) => set("disableThinking", e.target.checked)} />
            关闭思考模式（disableThinking）
          </label>
          <div>
            <label className={label}>附加请求头（逐行 "key: value"，可空）</label>
            <textarea className={`${input} font-mono`} rows={2} value={v.headersText} onChange={(e) => set("headersText", e.target.value)} />
          </div>
        </div>
        {err && (
          <div className="mt-3 rounded-lg bg-alert-soft ring-1 ring-alert/50 p-2 text-sm text-alert">{err}</div>
        )}
        <div className="mt-5 flex justify-end gap-3">
          <button onClick={onClose} className="rounded-lg px-4 py-2 text-sm ring-1 ring-line text-ink hover:bg-panel-2">
            取消
          </button>
          <button onClick={save} disabled={saving} className="rounded-lg bg-phos px-4 py-2 text-sm font-medium text-bg hover:opacity-90 disabled:opacity-50">
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    </div>
  );
}
