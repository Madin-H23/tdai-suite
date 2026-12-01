// 中转服务管理：配置驱动的本地服务启停（服务定义在 ~/.zcode/relay-services.json，
// 含 env 密钥，仓外零提交）。探活=netstat 解析端口 LISTENING；启动=先杀旧监听
// （gmi_relay werkzeug 开 SO_REUSEADDR，可重复绑定，必须先清）再 detached 隐藏拉起；
// 停止=终止该端口全部监听进程。spawn/kill/netstat 均可注入（测试 seam）。
import { spawn, exec } from "node:child_process";
import { existsSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export const DEFAULT_SERVICES_PATH = join(homedir(), ".zcode", "relay-services.json");

export interface RelayService {
  id: string;
  name: string;
  port: number;
  workdir: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  logFile?: string;
  note?: string;
}

export function loadServices(servicesPath: string): RelayService[] {
  if (!existsSync(servicesPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(servicesPath, "utf-8")) as { services?: RelayService[] };
    return Array.isArray(parsed.services) ? parsed.services : [];
  } catch {
    return [];
  }
}

// 纯函数：解析 netstat -ano 输出，返回监听指定端口的 PID 集合
export function parseListeningPids(netstatOutput: string, port: number): number[] {
  const pids = new Set<number>();
  for (const line of netstatOutput.split(/\r?\n/)) {
    if (!line.includes(`:${port} `) || !/LISTENING/i.test(line)) continue;
    const cols = line.trim().split(/\s+/);
    const pid = Number(cols[cols.length - 1]);
    if (Number.isInteger(pid) && pid > 0) pids.add(pid);
  }
  return [...pids];
}

// 注入型进程操作接口（测试用假实现；默认真实现走 netstat/taskkill/process.kill）
export interface RelayOps {
  netstat: () => Promise<string>;
  kill: (pid: number) => void;
  spawnDetached: (svc: RelayService) => void;
  /** 终止 pid 及其全部子进程（Windows taskkill /T /F） */
  killTree: (pid: number) => void;
  /** 查询 pid 的父进程 {ppid, name}；进程已退出或查询失败返回 null */
  parentInfo: (pid: number) => Promise<{ ppid: number; name: string } | null>;
}

function execAsync(cmd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    exec(cmd, { windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

export function realOps(svcLogDir = undefined as string | undefined): RelayOps {
  return {
    netstat: () => new Promise((resolve, reject) => {
      exec("netstat -ano", { windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
    }),
    kill: (pid) => process.kill(pid),
    killTree: (pid) => {
      // 仅本机回环管理场景：强杀进程树（worker + 子进程），失败静默（可能已退出）
      try { exec(`taskkill /PID ${pid} /T /F`, { windowsHide: true }, () => {}); } catch { /* 已退出 */ }
    },
    async parentInfo(pid) {
      try {
        const out = await execAsync(
          `powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}') | Select-Object -First 1 ParentProcessId,Name | ConvertTo-Json -Compress"`,
        );
        const obj = JSON.parse(out) as { ParentProcessId?: number; Name?: string };
        const ppid = obj.ParentProcessId;
        if (!ppid || !Number.isInteger(ppid)) return null;
        return { ppid, name: String(obj.Name || "") };
      } catch {
        return null;
      }
    },
    spawnDetached: (svc) => {
      let out: number | undefined;
      let err: number | undefined;
      if (svc.logFile) {
        out = openSyncAppend(svc.logFile);
        err = openSyncAppend(svc.logFile.replace(/\.log$/, ".err.log"));
      }
      const child = spawn(svc.command, svc.args, {
        cwd: svc.workdir,
        env: { ...process.env, ...svc.env },
        detached: true,
        stdio: out !== undefined ? ["ignore", out, err] : "ignore",
        windowsHide: true,
      });
      child.unref();
    },
  };
}

function openSyncAppend(path: string): number {
  return openSync(path, "a");
}

// 终止监听进程及其 supervisor 父进程（见 stop 内注释）；start 清旧监听与 stop 共用
async function terminateWithSupervisor(
  svc: RelayService,
  pids: number[],
  ops: RelayOps,
): Promise<void> {
  const commandBase = (svc.command.split(/[\\/]/).pop() || "").toLowerCase();
  for (const pid of pids) {
    const parent = await ops.parentInfo(pid).catch(() => null);
    const parentIsSupervisor = parent !== null && parent.name.toLowerCase() === commandBase;
    try { ops.killTree(pid); } catch { /* 已退出 */ }
    if (parentIsSupervisor && parent) {
      try { ops.killTree(parent.ppid); } catch { /* 已退出 */ }
    }
  }
}

const START_SETTLE_MS = 1000;   // start 后单次等待
const START_SETTLE_TRIES = 10;  // python 冷启动绑定端口需 2-4s：轮询至多 10s
const STOP_SETTLE_MS = 800;

export function createRelayManager(servicesPath = DEFAULT_SERVICES_PATH, ops: RelayOps = realOps()) {
  // per-id in-flight 去重：同一服务的并发 start/stop 会互杀对方拉起的监听进程
  // （start 先杀旧监听再拉起；stop 杀全部监听）。后到者复用先到者的 Promise，
  // 不发起第二遍杀/拉。不同 id 之间互不影响。
  const inFlight = new Map<string, Promise<{ ok: boolean; error?: string; running?: boolean }>>();
  const runExclusive = (
    id: string,
    fn: () => Promise<{ ok: boolean; error?: string; running?: boolean }>,
  ): Promise<{ ok: boolean; error?: string; running?: boolean }> => {
    const cur = inFlight.get(id);
    if (cur) return cur;
    const p = fn().finally(() => inFlight.delete(id));
    inFlight.set(id, p);
    return p;
  };
  return {
    list() {
      const services = loadServices(servicesPath);
      return { ok: true, services };
    },
    async status(): Promise<{ ok: boolean; services: Array<RelayService & { running: boolean; pids: number[] }> }> {
      const services = loadServices(servicesPath);
      let netstatOut = "";
      try {
        netstatOut = await ops.netstat();
      } catch {
        netstatOut = "";
      }
      return {
        ok: true,
        services: services.map((svc) => {
          const pids = parseListeningPids(netstatOut, svc.port);
          return { ...svc, running: pids.length > 0, pids };
        }),
      };
    },
    start(id: string): Promise<{ ok: boolean; error?: string; running?: boolean }> {
      return runExclusive(id, async () => {
        const svc = loadServices(servicesPath).find((s) => s.id === id);
        if (!svc) return { ok: false, error: `未配置的服务: ${id}` };
        const before = parseListeningPids(await ops.netstat().catch(() => ""), svc.port);
        await terminateWithSupervisor(svc, before, ops);
        ops.spawnDetached(svc);
        let after: number[] = [];
        for (let i = 0; i < START_SETTLE_TRIES; i++) {
          await new Promise((r) => setTimeout(r, START_SETTLE_MS));
          after = parseListeningPids(await ops.netstat().catch(() => ""), svc.port);
          if (after.length > 0) break;
        }
        return { ok: after.length > 0, running: after.length > 0 };
      });
    },
    stop(id: string): Promise<{ ok: boolean; error?: string; running?: boolean }> {
      return runExclusive(id, async () => {
        const svc = loadServices(servicesPath).find((s) => s.id === id);
        if (!svc) return { ok: false, error: `未配置的服务: ${id}` };
        const pids = parseListeningPids(await ops.netstat().catch(() => ""), svc.port);
        await terminateWithSupervisor(svc, pids, ops);
        let after: number[] = [];
        for (let i = 0; i < 4; i++) {
          await new Promise((r) => setTimeout(r, STOP_SETTLE_MS));
          after = parseListeningPids(await ops.netstat().catch(() => ""), svc.port);
          if (after.length === 0) break;
        }
        return { ok: after.length === 0, running: after.length > 0 };
      });
    },
  };
}
