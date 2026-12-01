// 门面 HTTP API —— 本项目唯一测试 seam。
// createApp(deps) 接受全部外部边界（yaml 路径/数据目录/日志/Gateway 地址/fetch/进程操作），可独立测试。
import express, { type Express } from "express";
import { readdirSync, statSync, unlinkSync } from "node:fs";
import { readGatewayYaml, writeActiveProvider, upsertProvider, upsertLayer, writeLlmBlock, readLlmApiKey, readLlmHeaders, clearLayerModels, readSceneCharCap, type ProviderInput, type ProviderView } from "./yamlStore.js";
import { activeCatalogName, catalogEntry, getCatalog, addCatalogVendor, removeCatalogVendor, updateCatalogEntry, updateCatalogModels, initCatalogOverrides } from "./vendorCatalog.js";
import { checkHealth } from "./gatewayClient.js";
import { computePending, computePendingRows, readCheckpoint, readLastDistill, readLogTail, readRecentRounds } from "./distill.js";
import { runSwitch, runRestart, type SwitchResult } from "./switcher.js";
import { runAcceptance, type AcceptanceResult } from "./acceptance.js";
import { readPersonas, readScenes, searchL1Records, searchL0Records, drainL1, listL1, listL0, readPipelineStats, readL1ByIds } from "./dataView.js";
import { annotateSessionTitles as annotateDecisionTitles, readDecisionAudit } from "./decisionAudit.js";
import { parseOpsFromLogs, parseOpsTrends, readAnchorWatch, readSceneFiles, OPS_TAIL_BYTES } from "./opsMetrics.js";
import { computeHealth } from "./health.js";
import { BatKeyStore, ENV_NAME_RE } from "./keyStore.js";
import { createQuotaRouter } from "./quota/router.js";
import { DEFAULT_DB_PATH } from "./quota/localUsage.js";
import { loadSessionTitles } from "./sessionTitles.js";
import {
  sourceLabel, loadL0SessionTitles, l0TitleKey,
  loadL0SessionSources, loadL1RecordSources, applyL0Sources, applyL1Sources,
} from "./sessionSource.js";
import { createRelaysRouter } from "./relays/router.js";
import { createAuth } from "./auth.js";
import { pushSnapshot, readSnapshot, DEFAULT_SNAPSHOT_PATH } from "./quotaSnapshot.js";
import type { ProcessOps } from "./gatewayProcess.js";

export interface PanelDeps {
  yamlPath: string;
  /**
   * REQ-2026-002: 配置写入目标（运行态覆盖层）。缺省 = yamlPath（测试/旧行为零改动）；
   * 生产由 index.ts 注入 <dataDir>/tdai-runtime-overrides.yaml，使 git 跟踪 yaml 只读。
   */
  writeYamlPath?: string;
  /** REQ-2026-002: 合成视图读取器（基线+覆盖层）。缺省 = readGatewayYaml(yamlPath)。 */
  readYamlView?: () => ReturnType<typeof readGatewayYaml>;
  dataDir: string;
  logOutPath: string;
  logErrPath?: string;
  gatewayBaseUrl: string;
  fetchImpl?: typeof fetch;
  processOps?: ProcessOps;
  acceptOverride?: (target: string) => Promise<{ ok: boolean; extracted?: number; error?: string }>;
  healthPollMs?: number;
  healthTimeoutMs?: number;
  /** 立即触发蒸馏的轮询参数（测试注入小值；默认 3s 轮询 / 150s 超时） */
  acceptanceOpts?: { timeoutMs?: number; pollMs?: number };
  /** 测连通/list-models 用的环境变量（默认 process.env；测试注入假 env，key 零落盘） */
  providerEnv?: NodeJS.ProcessEnv;
  /** 面板侧 key 存储（默认读/写官方启动脚本 bat）；测试可注入临时 bat 目录 */
  batPath?: string;
  keyStore?: BatKeyStore;
  /** quota 模块的 ZCode 本地库路径（测试注入 fixture；默认本机真实库，只读） */
  quotaDbPath?: string;
  /** quota 模块的服务端凭证文件路径（测试注入临时文件；默认 ~/.zcode/quota-keys.json） */
  quotaKeysPath?: string;
  /** 中转服务定义文件路径（测试注入 fixture；默认 ~/.zcode/relay-services.json） */
  relayServicesPath?: string;
  /** 控制台角色认证文件（测试注入临时文件；默认 ~/.zcode/console-auth.json） */
  consoleAuthPath?: string;
  /** 厂商额度窗口快照文件（测试注入；默认 ~/.zcode/console-vendor-snapshot.json） */
  quotaSnapshotPath?: string;
  /** 脚本出口只读 token 文件（测试注入；默认 ~/.zcode/quota-readonly-token.txt） */
  quotaSummaryTokenPath?: string;
  /** 脚本出口 token 解析 env（默认 process.env；TDAI_QUOTA_TOKEN 优先于文件） */
  quotaSummaryEnv?: NodeJS.ProcessEnv;
  /** 厂商额度查询执行器（默认真实 providers；测试注入假实现，零网络） */
  quotaRunProvider?: (id: string, creds: Record<string, string>) => Promise<Record<string, unknown>>;
  /** 面板自身版本（package.json version，index.ts 注入；/api/version 展示用） */
  panelVersion?: string;
}

// 切换任务注册表（单用户工具，内存态即可；只保留最近 10 次留痕）
const switchRuns = new Map<string, SwitchResult | { state: "running"; target: string }>();
let switchSeq = 0;
// 立即蒸馏任务注册表（与切换互不干扰：不写 yaml、不碰进程）
const distillRuns = new Map<string, { state: "running"; startedAt: string } | (AcceptanceResult & { state: "ok" | "error"; startedAt: string })>();
let distillSeq = 0;
// 独立重启任务注册表
const restartRuns = new Map<string, { state: string; startedAt: string; steps?: unknown; error?: string }>();
let restartSeq = 0;

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * 厂商不存在时的提示（2026-10-16 修 v3 兼容）：v2 形态（有 providers 列表）报
 * 常规不存在；v3 单厂商形态（providers 空且无 activeProvider）给可操作指引——
 * 直接报「不存在」会让人以为配置丢了，实际是 v3 没有可切换列表这回事。
 */
function providerMissingHint(y: ReturnType<typeof readGatewayYaml>, name: string): string {
  if (y.providers.length === 0 && !y.activeProvider) {
    return `当前为 v3 单厂商配置（生效中: ${y.current.name || "未命名"}），没有可切换的 providers 列表。切换厂商请改 yaml 的 llm 块（baseUrl/apiKey/model/providerLabel/headers）后重启网关`;
  }
  return `厂商不存在: ${name}`;
}

export function createApp(deps: PanelDeps): Express {
  const app = express();
  const fetchImpl = deps.fetchImpl ?? fetch;
  // REQ-2026-002: 写路径指向覆盖层（缺省=yamlPath 保旧测试/旧行为）；读侧走合成视图。
  const writePath = deps.writeYamlPath ?? deps.yamlPath;
  const readView = deps.readYamlView ?? (() => readGatewayYaml(deps.yamlPath));
  // 厂商目录 overrides 存放路径初始化（用户通过面板新增的厂商条目持久化在此）
  initCatalogOverrides(deps.dataDir);
  // 面板侧 key 表：进程 env（面板自身被 bat 注入过）优先，回退到启动脚本中已保存的 key。
  // 兜底路径 = v3 启动件（2026-10-16 全面迁移 v3；v2 bat 仅回滚用，指它=key 读写错文件）。
  const keyStore = deps.keyStore ?? new BatKeyStore(deps.batPath ?? "D:\\develop\\TencentDB-Agent-Memory\\start-gateway-hidden-v3.bat");
  const resolveKey = (apiKeyEnv: string): string | undefined => {
    const env = deps.providerEnv ?? process.env;
    return env[apiKeyEnv] ?? keyStore.get(apiKeyEnv);
  };
  app.use(express.json());
  // 多端角色认证：admin Token 登录一次→90 天 HttpOnly 会话；无会话=游客（只读白名单）。
  // consoleAuthPath 未配置时门禁直通（既有测试/本机个人默认形态）；生产 index.ts 恒传路径=启用。
  const auth = deps.consoleAuthPath ? createAuth(deps.consoleAuthPath) : null;
  const roleOf = (req: express.Request): "admin" | "guest" => {
    if (!auth) return "admin";
    const raw = req.headers.cookie;
    if (!raw) return "guest";
    for (const part of raw.split(";")) {
      const [k, ...rest] = part.trim().split("=");
      if (k === "console_session") return auth.roleOf(rest.join("="));
    }
    return "guest";
  };
  const isAdminReq = (req: express.Request) => roleOf(req) === "admin";
  // 登录失败速率限制：单进程内存计数，连续 5 次失败锁 60 秒（回环/隧道均生效）
  const loginFails = { count: 0, lockedUntil: 0 };

  // Host 校验：防 DNS rebinding 读取白名单数据（部署到局域网/域名时经 CONSOLE_ALLOWED_HOSTS 放行）
  const allowedHosts = new Set(
    (process.env.CONSOLE_ALLOWED_HOSTS ?? "127.0.0.1,localhost")
      .split(",")
      .map((h) => h.trim().split(":")[0])
      .filter(Boolean),
  );

  // API 门禁（secure by default）：白名单外一律要求 admin 会话
  const PUBLIC_API: Array<{ method?: string; re: RegExp }> = [
    { re: /^\/api\/auth\/login$/ },
    { re: /^\/api\/auth\/me$/ },
    { re: /^\/api\/health$/ },
    { re: /^\/api\/version$/ },
    { re: /^\/api\/quota\/local$/ },
    { re: /^\/api\/quota\/local\/workspace$/ },
    { re: /^\/api\/quota\/snapshot$/, method: "GET" },
    { re: /^\/api\/quota\/summary$/, method: "GET" },
    { re: /^\/api\/quota\/providers$/, method: "GET" },
    { re: /^\/api\/overview$/, method: "GET" },
  ];
  app.use("/api", (req, res, next) => {
    const host = (req.headers.host ?? "").split(":")[0];
    if (!allowedHosts.has(host)) return res.status(403).json({ error: "非法访问来源" });
    const path = (req.originalUrl || req.url).split("?")[0] ?? "";
    if (PUBLIC_API.some((p) => (!p.method || p.method === req.method) && p.re.test(path))) return next();
    if (isAdminReq(req)) return next();
    return res.status(403).json({ error: "需要管理员权限" });
  });
  // quota 模块（自 quota-tool 迁入）：厂商额度 + ZCode 本地用量（只读）
  app.use("/api/quota", createQuotaRouter(deps.quotaDbPath, deps.quotaKeysPath, roleOf, {
    tokenPath: deps.quotaSummaryTokenPath,
    env: deps.quotaSummaryEnv,
  }, { runProvider: deps.quotaRunProvider }));
  // 会话 id→标题（多线程治理可见性，2026-10-10）：与本地用量同一本机库，
  // 只读，失败回退空映射；给 L0 行/未蒸馏行注 sessionTitle
  const sessionDbPath = deps.quotaDbPath ?? DEFAULT_DB_PATH;
  const annotateSessionTitles = <T extends { session_id?: string }>(items: T[]): T[] => {
    if (!items.length) return items;
    const titles = loadSessionTitles(sessionDbPath);
    if (!titles.size) return items;
    return items.map((it) => {
      const t = titles.get(String(it.session_id ?? ""));
      return t ? { ...it, sessionTitle: t } : it;
    });
  };
  // 中转服务管理（gmi/bai 免费中转，OmniRoute 等后续经 relay-services.json 配置接入）
  app.use("/api/relays", createRelaysRouter(deps.relayServicesPath));

  // 快照：admin 推送厂商窗口结果（查询成功时前端自动推），游客/多端只读
  app.post("/api/quota/snapshot", (req, res) => {
    const b = (req.body ?? {}) as { instanceId?: unknown; name?: unknown; windows?: unknown };
    const instanceId = String(b.instanceId ?? "").trim();
    const windows = Array.isArray(b.windows) ? (b.windows as Array<{ label: unknown; percentage: unknown }>) : [];
    if (!instanceId) return res.status(400).json({ error: "instanceId 必填" });
    const snap = pushSnapshot(deps.quotaSnapshotPath ?? DEFAULT_SNAPSHOT_PATH, {
      instanceId,
      name: String(b.name ?? instanceId),
      windows: windows.map((w) => ({ label: String(w.label), percentage: Number.isFinite(Number(w.percentage)) ? Number(w.percentage) : null })),
    });
    res.json({ ok: true, updatedAt: snap.updatedAt, vendors: snap.vendors.length });
  });
  app.get("/api/quota/snapshot", (req, res) => {
    res.json(readSnapshot(deps.quotaSnapshotPath ?? DEFAULT_SNAPSHOT_PATH));
  });


  app.get("/api/health", async (_req, res) => {
    const health = await checkHealth(deps.gatewayBaseUrl, fetchImpl);
    res.json({ healthy: health.healthy, error: health.error, gateway: health.gateway });
  });

  // 版本信息（2026-10-16 审计 P2-7：白名单早就留了 /api/version，handler 一直
  // 没写——游客请求得到的是 Express 裸 404 HTML。网关版本从 /health 的 version 取）
  app.get("/api/version", async (_req, res) => {
    const health = await checkHealth(deps.gatewayBaseUrl, fetchImpl);
    const gw = health.gateway as { version?: string } | undefined;
    res.json({ panel: deps.panelVersion ?? null, gateway: gw?.version ?? null, gatewayHealthy: health.healthy });
  });

  app.get("/api/config", (_req, res) => {
    try {
      const y = readView();
      const env = deps.providerEnv ?? process.env;
      // 全局思考开关兜底：bat 注入的 TDAI_DISABLE_THINKING；层内显式值压过 env
      const globalThinking = String(env.TDAI_DISABLE_THINKING ?? "").toLowerCase() === "true";
      // 层模型回落：v2 取 activeProvider 命中项的 model；v3 单厂商取 current.model
      // （2026-10-16 修：曾硬取 providers.find → v3 空 → activeModel="" → 层模型显示空）
      const activeModel = y.providers.find((p) => p.name === y.activeProvider)?.model
        ?? y.current?.model ?? "";
      const globalMax = y.maxTokens ?? 4096;
      // 思考等级（2026-10-20 用户需求：思考改按等级）——有效值口径与网关
      // resolveThinkingLevel 同序：显式等级 > 旧三态( true→disabled/false→enabled )
      // > env 兜底(default→env true 时等价 disabled)。
      const eff = (raw: { model?: string; maxTokens?: number; disableThinking?: boolean; thinkingLevel?: string }) => ({
        model: raw.model ?? activeModel,
        maxTokens: raw.maxTokens ?? globalMax,
        disableThinking: raw.disableThinking ?? globalThinking,
        thinkingLevel:
          raw.thinkingLevel ??
          (raw.disableThinking === true ? "disabled" : raw.disableThinking === false ? "enabled" : globalThinking ? "disabled" : "default"),
      });
      res.json({
        activeProvider: y.current.name,
        current: y.current,
        maxTokens: y.maxTokens,
        maxConcurrency: y.maxConcurrency ?? null,
        providers: y.providers,
        everyNConversations: y.everyNConversations,
        // 实际生效路径（2026-10-16 审计：TDAI_GATEWAY_CONFIG env 会盖默认值且无提示，
        // 显式回传防「面板看着 v3、实际读写 v2」类静默错位）
        paths: { yamlPath: deps.yamlPath, batPath: deps.batPath ?? null },
        layers: {
          l1: eff(y.layers.l1),
          l2: eff(y.layers.l2),
          l3: eff(y.layers.l3),
        },
      });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  // 两步切换的第一步确认页所需信息：将改 yaml 哪一行 + 将重启
  app.get("/api/providers/:name/preview", (req, res) => {
    try {
      const y = readView();
      const p = y.providers.find((x) => x.name === req.params.name);
      if (!p) return res.status(404).json({ error: providerMissingHint(y, req.params.name) });
      res.json({
        willChange: { file: "llm.activeProvider", from: y.activeProvider, to: p.name },
        willRestart: true,
        acceptance: "自动 capture → 等蒸馏轮次完成 → 绿（extracted 仅为观测值）",
      });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.post("/api/providers/:name/activate", (req, res) => {
    let target: string;
    try {
      // 路径参数做白名单校验：必须是 yaml 中已存在的厂商
      const y = readView();
      const p = y.providers.find((x) => x.name === req.params.name);
      if (!p) return res.status(404).json({ error: providerMissingHint(y, req.params.name) });
      target = p.name;
    } catch (e) {
      return res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
    // 并发互斥：切换会写 yaml 并停拉网关，与另一个切换/重启并行执行会互相打杀
    // （并行写 yaml + 互杀对方拉起的进程）。已有任务在跑时直接 409。
    for (const r of switchRuns.values()) {
      if (r.state === "running") {
        return res.status(409).json({ error: `已有切换任务进行中（→ ${r.target}），请等待完成后再试` });
      }
    }
    for (const r of restartRuns.values()) {
      if (r.state === "running") {
        return res.status(409).json({ error: "网关重启任务进行中，请等待完成后再试" });
      }
    }
    const id = `sw-${++switchSeq}-${Date.now()}`;
    const processOps = deps.processOps;
    // 先判句柄再登记：否则 500 早退会留下永不终态的 running 条目，被互斥守卫
    // 误判为「任务进行中」（既有顺序缺陷，A1 补守卫时暴露）
    if (!processOps) return res.status(500).json({ error: "进程操作句柄未配置" });
    switchRuns.set(id, { state: "running", target });
    void runSwitch(
      {
        // REQ-2026-002: 暂回退基线 yamlPath——runSwitch 内的 writeActiveProvider
        // 依赖 llm.providers（v3 覆盖层快照虽有空数组但语义待票3参数化）；切厂商
        // 写覆盖层由 /api/llm/switch（writeLlmBlock）完成，验收闭环归票3。
        yamlPath: deps.yamlPath,
        gatewayBaseUrl: deps.gatewayBaseUrl,
        dataDir: deps.dataDir,
        processOps,
        fetchImpl,
        accept: deps.acceptOverride,
        healthPollMs: deps.healthPollMs,
        healthTimeoutMs: deps.healthTimeoutMs,
      },
      target,
    )
      .then((r) => {
        switchRuns.set(id, r);
        trimRuns();
      })
      .catch((e) => {
        // 后台任务异常必须落注册表：unhandled rejection 会直接终止面板进程
        switchRuns.set(id, {
          target,
          state: "red",
          steps: [],
          error: errMsg(e),
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
        });
        trimRuns();
      });
    res.json({ switchId: id, target });
  });

  app.get("/api/switches/:id", (req, res) => {
    const r = switchRuns.get(req.params.id);
    if (!r) return res.status(404).json({ error: "切换任务不存在" });
    res.json(r);
  });

  // 删除厂商条目（activeProvider 删除保护在此收口）
  app.delete("/api/providers/:name", (req, res) => {
    try {
      const y = readView();
      if (y.activeProvider === req.params.name) {
        return res.status(409).json({
          error: `「${req.params.name}」是当前生效厂商，禁止删除。请先切换到其他厂商。`,
        });
      }
      const removed = deleteProvider(writePath, req.params.name);
      if (!removed) return res.status(404).json({ error: `厂商不存在: ${req.params.name}` });
      res.json({ removed: req.params.name });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  // 厂商增改（P3）：POST=新增，PUT=修改既有条目
  const parseProviderBody = (body: unknown): ProviderInput => {
    const b = (body ?? {}) as Record<string, unknown>;
    return {
      name: String(b.name ?? "").trim(),
      baseUrl: String(b.baseUrl ?? "").trim().replace(/\/+$/, ""),
      apiKeyEnv: String(b.apiKeyEnv ?? "").trim(),
      model: String(b.model ?? "").trim(),
      models: Array.isArray(b.models) ? (b.models as unknown[]).map((m) => String(m)) : [],
      disableThinking: typeof b.disableThinking === "boolean" ? (b.disableThinking as boolean) : undefined,
      headers:
        b.headers && typeof b.headers === "object" && !Array.isArray(b.headers)
          ? (Object.fromEntries(Object.entries(b.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)])) as Record<string, string>)
          : undefined,
    };
  };

  app.post("/api/providers", (req, res) => {
    try {
      const input = parseProviderBody(req.body);
      upsertProvider(writePath, input);
      res.status(201).json({ added: input.name });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.put("/api/providers/:name", (req, res) => {
    try {
      const input = parseProviderBody(req.body);
      upsertProvider(writePath, input, req.params.name);
      res.json({ updated: input.name });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  // 测连通 / list-models（P3）：代发 GET {baseUrl}/models。
  // key 从面板进程环境变量（apiKeyEnv 指名）读取——面板必须经 start-panel.bat 启动以继承厂商 env；
  // key 值不落盘、不回显、不写日志，仅作为 Authorization 头发往该厂商自己的 baseUrl。
  const testConnection = async (name: string) => {
    let target: ProviderView;
    try {
      const y = readView();
      const p = y.providers.find((x) => x.name === name);
      // 2026-10-16 审计 P2：v3 形态下曾硬编码「厂商不存在」，与 activate/preview
      // 的 providerMissingHint 不一致——统一给 v3 可操作指引
      if (!p) return { status: 404, body: { error: providerMissingHint(y, name) } };
      target = p;
    } catch (e) {
      return { status: 500, body: { error: e instanceof Error ? e.message : String(e) } };
    }
    const key = resolveKey(target.apiKeyEnv);
    if (!key) {
      return {
        status: 409,
        body: {
          error: `「${target.apiKeyEnv}」的 key 未配置。请在厂商编辑表单的「API Key 值」中填写（面板会安全保存到本地启动脚本，零提交），或确保经 start-panel.bat 启动时该环境变量已注入。`,
        },
      };
    }
    try {
      const res2 = await fetchImpl(`${target.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await res2.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
      if (!res2.ok) {
        return { status: 200, body: { ok: false, httpStatus: res2.status, error: `HTTP ${res2.status}` } };
      }
      const models = (body.data ?? []).map((m) => String(m.id ?? "")).filter(Boolean);
      return { status: 200, body: { ok: true, httpStatus: res2.status, models } };
    } catch (e) {
      return {
        status: 200,
        body: { ok: false, error: e instanceof Error ? e.message : String(e) },
      };
    }
  };

  app.post("/api/providers/:name/test-connection", async (req, res) => {
    const r = await testConnection(req.params.name);
    res.status(r.status).json(r.body);
  });

  // 数据视图（P4）：L3/L2 磁盘直读（只读），L1/L0 搜索 Gateway 透传
  app.get("/api/data/persona", (_req, res) => {
    res.json({ personas: readPersonas(deps.dataDir) });
  });

  app.get("/api/data/scenes", (_req, res) => {
    res.json({ scenes: readScenes(deps.dataDir) });
  });

  // L1/L0 搜索 = 面板侧直读 records / conversations jsonl（结构化、按时间倒序，
  // 见 dataView.searchL1Records / searchL0Records）。此前透传的 Gateway v1
  // /search/* 只返回无时间戳的格式化文本，无法排序且显示为原文块。
  // offset 支持搜索结果分页（2026-09-22：修复"搜索后无分页、limit 之后的匹配不可达"）。
  const localSearchRoute = (
    search: (dataDir: string, query: string, limit: number, offset: number) => { items: unknown[]; total: number },
    enrichSessionTitles?: boolean,
  ) => {
    return (req: express.Request, res: express.Response) => {
      const query = String((req.body as { query?: unknown })?.query ?? "").trim();
      if (!query) return res.status(400).json({ error: "query 必填" });
      const limit = Math.min(Number((req.body as { limit?: unknown })?.limit ?? 20) || 20, 50);
      const rawOffset = Number((req.body as { offset?: unknown })?.offset ?? 0);
      const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.trunc(rawOffset) : 0;
      try {
        const result = search(deps.dataDir, query, limit, offset);
        res.json(enrichSessionTitles ? { ...result, items: annotateSessionTitles(result.items as Array<{ session_id?: string }>) } : result);
      } catch (e) {
        res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
      }
    };
  };
  app.post("/api/data/l1-search", express.json(), localSearchRoute(searchL1Records));
  app.post("/api/data/l0-search", express.json(), localSearchRoute(searchL0Records, true));

  // 手动排空 L1 积压：转调网关 /v2/pipeline/l1/trigger（仅 standalone 生效）。
  // 「未蒸馏」页对每个积压会话调用一次，不等 everyN/idle 阈值立即蒸馏。
  app.post("/api/data/drain-l1", express.json(), async (req, res) => {
    const sessionKey = String((req.body as { session_key?: unknown })?.session_key ?? "").trim();
    if (!sessionKey) return res.status(400).json({ error: "session_key 必填" });
    try {
      res.json(await drainL1(deps.gatewayBaseUrl, sessionKey, fetchImpl));
    } catch (e) {
      res.status(502).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });


  /**
   * 给列表条目注「来源」（ZCode/DSH）。
   * 网关 v2 响应体不含 sessionKey（只有 session_id / 记录 id），故用本地 jsonl 反查：
   *   L1：记录 id → sessionKey（记录级精确）
   *   L0：session_id → 最近一条记录所属 sessionKey（同 sid 跨客户端时取最新的）
   */
  const annotateSources = (
    kind: "l1" | "l0",
    items: Array<Record<string, unknown>>,
  ): Array<Record<string, unknown>> => {
    if (!items.length) return items;
    // 两段式（2026-10-20 P0 修复）：①先用**行内**信息判来源（网关 v2 直传的
    // session_key，或 L0 记录 id 内嵌的 sessionKey）——行级精确，且零 IO；
    // ②仍有缺口的行才去扫本地 jsonl 反查（兜底），且只扫一次。
    // 此前无论行内有没有信息都全量扫 55 个分片（44~54ms/次，6 并发时阻塞事件循环）。
    try {
      if (kind === "l1") {
        applyL1Sources(items);
        const missing = items.filter((it) => !it.source);
        if (missing.length) applyL1Sources(missing, loadL1RecordSources(deps.dataDir));
      } else {
        applyL0Sources(items);
        const missing = items.filter((it) => !it.source);
        if (missing.length) applyL0Sources(missing, loadL0SessionSources(deps.dataDir));
      }
    } catch {
      /* 反查失败：条目不标来源（不拖垮列表） */
    }
    return items;
  };

  // 默认列表（无搜索词时的展示，与 L2/L3 直读行为对齐）：v2 query 端点透传
  const listRoute = (kind: "l1" | "l0") => {
    return async (req: express.Request, res: express.Response) => {
      const b = (req.body ?? {}) as { limit?: unknown; offset?: unknown };
      const limit = Math.min(Number(b.limit ?? 20) || 20, 50);
      const offset = Math.max(Number(b.offset ?? 0) || 0, 0);
      try {
        const r =
          kind === "l1"
            ? await listL1(deps.gatewayBaseUrl, { limit, offset, fetchImpl })
            : await listL0(deps.gatewayBaseUrl, { limit, offset, fetchImpl });
        // L0 默认列表同样注会话名（多线程治理可见性）
        const items =
          kind === "l0"
            ? annotateSessionTitles(r.items as Array<{ session_id?: string }>)
            : r.items;
        // 来源（2026-10-20）：网关 v2 响应体不含 sessionKey → 用本地 jsonl 反查
        //   L1：记录 id → sessionKey（精确）；L0：session_id → 最近一条的 sessionKey。
        res.json({ ...r, items: annotateSources(kind, items) });
      } catch (e) {
        res.status(502).json({ error: e instanceof Error ? e.message : String(e) });
      }
    };
  };

  app.post("/api/data/l1-list", listRoute("l1"));
  app.post("/api/data/l0-list", listRoute("l0"));


  // 拉取厂商模型清单（表单辅助）：key 从面板进程 env（apiKeyEnv 指名）解析，零落盘零回显。
  // 与卡片测连通共享拉取逻辑；不要求厂商已存在于 yaml（新增场景可用）。
  const fetchModelsFromVendor = async (baseUrl: string, apiKeyEnv: string) => {
    const key = resolveKey(apiKeyEnv);
    if (!key) {
      return { status: 409, body: { error: `「${apiKeyEnv}」的 key 未配置。请在厂商编辑表单的「API Key 值」中填写，或确保经 start-panel.bat 启动时该环境变量已注入。` } };
    }
    try {
      const res2 = await fetchImpl(`${baseUrl}/models`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await res2.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
      if (!res2.ok) {
        return { status: 200, body: { ok: false, httpStatus: res2.status, error: `HTTP ${res2.status}` } };
      }
      const models = (body.data ?? []).map((m) => String(m.id ?? "")).filter(Boolean);
      return { status: 200, body: { ok: true, models } };
    } catch (e) {
      return { status: 200, body: { ok: false, error: e instanceof Error ? e.message : String(e) } };
    }
  };

  app.post("/api/models/fetch", async (req, res) => {
    const b = (req.body ?? {}) as { baseUrl?: unknown; apiKeyEnv?: unknown };
    const baseUrl = String(b.baseUrl ?? "").trim().replace(/\/+$/, "");
    const apiKeyEnv = String(b.apiKeyEnv ?? "").trim();
    // 不拦 localhost/私网：本机中转（OmniRoute 等）是面板一等用途；本路由 admin-only，
    // 这里防的是拿 env 名当探针刮任意环境变量值
    if (!/^https?:\/\//.test(baseUrl) || !ENV_NAME_RE.test(apiKeyEnv)) {
      return res.status(400).json({ error: "baseUrl（http/https）与合法 apiKeyEnv（变量名）均必填" });
    }
    const r = await fetchModelsFromVendor(baseUrl, apiKeyEnv);
    res.status(r.status).json(r.body);
  });

  // 保存厂商 key（前端表单「API Key 值」）：写入本地启动脚本 set 行（备份+替换），
  // 并同步面板内存——保存后立即可测连通/拉清单；key 永不回显、不落 yaml、不进 git。
  app.post("/api/keys", (req, res) => {
    const b = (req.body ?? {}) as { apiKeyEnv?: unknown; keyValue?: unknown };
    const apiKeyEnv = String(b.apiKeyEnv ?? "").trim();
    const keyValue = String(b.keyValue ?? "");
    try {
      keyStore.set(apiKeyEnv, keyValue);
      res.json({ stored: apiKeyEnv });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  // ── yaml 备份管理（写路径三保险的备份会随使用累积，这里提供查看与清理）──
  // 2026-10-19 巡检⑬：后缀从纯数字放宽为白名单字符集（字母/数字/下划线/连字符，
  // 无点无斜杠防路径穿越）——语义标签备份（bak-20261015-layers 等）此前不可见
  // 不可清理。排序改按 mtime（混合「纯数字 epoch」与「语义日期」后名字典序失真）。
  // REQ-2026-002: 备份名跟随实际写入目标（覆盖层或基线），两种都认
  // （兼容切换前的历史基线备份）。basename 转义防正则注入。
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const BAK_RE = new RegExp(`^(?:${esc(basename(deps.yamlPath))}|${esc(basename(writePath))})\\.bak-[A-Za-z0-9_-]+$`);
  const listBackups = () =>
    readdirSync(dirname(writePath))
      .filter((f) => BAK_RE.test(f))
      .map((name) => {
        const full = join(dirname(writePath), name);
        const st = statSync(full);
        return { name, size: st.size, mtime: st.mtime.toISOString() };
      })
      .sort((a, b) => b.mtime.localeCompare(a.mtime)); // 新→旧（keep-3 语义正确性依赖此项）

  app.get("/api/backups", (_req, res) => {
    try {
      res.json({ backups: listBackups() });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.delete("/api/backups", (req, res) => {
    try {
      const keep = Math.max(Number(req.query.keep ?? 3) || 3, 0);
      const backups = listBackups();
      const removed = backups.slice(keep).map((b) => b.name);
      for (const name of removed) unlinkSync(join(dirname(writePath), name));
      res.json({ removed, kept: backups.length - removed.length });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.delete("/api/backups/:name", (req, res) => {
    const name = req.params.name;
    if (!BAK_RE.test(name)) {
      return res.status(400).json({ error: `非法备份文件名: ${name}` });
    }
    try {
      unlinkSync(join(dirname(writePath), name));
      res.json({ removed: name });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  // 立即触发蒸馏（不切厂商、不碰进程）：capture 一轮 + 轮询 checkpoint 增量。
  // 后台任务模式（同 switches），前端轮询状态；session 由端点生成便于观察。
  app.post("/api/distill/trigger", (_req, res) => {
    const id = `dt-${++distillSeq}-${Date.now()}`;
    const session = `l0-panel-acc-${Date.now()}`;
    distillRuns.set(id, { state: "running", startedAt: new Date().toISOString() });
    void runAcceptance(deps.gatewayBaseUrl, deps.dataDir, {
      session,
      fetchImpl,
      timeoutMs: deps.acceptanceOpts?.timeoutMs,
      pollMs: deps.acceptanceOpts?.pollMs,
    })
      .then((r) => {
        distillRuns.set(id, { ...r, state: r.ok ? "ok" : "error", startedAt: distillRuns.get(id)?.startedAt ?? new Date().toISOString() });
      })
      .catch((e) => {
        distillRuns.set(id, { ok: false, error: errMsg(e), state: "error", startedAt: distillRuns.get(id)?.startedAt ?? new Date().toISOString() });
      });
    res.json({ distillId: id, state: "running", session });
  });

  app.get("/api/distill/:id", (req, res) => {
    const r = distillRuns.get(req.params.id);
    if (!r) return res.status(404).json({ error: "蒸馏任务不存在" });
    res.json(r);
  });

  // ── 分层配置编辑（#17）：写 llm.layers.lN（三保险），改后需重启 Gateway 生效 ──
  app.put("/api/layers/:layer", (req, res) => {
    const layer = req.params.layer;
    if (layer !== "l1" && layer !== "l2" && layer !== "l3") {
      return res.status(400).json({ error: `非法层名: ${layer}（仅 l1|l2|l3）` });
    }
    // 互斥（2026-10-19 巡检⑩a）：曾是无守卫的写入口——切换/重启进行中保存层配置
    // 会与 runSwitch 并行写 yaml（last-writer-wins 覆盖新厂商配置）并互杀拉起的网关
    for (const r of restartRuns.values()) {
      if (r.state === "running") {
        return res.status(409).json({ error: "网关重启任务已在进行中，请等待完成后再改层配置" });
      }
    }
    for (const r of switchRuns.values()) {
      if (r.state === "running") {
        return res.status(409).json({ error: `切换任务进行中（→ ${r.target}），请等待完成后再改层配置` });
      }
    }
    const b = (req.body ?? {}) as Record<string, unknown>;
    const maxTokens = Number(b.maxTokens);
    if (!Number.isFinite(maxTokens) || maxTokens < 256 || maxTokens > 1_000_000) {
      return res.status(400).json({ error: "maxTokens 须为 256-1000000 的数字" });
    }
    try {
      // 思考等级（2026-10-20）：优先 thinkingLevel；旧三态 disableThinking 兼容
      // （true→disabled / false→enabled / 缺省→default）
      const THINKING_LEVELS = ["default", "disabled", "enabled", "low", "high", "max"];
      let thinkingLevel: string | undefined;
      if (b.thinkingLevel !== undefined && b.thinkingLevel !== null && b.thinkingLevel !== "") {
        const lv = String(b.thinkingLevel);
        if (!THINKING_LEVELS.includes(lv)) {
          return res.status(400).json({ error: `thinkingLevel 非法: ${lv}（可选 ${THINKING_LEVELS.join("/")}）` });
        }
        thinkingLevel = lv;
      } else if (typeof b.disableThinking === "boolean") {
        thinkingLevel = b.disableThinking ? "disabled" : "enabled";
      }
      upsertLayer(writePath, layer, {
        model: String(b.model ?? "").trim(),
        maxTokens,
        thinkingLevel,
      });
      res.json({ updated: layer, needsRestart: true });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  // 独立重启（层配置保存后生效用）：后台任务+轮询，不写 yaml
  app.post("/api/gateway/restart", (_req, res) => {
    if (!deps.processOps) return res.status(500).json({ error: "进程操作句柄未配置" });
    // 互斥：重启与切换都停拉网关，并行会互相打杀（同 activate 的守卫，反向同理）
    for (const r of restartRuns.values()) {
      if (r.state === "running") {
        return res.status(409).json({ error: "网关重启任务已在进行中，请等待完成后再试" });
      }
    }
    for (const r of switchRuns.values()) {
      if (r.state === "running") {
        return res.status(409).json({ error: `切换任务进行中（→ ${r.target}），请勿同时重启网关` });
      }
    }
    const id = `rs-${++restartSeq}-${Date.now()}`;
    restartRuns.set(id, { state: "running", startedAt: new Date().toISOString() });
    void runRestart({
      yamlPath: deps.yamlPath,
      gatewayBaseUrl: deps.gatewayBaseUrl,
      dataDir: deps.dataDir,
      processOps: deps.processOps,
      fetchImpl,
      healthPollMs: deps.healthPollMs,
      healthTimeoutMs: deps.healthTimeoutMs,
    })
      .then((r) => {
        restartRuns.set(id, { state: r.ok ? "ok" : "error", steps: r.steps, startedAt: restartRuns.get(id)?.startedAt ?? new Date().toISOString() });
      })
      .catch((e) => {
        restartRuns.set(id, { state: "error", error: errMsg(e), startedAt: restartRuns.get(id)?.startedAt ?? new Date().toISOString() });
      });
    res.json({ restartId: id, state: "running" });
  });

  app.get("/api/gateway/restart/:id", (req, res) => {
    const r = restartRuns.get(req.params.id);
    if (!r) return res.status(404).json({ error: "重启任务不存在" });
    res.json(r);
  });

  // ── v3 单厂商快捷切换（2026-10-16 方案1）──
  // 目录=面板内置候选（server/vendorCatalog.ts），「切换」=写 yaml llm 块五字段
  // （baseUrl/apiKey/model/providerLabel/headers）+ 后台重启网关。key 走
  // ${apiKeyEnv} 插值，值只在启动件 bat 里；本路由零明文。
  app.get("/api/llm/catalog", (_req, res) => {
    const active = activeCatalogName(deps.yamlPath);
    res.json({
      catalog: getCatalog(),
      active,
    });
  });

  app.post("/api/llm/switch", express.json(), (req, res) => {
    const name = String((req.body as { name?: unknown })?.name ?? "").trim();
    const model = String((req.body as { model?: unknown })?.model ?? "").trim();
    const entry = catalogEntry(name);
    if (!entry) {
      return res.status(400).json({ error: `目录中不存在厂商: ${name}（可选: ${getCatalog().map((v) => v.name).join(", ")}）` });
    }
    // 互斥：写 yaml + 停拉网关，与另一个切换/重启并行会互相打杀（同 activate 守卫）
    for (const r of switchRuns.values()) {
      if (r.state === "running") {
        return res.status(409).json({ error: `切换任务进行中（→ ${r.target}），请等待完成后再试` });
      }
    }
    for (const r of restartRuns.values()) {
      if (r.state === "running") {
        return res.status(409).json({ error: "网关重启任务已在进行中，请等待完成后再试" });
      }
    }
    let layersCleared = false;
    // REQ-2026-003: v3 写策略闭包——显式写覆盖层（writePath），不依赖 runSwitch 的
    // yamlPath 入参；保留层模型清理的吞异常语义。runSwitch 负责重启+验收闭环。
    const writeStrategy = (): void => {
      writeLlmBlock(writePath, {
        baseUrl: entry.baseUrl,
        apiKey: `\${${entry.apiKeyEnv}}`, // ${VAR} 插值形态（非明文 key）
        model: model || entry.model,
        providerLabel: entry.name,
        headers: entry.headers,
        maxConcurrency: entry.maxConcurrency ?? undefined,
      });
      // 旧厂商层 model 残留新厂商侧必 400（2026-10-18 实证）——换厂商全层回落全局
      try {
        clearLayerModels(writePath);
        layersCleared = true;
      } catch {
        /* 清理失败不阻塞切换 */
      }
    };
    // 无 processOps：保留 202 半态（写已落地但无法重启/验收），不调 runSwitch
    const proc = deps.processOps;
    if (!proc) {
      try {
        writeStrategy();
      } catch (e) {
        return res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
      }
      return res.status(202).json({ switched: name, restartId: null, layersCleared, note: "yaml 已写入，但进程操作句柄未配置——请手动重启网关" });
    }
    // 有句柄：全交给 runSwitch（写→停→拉起→等健康→capture→蒸馏→回读），
    // 单一真相源 switchRuns；写失败落 red+步骤详情（前端徽章可读），不在此处双写。
    const id = `sw-${++switchSeq}-${Date.now()}`;
    switchRuns.set(id, { state: "running", target: name });
    void runSwitch(
      {
        yamlPath: writePath,
        gatewayBaseUrl: deps.gatewayBaseUrl,
        dataDir: deps.dataDir,
        processOps: proc,
        fetchImpl,
        accept: deps.acceptOverride ?? ((t: string) => runAcceptance(deps.gatewayBaseUrl, deps.dataDir, {
          fetchImpl,
          timeoutMs: deps.acceptanceOpts?.timeoutMs,
          pollMs: deps.acceptanceOpts?.pollMs,
        })),
        writeStrategy,
        healthPollMs: deps.healthPollMs,
        healthTimeoutMs: deps.healthTimeoutMs,
      },
      name,
    )
      .then((r) => {
        switchRuns.set(id, r);
        trimRuns();
      })
      .catch((e) => {
        // 后台异常必须落注册表：unhandled rejection 会直接终止面板进程
        switchRuns.set(id, {
          target: name,
          state: "red",
          steps: [],
          error: errMsg(e),
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
        });
        trimRuns();
      });
    res.json({ switchId: id, target: name, state: "running", layersCleared });
  });

  // 目录条目测连通（方案1）：代发 GET {baseUrl}/models，key 从面板 env/bat 读取。
  // 与 v2 testConnection 的区别：数据源是 vendorCatalog 而非 yaml providers[]。
  app.post("/api/llm/test", express.json(), async (req, res) => {
    const name = String((req.body as { name?: unknown })?.name ?? "").trim();
    const entry = catalogEntry(name);
    if (!entry) return res.status(400).json({ error: `目录中不存在厂商: ${name}` });
    const key = resolveKey(entry.apiKeyEnv);
    if (!key) {
      return res.status(200).json({ ok: false, error: `「${entry.apiKeyEnv}」的 key 未配置（须确保经 start-panel.bat 启动时已注入）` });
    }
    try {
      const r2 = await fetchImpl(`${entry.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await r2.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
      if (!r2.ok) return res.json({ ok: false, httpStatus: r2.status, error: `HTTP ${r2.status}` });
      const models = (body.data ?? []).map((m) => String(m.id ?? "")).filter(Boolean);
      // live 模型清单落目录（审计 P1-3）：内置预设静态少数、自建条目恒空——
      // 测连通是唯一拿到真实清单的时刻，顺手持久化；失败不影响测连通结果
      if (models.length > 0) {
        try {
          updateCatalogModels(name, models);
        } catch {
          /* 目录写不进（如只读盘）不阻塞 */
        }
      }
      res.json({ ok: true, httpStatus: r2.status, models });
    } catch (e) {
      res.json({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });

  // 目录新增厂商（方案1 增补：用户通过面板追加候选；写 overrides JSON 重启不丢）
  app.post("/api/llm/catalog", express.json(), (req, res) => {
    try {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const name = String(b.name ?? "").trim();
      const baseUrl = String(b.baseUrl ?? "").trim().replace(/\/+$/, "");
      const apiKeyEnv = String(b.apiKeyEnv ?? "").trim();
      const model = String(b.model ?? "").trim();
      if (!name || !baseUrl || !apiKeyEnv || !model) {
        return res.status(400).json({ error: "name/baseUrl/apiKeyEnv/model 均必填" });
      }
      const headers = b.headers && typeof b.headers === "object" && !Array.isArray(b.headers)
        ? Object.fromEntries(Object.entries(b.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
        : undefined;
      let maxConcurrency: number | undefined;
      if (b.maxConcurrency !== undefined && b.maxConcurrency !== null && b.maxConcurrency !== "") {
        maxConcurrency = Number(b.maxConcurrency);
        if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 64) {
          return res.status(400).json({ error: "maxConcurrency 须为 1-64 的整数" });
        }
      }
      addCatalogVendor({ name, baseUrl, apiKeyEnv, model, headers, maxConcurrency, models: Array.isArray(b.models) ? (b.models as unknown[]).map(String) : [] });
      res.status(201).json({ added: name });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  // 目录删除用户追加条目（内置预设不可删）
  app.delete("/api/llm/catalog/:name", (req, res) => {
    const removed = removeCatalogVendor(req.params.name);
    if (!removed) return res.status(404).json({ error: `「${req.params.name}」不存在或为内置预设（不可删）` });
    res.json({ removed: req.params.name });
  });

  // 编辑目录条目（2026-10-18 用户需求：未切换的厂商也要有「编」）——只改目录
  // 预设（下次切换写入 yaml 的值），不动在役配置、不重启网关。name 是主键不可改。
  app.put("/api/llm/catalog/:name", express.json(), (req, res) => {
    try {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      if (b.baseUrl !== undefined) {
        const baseUrl = String(b.baseUrl).trim().replace(/\/+$/, "");
        if (!baseUrl) return res.status(400).json({ error: "baseUrl 不能为空" });
        patch.baseUrl = baseUrl;
      }
      if (b.apiKeyEnv !== undefined) {
        const apiKeyEnv = String(b.apiKeyEnv).trim();
        if (!ENV_NAME_RE.test(apiKeyEnv)) return res.status(400).json({ error: "apiKeyEnv 须为合法环境变量名" });
        patch.apiKeyEnv = apiKeyEnv;
      }
      if (b.model !== undefined) {
        const model = String(b.model).trim();
        if (!model) return res.status(400).json({ error: "model 不能为空" });
        patch.model = model;
      }
      if (b.note !== undefined) patch.note = String(b.note).trim() || undefined;
      if (b.models !== undefined) patch.models = Array.isArray(b.models) ? (b.models as unknown[]).map(String) : [];
      if (b.headers !== undefined) {
        patch.headers = b.headers && typeof b.headers === "object" && !Array.isArray(b.headers)
          ? Object.fromEntries(Object.entries(b.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
          : undefined;
      }
      // 并发上限：未带=保留现值；null/空串=显式清除条目级设定（存 null 标记，
      // 字段级合并下压过内置预设值；存 undefined 会被 JSON.stringify 丢弃）
      if (b.maxConcurrency !== undefined) {
        if (b.maxConcurrency === null || b.maxConcurrency === "") {
          patch.maxConcurrency = null;
        } else {
          const mc = Number(b.maxConcurrency);
          if (!Number.isInteger(mc) || mc < 1 || mc > 64) {
            return res.status(400).json({ error: "maxConcurrency 须为 1-64 的整数" });
          }
          patch.maxConcurrency = mc;
        }
      }
      updateCatalogEntry(req.params.name, patch);
      res.json({ updated: req.params.name });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  // 编辑当前生效厂商的各参数（方案1 增补）：就地改写 yaml llm 块 + 后台重启。
  // 与 POST /api/llm/switch 的区别：switch 按目录条目名查预设值整体写入；
  // 本端点接收调用方给的各参数直接写入——支持「在当前厂商上微调 model/baseUrl」。
  app.put("/api/llm/current", express.json(), (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const baseUrl = String(b.baseUrl ?? "").trim().replace(/\/+$/, "");
    const model = String(b.model ?? "").trim();
    const providerLabel = String(b.providerLabel ?? "").trim();
    if (!baseUrl || !model) {
      return res.status(400).json({ error: "baseUrl/model 均必填" });
    }
    // apiKey 编辑表单不传 → 保留 yaml 里的现有 ${VAR} 插值不变
    // 传了非空值 → 覆盖（如切厂商时传新 ${VAR}）
    const apiKey = String(b.apiKey ?? "").trim() || readLlmApiKey(writePath) || readLlmApiKey(deps.yamlPath);
    if (!apiKey) {
      return res.status(400).json({ error: "apiKey 必填（传 ${VAR} 插值形态）" });
    }
    // REQ-2026-002 安全：拒绝明文 key 落盘——只接受 ${VAR} 插值形态（NEW-API key 零落盘红线）
    if (!/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(apiKey)) {
      return res.status(400).json({ error: "apiKey 须为 ${VAR} 插值形态（不接受明文直接落盘）" });
    }
    for (const r of switchRuns.values()) {
      if (r.state === "running") return res.status(409).json({ error: "切换任务进行中，请等待完成后再试" });
    }
    for (const r of restartRuns.values()) {
      if (r.state === "running") return res.status(409).json({ error: "网关重启任务已在进行中，请等待完成后再试" });
    }
    // headers 语义（2026-10-16 审计 P1-1）：请求带了（含空对象=显式清空）→ 按请求写；
    // 未带 → 保留 yaml 现值。曾 undefined 直接写 writeLlmBlock（其缺省=删键），
    // opencode-go 的 x-opencode-session 专项头被「编」一下就抹掉，网关调用 400。
    const headers =
      b.headers !== undefined && typeof b.headers === "object" && !Array.isArray(b.headers)
        ? Object.fromEntries(Object.entries(b.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
        : (readLlmHeaders(writePath) ?? readLlmHeaders(deps.yamlPath));
    // 并发上限（2026-10-18 按厂商并发）：未带=保留现值；带了须为 1-64 整数
    let maxConcurrency: number | undefined;
    if (b.maxConcurrency !== undefined && b.maxConcurrency !== null && b.maxConcurrency !== "") {
      maxConcurrency = Number(b.maxConcurrency);
      if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 64) {
        return res.status(400).json({ error: "maxConcurrency 须为 1-64 的整数" });
      }
    }
    try {
      writeLlmBlock(writePath, { baseUrl, apiKey, model, providerLabel: providerLabel || "custom", headers, maxConcurrency });
    } catch (e) {
      return res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
    const proc = deps.processOps;
    if (!proc) {
      return res.status(202).json({ updated: true, restartId: null, note: "yaml 已写入，但进程操作句柄未配置——请手动重启网关" });
    }
    const id = `rs-${++restartSeq}-${Date.now()}`;
    restartRuns.set(id, { state: "running", startedAt: new Date().toISOString() });
    void runRestart({
      yamlPath: deps.yamlPath,
      gatewayBaseUrl: deps.gatewayBaseUrl,
      dataDir: deps.dataDir,
      processOps: proc,
      fetchImpl,
      healthPollMs: deps.healthPollMs,
      healthTimeoutMs: deps.healthTimeoutMs,
    })
      .then((r) => {
        restartRuns.set(id, { state: r.ok ? "ok" : "error", steps: r.steps, startedAt: restartRuns.get(id)?.startedAt ?? new Date().toISOString() });
      })
      .catch((e) => {
        restartRuns.set(id, { state: "error", error: errMsg(e), startedAt: restartRuns.get(id)?.startedAt ?? new Date().toISOString() });
      });
    res.json({ updated: true, restartId: id });
  });

  // 未蒸馏明细（总览卡片「未蒸馏积压」点击展开）：磁盘直读，只读
  app.get("/api/data/pending-detail", (_req, res) => {
    let everyN = 5;
    try {
      everyN = readView().everyNConversations;
    } catch {
      /* yaml 读不到用默认值 */
    }
    const r = computePendingRows(deps.dataDir, everyN, readCheckpoint(deps.dataDir), true);
    // 行注会话名（多线程治理可见性）：sessionId→title，库里无此 id 不注
    const titles = loadSessionTitles(sessionDbPath);
    if (titles.size) {
      for (const s of r.sessions) {
        for (const row of s.rows) {
          if (row.sessionId) {
            const t = titles.get(row.sessionId);
            if (t) row.sessionTitle = t;
          }
        }
      }
    }
    res.json({ total: r.total, everyN, sessions: r.sessions });
  });

  // 蒸馏轮次历史 + L1 死信 + worker 计数（2026-10-09 事故驱动：失败/停摆此前面板不可见）。
  // 轮次来自 out/err 日志尾解析；worker 计数来自网关 /health（不在线时缺省，不阻塞列表）。
  app.get("/api/data/distill-rounds", async (_req, res) => {
    let worker: Record<string, number> | null = null;
    let startedAtIso: string | undefined;
    try {
      const h = await fetchImpl(`${deps.gatewayBaseUrl}/health`);
      const j = (await h.json()) as { uptime?: number; services?: { pipelineWorker?: Record<string, number> } };
      const w = j?.services?.pipelineWorker;
      if (w) {
        worker = {
          tasksFailed: Number(w.tasksFailed ?? 0),
          tasksRetried: Number(w.tasksRetried ?? 0),
          tasksDeadLettered: Number(w.tasksDeadLettered ?? 0),
          lockConflicts: Number(w.lockConflicts ?? 0),
        };
      }
      // 网关本次启动时间（uptime 反推）：死信按它分「本次启动 / 历史残留」
      if (typeof j?.uptime === "number" && j.uptime > 0) {
        startedAtIso = new Date(Date.now() - j.uptime * 1000).toISOString();
      }
    } catch {
      /* 网关不在线：轮次/死信仍返回（本地文件），计数缺省 */
    }
    // 轮次窗口：2026-10-14 用户要求显示 10 轮（10-13 曾误改为 5——那个「5 轮」
    // 指的是未蒸馏页的 everyN 触发阈值，不是本页；死信列表仍 20 条不变）
    const r = readRecentRounds(deps.logOutPath, deps.logErrPath, 512 * 1024, 10, startedAtIso);
    // 行注会话名（2026-10-13 用户要求「会话 id 翻译为会话名」，与 L0 记录同款）：
    // session 值为 sid 时→title；sessionKey（zcode-default）或库里无此 id 时不注，原样显示
    const titles = loadSessionTitles(sessionDbPath);
    if (titles.size) {
      for (const round of r.rounds) {
        const t = titles.get(round.session);
        if (t) round.sessionTitle = t;
      }
      for (const d of r.deadLetters) {
        const t = titles.get(d.session);
        if (t) d.sessionTitle = t;
      }
    }
    // 来源（2026-10-20 用户要求「蒸馏记录加来源，如 ZCode/DSH」）：日志里的
    // sessionKey（zcode-default / deepseek-harness）即来源客户端，映射成显示名。
    for (const round of r.rounds) round.sourceLabel = sourceLabel(round.source);
    for (const d of r.deadLetters) d.sourceLabel = sourceLabel(d.source);
    // 分层错误（2026-10-21 用户需求「L2/L3 的错误也要显示」）：同款来源与会话名注显
    for (const l of r.layerErrors) {
      for (const e of l.entries) {
        // 无来源的条目（worker 失败行本身不带 sessionKey）**不注占位符**——否则行首出现「· —」
        e.sourceLabel = e.source ? sourceLabel(e.source) : undefined;
        // 会话名：优先用失败消息后缀里的 session=（那条出错会话的 id），
        // 退而用死信转储的 session_id（client key）。
        const sidForTitle = e.sid ?? (e.session && e.session !== "zcode-default" ? e.session : undefined);
        if (sidForTitle) {
          const t = titles.get(sidForTitle);
          if (t) e.sessionTitle = t;
        } else if (e.session) {
          const t = titles.get(e.session);
          if (t) e.sessionTitle = t;
        }
      }
    }
    // 非 ZCode 客户端（如 DSH）的会话不在 ZCode 的 session 表里 → 用 TDAI 自己的
    // L0 记录兜底：取该会话「首条用户消息」当会话名（与聊天类客户端的自动标题同源）。
    // L0 会话名兜底：只有「行内 session 是 sid」的轮次才查（完成行带 sid=）；
    // 延后/空产出的轮次 session 里存的是 sessionKey 本身，复合键必然失配（2026-10-20 修）。
    const l0Titles = loadL0SessionTitles(deps.dataDir);
    if (l0Titles.size) {
      for (const round of r.rounds) {
        if (round.sessionTitle) continue;
        if (!round.source || round.source === round.session) continue; // session 是 sessionKey 的行不查
        const t = l0Titles.get(l0TitleKey(round.source, round.session));
        if (t) round.sessionTitle = t;
      }
    }
    res.json({ ...r, worker });
  });

  // 最近蒸馏产出明细（总览卡片「最近蒸馏 extracted」点击展开）：
  // 读日志最近一条 Extraction complete 的时间戳，转 UTC 后作为 atomic/query 的 time_start 过滤。
  app.get("/api/data/last-distill-items", async (_req, res) => {
    const last = readLastDistill(deps.logOutPath);
    if (!last) {
      return res.json({ ok: false, reason: "日志尾部未见蒸馏记录（可能已滚动或从未运行）" });
    }
    // 时间窗回退 10s 余量：记忆 created_at 是提取开始时刻，早于日志的完成时刻
    const timeStart = new Date(Date.parse(last.at) - 10_000).toISOString();
    try {
      const r = await listL1(deps.gatewayBaseUrl, { limit: 50, offset: 0, timeStart, fetchImpl });
      // 双保险：time_start 过滤 + 客户端再过滤（防网关侧静默剥离过滤字段），余量同上
      const windowStart = new Date(Date.parse(last.at) - 10_000).toISOString();
      const items = r.items.filter((it) => {
        const t = String(it.created_at ?? it.updated_at ?? "");
        return !t || t >= windowStart;
      });
      // 来源（2026-10-20）：网关 v2 响应体不含 sessionKey → 本地 records 反查
      applyL1Sources(items, loadL1RecordSources(deps.dataDir));
      res.json({ ok: true, extracted: last.extracted, stored: last.stored, at: last.at, emptyReason: last.reason, items, total: items.length });
    } catch (e) {
      res.status(502).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  // ── 判定审计（票13，2026-10-24）：L1 查重「合并/更新决策」误合观测前端化 ──
  // 数据源＝当前 gateway.out/.err 尾部窗口（票11 锚点，只读当前文件不跨轮转拼接）
  // + records jsonl（来源反查）。来源标注：L1 记录 id → sessionKey（记录级精确）。
  app.get("/api/data/decision-audit", (_req, res) => {
    try {
      const r = readDecisionAudit(deps.logOutPath, deps.logErrPath);
      // 来源注显：流水行与指纹拦截行都带 record id，可用 L1 库反查 sessionKey；
      // fallback 事件无 id 不注（不注占位符，与层错误区同一姿态）。
      const sources = loadL1RecordSources(deps.dataDir);
      for (const e of r.entries) {
        // 票20：锚点直带优先（新格式行），反查仅兜底旧格式行
        const k = e.source ? undefined : sources.get(e.recordId);
        if (k) {
          e.source = k;
          e.sourceLabel = sourceLabel(k);
        }
      }
      for (const i of r.incidents) {
        // 票20：同上；指纹行反查系死路径（被拦截记录不在库），仅对旧格式行无害保留
        const k = i.source || !i.recordId ? undefined : sources.get(i.recordId);
        if (k) {
          i.source = k;
          i.sourceLabel = sourceLabel(k);
        }
      }
      // 2026-10-28（用户令「把会话id进行翻译」）：sessionId → 会话名，与蒸馏/未蒸馏
      // 页同源（ZCode session 表）。库里无此 id 不注，前端按裸 id 降级展示。
      const auditTitles = loadSessionTitles(sessionDbPath);
      annotateDecisionTitles(r.entries, auditTitles);
      annotateDecisionTitles(r.incidents, auditTitles);
      res.json(r);
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  // ── 记忆观测台（2026-10-30）：L2 治理指标聚合（读取预算/影子缓存/写侧帽/no-op/撞顶/快照/失败分类）──
  // 数据源与判定审计同（gateway.out/.err 尾部窗口）+ 场景快照目录（文件态）。
  // admin 门：不在 PUBLIC_API 白名单 → 走 isAdminReq 默认拦截。
  app.get("/api/ops/l2", (_req, res) => {
    try {
      // 尾窗只读一次，指标解析与趋势/24h 聚合共用同一文本（2026-11-04 批1）
      const outText = readLogTail(deps.logOutPath ?? "", OPS_TAIL_BYTES);
      const errText = readLogTail(deps.logErrPath ?? "", OPS_TAIL_BYTES);
      const ops = parseOpsFromLogs(outText, errText);
      const trends = parseOpsTrends(outText, errText);
      // 写侧硬帽=唯一事实源（yaml memory.persona.sceneCharCap），前端不再写死 32K
      const sceneCharCap = readSceneCharCap(deps.yamlPath);
      // 快照态（文件系统，best-effort）
      const profDir = join(deps.dataDir, "profiles", "team%3Adefault%7Cagent%3Adefault");
      const snapDir = join(profDir, ".backup", "scene_blocks");
      const metaDir = join(profDir, ".backup", "profile_meta");
      let snapshots: { sceneCount: number; metaCount: number } = { sceneCount: 0, metaCount: 0 };
      try {
        snapshots = {
          sceneCount: readdirSync(snapDir).filter((f) => !f.startsWith(".")).length,
          metaCount: (() => {
            try {
              return readdirSync(metaDir).length;
            } catch {
              return 0;
            }
          })(),
        };
      } catch {
        /* 快照目录不存在=尚未产生 */
      }
      const anchors = readAnchorWatch(deps.dataDir);
      // 场景帽余量（chars=content.length 口径与网关帽判定同源；目录缺失 → null）
      const sceneFiles = readSceneFiles(join(profDir, "scene_blocks"), sceneCharCap);
      // 全局体检（规则表 v2，规则集中在 computeHealth 一处）
      const health = computeHealth({
        capRejections24h: trends.capRejections24h,
        anchorsLatestLost: anchors.latestLost,
        l2Failures24h: trends.l2Failures24h,
        l2FailureKinds24h: trends.l2FailureKinds24h, // issue #1 票2：健康卡主因接线（必要步骤）
        sceneFiles,
        noop24h: trends.noop24h,
        l2Runs24h: trends.l2Runs24h,
        failopen24h: trends.failopen24h,
        readEvents24h: trends.readEvents24h,
        overRun24h: trends.overRun24h,
        iterationCapWarn24h: trends.iterationCapWarn24h,
      });
      res.json({
        ...ops,
        caps: { sceneCharCap },
        snapshots,
        anchors,
        // ── 批1 新增字段（旧字段零改动）：趋势小时桶/场景帽余量/全局体检/近 24h L2 失败 ──
        trends,
        sceneFiles,
        health,
        l2Failures24h: trends.l2Failures24h,
        // issue #1 票1：L2 蒸馏失败分类 + 脱敏样本（顶层，供前端 OpsL2 与 computeHealth 同源）
        l2FailureKinds24h: trends.l2FailureKinds24h,
        l2FailureSamples: trends.l2FailureSamples,
      });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  // 展开对比的库查询：按 id 批量取 L1 记录现内容（records jsonl 记录流最新版本）。
  // 查不到的 id 缺席结果 → 前端标注「已合并删除·待快照回查」（快照回查票12 后接入）。
  app.post("/api/data/l1-by-ids", express.json(), (req, res) => {
    const raw = (req.body as { ids?: unknown })?.ids;
    if (!Array.isArray(raw)) return res.status(400).json({ error: "ids 必须为数组" });
    const ids = raw.map((x) => String(x).trim()).filter(Boolean).slice(0, 50);
    try {
      const items = readL1ByIds(deps.dataDir, ids);
      res.json({ items });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.get("/api/overview", async (req, res) => {
    const [health, lastDistill, pipeline] = await Promise.all([
      checkHealth(deps.gatewayBaseUrl, fetchImpl),
      Promise.resolve(readLastDistill(deps.logOutPath)),
      readPipelineStats(deps.gatewayBaseUrl, deps.dataDir, fetchImpl, deps.yamlPath),
    ]);
    let provider: { active: string; model: string } = { active: "", model: "" };
    let everyN = 5;
    let configError: string | undefined;
    try {
      const y = readView();
      everyN = y.everyNConversations;
      // 当前厂商取合成视图（v2 命中 activeProvider / v3 单厂商由 llm 块合成）——
      // 2026-10-16 前直接读 y.activeProvider，v3 yaml 无该键导致总览卡显示「—」
      provider = { active: y.current.name, model: y.current.model };
    } catch (e) {
      configError = e instanceof Error ? e.message : String(e);
    }
    const pending = computePending(deps.dataDir, everyN);
    res.json({
      gateway: health,
      provider,
      lastDistill,
      pending,
      pipeline,
      // 游客侧只回布尔：错误消息可能含 yaml 绝对路径（如 ENOENT）
      configError: isAdminReq(req) ? configError : configError ? true : undefined,
      generatedAt: new Date().toISOString(),
    });
  });

  // 角色认证路由
  app.post("/api/auth/login", (req, res) => {
    if (!auth) return res.status(501).json({ ok: false, error: "认证未启用" });
    if (Date.now() < loginFails.lockedUntil) {
      return res.status(429).json({ ok: false, error: "尝试过于频繁，请稍后再试" });
    }
    const token = String(((req.body ?? {}) as { token?: unknown }).token ?? "");
    const sid = auth.login(token);
    if (!sid) {
      loginFails.count += 1;
      if (loginFails.count >= 5) loginFails.lockedUntil = Date.now() + 60_000;
      return res.status(401).json({ ok: false, error: "口令错误" });
    }
    loginFails.count = 0;
    res.setHeader("Set-Cookie", `console_session=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=7776000`);
    res.json({ ok: true, role: "admin" });
  });
  app.post("/api/auth/logout", (req, res) => {
    const raw = req.headers.cookie;
    let sid = "";
    for (const part of (raw ?? "").split(";")) {
      const [k, ...rest] = part.trim().split("=");
      if (k === "console_session") sid = rest.join("=");
    }
    if (auth) auth.logout(sid);
    res.setHeader("Set-Cookie", "console_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
    res.json({ ok: true });
  });
  app.get("/api/auth/me", (req, res) => {
    res.json({ role: isAdminReq(req) ? "admin" : "guest" });
  });
  // 修改管理口令（仅 admin 会话）：新口令至少 6 位
  app.put("/api/auth/token", (req, res) => {
    if (!isAdminReq(req)) return res.status(403).json({ ok: false, error: "需要管理员权限" });
    if (!auth) return res.status(501).json({ ok: false, error: "认证未启用" });
    const newToken = String((((req.body ?? {}) as { newToken?: unknown }).newToken ?? "") as string).trim();
    if (newToken.length < 6) return res.status(400).json({ ok: false, error: "新口令至少 6 位" });
    auth.setAdminToken(newToken);
    res.json({ ok: true });
  });

  app.get("/api/logs/:kind", (req, res) => {
    const path = req.params.kind === "err" ? (deps.logErrPath ?? "") : deps.logOutPath;
    // ?tail= 自定义尾部字节（4KB-1MB，缺省 16KB）：日志窗搜索/排障用
    const raw = Number(req.query.tail);
    const tail = Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 4096), 1024 * 1024) : 16 * 1024;
    res.type("text/plain").send(readLogTail(path, tail));
  });

  // 统一错误中间件：Express 5 把 async 路由的 reject 与 body-parser 错误送到这里；
  // 响应体一律脱敏（堆栈/绝对路径只进进程日志，不回客户端——finalhandler 会把
  // 堆栈写进响应，必须截在它前面）
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error("[panel] 路由未捕获异常:", err);
      if (res.headersSent) return;
      const status = (err as { status?: unknown } | null)?.status;
      if (typeof status === "number" && status >= 400 && status < 500) {
        res.status(status).json({ error: "请求无法解析" });
        return;
      }
      res.status(500).json({ error: "服务器内部错误" });
    },
  );

  return app;
}

function trimRuns() {
  const keys = [...switchRuns.keys()];
  while (keys.length > 10) {
    const k = keys.shift();
    if (k) switchRuns.delete(k);
  }
}

// Document 模式删除 providers[] 中指定条目（注释保真；备份+回读校验同写路径）
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import { parseDocument } from "yaml";

function deleteProvider(yamlPath: string, name: string): boolean {
  const original = readFileSync(yamlPath, "utf-8");
  const doc = parseDocument(original);
  if (doc.errors.length > 0) {
    throw new Error(`yaml 解析失败: ${doc.errors.map(String).join("; ")}`);
  }
  const seq = doc.getIn(["llm", "providers"]) as
    | { items: Array<{ get?: (k: string) => unknown }>; delete: (i: number) => boolean }
    | undefined;
  if (!seq) return false;
  const idx = seq.items.findIndex((p) => String(p.get?.("name") ?? "") === name);
  if (idx < 0) return false;
  seq.delete(idx);

  const backupPath = join(dirname(yamlPath), `tdai-gateway.yaml.bak-${Date.now()}`);
  copyFileSync(yamlPath, backupPath);
  writeFileSync(yamlPath, doc.toString(), "utf-8");
  try {
    const verify = parseDocument(readFileSync(yamlPath, "utf-8"));
    if (verify.errors.length > 0) throw new Error(verify.errors.map(String).join("; "));
    const v = verify.toJS() as { llm?: { providers?: Array<{ name: string }> } };
    if ((v.llm?.providers ?? []).some((p) => p.name === name)) {
      throw new Error("回读校验不符: 条目仍存在");
    }
  } catch (e) {
    writeFileSync(yamlPath, original, "utf-8");
    throw new Error(`yaml 删除校验失败（已回滚）: ${e instanceof Error ? e.message : String(e)}`);
  }
  return true;
}