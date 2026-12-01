// quota 服务端凭证存储：key 存本机 ~/.zcode/quota-keys.json（仓外、零提交），
// 查询时服务端注入——解决浏览器跨源 localStorage 无法迁移的问题。
// 值永不通过 GET 接口回显；deleteProvider 式单文件读写，写前整文件 JSON 校验。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export const DEFAULT_KEYS_PATH = join(homedir(), ".zcode", "quota-keys.json");

type Store = Record<string, Record<string, string>>;

function readStore(path: string): Store {
  if (!existsSync(path)) return {};
  try {
    return (JSON.parse(readFileSync(path, "utf-8")) ?? {}) as Store;
  } catch {
    return {};
  }
}

export interface StoredKeyInfo {
  providerId: string;
  fields: string[];
}

export class QuotaKeyStore {
  private path: string;

  constructor(path = DEFAULT_KEYS_PATH) {
    this.path = path;
  }

  get(providerId: string): Record<string, string> {
    return readStore(this.path)[providerId] ?? {};
  }

  set(providerId: string, creds: Record<string, string>): void {
    const store = readStore(this.path);
    const merged = { ...(store[providerId] ?? {}) };
    for (const [k, v] of Object.entries(creds)) {
      if (typeof v === "string" && v.trim() !== "") merged[k] = v.trim();
    }
    store[providerId] = merged;
    writeFileSync(this.path, JSON.stringify(store, null, 2), "utf-8");
  }

  remove(providerId: string): boolean {
    const store = readStore(this.path);
    if (!(providerId in store)) return false;
    delete store[providerId];
    writeFileSync(this.path, JSON.stringify(store, null, 2), "utf-8");
    return true;
  }

  // 只回字段名，不回值
  info(): StoredKeyInfo[] {
    return Object.entries(readStore(this.path)).map(([providerId, creds]) => ({
      providerId,
      fields: Object.keys(creds),
    }));
  }
}
