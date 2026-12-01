/**
 * T14 adapt scaffold(issue #14):7(+隐含第8)落点 patch 生成器内核。
 *
 * 设计要点(PROGRESS 心跳 2026-11-19 取证锚点 b26cd24):
 * - 模板只来自锚点源码快照(git show <anchor>:<path>),严禁照抄漂移文档
 *   (MemoryCore/config/、tdai-gateway.service.yaml、handler.ts 均已不存在)——变异 M1-M3 守卫。
 * - 锚点子串校验 fail-closed:快照缺 dsh 等关键痕迹(如旧 commit 00db4ef)直接中文错,不产不能编译的 patch。
 * - 判断类能力(sessionForm/session header)由 capabilities 注入 + needsConfirm,不替用户拍板;
 *   dsh 私有 session header 不外泄到新 client(变异 M3)。
 * - 纯函数:同输入逐字节同输出(确定性);产物=结构化 patch + manifest(锚点 commit + 每文件 sha256),
 *   CLI 层据此落盘 diff 文件,不自动改官方源码。
 */
import { createHash } from "node:crypto";

/** 新 client 未指定锚点时的默认提交(本地 develop,方案 11-14 写作时点,含 dsh)。 */
export const DEFAULT_ANCHOR = "b26cd24";

/** 锚点 7(+2 可选 session form)落点源码片段快照(逐字取自 git show <anchor>:<path>)。 */
export interface ScaffoldSnapshot {
  agentKinds: string;
  factoryIndex: string;
  strategyIndex: string;
  creditReporter: string;
  supportedAgents: string;
  gatewayYaml: string;
  sessionKey: string;
  /** session form 裁剪落点:header-only 用 preset.ts / headless 用 openai-chat.ts runner。 */
  headerOnlyPreset?: string;
  headlessRunner?: string;
}

export interface ScaffoldCapabilities {
  sessionForm: "header-only" | "headless" | "form";
  hasSessionHeader: boolean;
  sessionHeaderName?: string;
}

export interface ScaffoldOptions {
  client: string;
  protocol: "openai-chat" | "openai-responses" | "anthropic";
  displayName: string;
  capabilities: ScaffoldCapabilities;
  /** 锁定的锚点 commit(CLI --anchor-commit 注入);缺省 DEFAULT_ANCHOR。写入 manifest 供复核。 */
  anchorCommit?: string;
}

export interface ScaffoldPatch {
  /** 相对上游仓根的落点路径(实测,非漂移文档路径) */
  path: string;
  /** 锚点原文中被替换的片段 */
  before: string;
  /** 插入 client 后的片段 */
  after: string;
}

export interface ScaffoldNewFile {
  path: string;
  content: string;
}

export interface ScaffoldManifest {
  anchorCommit: string;
  files: { path: string; sha256: string }[];
}

export interface ScaffoldResult {
  patches: ScaffoldPatch[];
  newFiles: ScaffoldNewFile[];
  testFile: { path: string; content: string };
  manifest: ScaffoldManifest;
}

/** client 白名单(对齐 recon.ts ID_PATTERN + 长度上限,防路径穿越/模板注入)。 */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_CLIENT_LEN = 64;

/** kebab/snake client → camelCase 标识符(alt-harness → altHarness;my_agent → myAgent)。 */
function toCamel(client: string): string {
  return client.replace(/[-_.]+([A-Za-z0-9])/g, (_, c: string) => c.toUpperCase());
}

/** 锚点 fail-closed 校验:快照须含 golden dsh 痕迹,否则拒绝(旧 commit 无 dsh 不产坏 patch)。 */
function assertAnchorGolden(s: ScaffoldSnapshot): void {
  const checks: [keyof ScaffoldSnapshot, RegExp, string][] = [
    ["agentKinds", /"\dsh"|"dsh"/, "AgentKind 缺 dsh"],
    ["creditReporter", /\|dsh\||dsh/, "credit 正则缺 dsh"],
    ["supportedAgents", /dsh/, "supported-agents 缺 dsh"],
    ["gatewayYaml", /dsh/, "gateway yaml 缺 dsh"],
    ["factoryIndex", /dshAdapter/, "factory switch 缺 dsh"],
    ["strategyIndex", /dshStrategy/, "strategy switch 缺 dsh"],
    ["sessionKey", /x-deepseek-harness-session-id/, "session-key 缺 golden 签名"],
  ];
  for (const [key, re, msg] of checks) {
    const val = s[key];
    if (val === undefined) continue; // 可选落点(session form)未提供则跳过
    if (!re.test(val)) throw new Error(`锚点快照不满足 golden 前提(${msg});请换含 dsh 的 develop commit 或补快照`);
  }
  // session form 可选落点:提供则校验 golden dsh 痕迹(真实源码必须含 dsh 锚点才能行级发现)
  if (s.headerOnlyPreset !== undefined && !/HEADER_ONLY_AGENTS/.test(s.headerOnlyPreset)) {
    throw new Error("锚点快照不满足 golden 前提(preset 缺 HEADER_ONLY_AGENTS)");
  }
  if (s.headlessRunner !== undefined && !/_dshHeadless/.test(s.headlessRunner)) {
    throw new Error("锚点快照不满足 golden 前提(runner 缺 _dshHeadless)");
  }
}

/**
 * 在锚点落点完整原文中定位 fragment,返回 {before=完整原文, after=完整替换后文本}。
 * before/after 均为完整落点文本——CLI 据此可直接生成 unified diff;找不到 fragment 抛中文错(fail-closed)。
 */
function patch(fullBefore: string, fragment: string, replacement: string, path: string): ScaffoldPatch {
  if (!fullBefore.includes(fragment)) {
    throw new Error(`锚点片段不匹配(${path}):期望片段不在快照中,拒绝生成可能失效的 patch`);
  }
  return { path, before: fullBefore, after: fullBefore.replace(fragment, replacement) };
}

/**
 * 行级发现:按正则在锚点源码中定位锚点行(如 dsh case/entry),提取其真实缩进,在匹配行之后插入新行。
 * 不硬编码具体值/空格——适配真实源码的格式变体(对齐空格/single-line case 等),这是 needs-field-test 核心。
 * extractIndent=true 时新行缩进取锚点行缩进;makeLine 返回不含缩进的内容。
 */
function insertLineAfter(
  fullBefore: string,
  anchorRe: RegExp,
  makeLine: (anchorLine: string) => string,
  path: string,
): ScaffoldPatch {
  const lines = fullBefore.split("\n");
  const i = lines.findIndex((l) => anchorRe.test(l));
  if (i < 0) throw new Error(`锚点行未找到(${path}):正则 ${anchorRe} 未命中,拒绝生成可能失效的 patch`);
  const anchorLine = lines[i];
  const indent = anchorLine.match(/^\s*/)?.[0] ?? "";
  const newLine = indent + makeLine(anchorLine);
  const after = [...lines.slice(0, i + 1), newLine, ...lines.slice(i + 1)].join("\n");
  return { path, before: fullBefore, after };
}

/**
 * 行级发现(前插):在匹配行之前插入新行,新行缩进取匹配行缩进。
 * 用于在 switch 的 `default:` 前追加 case——对单行/两行 case 形态都安全(不会破坏既有 case 的 return)。
 */
function insertLineBefore(
  fullBefore: string,
  anchorRe: RegExp,
  makeLine: (anchorLine: string) => string,
  path: string,
): ScaffoldPatch {
  const lines = fullBefore.split("\n");
  const i = lines.findIndex((l) => anchorRe.test(l));
  if (i < 0) throw new Error(`锚点行未找到(${path}):正则 ${anchorRe} 未命中,拒绝生成可能失效的 patch`);
  const anchorLine = lines[i];
  const indent = anchorLine.match(/^\s*/)?.[0] ?? "";
  const newLine = indent + makeLine(anchorLine);
  const after = [...lines.slice(0, i), newLine, ...lines.slice(i)].join("\n");
  return { path, before: fullBefore, after };
}

/**
 * 多行块发现:定位块的起始行正则 + 块行数,提取起始行缩进,在整块之后插入新块(每行为不含缩进的内容)。
 * 用于 supported-agents.ts entry(单行)与 gateway yaml entry(3 行)。
 */
function insertBlockAfter(
  fullBefore: string,
  startRe: RegExp,
  blockLines: number,
  makeBlock: (anchorBlock: string[]) => string[],
  path: string,
): ScaffoldPatch {
  const lines = fullBefore.split("\n");
  const i = lines.findIndex((l) => startRe.test(l));
  if (i < 0) throw new Error(`锚点块未找到(${path}):正则 ${startRe} 未命中,拒绝生成可能失效的 patch`);
  const block = lines.slice(i, i + blockLines);
  const indent = (block[0]?.match(/^\s*/)?.[0] ?? "");
  const newBlock = makeBlock(block).map((l) => indent + l);
  const after = [...lines.slice(0, i + blockLines), ...newBlock, ...lines.slice(i + blockLines)].join("\n");
  return { path, before: fullBefore, after };
}

const sha256 = (s: string): string => createHash("sha256").update(s, "utf-8").digest("hex");

/** 生成 adapter 骨架 TS(无 dsh 私有常量,类属 client 自有)。 */
function adapterSkeleton(client: string, camel: string, protocol: string): string {
  return `/**
 * ${client} Agent Adapter(由 tdai-connect adapt scaffold 生成)。
 * 分类与文本抽取逻辑待 adapt recon 结论填入;当前保守走 default 行为。
 */
import type { AgentAdapter, AgentKind, RequestKind } from "./types.js";

export const ${camel}Adapter: AgentAdapter = {
  agentKind: "${client}" as AgentKind,
  classifyRequest(): RequestKind {
    return "main"; // TODO(recon):按抓包实测填充分类规则
  },
  extractUserText(content: unknown): string | null {
    void content;
    return null; // TODO(recon):按 body shape 实测填充(协议 ${protocol})
  },
};
`;
}

/**
 * 生成第二层 AgentStrategy 骨架。
 *
 * 字段取值严格对齐锚点 b26cd24 的真实 golden 语义(逐字 git show types.ts / dsh.ts / pi.ts / claude-code.ts 取证):
 * - supportsSessionForm:能否弹 form。**仅 header-only 为 false**(pi/hermes/openclaw);
 *   headless(dsh 先例虽有 ask_user 仍 true)/form 都为 true。原实现写成 (sessionForm==="form") 是错的。
 * - stageGates:真实 10 agent 全走 STAGE_PRESETS.full;minimal 仅调试/回滚档无调用方,且 handler-audit 修复在
 *   minimal 下不生效(types.ts:22-26)。原实现 header-only→minimal 会引入行为回归,恒 full。
 * - bypassOnPresetFail:仅 header-only 置 true(types.ts:146「只有 supportsSessionForm=false 的 header-only agent 才置 true」);
 *   headless(dsh 无此字段)/form 都不置。原实现 headless→true 是错的。
 * 三字段在锚点当前均为契约预留(无消费点)但 types.ts:120 明言「取值必须正确」——语义错位违「apply 通过≠语义正确」。
 */
function strategySkeleton(client: string, camel: string, opts: ScaffoldOptions): string {
  const isHeaderOnly = opts.capabilities.sessionForm === "header-only";
  const supportsForm = !isHeaderOnly; // headless + form 为 true,仅 header-only 为 false
  const stageGates = "STAGE_PRESETS.full"; // 真实 10 agent 全 full,minimal 仅调试档
  const bypass = isHeaderOnly ? "\n  bypassOnPresetFail: true," : ""; // 仅 header-only 置 true
  return `import type { AgentStrategy } from "./types.js";
import { STAGE_PRESETS } from "./types.js";
import { ${camel}Adapter } from "../../../agent-adapters/${client}.js";

/** ${client} 策略(由 tdai-connect adapt scaffold 生成,能力来自 recon + 人工确认)。 */
export const ${camel}Strategy: AgentStrategy = {
  ...${camel}Adapter,
  supportsSessionForm: ${supportsForm},
  stageGates: ${stageGates},${bypass}
};
`;
}

/** 生成自包含测试骨架(锚定结构 + 能力断言,不依赖 dsh 私有形态)。 */
function testSkeleton(client: string, camel: string, opts: ScaffoldOptions): string {
  return `import { describe, it, expect } from "vitest";
// 上游 vitest 只收 __tests__/**/*.test.ts——测试骨架必须落 __tests__ 目录才能被发现(GWT②)
import { ${camel}Adapter } from "../${client}.js";
import { ${camel}Strategy } from "../../pipeline/strategies/agent/${client}.js";

// ${client} scaffold 骨架自测(锚点 ${opts.anchorCommit ?? DEFAULT_ANCHOR},protocol=${opts.protocol},sessionForm=${opts.capabilities.sessionForm})。
describe("${client} scaffold 结构", () => {
  it("adapter agentKind = ${client}", () => {
    expect(${camel}Adapter.agentKind).toBe("${client}");
  });
  it("strategy 与 adapter 同 agentKind,能力字段就位", () => {
    expect(${camel}Strategy.agentKind).toBe("${client}");
    expect(typeof ${camel}Strategy.supportsSessionForm).toBe("boolean");
  });
});
`;
}

export function generateScaffold(snapshot: ScaffoldSnapshot, opts: ScaffoldOptions): ScaffoldResult {
  // 参数闸:client 白名单 + 必填
  if (!opts.client || !ID_PATTERN.test(opts.client) || opts.client.length > MAX_CLIENT_LEN) {
    throw new Error(`client 非法:${opts.client}(仅字母数字开头,其后字母数字/点/下划线/连字符,≤${MAX_CLIENT_LEN} 字符)`);
  }
  // 审查 P2:数字开头 client(如 123agent)的 camel 标识符非法(生成代码 tsc 报错)——提前拒绝
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(toCamel(opts.client))) {
    throw new Error(`client 非法:${opts.client}(转为标识符后须以字母/下划线/$ 开头,数字开头不行)`);
  }
  if (!opts.protocol || !["openai-chat", "openai-responses", "anthropic"].includes(opts.protocol)) {
    throw new Error(`protocol 非法:${opts.protocol}(须 openai-chat|openai-responses|anthropic)`);
  }
  if (!opts.capabilities || !["header-only", "headless", "form"].includes(opts.capabilities.sessionForm)) {
    throw new Error("sessionForm 非法(须 header-only|headless|form)");
  }

  // 锚点 fail-closed:旧 commit 缺 dsh 不产坏 patch
  assertAnchorGolden(snapshot);

  const client = opts.client;
  const camel = toCamel(client);
  const patches: ScaffoldPatch[] = [];

  // L1 AgentKind 联合类型:在 "unknown" 前插新值,保留 dsh 既有值
  patches.push(patch(
    snapshot.agentKinds,
    '  | "unknown";',
    `  | "${client}"\n  | "unknown";`,
    "MemoryProxy/src/agent-adapters/types.ts",
  ));

  // L2 factory switch:import + case 合并为单 patch(行级发现,不 hardcode 缩进/值)
  // 在 default 前插完整 case(单行带 return)——对单行/两行 case 形态都安全,不破坏既有 dsh 的 return(P1 fall-through 修复)
  const factoryAfter = insertLineBefore(
    insertLineAfter(snapshot.factoryIndex, /^import \{ defaultAdapter \}/m,
      () => `import { ${camel}Adapter } from "./${client}.js";`,
      "MemoryProxy/src/agent-adapters/index.ts(import)").after,
    /^\s*default:/m,
    () => `case "${client}": return ${camel}Adapter;`,
    "MemoryProxy/src/agent-adapters/index.ts(case)",
  ).after;
  patches.push({ path: "MemoryProxy/src/agent-adapters/index.ts", before: snapshot.factoryIndex, after: factoryAfter });

  // L3'(隐含第8) strategy switch:同 L2,default 前插完整 case,不依赖既有 case 单行/两行形态
  const strategyAfter = insertLineBefore(
    insertLineAfter(snapshot.strategyIndex, /^import \{ dshStrategy \}/m,
      () => `import { ${camel}Strategy } from "./${client}.js";`,
      "MemoryProxy/src/pipeline/strategies/agent/index.ts(import)").after,
    /^\s*default:/m,
    () => `case "${client}": return ${camel}Strategy;`,
    "MemoryProxy/src/pipeline/strategies/agent/index.ts(case)",
  ).after;
  patches.push({ path: "MemoryProxy/src/pipeline/strategies/agent/index.ts", before: snapshot.strategyIndex, after: strategyAfter });

  // L4 credit-reporter 正则:在 pi 后插 client(保留 cursor —— 它只在此处存在,不外推)
  patches.push(patch(
    snapshot.creditReporter,
    "|opencode|pi)",
    `|opencode|pi|${client})`,
    "MemoryProxy/src/credit-reporter.ts",
  ));

  // L5 supported-agents TS:定位 dsh entry 行(真实含对齐空格+"DeepSeek Harness"),在其后插新 entry(行级发现,不 hardcode 值)
  patches.push(insertLineAfter(
    snapshot.supportedAgents,
    /agent_source:\s*"dsh"/,
    () => `{ agent_source: "${client}", protocol: "${opts.protocol}", display_name: "${opts.displayName}" },`,
    "MemoryProxy/src/supported-agents.ts",
  ));

  // L5' Core yaml:定位 dsh 3 行 entry 块,在其后插新块(真实路径无 config/ 前缀,无 service.yaml)
  patches.push(insertBlockAfter(
    snapshot.gatewayYaml,
    /^\s*-\s*agent_source:\s*dsh\s*$/m,
    3,
    () => [`- agent_source: ${client}`, `  protocol: ${opts.protocol}`, `  display_name: ${opts.displayName}`],
    "MemoryCore/tdai-gateway.standalone.yaml",
  ));

  // L6 session-key fallback:仅 hasSessionHeader 时插专属头,且用 client 自有头名(dsh 私有头不外泄)
  // 真实源码是 `c.req.header("x-chat-id") ??`(带 ?? 续行),行级发现保留真实形态,在其前插 client 头
  if (opts.capabilities.hasSessionHeader && opts.capabilities.sessionHeaderName) {
    const header = opts.capabilities.sessionHeaderName;
    const lines = snapshot.sessionKey.split("\n");
    const i = lines.findIndex((l) => /c\.req\.header\("x-chat-id"\)/.test(l));
    if (i < 0) throw new Error("锚点行未找到(MemoryProxy/src/session/session-key.ts):缺 x-chat-id fallback");
    const indent = lines[i].match(/^\s*/)?.[0] ?? "";
    const after = [...lines.slice(0, i), `${indent}c.req.header("${header}") ??`, ...lines.slice(i)].join("\n");
    patches.push({ path: "MemoryProxy/src/session/session-key.ts", before: snapshot.sessionKey, after });
  }

  // L7 session form 落点(按能力裁剪):header-only→preset / headless→runner / form→不产。
  // 行级发现真实锚点(不 hardcode before)——快照须含对应落点源码,否则拒绝(判断类不替用户拍板,也不产不能 apply 的 patch)。
  if (opts.capabilities.sessionForm === "header-only") {
    if (!snapshot.headerOnlyPreset) throw new Error("header-only 缺 preset 落点快照(--root 未提供 MemoryProxy/src/session/preset.ts)");
    patches.push(insertLineAfter(
      snapshot.headerOnlyPreset,
      /HEADER_ONLY_AGENTS.*new Set\(\[/,
      () => `"${client}", // ${client}: header-only,须 recon 确认`,
      "MemoryProxy/src/session/preset.ts",
    ));
  } else if (opts.capabilities.sessionForm === "headless") {
    if (!snapshot.headlessRunner) throw new Error("headless 缺 runner 落点快照(--root 未提供 MemoryProxy/src/pipeline/runners/openai-chat.ts)");
    patches.push(patch(
      snapshot.headlessRunner,
      `agentSource === "dsh"`,
      `(agentSource === "dsh" || agentSource === "${client}") /* ${client} headless bypass,须 recon 确认 */`,
      "MemoryProxy/src/pipeline/runners/openai-chat.ts",
    ));
  }

  // 新建骨架文件 + 自测
  const newFiles: ScaffoldNewFile[] = [
    { path: `MemoryProxy/src/agent-adapters/${client}.ts`, content: adapterSkeleton(client, camel, opts.protocol) },
    { path: `MemoryProxy/src/pipeline/strategies/agent/${client}.ts`, content: strategySkeleton(client, camel, opts) },
  ];
  const testFile = {
    // 上游 vitest 只收 __tests__/**/*.test.ts,测试骨架须落此目录才可被发现(GWT②)
    path: `MemoryProxy/src/agent-adapters/__tests__/${client}.test.ts`,
    content: testSkeleton(client, camel, opts),
  };

  // manifest:锚点 commit + 每落点 sha256(确定性)
  const manifest: ScaffoldManifest = {
    anchorCommit: opts.anchorCommit ?? DEFAULT_ANCHOR,
    files: [
      ...patches.map((p) => ({ path: p.path, sha256: sha256(p.after) })),
      ...newFiles.map((f) => ({ path: f.path, sha256: sha256(f.content) })),
      { path: testFile.path, sha256: sha256(testFile.content) },
    ],
  };

  return { patches, newFiles, testFile, manifest };
}
