// key 存储：面板侧读/写在役网关启动件（v3 = start-gateway-hidden-v3.bat）的
// `set "VAR=KEY"` 行。key 的本位容身之处是启动脚本（bat 不在 git 仓库、非 yaml、
// 非面板数据目录）；面板只在本进程内存缓存一份以便"保存后立即测连通"，
// 永不在 API 响应/日志回显。
import { readFileSync, writeFileSync, copyFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
// 匹配 `set "VAR=value"` / `set VAR=value` 行（bat 实际用带引号形式）
const SET_LINE_RE = /^set\s+"?([A-Za-z_][A-Za-z0-9_]*)"?\s*=\s*"?([^"]*)"?\s*$/;
const SET_HEAD_RE = /^set\s+"?([A-Za-z_][A-Za-z0-9_]*)"?\s*=/;

export function parseBatKeys(batPath: string): Map<string, string> {
  const map = new Map<string, string>();
  try {
    for (const line of readFileSync(batPath, "utf-8").split(/\r?\n/)) {
      const m = line.match(SET_LINE_RE);
      if (m && m[1] && m[2] !== undefined) map.set(m[1], m[2]);
    }
  } catch {
    // 文件不存在视为空 key 表
  }
  return map;
}

// 追加或替换某变量的 set 行（写前自动备份，保留其余行/注释/CRLF）
export function upsertBatKey(batPath: string, varName: string, keyValue: string): void {
  if (!ENV_NAME_RE.test(varName)) throw new Error(`非法环境变量名: ${varName}`);
  if (!keyValue) throw new Error("key 值不能为空");
  // 值会被拼进 `set "VAR=<value>"` 行：引号/换行可越出引号注入任意 bat 命令，
  // % 会在 cmd 执行期展开环境变量，一律拒绝
  if (/["%\r\n]/.test(keyValue)) throw new Error("key 值不能包含引号、% 或换行");
  const original = readFileSync(batPath, "utf-8");
  // 备份名从实际 bat 文件名派生（2026-10-16 修：曾硬编码 v2 的
  // start-gateway-hidden.bat.bak-*，用 v3 bat 时备份会张冠李戴）
  const backupPath = join(dirname(batPath), `${basename(batPath)}.bak-${Date.now()}`);
  copyFileSync(batPath, backupPath);

  const newLine = `set "${varName}=${keyValue}"`;
  let replaced = false;
  const out = original.split(/\r?\n/).map((l) => {
    if (!replaced) {
      const m = l.match(SET_HEAD_RE);
      if (m && m[1] === varName) {
        replaced = true;
        return newLine;
      }
    }
    return l;
  });
  if (!replaced) out.push(newLine);
  writeFileSync(batPath, out.join("\r\n"), "utf-8");
  cleanupOldBatBackups(batPath);
}

/**
 * bat 备份自清理（2026-10-19 巡检⑬）：每份 bat 备份都含 `set "TDAI_KEY_*=明文"`，
 * 只增不减=钥匙卫生问题（曾累积 11 份）。保留最近 3 份，按 mtime 新→旧。
 */
function cleanupOldBatBackups(batPath: string, keep = 3): void {
  try {
    const dir = dirname(batPath);
    const base = basename(batPath);
    const baks = readdirSync(dir)
      .filter((f) => f.startsWith(`${base}.bak-`))
      .map((f) => ({ f, m: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    for (const { f } of baks.slice(keep)) {
      unlinkSync(join(dir, f));
    }
  } catch {
    /* 清理失败不影响主流程（写 key 已成功） */
  }
}

// 面板运行期 key 表：启动时从 bat 预载 + 运行期写入（set 同时落 bat 与内存）
export class BatKeyStore {
  private map: Map<string, string>;

  constructor(private batPath: string) {
    this.map = parseBatKeys(batPath);
  }

  has(varName: string): boolean {
    return this.map.has(varName);
  }

  // 面板侧取 key（进程 env 优先=面板自己也被 bat 注入过；否则读 bat 表）
  get(varName: string): string | undefined {
    return process.env[varName] ?? this.map.get(varName);
  }

  set(varName: string, keyValue: string): void {
    upsertBatKey(this.batPath, varName, keyValue);
    this.map.set(varName, keyValue);
  }
}
