/**
 * T16 status 矩阵 + doctor 版本/EOL/环境检测(issue #16, M4 收口)。
 *
 * 纪律(继承前票):纯函数、输入注入、不碰真实配置(生产不可触碰);
 * 判断类(EOL)只给候选+提示,不替用户拍板。
 * Node 最低版本对齐 package.json engines >=22.16。
 */

/** 扫描结果的一行(由 CLI 层用 probe.scanExistingConfigs 结果适配注入)。 */
export interface ScanRow {
  name: string;
  connected: boolean;
  proxyBase?: string;
  instance?: string;
  model?: string;
}

/** status 矩阵的一行。 */
export interface StatusRow {
  harness: string;
  connected: boolean;
  proxyBase?: string;
  instance?: string;
  model?: string;
}

/** Node 版本判定:ok(>=22.16)/low(低于最低但非 EOL)/eol(老版本)/unknown(无法解析)。 */
export function nodeVersionStatus(version: string): {
  level: "ok" | "low" | "eol" | "unknown";
  note: string;
} {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return { level: "unknown", note: `无法解析 Node 版本「${version}」` };
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major > 22 || (major === 22 && minor >= 16)) {
    return { level: "ok", note: `Node ${version} 满足 >=22.16` };
  }
  // Node 20 及以下是已 EOL 的 LTS 线(2026 时点),18 更早
  if (major <= 20) {
    return { level: "eol", note: `Node ${version} 已 EOL,请升级到 >=22.16(最低要求)` };
  }
  return { level: "low", note: `Node ${version} 低于最低要求 22.16,建议升级` };
}

/**
 * harness EOL 判定(判断类:给候选+提示,不替用户拍板)。
 * 已知事实:b26cd24 上游 opencode 1.x 模板为旧版,官方 2.0 为当前(见 T10 取证)。
 */
export function harnessEolStatus(
  harness: string,
  version: string | undefined,
): { eol: boolean; note: string } {
  if (harness === "opencode" && version && /^1\./.test(version.trim())) {
    return { eol: true, note: `opencode ${version} 为 1.x 旧模板(官方 EOL),建议升级到 2.0(语义等价判据见 golden)` };
  }
  return { eol: false, note: `${harness}${version ? ` ${version}` : ""} 未见明确 EOL 标记(判断类,请人工确认版本支持状态)` };
}

/** 11 内置 harness × 扫描结果 → 状态矩阵(未在扫描结果里 → 默认未接入)。 */
export function buildStatusMatrix(rows: ScanRow[], builtInIds: string[]): StatusRow[] {
  const byName = new Map(rows.map((r) => [r.name, r]));
  return builtInIds.map((id) => {
    const r = byName.get(id);
    if (!r) return { harness: id, connected: false };
    return {
      harness: id,
      connected: r.connected,
      ...(r.proxyBase !== undefined ? { proxyBase: r.proxyBase } : {}),
      ...(r.instance !== undefined ? { instance: r.instance } : {}),
      ...(r.model !== undefined ? { model: r.model } : {}),
    };
  });
}

/** 渲染状态矩阵为稳定文本(确定性)。 */
export function renderStatusMatrix(matrix: StatusRow[]): string {
  const lines: string[] = [
    "harness 状态矩阵(已接入=✓ 已接入 / ✗ 未接入):",
  ];
  for (const m of matrix) {
    const mark = m.connected ? "✓ 已接入" : "✗ 未接入";
    const detail = m.connected
      ? ` [proxy=${m.proxyBase ?? "-"} instance=${m.instance ?? "-"} model=${m.model ?? "-"}]`
      : "";
    lines.push(`  ${m.harness.padEnd(18)} ${mark}${detail}`);
  }
  return lines.join("\n") + "\n";
}

export interface EnvItem {
  name: string;
  set: boolean;
}

/** 环境变量检测(输入注入 env,不读 process.env;Windows 双路径 USERPROFILE/homedir)。 */
export function envCheck(env: Record<string, string | undefined>): {
  items: EnvItem[];
  mainModelFileSet: boolean;
} {
  const names = [
    "TDAI_PROXY_MAIN_MODEL_FILE",
    "USERPROFILE",
    "HOME",
  ];
  const items = names.map((name) => ({ name, set: !!env[name] }));
  return {
    items,
    mainModelFileSet: !!env.TDAI_PROXY_MAIN_MODEL_FILE,
  };
}
