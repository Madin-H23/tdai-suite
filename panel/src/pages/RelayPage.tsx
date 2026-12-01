// 中转服务页：免费模型中转（gmi 8787 / B.ai 8789，OmniRoute 等经 relay-services.json 配置加入）
// 的状态查看与手动启停。停用为临时——工作日晨检 9:10 会随 start_relay.bat 重新拉起。
import { useCallback, useEffect, useRef, useState } from "react";

interface RelayService {
  id: string;
  name: string;
  port: number;
  running: boolean;
  pids: number[];
  note?: string;
  logFile?: string;
}

export default function RelayPage({ active }: { active?: boolean }) {
  const [services, setServices] = useState<RelayService[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actError, setActError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/relays");
      const d = await r.json();
      setServices(d.services ?? []);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    if (active === false) {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
      return;
    }
    void load();
    pollRef.current = setInterval(load, 15_000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [load, active]);

  async function act(id: string, action: "start" | "stop", name: string) {
    if (action === "stop" && !window.confirm("确认停止该中转服务？依赖它的厂商在停用期间将不可用（工作日晨检 9:10 会自动重新拉起）。")) return;
    setBusyId(id);
    setActError(null);
    try {
      const r = await fetch(`/api/relays/${id}/${action}`, { method: "POST" });
      if (!r.ok) {
        const b = (await r.json().catch(() => ({}))) as { error?: string };
        // 失败必须显式露出：静默会让「已停止/运行中」与真实状态脱节
        setActError(`${name} ${action === "start" ? "启动" : "停止"}失败：${b.error ?? `HTTP ${r.status}`}`);
        return;
      }
      await load();
    } catch (e) {
      setActError(`${name} 操作失败：${String(e)}`);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">
          Free-model Relays · 免费模型中转（服务定义：~/.zcode/relay-services.json，OmniRoute 等可配置加入）
        </span>
        <button onClick={() => void load()} className="rounded-md px-2 py-1 text-xs text-ink ring-1 ring-line hover:bg-panel-2">
          ↻ 刷新
        </button>
      </div>

      {error && <div className="rounded-lg bg-alert-soft ring-1 ring-alert/40 p-4 text-sm text-alert">本地服务不可达：{error}</div>}
      {actError && <div className="mt-2 rounded-lg bg-alert-soft ring-1 ring-alert/40 p-4 text-sm text-alert">{actError}</div>}

      <div className="space-y-3">
        {(services ?? []).map((s) => (
          <div key={s.id} className="rounded-lg bg-panel ring-1 ring-line p-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className={`font-mono text-sm font-semibold ${s.running ? "text-phos" : "text-ink-lo"}`}>
                {s.running ? "● 运行中" : "○ 已停止"}
              </span>
              <span className="text-sm font-medium text-ink-hi">{s.name}</span>
              <span className="font-mono text-xs text-ink-lo">:{s.port}</span>
              {s.pids.length > 0 && (
                <span className="font-mono text-[11px] text-ink-lo">
                  PID {s.pids.join(" / ")}
                </span>
              )}
              <span className="flex-1" />
              {s.running ? (
                <button
                  onClick={() => act(s.id, "stop", s.name)}
                  disabled={busyId === s.id}
                  className="rounded-lg px-3 py-1.5 text-sm ring-1 ring-alert/60 text-alert enabled:hover:bg-alert-soft disabled:opacity-50"
                >
                  {busyId === s.id ? "…" : "停止"}
                </button>
              ) : (
                <button
                  onClick={() => act(s.id, "start", s.name)}
                  disabled={busyId === s.id}
                  className="rounded-lg bg-phos px-3 py-1.5 text-sm font-medium text-bg hover:opacity-90 disabled:opacity-50"
                >
                  {busyId === s.id ? "…" : "启动"}
                </button>
              )}
            </div>
            <div className="mt-1.5 text-[11px] text-ink-lo">
              {s.note && <span>{s.note} · </span>}
              {s.logFile && <span className="font-mono">{s.logFile}</span>}
            </div>
          </div>
        ))}

        {services !== null && services.length === 0 && (
          <div className="rounded-lg bg-panel ring-1 ring-line p-6 text-center text-sm text-ink-lo">
            未配置中转服务。在 ~/.zcode/relay-services.json 中添加服务定义（id/name/port/command/args/env）后刷新即可管理，OmniRoute 等新中转照此接入。
          </div>
        )}
      </div>

      <div className="mt-4 rounded-lg bg-panel ring-1 ring-line p-4 text-xs text-ink-lo">
        说明：8787（gmi）依赖本地代理(3067) 在线；两服务同为 gmi_relay.py 实例，启动会自动清掉旧监听再拉起（防重复绑定）。
        停用为临时措施——工作日晨检 9:10 的 start_relay.bat 会重新拉起全部中转。
      </div>
    </div>
  );
}
