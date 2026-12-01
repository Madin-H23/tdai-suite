// Gateway 进程操作 = 现有手动重启流程的自动化（handoff §3.4）：
// netstat 找 8420 PID → PowerShell Stop-Process（Git Bash taskkill 不可靠）→ 拉起 v3 启动件。
// 接口化（ProcessOps）以便状态机测试注入 stub；真实实现集中在文件底部。
// ⚠️ 2026-10-16：BAT_PATH 曾指向 v2 的 start-gateway-hidden.bat（v3 迁移漏改）——
// 面板每次「重启网关」都把生产静默回滚 v2（10-15/10-16 两度误触发）。全面迁移 v3
// 后钉死 v3 启动件；导出常量供回归测试钉路径。
import { execFile, type ExecFileException } from "node:child_process";

export interface ProcessOps {
  findGatewayPid(): Promise<number | null>;
  stopProcess(pid: number): Promise<void>;
  launchGateway(): void;
  isGatewayListening(): Promise<boolean>;
}

const GATEWAY_PORT = 8420;
/** 在役网关启动件（v3）。改此值=改面板重启拉起的进程，回归测试钉防呆。 */
export const GATEWAY_BAT_PATH = "D:\\develop\\TencentDB-Agent-Memory\\start-gateway-hidden-v3.bat";

// 提取指定端口的 LISTENING PID（纯函数，可测）
export function parseNetstatForPort(netstatOutput: string, port: number): number | null {
  const re = new RegExp(`^\\s*TCP\\s+[^\\s]*:${port}\\s+[^\\s]+\\s+LISTENING\\s+(\\d+)`, "m");
  const m = netstatOutput.match(re);
  return m ? Number(m[1]) : null;
}

function netstatFindPid(): Promise<number | null> {
  return new Promise((resolve) => {
    execFile("netstat", ["-ano"], { encoding: "utf-8" }, (err: ExecFileException | null, stdout: string) => {
      if (err) return resolve(null);
      resolve(parseNetstatForPort(String(stdout), GATEWAY_PORT));
    });
  });
}

function stopProcessByPid(pid: number): Promise<void> {
  return new Promise((resolve) => {
    // Stop-Process 对已退出进程会报错，忽略即可（目标状态=进程不在）
    execFile(
      "powershell.exe",
      ["-NoProfile", "-Command", `Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue`],
      { timeout: 15_000 },
      () => resolve(),
    );
  });
}

function isGatewayListening(): Promise<boolean> {
  return netstatFindPid().then((pid) => pid !== null);
}

export const realProcessOps: ProcessOps = {
  findGatewayPid: netstatFindPid,
  stopProcess: stopProcessByPid,
  launchGateway: () => {
    // 用 PowerShell Start-Process 拉起：独立进程环境，行为与手工启动一致。
    // （node 直接 spawn cmd /c bat 时，detached 链上的进程/句柄行为不可控，
    //  09-09 两次实测出现日志不落盘与幽灵双进程，Start-Process 规避整条链。）
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `Start-Process -FilePath 'cmd.exe' -ArgumentList '/c','${GATEWAY_BAT_PATH}' -WindowStyle Hidden`,
      ],
      { timeout: 15_000 },
      () => {},
    );
  },
  isGatewayListening,
};
