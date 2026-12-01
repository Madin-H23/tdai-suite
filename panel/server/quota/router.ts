// quota 模块路由（挂 /api/quota）：厂商额度查询 + ZCode 本地用量只读查询。
// 凭证双通道：前端表单提交优先；表单留空时自动落服务端 keyStore
// （~/.zcode/quota-keys.json，本机文件零提交）——解决浏览器跨源凭证迁移。
import { Router } from "express";
import { list, run } from "./providers/index.mjs";
import { getLocalUsage, getWorkspaceUsage } from "./localUsage.js";
import { QuotaKeyStore } from "./keyStore.js";
import { mergeCreds } from "./mergeCreds.js";
import { isAuthFailure, authFallbackFields } from "./authFallback.js";
import {
  DEFAULT_SUMMARY_TOKEN_PATH, resolveSummaryToken, tokenMatches, buildVendorSummary,
  DEFAULT_VENDOR_TIMEOUT_MS,
} from "./summary.js";

const VALID_RANGES = [1, 7, 30];
/** 全期合计（URL 侧 range=all）对应的内部 days 值；数字 0 保持「非法值回退 7」的既有语义 */
const ALL_TIME_DAYS = 0;

type RoleOf = (req: import("express").Request) => "admin" | "guest";

export interface QuotaSummaryOpts {
  /** 只读 token 文件路径（默认 ~/.zcode/quota-readonly-token.txt） */
  tokenPath?: string;
  /** token 解析 env（默认 process.env；TDAI_QUOTA_TOKEN 优先于文件） */
  env?: NodeJS.ProcessEnv;
}

export interface QuotaRouterDeps {
  /** 厂商额度查询执行器（默认 providers/index.mjs 的 run；测试注入假实现，零网络） */
  runProvider?: (id: string, creds: Record<string, string>) => Promise<Record<string, unknown>>;
}

export function createQuotaRouter(
  dbPath?: string,
  keysPath?: string,
  roleOf?: RoleOf,
  summaryOpts?: QuotaSummaryOpts,
  deps?: QuotaRouterDeps,
): Router {
  const router = Router();
  const keyStore = new QuotaKeyStore(keysPath);
  const isAdmin = (req: import("express").Request) => (roleOf ? roleOf(req) === "admin" : true);

  // 厂商元数据（id/name/fields），前端据此渲染凭证表单
  router.get("/providers", (_req, res) => {
    res.json(list());
  });

  // 服务端已存凭证：只回 providerId 与字段名，值永不回显
  router.get("/keys", (_req, res) => {
    res.json(keyStore.info());
  });

  router.put("/keys/:providerId", (req, res) => {
    const creds = (req.body ?? {}) as Record<string, unknown>;
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(creds)) {
      if (typeof v === "string" && v.trim() !== "") clean[k] = v;
    }
    if (!Object.keys(clean).length) return res.status(400).json({ error: "无可保存的凭证字段" });
    keyStore.set(req.params.providerId, clean);
    res.json({ stored: req.params.providerId });
  });

  router.delete("/keys/:providerId", (req, res) => {
    res.json({ removed: keyStore.remove(req.params.providerId) });
  });

  // 统一查询入口：POST { provider, credentials, instanceId? }
  // credentials 留空的字段自动落服务端已存凭证（表单可完全留空直接查）。
  // instanceId：自定义实例（同后端多账号）按实例隔离服务端凭证，缺省回退 provider id。
  router.post("/query", async (req, res) => {
    const b = (req.body ?? {}) as { provider?: unknown; credentials?: unknown; instanceId?: unknown };
    const provider = String(b.provider ?? "");
    const submitted = (b.credentials ?? {}) as Record<string, string>;
    const instanceIdRaw = typeof b.instanceId === "string" ? b.instanceId.trim() : "";
    const stored = keyStore.get(instanceIdRaw || provider);
    const credentials = mergeCreds(stored, submitted);
    const runProvider = deps?.runProvider ?? run;
    try {
      const result = (await runProvider(provider, credentials)) as Record<string, unknown>;
      res.json({ ok: true, ...result });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // 兜底（2026-10-20）：浏览器本机保存的凭证副本失效时，它会盖住服务端已存
      // 的好凭证（mergeCreds 语义=表单非空值优先）→ 认证失败。改用服务端已存
      // 凭证重试一次；成功则回报 serverCredsUsed，让前端清掉本机失效副本。
      const fallbackFields = isAuthFailure(msg) ? authFallbackFields(stored, submitted) : [];
      if (fallbackFields.length > 0) {
        // 重试用的凭据：合并结果，但把「被判定失效的字段」换回服务端已存的那份，
        // 其余字段（服务端没存、用户本地有效的，如 workspaceId/authCookie）保留。
        const retryCreds = { ...credentials };
        for (const f of fallbackFields) {
          const v = stored[f];
          if (v !== undefined) retryCreds[f] = v;
        }
        try {
          const result2 = (await runProvider(provider, retryCreds)) as Record<string, unknown>;
          res.json({
            ok: true,
            ...result2,
            serverCredsUsed: true,
            serverCredsFields: fallbackFields,
          });
          return;
        } catch (e2) {
          res.json({
            ok: false,
            error: msg,
            serverCredsRetryError: e2 instanceof Error ? e2.message : String(e2),
          });
          return;
        }
      }
      res.json({ ok: false, error: msg });
    }
  });

  // 本地用量：?range=1|7|30|all（日历语义，默认 7；all=全期合计）。
  // 游客脱敏：会话明细/标题/目录不返回
  router.get("/local", (req, res) => {
    const raw = String(req.query.range ?? "");
    const range = Number(raw);
    let days = 7;
    if (raw === "all") {
      days = ALL_TIME_DAYS;
    } else if ((VALID_RANGES as number[]).includes(range)) {
      days = range;
    }
    const data = getLocalUsage(days, dbPath);
    if (isAdmin(req)) return res.json(data);
    // 游客脱敏：会话明细 + dbPath（本机绝对路径，错误分支也会携带）
    delete data.dbPath;
    if (data.ok) {
      delete data.sessions;
      if (data.current) {
        delete data.current.sid;
        delete data.current.title;
        delete data.current.directory;
      }
    }
    res.json(data);
  });

  // 工作区聚合（按需）：?kw=目录关键词（主/子归并，未命中返回现有工作区 Top10）。游客只回聚合与总数
  router.get("/local/workspace", (req, res) => {
    const data = getWorkspaceUsage(String(req.query.kw ?? ""), dbPath);
    if (isAdmin(req)) return res.json(data);
    // 同 /local：错误分支可能携带 dbPath（本机绝对路径）
    delete data.dbPath;
    if (data.ok) {
      delete data.sessions;
      delete data.matchedDirs;
    }
    res.json(data);
  });

  // 脚本出口（2026-10-09 二期）：只读 JSON 汇总，长效只读 token 认证
  // （Authorization: Bearer 或 ?token=；env TDAI_QUOTA_TOKEN 优先于文件）。
  // 无需 admin 会话——晨检/自动化 curl 用；含全部已配厂商最新窗口百分比+resetAt。
  router.get("/summary", async (req, res) => {
    const expected = resolveSummaryToken(summaryOpts?.tokenPath ?? DEFAULT_SUMMARY_TOKEN_PATH, summaryOpts?.env);
    const authHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : "";
    const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7) : null;
    const presented = bearer ?? (typeof req.query.token === "string" ? req.query.token : null);
    if (!tokenMatches(expected, presented)) {
      return res.status(401).json({ ok: false, error: "无效或缺失只读 token（Authorization: Bearer <token> 或 ?token=）" });
    }
    res.json(
      await buildVendorSummary({
        providers: list(),
        keys: keyStore.info(),
        getCreds: (id) => keyStore.get(id),
        run: (id, creds) => run(id, creds),
        timeoutMs: DEFAULT_VENDOR_TIMEOUT_MS,
      }),
    );
  });

  return router;
}
