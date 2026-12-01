#!/usr/bin/env node
/**
 * M4 脚本化 e2e(issue #16 GWT①):一条命令跑通 claude-code + codex + antigravity-cli 三沙箱。
 *
 * 隔离纪律:每个 harness 用独立临时 HOME(通过 USERPROFILE 注入,Windows os.homedir 优先读它),
 * 子进程跑 CLI connect apply --yes,绝不碰真实用户配置;跑完 rollback 逐字节还原 + 清理沙箱。
 * 重跑稳定:每次全新 mkdtemp,不依赖上次状态。
 */
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, "src", "cli.ts");
// tsx loader 用 file:// URL(cwd 设为沙箱后裸包名 "tsx" 无法解析;
// 不能用 require.resolve('tsx/dist/loader.mjs')——该子路径不在 exports;
// Windows 上 --import 必须是 file:// URL)。pnpm 的 node_modules/tsx 是符号链接。
const TSX_LOADER = pathToFileURL(join(ROOT, "node_modules", "tsx", "dist", "loader.mjs")).href;

const CASES = [
  { id: "claude-code", config: ".claude/settings.json", marker: "ANTHROPIC_BASE_URL" },
  { id: "codex", config: ".codex/config.toml", marker: "team-proxy" },
  { id: "antigravity-cli", config: ".gemini/config/mcp_config.json", marker: "tdai-memory" },
];

function runCli(args, sandboxHome) {
  return spawnSync(process.execPath, ["--import", TSX_LOADER, CLI, ...args], {
    // cwd 设为沙箱:CLI 账本默认落 <cwd>/.tdai-connect-ledger.json,
    // 这样账本随沙箱隔离,不污染仓库根(否则 e2e 会在 repo 根留残留账本)。
    cwd: sandboxHome,
    encoding: "utf-8",
    env: { ...process.env, USERPROFILE: sandboxHome, HOME: sandboxHome },
    timeout: 30000,
  });
}

let failures = 0;
const results = [];

for (const c of CASES) {
  const sandbox = mkdtempSync(join(tmpdir(), `tdai-e2e-${c.id}-`));
  const configPath = join(sandbox, c.config);
  const before = existsSync(configPath) ? readFileSync(configPath, "utf-8") : null;
  try {
    // plan(只读) → apply(写沙箱) → 断言配置文件生成且含 marker
    const plan = runCli(["connect", c.id], sandbox);
    if (plan.status !== 0) throw new Error(`plan 失败: ${plan.stderr?.slice(0, 300)}`);
    const apply = runCli(["connect", c.id, "--apply"], sandbox);
    if (apply.status !== 0) throw new Error(`apply 失败: ${apply.stderr?.slice(0, 300)}`);
    if (!existsSync(configPath)) throw new Error(`沙箱配置未生成: ${configPath}`);
    const content = readFileSync(configPath, "utf-8");
    if (!content.includes(c.marker)) throw new Error(`沙箱配置缺 marker ${c.marker}`);
    // rollback 还原(before 为 null → 配置文件应被删除)
    const txId = (apply.stdout.match(/事务\s*id[:：]\s*([a-zA-Z0-9_-]+)/) || [])[1];
    if (txId) {
      const rb = runCli(["rollback", txId], sandbox);
      if (rb.status !== 0) throw new Error(`rollback 失败: ${rb.stderr?.slice(0, 300)}`);
      const after = existsSync(configPath) ? readFileSync(configPath, "utf-8") : null;
      if (after !== before) throw new Error("rollback 未逐字节还原");
    }
    results.push(`  ✓ ${c.id}: plan/apply/${txId ? "rollback" : "skip-rollback"}/沙箱隔离 PASS`);
  } catch (e) {
    failures++;
    results.push(`  ✗ ${c.id}: ${e.message}`);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

console.log("M4 e2e(claude-code + codex + antigravity-cli 三沙箱):");
for (const r of results) console.log(r);
console.log(failures === 0 ? "RESULT: PASS" : `RESULT: FAIL(${failures})`);
process.exit(failures === 0 ? 0 : 1);
