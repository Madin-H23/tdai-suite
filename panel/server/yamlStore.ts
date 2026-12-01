// tdai-gateway.yaml 读写（yaml 唯一事实源的图形编辑边界）。
// 写路径三保险（票 #9）：写入前备份（带时间戳）→ Document 模式改值（注释保真）→ 回读 parse 校验。
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseDocument } from "yaml";

export interface ProviderView {
  name: string;
  baseUrl: string;
  apiKeyEnv: string;
  model: string;
  models: string[];
  disableThinking?: boolean;
  extraHeaders?: Record<string, string>;
}

export interface LayerRaw {
  model?: string;
  maxTokens?: number;
  /** 旧三态（2026-10-20 起由 thinkingLevel 取代，读仍兼容） */
  disableThinking?: boolean;
  /** 思考等级（2026-10-20 用户需求：思考改按等级） */
  thinkingLevel?: string;
}

export interface GatewayYamlView {
  activeProvider: string;
  maxTokens?: number;
  /** llm.maxConcurrency 并发闸门上限（缺省=网关不限；面板按厂商并发功能展示/编辑用） */
  maxConcurrency?: number;
  providers: ProviderView[];
  everyNConversations: number;
  /** llm.layers 原始覆盖（l1/l2/l3），未配置的字段回落全局值——合并逻辑在调用方 */
  layers: { l1: LayerRaw; l2: LayerRaw; l3: LayerRaw };
  /**
   * 当前生效厂商的合成视图（2026-10-16，修 v3 下面板「ACTIVE PROVIDER」空显示）：
   * v2 形态（activeProvider+providers[]）取命中项；v3 单厂商形态（无 providers/
   * activeProvider，只有 llm.providerLabel/model/baseUrl/apiKey）由 llm 块合成——
   * 总览卡与 /api/config 消费它，v3 下不再显示「—」。
   */
  current: {
    name: string;
    model: string;
    baseUrl: string;
    apiKeyEnv: string;
    /** llm.headers 现值（v3 专项请求头；v2 取命中条目 extra.headers）——编辑表单预填用 */
    headers?: Record<string, string>;
  };
}

/** 场景块上限缺省值——与 MemoryCore src/config.ts persona.maxScenes ?? 15 同口径 */
export const DEFAULT_SCENE_MAX = 15;

/**
 * 读 memory.persona.maxScenes（场景块上限，缺省 15）。
 * 面板活地图 L2 的「N/M 已满/临近上限」显示与预警门槛以它为准——2026-10-16 前
 * 面板硬编码 15，yaml 早改成 20 后面板仍误报「15/15 已满」（网关日志实证运行值
 * maxScenes=20、磁盘 15 个场景文件，实际还有 5 个余量）。解析失败抛错，调用方兜底。
 */
export function readSceneMax(yamlPath: string): number {
  const doc = parseDocument(readFileSync(yamlPath, "utf-8"));
  if (doc.errors.length > 0) {
    throw new Error(`yaml 解析失败: ${doc.errors.map(String).join("; ")}`);
  }
  const memory = (doc.toJS().memory as Record<string, unknown> | undefined) ?? {};
  const persona = (memory.persona as Record<string, unknown> | undefined) ?? {};
  const n = persona.maxScenes;
  return typeof n === "number" && Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_SCENE_MAX;
}

/** 写侧硬帽代码默认（v3 config.ts:790 `?? 32_000`；yaml 显式值优先）。 */
export const DEFAULT_SCENE_CHAR_CAP = 32_000;

/**
 * 读 memory.persona.sceneCharCap（写侧硬帽，字符数）。
 *
 * 面板曾把「32K」写死在文案里，与 yaml 实际值（现役 300000）脱节——
 * 「显示 32K、实际 300K」属误导性只读展示。此函数让 UI 消费唯一事实源。
 * 解析失败/缺失 → 代码默认 32000（与网关 parseConfig 一致）。
 */
export function readSceneCharCap(yamlPath: string): number {
  try {
    const doc = parseDocument(readFileSync(yamlPath, "utf-8"));
    if (doc.errors.length > 0) return DEFAULT_SCENE_CHAR_CAP;
    const memory = (doc.toJS().memory as Record<string, unknown> | undefined) ?? {};
    const persona = (memory.persona as Record<string, unknown> | undefined) ?? {};
    const n = persona.sceneCharCap;
    return typeof n === "number" && Number.isFinite(n) && n > 0
      ? Math.floor(n)
      : DEFAULT_SCENE_CHAR_CAP;
  } catch {
    return DEFAULT_SCENE_CHAR_CAP;
  }
}

/**
 * REQ-2026-002: 从已解析的 llm/memory 对象构造视图——供基线单文件与
 * 「基线+覆盖层」合成文档共用（readGatewayYaml 与 runtimeConfig 合成视图）。
 */
export function buildGatewayView(
  llm: Record<string, unknown>,
  memory: Record<string, unknown>,
): GatewayYamlView {
  const providersRaw = (llm.providers as Array<Record<string, unknown>>) ?? [];
  const providers: ProviderView[] = providersRaw.map((p) => {
    const extra = (p.extra as Record<string, unknown> | undefined) ?? {};
    const headers = (extra.headers as Record<string, string> | undefined) ?? undefined;
    return {
      name: String(p.name),
      baseUrl: String(p.baseUrl ?? ""),
      apiKeyEnv: String(p.apiKeyEnv ?? ""),
      model: String(p.model ?? ""),
      models: ((p.models as string[] | undefined) ?? []).map(String),
      disableThinking:
        typeof extra.disableThinking === "boolean" ? (extra.disableThinking as boolean) : undefined,
      extraHeaders: headers,
    };
  });
  const pipeline = (memory.pipeline as Record<string, unknown> | undefined) ?? {};
  const layersRaw = (llm.layers as Record<string, Record<string, unknown>> | undefined) ?? {};
  const pickLayer = (k: string): LayerRaw => {
    const l = layersRaw[k] ?? {};
    return {
      model: l.model !== undefined ? String(l.model) : undefined,
      maxTokens: typeof l.maxTokens === "number" ? (l.maxTokens as number) : undefined,
      disableThinking: typeof l.disableThinking === "boolean" ? (l.disableThinking as boolean) : undefined,
      thinkingLevel: typeof l.thinkingLevel === "string" ? (l.thinkingLevel as string) : undefined,
    };
  };
  // 当前生效厂商合成视图：v2 命中 activeProvider；v3 单厂商由 llm 块合成。
  // name 兜底链（2026-10-16 审计 P2-5）：providerLabel 缺失时依次回落
  // baseUrl 主机名、"custom"——否则面板 isV3SingleVendor 判 v2，新增按钮打开
  // v2 表单必 400 死路径。
  const hit = providers.find((p) => p.name === String(llm.activeProvider ?? ""));
  const apiKeyRaw = String(llm.apiKey ?? "");
  const apiKeyEnvFromInterp = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(apiKeyRaw)?.[1] ?? "";
  const headersRaw =
    llm.headers && typeof llm.headers === "object" && !Array.isArray(llm.headers)
      ? Object.fromEntries(Object.entries(llm.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
      : undefined;
  let hostFallback = "";
  try {
    hostFallback = new URL(String(llm.baseUrl ?? "")).hostname;
  } catch {
    /* 非法 URL 留空，走 "custom" */
  }
  const current = hit
    ? { name: hit.name, model: hit.model, baseUrl: hit.baseUrl, apiKeyEnv: hit.apiKeyEnv, headers: hit.extraHeaders }
    : {
        name: String(llm.providerLabel ?? "") || hostFallback || "custom",
        model: String(llm.model ?? ""),
        baseUrl: String(llm.baseUrl ?? ""),
        apiKeyEnv: apiKeyEnvFromInterp,
        headers: headersRaw,
      };
  return {
    activeProvider: String(llm.activeProvider ?? ""),
    maxTokens: typeof llm.maxTokens === "number" ? (llm.maxTokens as number) : undefined,
    maxConcurrency: typeof llm.maxConcurrency === "number" ? (llm.maxConcurrency as number) : undefined,
    providers,
    everyNConversations: Number(pipeline.everyNConversations ?? 5),
    layers: { l1: pickLayer("l1"), l2: pickLayer("l2"), l3: pickLayer("l3") },
    current,
  };
}

/** 从单文件读视图（原有行为，保持不变）。 */
export function readGatewayYaml(yamlPath: string): GatewayYamlView {
  const doc = parseDocument(readFileSync(yamlPath, "utf-8"));
  if (doc.errors.length > 0) {
    throw new Error(`yaml 解析失败: ${doc.errors.map(String).join("; ")}`);
  }
  const root = (doc.toJS() ?? {}) as Record<string, unknown>;
  const llm = root.llm as Record<string, unknown> | undefined;
  if (!llm) throw new Error("yaml 缺少 llm 段");
  const memory = (root.memory as Record<string, unknown> | undefined) ?? {};
  return buildGatewayView(llm, memory);
}

// ── 写路径（三保险）──

export function writeActiveProvider(yamlPath: string, providerName: string): void {
  const original = readFileSync(yamlPath, "utf-8");
  const doc = parseDocument(original);
  if (doc.errors.length > 0) {
    throw new Error(`yaml 解析失败: ${doc.errors.map(String).join("; ")}`);
  }

  // 前置校验：目标厂商必须存在于 providers（fail-fast，不落任何盘上变化）
  // 注意：getIn 返回 YAMLSeq 节点（非 JS 数组），取条目走 items
  const providersNode = doc.getIn(["llm", "providers"]) as
    | { items: Array<{ get?: (k: string) => unknown }> }
    | undefined;
  const names = (providersNode?.items ?? []).map((p) => String(p.get?.("name") ?? ""));
  if (!names.includes(providerName)) {
    throw new Error(`厂商不存在: ${providerName}（现有: ${names.join(", ") || "无"}）`);
  }

  // 第一保险：写入前备份
  const backupPath = join(dirname(yamlPath), `tdai-gateway.yaml.bak-${Date.now()}`);
  copyFileSync(yamlPath, backupPath);

  // 第二保险：Document 模式改值（setIn 在已有键上改值，注释与顺序保真）
  doc.setIn(["llm", "activeProvider"], providerName);
  const updated = doc.toString();

  // 第三保险：写后回读 parse 校验，失败则回滚备份内容
  writeFileSync(yamlPath, updated, "utf-8");
  try {
    const verify = parseDocument(readFileSync(yamlPath, "utf-8"));
    if (verify.errors.length > 0) throw new Error(verify.errors.map(String).join("; "));
    const v = verify.toJS() as { llm?: { activeProvider?: string } };
    if (v.llm?.activeProvider !== providerName) {
      throw new Error(`回读校验不符: activeProvider=${String(v.llm?.activeProvider)}`);
    }
  } catch (e) {
    writeFileSync(yamlPath, original, "utf-8");
    throw new Error(`yaml 写入校验失败（已回滚）: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ── v3 单厂商快捷切换（2026-10-16 方案1）──
// 把目录条目写入 llm 块的 baseUrl/apiKey/model/providerLabel/headers 五处，
// 其余（layers/maxConcurrency/callDeadlineMs 等）原样保留——这是 v3 原生形态
// 的「切厂商」，不引入上游没有的 providers[] 结构。三保险同既有写路径。

export interface LlmBlockInput {
  baseUrl: string;
  apiKey: string; // ${VAR} 插值形态（非明文 key）
  model: string;
  providerLabel: string;
  headers?: Record<string, string>;
  /**
   * 并发闸门上限（llm.maxConcurrency）。缺省=保留 yaml 现值；给定正整数=
   * 覆盖（目录条目可带 per-厂商上限，切换时随条目生效——2026-10-18 用户
   * 需求「按厂商设定并发」；网关闸门按 baseUrl 分桶+单厂商在役，条目级
   * 值即 per-厂商值）。
   */
  maxConcurrency?: number;
}

/** 读 yaml llm 块当前的 apiKey（${VAR} 插值形态），解析失败返回空串。 */
export function readLlmApiKey(yamlPath: string): string {
  try {
    const doc = parseDocument(readFileSync(yamlPath, "utf-8"));
    if (doc.errors.length > 0) return "";
    const llm = (doc.toJS() as { llm?: Record<string, unknown> }).llm;
    return String(llm?.apiKey ?? "");
  } catch {
    return "";
  }
}

/**
 * 读 yaml llm.headers 现值（专项请求头，如 opencode-go 的 x-opencode-session）。
 * 编辑当前厂商（PUT /api/llm/current）请求未带 headers 时用它回填写入——
 * 2026-10-16 审计 P1-1：曾 undefined→writeLlmBlock 删键，opencode-go 的
 * 专项头被「编」一下就抹掉，网关调用 400 MissingSessionID。
 */
export function readLlmHeaders(yamlPath: string): Record<string, string> | undefined {
  try {
    const doc = parseDocument(readFileSync(yamlPath, "utf-8"));
    if (doc.errors.length > 0) return undefined;
    const h = (doc.toJS() as { llm?: { headers?: unknown } }).llm?.headers;
    if (!h || typeof h !== "object" || Array.isArray(h)) return undefined;
    return Object.fromEntries(Object.entries(h as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
  } catch {
    return undefined;
  }
}

export function writeLlmBlock(yamlPath: string, input: LlmBlockInput): void {
  const original = readFileSync(yamlPath, "utf-8");
  const doc = parseDocument(original);
  if (doc.errors.length > 0) {
    throw new Error(`yaml 解析失败: ${doc.errors.map(String).join("; ")}`);
  }
  if (!doc.getIn(["llm"])) throw new Error("yaml 缺少 llm 段");

  const backupPath = join(dirname(yamlPath), `${basename(yamlPath)}.bak-${Date.now()}`);
  copyFileSync(yamlPath, backupPath);

  // 只覆盖五个厂商身份字段；headers 缺省时删除键（部分厂商要额外头、部分不要，
  // 留着上一家的专项头会踩 400——10-16 opencode-go→OpenRouter 实证）
  doc.setIn(["llm", "baseUrl"], input.baseUrl);
  doc.setIn(["llm", "apiKey"], input.apiKey);
  doc.setIn(["llm", "model"], input.model);
  doc.setIn(["llm", "providerLabel"], input.providerLabel);
  if (input.headers && Object.keys(input.headers).length > 0) {
    doc.setIn(["llm", "headers"], doc.createNode(input.headers));
  } else {
    doc.deleteIn(["llm", "headers"]);
  }
  // 并发上限：缺省不动现值（并发没有「随厂商清除」语义）
  if (input.maxConcurrency !== undefined) {
    doc.setIn(["llm", "maxConcurrency"], input.maxConcurrency);
  }
  writeFileSync(yamlPath, doc.toString(), "utf-8");

  // 回读校验（三保险之三）
  try {
    const verify = parseDocument(readFileSync(yamlPath, "utf-8"));
    if (verify.errors.length > 0) throw new Error(verify.errors.map(String).join("; "));
    const v = (verify.toJS() as { llm?: Record<string, unknown> }).llm;
    if (!v) throw new Error("回读缺少 llm 段");
    if (v.baseUrl !== input.baseUrl || v.model !== input.model || v.providerLabel !== input.providerLabel) {
      throw new Error(`回读校验不符: baseUrl/model/providerLabel`);
    }
    if (input.headers && Object.keys(input.headers).length > 0 && JSON.stringify(v.headers) !== JSON.stringify(input.headers)) {
      throw new Error("回读校验不符: headers");
    }
    if (input.maxConcurrency !== undefined && v.maxConcurrency !== input.maxConcurrency) {
      throw new Error(`回读校验不符: maxConcurrency`);
    }
  } catch (e) {
    writeFileSync(yamlPath, original, "utf-8");
    throw new Error(`yaml llm 块写入校验失败（已回滚）: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * 删除三层的 model 覆盖（回落 llm.model 全局值）。切换厂商时调用——层模型
 * 覆盖是旧厂商的模型名，换厂商后在新厂商侧不存在必 400（2026-10-18 实证：
 * nemotron 覆盖残留，用户切 zhipu-free 后 L1 全挂、积压 106→122）。
 * maxTokens/timeoutMs/callDeadlineMs/disableThinking 厂商无关，保留；
 * 换厂商后如需分层异模型，经层编辑弹窗重新指定。
 */
export function clearLayerModels(yamlPath: string): void {
  const original = readFileSync(yamlPath, "utf-8");
  const doc = parseDocument(original);
  if (doc.errors.length > 0) {
    throw new Error(`yaml 解析失败: ${doc.errors.map(String).join("; ")}`);
  }
  if (!doc.getIn(["llm", "layers"])) return; // 无 layers 段=无事可做

  const backupPath = join(dirname(yamlPath), `${basename(yamlPath)}.bak-${Date.now()}`);
  copyFileSync(yamlPath, backupPath);

  let removed = 0;
  for (const layer of ["l1", "l2", "l3"] as const) {
    if (doc.getIn(["llm", "layers", layer, "model"]) !== undefined) {
      doc.deleteIn(["llm", "layers", layer, "model"]);
      removed++;
    }
  }
  if (removed === 0) return; // 本来就没有覆盖：不落备份不写盘

  writeFileSync(yamlPath, doc.toString(), "utf-8");
  try {
    const verify = parseDocument(readFileSync(yamlPath, "utf-8"));
    if (verify.errors.length > 0) throw new Error(verify.errors.map(String).join("; "));
    const layers = (verify.toJS() as { llm?: { layers?: Record<string, Record<string, unknown>> } }).llm?.layers ?? {};
    for (const layer of ["l1", "l2", "l3"] as const) {
      if (layers[layer]?.model !== undefined) throw new Error(`回读校验不符: layers.${layer}.model 仍在`);
    }
  } catch (e) {
    writeFileSync(yamlPath, original, "utf-8");
    throw new Error(`yaml 层模型清理校验失败（已回滚）: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ── 分层配置（P3 挂起的可选增量，#17 正式落地）──
// 写 llm.layers.lN（l1|l2|l3），三保险同厂商写路径。MemoryCore schema 实证
// layers.l1 与 l2/l3 同构（model/maxTokens/timeoutMs/disableThinking）。

export interface LayerInput {
  model?: string;
  maxTokens: number;
  /**
   * 思考等级（2026-10-20）：default/disabled/enabled/low/high/max。
   * 与旧三态 disableThinking 二选一传；两者都传时以 thinkingLevel 为准。
   */
  thinkingLevel?: string;
  /** @deprecated 旧三态（true=关/false=开），仅兼容旧调用方 */
  disableThinking?: boolean;
}

export function upsertLayer(yamlPath: string, layer: "l1" | "l2" | "l3", input: LayerInput): void {
  const original = readFileSync(yamlPath, "utf-8");
  const doc = parseDocument(original);
  if (doc.errors.length > 0) {
    throw new Error(`yaml 解析失败: ${doc.errors.map(String).join("; ")}`);
  }
  if (!doc.getIn(["llm"])) throw new Error("yaml 缺少 llm 段");

  const backupPath = join(dirname(yamlPath), `${basename(yamlPath)}.bak-${Date.now()}`);
  copyFileSync(yamlPath, backupPath);

  // 合并语义（2026-10-16 修 v3 兼容，面板审计 P1-1）：v3 yaml 每层是五字段
  // （model/maxTokens/timeoutMs/disableThinking/callDeadlineMs），历史上整节点
  // 替换只写表单三字段——每编辑一层就抹掉该层 timeoutMs（l1 300s→全局 120s、
  // l2/l3 600s→120s）与 callDeadlineMs（l2/l3 660s→360s），L2/L3 合法长调用会被
  // 6min 硬顶掐死（v2 时代 layers 只有三字段所以无损，v3 移植后成为静默丢字段）。
  // 现改为：读现有层节点 → 只覆盖表单三字段 → 其余（timeoutMs/callDeadlineMs/
  // stream 等）原样保留。语义不变的部分：空 model=删除 model 键回落全局。
  const existing = doc.getIn(["llm", "layers", layer]) as { toJSON?: () => Record<string, unknown> } | undefined;
  const prev: Record<string, unknown> =
    existing && typeof existing.toJSON === "function" ? existing.toJSON() : {};
  const plain: Record<string, unknown> = { ...prev };
  plain.maxTokens = input.maxTokens;
  // 思考等级为单一事实源：写入 thinkingLevel 并删除旧三态键（两者并存会歧义）
  if (input.thinkingLevel) {
    plain.thinkingLevel = input.thinkingLevel;
    delete plain.disableThinking;
  } else if (typeof input.disableThinking === "boolean") {
    plain.disableThinking = input.disableThinking;
    delete plain.thinkingLevel;
  }
  if (input.model?.trim()) plain.model = input.model.trim();
  else delete plain.model;
  doc.setIn(["llm", "layers", layer], doc.createNode(plain));
  writeFileSync(yamlPath, doc.toString(), "utf-8");

  try {
    const verify = parseDocument(readFileSync(yamlPath, "utf-8"));
    if (verify.errors.length > 0) throw new Error(verify.errors.map(String).join("; "));
    const v = (verify.toJS() as { llm?: { layers?: Record<string, Record<string, unknown>> } }).llm?.layers ?? {};
    const hit = v[layer];
    if (!hit || hit.maxTokens !== input.maxTokens) {
      throw new Error(`回读校验不符: layers.${layer}`);
    }
    if (input.thinkingLevel && hit.thinkingLevel !== input.thinkingLevel) {
      throw new Error(`回读校验不符: layers.${layer}.thinkingLevel`);
    }
    // v3 五字段防呆：非表单字段（timeoutMs/callDeadlineMs）必须原样保留——
    // 回归测试钉住「编辑不抹超时配置」（2026-10-16 P1-1）
    for (const k of ["timeoutMs", "callDeadlineMs"] as const) {
      if (prev[k] !== undefined && hit[k] !== prev[k]) {
        throw new Error(`回读校验不符: layers.${layer}.${k} 被抹（${String(prev[k])} → ${String(hit[k])}）`);
      }
    }
  } catch (e) {
    writeFileSync(yamlPath, original, "utf-8");
    throw new Error(`yaml 层配置写入校验失败（已回滚）: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ── 厂商增改（P3）──

export interface ProviderInput {
  name: string;
  baseUrl: string;
  apiKeyEnv: string;
  model: string;
  models?: string[];
  disableThinking?: boolean;
  headers?: Record<string, string>;
}

function validateProviderInput(p: ProviderInput): void {
  if (!p.name?.trim()) throw new Error("name 必填");
  if (!p.baseUrl?.trim()) throw new Error("baseUrl 必填");
  if (!p.apiKeyEnv?.trim()) throw new Error("apiKeyEnv 必填");
}

// originalName 给定=修改该条目（改名即删旧增新由调用方组合），缺省=新增
export function upsertProvider(yamlPath: string, input: ProviderInput, originalName?: string): void {
  validateProviderInput(input);
  const original = readFileSync(yamlPath, "utf-8");
  const doc = parseDocument(original);
  if (doc.errors.length > 0) {
    throw new Error(`yaml 解析失败: ${doc.errors.map(String).join("; ")}`);
  }
  const seq = doc.getIn(["llm", "providers"]) as
    | { items: Array<{ get?: (k: string) => unknown }>; add: (n: unknown) => void; delete: (i: number) => boolean }
    | undefined;
  if (!seq) throw new Error("yaml 缺少 llm.providers 段");

  const names = seq.items.map((it) => String(it.get?.("name") ?? ""));
  const editing = typeof originalName === "string";
  if (editing) {
    if (!names.includes(originalName)) {
      throw new Error(`厂商不存在: ${originalName}`);
    }
  } else if (names.includes(input.name)) {
    throw new Error(`厂商已存在: ${input.name}`);
  }

  const backupPath = join(dirname(yamlPath), `tdai-gateway.yaml.bak-${Date.now()}`);
  copyFileSync(yamlPath, backupPath);

  const extra: Record<string, unknown> = {};
  if (typeof input.disableThinking === "boolean") extra.disableThinking = input.disableThinking;
  if (input.headers && Object.keys(input.headers).length > 0) extra.headers = input.headers;
  const plain = {
    name: input.name,
    baseUrl: input.baseUrl,
    apiKeyEnv: input.apiKeyEnv,
    model: input.model || input.models?.[0] || "",
    models: input.models ?? [],
    ...(Object.keys(extra).length > 0 ? { extra } : {}),
  };

  if (editing) {
    const idx = seq.items.findIndex((it) => String(it.get?.("name") ?? "") === originalName);
    seq.delete(idx);
    seq.add(doc.createNode(plain));
  } else {
    seq.add(doc.createNode(plain));
  }
  writeFileSync(yamlPath, doc.toString(), "utf-8");

  // 回读校验（三保险之三）
  try {
    const verify = parseDocument(readFileSync(yamlPath, "utf-8"));
    if (verify.errors.length > 0) throw new Error(verify.errors.map(String).join("; "));
    const v = (verify.toJS() as { llm?: { providers?: Array<Record<string, unknown>> } }).llm?.providers ?? [];
    const hit = v.find((p) => String(p.name) === input.name);
    if (!hit) throw new Error("回读未找到新条目");
    if (String(hit.baseUrl) !== input.baseUrl) throw new Error("回读 baseUrl 不符");
    if (editing && originalName !== input.name && v.some((p) => String(p.name) === originalName)) {
      throw new Error("回读发现旧条目残留");
    }
  } catch (e) {
    writeFileSync(yamlPath, original, "utf-8");
    throw new Error(`yaml 厂商写入校验失败（已回滚）: ${e instanceof Error ? e.message : String(e)}`);
  }
}
