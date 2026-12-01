// 厂商额度窗口快照：admin 查询成功后推送结果摘要，游客/其他端只读。
// 快照仅含窗口百分比与厂商名，永不含凭证。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export interface VendorWindowSnapshot {
  label: string;
  percentage: number | null;
}

export const DEFAULT_SNAPSHOT_PATH = join(homedir(), ".zcode", "console-vendor-snapshot.json");

export interface VendorSnapshot {
  updatedAt: string;
  vendors: Array<{
    instanceId: string;
    name: string;
    windows: VendorWindowSnapshot[];
  }>;
}

export function readSnapshot(path: string): VendorSnapshot {
  if (!existsSync(path)) return { updatedAt: new Date().toISOString(), vendors: [] };
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as VendorSnapshot;
  } catch {
    return { updatedAt: new Date().toISOString(), vendors: [] };
  }
}

export function pushSnapshot(
  path: string,
  entry: { instanceId: string; name: string; windows: VendorWindowSnapshot[] },
): VendorSnapshot {
  const snap = readSnapshot(path);
  const vendors = snap.vendors.filter((v) => v.instanceId !== entry.instanceId);
  vendors.unshift(entry);
  const next: VendorSnapshot = { updatedAt: new Date().toISOString(), vendors: vendors.slice(0, 20) };
  writeFileSync(path, JSON.stringify(next, null, 2), "utf-8");
  return next;
}
