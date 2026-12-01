// 面板自身配置：单一事实模块，默认值 = handoff §2 本机实测值，环境变量可覆盖。
// 注意：这里只有路径与地址，永远没有 key（key 只存在于 Gateway 启动 bat 中）。
import { homedir } from "node:os";
import { join } from "node:path";

export interface PanelConfig {
  port: number;
  host: "127.0.0.1";
  yamlPath: string;
  dataDir: string;
  gatewayBaseUrl: string;
  logOutPath: string;
  logErrPath: string;
  /** key 的本位容身之处：官方启动脚本（面板把前端填写的 key 写进它的 set 行） */
  batPath: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): PanelConfig {
  const tencentRoot = join("D:", "develop", "TencentDB-Agent-Memory");
  return {
    port: Number(env.TDAI_PANEL_PORT ?? 8460),
    host: "127.0.0.1",
    // v3 在役（2026-10-16 全面迁移回 v3）：yaml/启动件默认值全部指向 v3-wt 与
    // start-gateway-hidden-v3.bat。此前默认指 v2（repo/MemoryCore）——面板重启会把
    // 生产静默回滚 v2，10-15/10-16 两度误触发；v2 仅回滚用，不再作默认。
    yamlPath:
      env.TDAI_GATEWAY_CONFIG ??
      join(tencentRoot, "v3-wt", "MemoryCore", "tdai-gateway.yaml"),
    dataDir: join(homedir(), ".memory-tencentdb", "memory-tdai"),
    gatewayBaseUrl: env.TDAI_GATEWAY_URL ?? "http://127.0.0.1:8420",
    logOutPath: join(tencentRoot, "gateway.out"),
    logErrPath: join(tencentRoot, "gateway.err"),
    batPath: join(tencentRoot, "start-gateway-hidden-v3.bat"),
  };
}
