/**
 * T05b connect 运行时交互(issue #23):CLI 层可测核心,编排 T05 引擎。
 * - --new 问答生成草稿:draftFromAnswers(纯函数)产出描述文件 YAML+测试骨架
 *   (骨架用 yaml 包解析草稿做结构自校验;前置依赖在骨架头与 CLI 输出双明示)
 * - --best:detectCustomProvider 检测现有配置是否指向非官方默认供应商,
 *   found 则 takeoverNotice 显著提示模型接管代价(方案 §connect 运行时原文)
 * - pi 注明:Proxy 白名单第 9 家 header-only、无配置模板可写 → 一期排除,
 *   list/--detect 输出注明(方案技术审查实证)
 * - --yes 契约:仅限 header 预选(T08 落地),M1 恒报错
 *
 * T05b 审查闭环:P0-1 骨架自包含宣称不实→前置依赖明示+真实执行测试恢复验收机械判据;
 * P1-2 --id 路径穿越→ID_PATTERN 白名单(draftPaths 与 missingNewAnswers 双防);
 * P1-1 交互回车默认空串→空串归一 undefined 后 ?? 兜底;P2-4 官方端点子串误放行→hostname 精确判定。
 */
import { isAbsolute, join } from "node:path";
import { loadDescriptor, validateDescriptor } from "../engine/descriptor.js";

export interface NewAnswers {
  id: string;
  /** 目标配置文件绝对路径(写入目标/检测目标) */
  configFile: string;
  protocol?: "anthropic-messages" | "openai-chat" | "openai-responses";
  channelType?: "proxy" | "mcp";
  /** proxy 通道:代理地址 */
  proxyBase?: string;
  /** proxy 通道:伪装 client(官方白名单之一,如 codebuddy——README:186 背书路径) */
  proxyClient?: string;
  /** proxy 通道:实例名(记忆系统侧会话/租户标识) */
  instance?: string;
  /** mcp 通道:注册 server 名 */
  serverName?: string;
  /** mcp 通道:注册文件路径(缺省=configFile) */
  mcpFile?: string;
}

/** harness id 白名单(T05b 审查 P1-2:防路径穿越与骨架语法注入;gemini-cli 等连字符合法)。 */
export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** 组装 proxy 通道的 baseUrl(官方 parseProxyUrl 内核形态 <proxyBase>/<client>/<instance>)。 */
function proxyUrl(a: NewAnswers): string {
  return `${(a.proxyBase ?? "").replace(/\/+$/, "")}/${a.proxyClient}/${a.instance}`;
}

/** --new 答案完备性+合法性(缺一项/非法一项返回说明,全过返回 null)。 */
export function missingNewAnswers(a: Partial<NewAnswers>): string | null {
  if (!a.id?.trim()) return "--id(harness 标识)";
  if (!ID_PATTERN.test(a.id)) {
    return "--id 仅允许字母/数字开头,含 . _ - 的组合(T05b 审查 P1-2:防路径穿越)";
  }
  if (!a.configFile?.trim()) return "--config-file(配置文件绝对路径)";
  if (
    a.protocol !== undefined &&
    !["anthropic-messages", "openai-chat", "openai-responses"].includes(a.protocol)
  ) {
    return "--protocol 仅允许 anthropic-messages / openai-chat / openai-responses";
  }
  if ((a.channelType ?? "proxy") === "proxy") {
    if (!a.proxyBase?.trim()) return "--proxy-base(记忆代理地址)";
    if (!a.proxyClient?.trim()) return "--proxy-client(伪装 client,须官方白名单之一如 codebuddy)";
    if (!a.instance?.trim()) return "--instance(代理实例名)";
  }
  return null;
}

/** 生成描述文件草稿 YAML+测试骨架(骨架以 yaml 包解析同目录 descriptor.yaml 做自校验)。 */
export function draftFromAnswers(a: NewAnswers): {
  descriptorYaml: string;
  testSkeleton: string;
} {
  if (!ID_PATTERN.test(a.id)) {
    throw new Error(`--id 非法:${a.id}(仅允许字母/数字开头,含 . _ - 的组合)`);
  }
  const protocol = a.protocol ?? "openai-chat";
  const channels: string[] =
    a.channelType === "mcp"
      ? [
          "channels:",
          "  - type: mcp",
          "    mcpServers:",
          `      file: '${a.mcpFile ?? a.configFile}'`,
          `      serverName: ${a.serverName ?? "tdai-memory"}`,
        ]
      : [
          "channels:",
          "  - type: proxy",
          `    protocol: ${protocol}`,
          "    write:",
          `      file: '${a.configFile}'`,
          "      format: json",
          "    template:",
          `      baseUrl: ${proxyUrl(a)}`,
          "  # 兜底通道:mcp 注册(引擎在 proxy 缺写入锚点时自动降级到它)",
          "  - type: mcp",
          "    mcpServers:",
          `      file: '${a.configFile}'`,
          "      serverName: tdai-memory",
        ];
  const descriptorYaml = [
    `# ${a.id} 描述文件草稿(由 tdai-connect --new 生成,请人工核对路径后使用)`,
    "memoryProvider: tdai",
    `id: ${a.id}`,
    "detect:",
    `  configFile: '${a.configFile}'`,
    ...channels,
    "",
  ].join("\n");

  // 骨架以 yaml 包解析草稿做结构自校验(不依赖本仓内部模块)。
  // 前置依赖须在骨架头+CLI 输出双明示(T05b 审查 P0-1:npx 场景无 yaml 会跑不起来,禁止默称自包含)。
  const testSkeleton = [
    `// ${a.id} 描述文件草稿自校验(由 tdai-connect --new 生成;运行: npx vitest run descriptor.test.ts)`,
    "// 前置依赖:npm i -D yaml@^2(骨架用它解析草稿;vitest 本身亦须在 devDependencies)",
    'import { describe, it, expect } from "vitest";',
    'import { readFileSync } from "node:fs";',
    'import { join, dirname, isAbsolute } from "node:path";',
    'import { fileURLToPath } from "node:url";',
    'import { parse } from "yaml";',
    "",
    'const yamlPath = join(dirname(fileURLToPath(import.meta.url)), "descriptor.yaml");',
    'const doc = parse(readFileSync(yamlPath, "utf-8")) as Record<string, unknown>;',
    "",
    `describe("${a.id} 描述文件草稿自校验", () => {`,
    '  it("schema 基元:id/channels/detect.configFile 存在", () => {',
    `    expect(doc.id).toBe("${a.id}");`,
    "    expect(Array.isArray(doc.channels) && (doc.channels as unknown[]).length).toBeGreaterThan(0);",
    '    expect((doc.detect as Record<string, unknown>)?.configFile).toBeTruthy();',
    "  });",
    '  it("通道契约:声明式写入目标为绝对路径且 format=json(M1 契约)", () => {',
    "    const ch = (doc.channels as Array<Record<string, unknown>>)[0];",
    '    if (ch && ch.write) {',
    '      const w = ch.write as { file: string; format: string };',
    '      expect(w.format).toBe("json");',
    "      expect(isAbsolute(w.file)).toBe(true);",
    "    }",
    "  });",
    "});",
    "",
  ].join("\n");

  return { descriptorYaml, testSkeleton };
}

/** --new 产物路径(descriptor.yaml + descriptor.test.ts;path.join 保分隔符一致)。 */
export function draftPaths(outDir: string, id: string): { yaml: string; test: string } {
  if (!ID_PATTERN.test(id)) {
    throw new Error(`--id 非法:${id}(仅允许字母/数字开头,含 . _ - 的组合,防路径穿越)`);
  }
  return { yaml: join(outDir, id, "descriptor.yaml"), test: join(outDir, id, "descriptor.test.ts") };
}

const OFFICIAL_DEFAULT_HOSTS = ["api.anthropic.com", "api.openai.com"];

export interface CustomProviderHit {
  found: boolean;
  /** 命中的供应商地址(回显给用户,不作机器判据) */
  provider?: string;
}

/**
 * --best 检测:现有配置是否指向非官方默认的自定义供应商。
 * 范围(T05b 审查 P2-4 文档化):仅识别 claude-code 类 env 形态键(顶层 env 下的
 * ANTHROPIC_BASE_URL/OPENAI_BASE_URL/OPENAI_API_BASE);codex(config.toml)等
 * 非 JSON 形态不在 M1 检测范围,漏报不误报。
 * 官方端点判定用 hostname 精确匹配(子串匹配会被 api.anthropic.com.evil.com 误放行)。
 */
export function detectCustomProvider(config: Record<string, unknown>): CustomProviderHit {
  const env = (config.env as Record<string, unknown> | undefined) ?? {};
  for (const key of ["ANTHROPIC_BASE_URL", "OPENAI_BASE_URL", "OPENAI_API_BASE"]) {
    const v = env[key];
    if (typeof v !== "string" || !v.trim()) continue;
    let host = v;
    try {
      host = new URL(v).hostname;
    } catch {
      // 非 URL 形态按原文判定(保守:视为自定义)
    }
    const isOfficial = OFFICIAL_DEFAULT_HOSTS.some(
      (h) => host === h || host.endsWith(`.${h}`),
    );
    if (!isOfficial) return { found: true, provider: v };
  }
  return { found: false };
}

/** --best 接管代价提示(方案原文:「必须显著提示模型接管代价」——⚠ 开头+代价明示+替代通道)。 */
export function takeoverNotice(provider: string): string {
  return (
    `⚠ 检测到现有配置指向自定义供应商(${provider}):proxy 通道将发生模型接管——` +
    "请求改经记忆代理转发,原供应商不再直连(接管代价:模型选择/鉴权/计费行为均由代理后端决定)。"
  );
}

/** pi 注明(方案技术审查实证:白名单第 9 家,header-only、无接入文档、无配置模板可写)。 */
export const PI_NOTE =
  "pi:不进一期——Proxy 白名单含 header-only 的 pi,但无接入文档、无配置模板可写(仅 header 预选),待官方补充后立票接入。";

/** --yes 契约:仅限 header 预选通道(hermes/openclaw,T08 已落地;guardKeys 冲突闸不因 --yes 关闭)。 */
export function yesGuard(o: { yes: boolean; hasHeaderPreset: boolean }): {
  ok: boolean;
  message?: string;
} {
  if (!o.yes || o.hasHeaderPreset) return { ok: true };
  return {
    ok: false,
    message:
      "--yes 仅限 header 预选通道(hermes/openclaw)使用;其余通道当前 plan 默认只读、apply 需显式 --apply,无需 --yes。",
  };
}

/** 草稿自校验:生成后立即用 T05 schema 校验一次,防草稿本身不可用。 */
export function validateDraft(descriptorYaml: string): string[] {
  try {
    return validateDescriptor(loadDescriptor(descriptorYaml));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return [
      `草稿 YAML 无法解析(检查配置路径等值是否含引号/特殊字符):${msg}`.slice(0, 200),
    ];
  }
}
