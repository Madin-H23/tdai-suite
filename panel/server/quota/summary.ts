// 脚本出口（2026-10-09 二期）：/api/quota/summary 只读 JSON + 长效只读 token。
// 面向晨检/自动化 curl：汇总「服务端已配凭证的内置厂商」实时查询的最新窗口
// 百分比 + resetAt，响应零凭证、零本地路径。
//
// token 解析优先级：env TDAI_QUOTA_TOKEN（trim 后非空）> 文件（默认
// ~/.zcode/quota-readonly-token.txt，原值一行）；两者皆无时生成随机 token
// 写入文件（0600， POSIX 有效；写盘失败时回退进程内缓存，保证脚本可重复
// 认证）。resolveSummaryToken 每次请求都跑：外部轮换文件/env 即时生效。
import {
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export const DEFAULT_SUMMARY_TOKEN_PATH = join(homedir(), ".zcode", "quota-readonly-token.txt");
export const SUMMARY_TOKEN_ENV = "TDAI_QUOTA_TOKEN";
/** 单厂商查询超时（挂起的厂商不拖死整体汇总） */
export const DEFAULT_VENDOR_TIMEOUT_MS = 10_000;

// 写盘失败（只读目录/权限）时的进程内回退 token：按路径缓存，
// 否则同进程内不同路径会互相顶掉、每次请求都换 token 导致认证永远失败
const fallbackTokens = new Map<string, string>();

export function resolveSummaryToken(path: string, env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = (env[SUMMARY_TOKEN_ENV] ?? "").trim();
  if (fromEnv) return fromEnv;
  try {
    if (existsSync(path)) {
      const fileToken = readFileSync(path, "utf-8").trim();
      if (fileToken) return fileToken;
    }
  } catch {
    /* 读失败走生成分支 */
  }
  const cached = fallbackTokens.get(path);
  if (cached) return cached;
  const token = randomBytes(32).toString("hex"); // 256-bit，64 位 hex
  try {
    writeFileSync(path, token, "utf-8");
    try {
      chmodSync(path, 0o600);
    } catch {
      /* Windows chmod 语义不同，忽略 */
    }
  } catch {
    fallbackTokens.set(path, token); // 写不进去：进程内回退
  }
  return token;
}

/** 定时长无关比较（sha256 后 timingSafeEqual，防时序侧信道） */
export function tokenMatches(expected: string, presented: string | null | undefined): boolean {
  const a = presented == null ? "" : String(presented).trim();
  if (!expected || !a) return false;
  const ha = createHash("sha256").update(expected).digest();
  const hb = createHash("sha256").update(a).digest();
  return timingSafeEqual(ha, hb);
}

export interface VendorSummaryEntry {
  instanceId: string;
  name: string;
  ok: boolean;
  windows: Array<{ label: string; percentage: number | null; resetAt: string | null }>;
  error?: string;
}

export interface VendorSummary {
  ok: true;
  generatedAt: string;
  vendors: VendorSummaryEntry[];
  /** 服务端已存凭证但无法解析为内置厂商的实例数（自定义实例的后端映射只存浏览器端） */
  skipped: number;
}

type RunFn = (id: string, creds: Record<string, string>) => Promise<unknown>;

export interface BuildVendorSummaryOpts {
  /** 内置厂商注册表元数据（id/name），用于具名与可解析性判断 */
  providers: Array<{ id: string; name: string }>;
  /** 服务端已存凭证实例（providerId 含自定义实例 id） */
  keys: Array<{ providerId: string; fields: string[] }>;
  getCreds: (providerId: string) => Record<string, string>;
  run: RunFn;
  timeoutMs?: number;
}

function normalizeWindows(raw: unknown): VendorSummaryEntry["windows"] {
  const wins = Array.isArray((raw as { windows?: unknown })?.windows) ? (raw as { windows: unknown[] }).windows : [];
  const out: VendorSummaryEntry["windows"] = [];
  for (const w of wins) {
    const o = (w ?? {}) as { label?: unknown; percentage?: unknown; resetAt?: unknown };
    const p = o.percentage === null || o.percentage === undefined ? null : Number(o.percentage);
    // resetAt 口径不一：ISO 串原样；epoch 毫秒/秒数字统一转 ISO（zhipu 透传数字，
    // Date.parse 对数字为 NaN；脚本侧统一拿 ISO）
    let resetAt: string | null = null;
    if (typeof o.resetAt === "string" && o.resetAt.trim()) {
      resetAt = o.resetAt;
    } else if (typeof o.resetAt === "number" && Number.isFinite(o.resetAt) && o.resetAt > 0) {
      const ms = o.resetAt > 1e12 ? o.resetAt : o.resetAt * 1000;
      resetAt = new Date(ms).toISOString();
    }
    out.push({
      label: String(o.label ?? ""),
      percentage: p !== null && Number.isFinite(p) ? p : null,
      resetAt,
    });
  }
  return out;
}

function raceTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * 顺序查询全部已配厂商（避免并发打爆厂商接口）：单厂商失败/超时只记
 * ok:false 条目。自定义实例 id（custom-*）在注册表中无对应后端，无法
 * 从服务端解析，计入 skipped。
 */
export async function buildVendorSummary(opts: BuildVendorSummaryOpts): Promise<VendorSummary> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_VENDOR_TIMEOUT_MS;
  const registry = new Map(opts.providers.map((p) => [p.id, p.name]));
  const vendors: VendorSummaryEntry[] = [];
  let skipped = 0;
  for (const k of opts.keys) {
    const name = registry.get(k.providerId);
    if (!name) {
      skipped += 1; // 自定义实例/遗留 id：后端映射不在服务端
      continue;
    }
    try {
      const raw = await raceTimeout(opts.run(k.providerId, opts.getCreds(k.providerId)), timeoutMs, undefined);
      if (raw === undefined) {
        vendors.push({ instanceId: k.providerId, name, ok: false, windows: [], error: `查询超时（>${timeoutMs}ms）` });
        continue;
      }
      vendors.push({ instanceId: k.providerId, name, ok: true, windows: normalizeWindows(raw) });
    } catch (e) {
      vendors.push({
        instanceId: k.providerId,
        name,
        ok: false,
        windows: [],
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return { ok: true, generatedAt: new Date().toISOString(), vendors, skipped };
}
