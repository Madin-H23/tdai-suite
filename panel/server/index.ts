// 入口：只绑 127.0.0.1（SPEC 威胁模型——面板与 Gateway 一样不暴露局域网）。
import express from "express";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { resolveEffectiveOverridesPath, ensureOverlayFile, readMergedGatewayYaml } from "./runtimeConfig.js";
import { realProcessOps } from "./gatewayProcess.js";
import { DEFAULT_SNAPSHOT_PATH } from "./quotaSnapshot.js";
import { DEFAULT_SUMMARY_TOKEN_PATH } from "./quota/summary.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const config = loadConfig();
// 面板版本（/api/version 展示；读不到不阻塞启动）
let panelVersion: string | undefined;
try {
  panelVersion = (JSON.parse(readFileSync(join(root, "package.json"), "utf-8")) as { version?: string }).version;
} catch {
  /* 无 package.json 可读（打包态）留空 */
}
// REQ-2026-002: 面板配置写入运行态覆盖层（git 跟踪 yaml 只读）；合成视图读基线+覆盖层。
// 与网关 REQ-2026-001 的 applyRuntimeOverrides 同款路径公式，两侧对准同一文件。
const writeYamlPath = resolveEffectiveOverridesPath();
ensureOverlayFile(writeYamlPath, config.yamlPath);
// 多端角色认证与快照：本机文件本位（见 docs/spec-quota-integration.md 多端系统节）
const app = createApp({
  ...config,
  writeYamlPath,
  readYamlView: () => readMergedGatewayYaml(config.yamlPath, writeYamlPath),
  panelVersion,
  processOps: realProcessOps,
  consoleAuthPath: join(homedir(), ".zcode", "console-auth.json"),
  quotaSnapshotPath: DEFAULT_SNAPSHOT_PATH,
  // 脚本出口只读 token：默认 ~/.zcode/quota-readonly-token.txt（0600）；
  // env TDAI_QUOTA_TOKEN 优先（文件值随手可轮换，无需重启）
  quotaSummaryTokenPath: DEFAULT_SUMMARY_TOKEN_PATH,
});
const dist = join(root, "dist");
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(join(dist, "index.html")));
}

const server = app.listen(config.port, config.host, () => {
  // 生效路径显式亮出（2026-10-16 审计）：TDAI_GATEWAY_CONFIG env 会静默盖掉
  // v3 默认值（面板曾因此看着 v3、实际读写 v2），启动日志里一眼可查
  console.log(`[tdai-panel] http://${config.host}:${config.port}`);
  console.log(`[tdai-panel] yaml=${config.yamlPath}`);
  console.log(`[tdai-panel] bat=${config.batPath}`);
});

server.on("error", (e) => {
  console.error("[tdai-panel] 启动失败:", (e as Error).message);
  process.exit(1);
});
