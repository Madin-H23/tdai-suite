import { useEffect, useState } from "react";
import { fmtNum, fmtTok } from "../lib/quota.js";

/** 按模型用量（本地库口径）——厂商额度页的模型粒度明细卡。
 *  数据源：GET /api/quota/local?range=（ZCode 本机用量库，含网关蒸馏调用）；
 *  游客可见（API 对游客只脱敏会话明细，models 汇总保留）。 */
const RANGES = [
  { value: "1", label: "当日" },
  { value: "7", label: "近 7 天" },
  { value: "30", label: "近 30 天" },
  { value: "all", label: "全期合计" },
] as const;

interface ModelRow {
  provider: string;
  providerName: string | null;
  model: string;
  requests: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  total: number;
}

interface LocalResp {
  ok?: boolean;
  error?: string;
  models?: ModelRow[];
}

export default function ModelUsagePanel() {
  const [range, setRange] = useState(() => localStorage.getItem("qu_mu_range") ?? "7");
  const [rows, setRows] = useState<ModelRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setErr(null);
    fetch(`/api/quota/local?range=${encodeURIComponent(range)}`)
      .then((r) => r.json() as Promise<LocalResp>)
      .then((j) => {
        if (!alive) return;
        if (j.ok === false) {
          setErr(j.error ?? "读取失败");
          setRows(null);
          return;
        }
        setRows(j.models ?? []);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setErr(e instanceof Error ? e.message : String(e));
        setRows(null);
      });
    return () => {
      alive = false;
    };
  }, [range]);

  const rangeLabel = RANGES.find((r) => r.value === range)?.label ?? `近 ${range} 天`;
  const max = rows && rows.length ? Math.max(...rows.map((r) => r.total), 0) : 0;

  return (
    <div className="rounded-lg bg-panel ring-1 ring-line p-4" data-testid="model-usage-panel">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">
          Model Usage · 按模型用量 · {rangeLabel}
        </div>
        <div className="inline-flex rounded-lg ring-1 ring-line overflow-hidden">
          {RANGES.map((r) => (
            <button
              key={r.value}
              onClick={() => {
                setRange(r.value);
                localStorage.setItem("qu_mu_range", r.value);
              }}
              className={`px-3 py-1.5 text-xs transition ${
                range === r.value ? "bg-phos text-bg font-medium" : "text-ink hover:bg-panel-2"
              } ${r.value !== "1" ? "border-l border-line" : ""}`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {err && (
        <div className="rounded-lg bg-alert-soft ring-1 ring-alert/40 p-3 text-sm text-alert">
          读取失败：{err}
        </div>
      )}

      {!err && rows && (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-[11px] text-ink-lo">
                <th className="py-2 px-3 text-left font-medium">模型</th>
                <th className="py-2 px-3 text-left font-medium">供应商</th>
                <th className="py-2 px-3 text-right font-medium tabular-nums">请求</th>
                <th className="py-2 px-3 text-right font-medium tabular-nums">输入</th>
                <th className="py-2 px-3 text-right font-medium tabular-nums">缓存读</th>
                <th className="py-2 px-3 text-right font-medium tabular-nums">缓存写</th>
                <th className="py-2 px-3 text-right font-medium tabular-nums">输出</th>
                <th className="py-2 px-3 text-right font-medium tabular-nums">合计</th>
                <th className="w-[18%]" />
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.provider + m.model} className="border-t border-line hover:bg-panel-2">
                  <td className="py-2 px-3 font-mono text-ink-hi" title={m.model}>{m.model}</td>
                  <td className="py-2 px-3 text-ink" title={m.provider}>{m.providerName ?? m.provider}</td>
                  <td className="py-2 px-3 text-right tabular-nums">{fmtNum(m.requests)}</td>
                  <td className="py-2 px-3 text-right tabular-nums">{fmtTok(m.input)}</td>
                  <td className="py-2 px-3 text-right tabular-nums">{fmtTok(m.cacheRead)}</td>
                  <td className="py-2 px-3 text-right tabular-nums">{fmtTok(m.cacheWrite)}</td>
                  <td className="py-2 px-3 text-right tabular-nums">{fmtTok(m.output)}</td>
                  <td className="py-2 px-3 text-right tabular-nums text-ink-hi">{fmtTok(m.total)}</td>
                  <td>
                    <div className="h-1.5 rounded bg-line/60 overflow-hidden">
                      <div
                        className={`h-full ${max ? "bg-phos" : ""}`}
                        style={{ width: max ? `${Math.max(2, Math.round((m.total / max) * 100))}%` : "0%" }}
                      />
                    </div>
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr><td colSpan={9} className="py-6 text-center text-ink-lo">该窗口内暂无已完成请求</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-3 text-[11px] leading-relaxed text-ink-lo">
        口径：本机用量库（ZCode 记录的本机已完成请求，含网关 L1/L2/L3 蒸馏调用）；「输入」已含缓存读；「合计」= 输入 + 输出。
        「缓存写」为 anthropic 族计费口径，本库当前为 0；上游控制台（如 opencode go）另有的 cost 字段本地库不记录，故此处只展示 token 量。
      </p>
    </div>
  );
}
