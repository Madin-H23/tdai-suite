// 厂商切换状态机（票 #9 核心闭环）：
// 写 yaml（三保险）→ 停 Gateway → 拉起 → 等健康 → capture 验收（蒸馏轮完成即绿）→ 绿/红。
// 每步留痕（ok/skipped/failed + detail），失败摘要直达徽章（UX 承诺 2）。
import { writeActiveProvider } from "./yamlStore.js";
import { checkHealth } from "./gatewayClient.js";
import { runAcceptance } from "./acceptance.js";
import type { ProcessOps } from "./gatewayProcess.js";

export interface SwitchStep {
  name:
    | "write-yaml"
    | "stop-gateway"
    | "wait-stopped"
    | "launch-gateway"
    | "wait-healthy"
    | "acceptance";
  status: "ok" | "skipped" | "failed";
  detail?: string;
}

export interface SwitchResult {
  target: string;
  state: "green" | "red";
  steps: SwitchStep[];
  startedAt: string;
  finishedAt?: string;
  /** 状态机外层意外崩溃时的摘要（正常 red 走 steps 留痕，此字段兜底） */
  error?: string;
}

interface AcceptanceLike {
  ok: boolean;
  extracted?: number;
  error?: string;
  session?: string;
}

export interface SwitcherDeps {
  yamlPath: string;
  gatewayBaseUrl: string;
  dataDir: string;
  processOps: ProcessOps;
  fetchImpl?: typeof fetch;
  accept?: (target: string) => Promise<AcceptanceLike>;
  healthPollMs?: number;
  healthTimeoutMs?: number;
  /**
   * REQ-2026-003: 写策略注入——缺省=writeActiveProvider(v2,依赖 llm.providers)；
   * v3 覆盖层形态注入 writeLlmBlock+clearLayerModels 的闭包（不依赖 providers[]）。
   * 无论哪种策略，后续的重启+验收闭环（capture→蒸馏→回读）完全一致。
   */
  writeStrategy?: (yamlPath: string, target: string) => void;
}

export async function runSwitch(deps: SwitcherDeps, target: string): Promise<SwitchResult> {
  const steps: SwitchStep[] = [];
  const startedAt = new Date().toISOString();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const accept = deps.accept ?? ((t: string) => runAcceptance(deps.gatewayBaseUrl, deps.dataDir, { fetchImpl }));

  const fail = (): SwitchResult => ({
    target,
    state: "red",
    steps,
    startedAt,
    finishedAt: new Date().toISOString(),
  });

  // 1. 写 yaml（内部自带备份+注释保真+回读校验；失败即止，不触碰进程）
  // REQ-2026-003: 写策略可注入——v3 走 writeLlmBlock 闭包，v2 缺省 writeActiveProvider。
  try {
    const write = deps.writeStrategy ?? ((p: string, t: string) => writeActiveProvider(p, t));
    write(deps.yamlPath, target);
    steps.push({ name: "write-yaml", status: "ok", detail: `activeProvider → ${target}` });
  } catch (e) {
    steps.push({ name: "write-yaml", status: "failed", detail: e instanceof Error ? e.message : String(e) });
    return fail();
  }

  // 2-4. 重启（停→确认释放→拉起→等健康，编排与独立重启按钮共用）
  const restart = await runRestart(deps);
  steps.push(...restart.steps);
  if (!restart.ok) return fail();

  // 5. 验收（capture→等蒸馏轮次完成；extracted 仅为观测值，语义见 acceptance.ts 09-17 注释）
  const acc = await accept(target);
  if (!acc.ok) {
    steps.push({ name: "acceptance", status: "failed", detail: acc.error ?? "extracted=0" });
    return fail();
  }
  steps.push({
    name: "acceptance",
    status: "ok",
    detail: `extracted=${acc.extracted}（session=${acc.session ?? "n/a"}）`,
  });

  return { target, state: "green", steps, startedAt, finishedAt: new Date().toISOString() };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export interface RestartSteps {
  steps: Array<{ name: SwitchStep["name"]; status: SwitchStep["status"]; detail?: string }>;
  ok: boolean;
}

// 重启编排（切换状态机与独立重启按钮共用）：停→确认释放→拉起→等健康
export async function runRestart(deps: SwitcherDeps): Promise<RestartSteps> {
  const steps: RestartSteps["steps"] = [];
  let pid = null;
  try {
    pid = await deps.processOps.findGatewayPid();
  } catch {
    pid = null;
  }
  if (pid === null || pid === undefined) {
    steps.push({ name: "stop-gateway", status: "skipped", detail: "8420 无监听进程" });
  } else {
    await deps.processOps.stopProcess(pid);
    steps.push({ name: "stop-gateway", status: "ok", detail: `PID ${pid}` });
    const stopStart = Date.now();
    let released = false;
    while (Date.now() - stopStart < 20_000) {
      await sleep(500);
      if (!(await deps.processOps.isGatewayListening())) {
        released = true;
        break;
      }
    }
    steps.push({
      name: "wait-stopped",
      status: released ? "ok" : "failed",
      detail: released ? `${Math.round((Date.now() - stopStart) / 1000)}s 释放` : "20s 未释放",
    });
    if (!released) return { steps, ok: false };
  }

  deps.processOps.launchGateway();
  steps.push({ name: "launch-gateway", status: "ok" });

  const pollMs = deps.healthPollMs ?? 1_500;
  const timeoutMs = deps.healthTimeoutMs ?? 60_000;
  const waitStart = Date.now();
  let healthy = false;
  while (Date.now() - waitStart < timeoutMs) {
    await sleep(pollMs);
    const h = await checkHealth(deps.gatewayBaseUrl, fetchImpl0(deps));
    if (h.healthy) {
      healthy = true;
      break;
    }
  }
  if (!healthy) {
    steps.push({ name: "wait-healthy", status: "failed", detail: `超时 ${Math.round(timeoutMs / 1000)}s 未恢复健康` });
    return { steps, ok: false };
  }
  steps.push({ name: "wait-healthy", status: "ok", detail: `${Math.round((Date.now() - waitStart) / 1000)}s 恢复` });
  return { steps, ok: true };
}

function fetchImpl0(deps: SwitcherDeps): typeof fetch {
  return deps.fetchImpl ?? fetch;
}
