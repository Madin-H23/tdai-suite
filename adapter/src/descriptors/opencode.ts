/**
 * T10 opencode 双模板(issue #10):官方 adapters/opencode/ 双模板 + validate.js 语义收编。
 * 版本分叉实证(README.md:35-44):
 * - 1.x=provider(单数)+options.baseURL+npm=@ai-sdk/openai-compatible;凭据走 OpenCode
 *   内 /connect 交互,存 ~/.local/share/opencode/auth.json(配置文件无明文,Q12 外部机制档)
 * - 2.0=providers(复数)+package=@opencode/ai/providers/openai-compatible+settings.baseURL;
 *   凭据走 TDAI_MEMORY_KEY env(Q12 env 机制档);2.0.18 CLI 流式带 stream_options.include_usage
 *   → package 必须是 openai-compatible(chat/completions)才支撑该语义
 * 共同:base 带 /v1、路由段 /opencode/(proxy 据此分类 agentSource=opencode,native question
 * session-init),绝不能 /codebuddy/(validate.js 核心守卫)。
 */
import { existsSync, readFileSync } from "node:fs";
import type { HarnessDescriptor } from "../engine/descriptor.js";
import { builtInProxyUrl, joinHome } from "./index.js";

export type OpencodeVersion = "1.x" | "2.0";

const PROVIDER_KEY = "tencentdb-agent-memory";
const V1_NPM = "@ai-sdk/openai-compatible";
const V2_PACKAGE = "@opencode/ai/providers/openai-compatible";
/** 官方三模板一致:opencode base 带 /v1(方案 §6.1,与 dsh/codex 相反)。 */
const PROXY_BASE_SUFFIX = "/v1";

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** 版本检测(纯函数):现有配置含 tencentdb provider 段→1.x/2.0;两者皆无或并存→无法判定。 */
export function detectOpencodeVersion(config: unknown): OpencodeVersion | "unknown" {
  if (!isObj(config)) return "unknown";
  const v1 = isObj(config.provider) && Object.hasOwn(config.provider, PROVIDER_KEY);
  const v2 = isObj(config.providers) && Object.hasOwn(config.providers, PROVIDER_KEY);
  if (v1 && !v2) return "1.x";
  if (v2 && !v1) return "2.0";
  return "unknown";
}

/** 官方双模板工厂:anchor 指向 provider/providers 下的 tencentdb-agent-memory 段(patch 为锚内内容,不带壳)。 */
export function opencodeDescriptor(version: OpencodeVersion, instance = "default"): HarnessDescriptor {
  const baseURL = `${builtInProxyUrl("opencode", instance)}${PROXY_BASE_SUFFIX}`;
  const configFile = joinHome(".config", "opencode", "opencode.json");
  const models = {
    "claude-sonnet-4-20250514": {
      name: "claude-sonnet-4 (via Memory Proxy)",
      limit: { context: 200000 },
    },
  };
  const commonHardNotes = [
    "路由硬约束:baseURL 必须含 /opencode/ 且带 /v1,绝不能指向 /codebuddy/(proxy 据此分类 agentSource,误分类会让 native question session-init 表单失效)",
    "模型 ID 必须与部署方 PROXY_UPSTREAM_MODEL 一致(官方 README §2),否则报模型不匹配",
    `实例 ID 当前=${instance}:如需多记忆空间请改 --instance 与 header x-tdai-service-id`,
  ];

  if (version === "1.x") {
    return {
      id: "opencode",
      memoryProvider: "tdai",
      credentialNote:
        "凭据提示(Q12 外部机制档·1.x):在 OpenCode 内执行 /connect tencentdb-agent-memory 交互输入 sk-mem- user_key,凭据存 ~/.local/share/opencode/auth.json——配置文件不含明文;tdai-connect 不写入/不读取/不上传该值(回滚备份 .bak-* 为原文件全文快照,若曾手工写入凭据请知悉)。",
      hardNotes: [
        "版本分叉:OpenCode 1.x 用 provider(单数)+options.baseURL;2.0 用 providers(复数)+package/settings——请用 --opencode-version 指定与本机匹配的版本",
        ...commonHardNotes,
      ],
      detect: { configFile },
      channels: [
        {
          type: "proxy",
          protocol: "openai-chat",
          write: { file: configFile, format: "json", anchor: `provider.${PROVIDER_KEY}` },
          template: {
            npm: V1_NPM,
            name: "TencentDB Agent Memory",
            options: { baseURL, headers: { "x-tdai-service-id": instance } },
            models,
          },
        },
      ],
    };
  }

  return {
    id: "opencode",
    memoryProvider: "tdai",
    credentialNote:
      "凭据提示(Q12 env 机制档·2.0):在启动 OpenCode 的环境设置 TDAI_MEMORY_KEY=sk-mem- user_key(含桌面应用),2.0 模板以 env:[\"TDAI_MEMORY_KEY\"] 引用——配置文件不含明文;tdai-connect 不写入/不读取/不上传该值(回滚备份 .bak-* 为原文件全文快照)。",
    hardNotes: [
      "版本分叉:OpenCode 2.0 用 providers(复数)+package/settings;1.x 用 provider(单数)+options.baseURL——请用 --opencode-version 指定与本机匹配的版本",
      ...commonHardNotes,
      `2.0 CLI(实测 2.0.18)流式请求带 stream_options.include_usage:package 必须是 ${V2_PACKAGE}(chat/completions)才支撑该语义`,
    ],
    detect: { configFile },
    channels: [
      {
        type: "proxy",
        protocol: "openai-chat",
        write: { file: configFile, format: "json", anchor: `providers.${PROVIDER_KEY}` },
        template: {
          name: "TencentDB Agent Memory",
          env: ["TDAI_MEMORY_KEY"],
          package: V2_PACKAGE,
          settings: { baseURL },
          headers: { "x-tdai-service-id": instance },
          models,
        },
      },
    ],
  };
}

/**
 * 吸收官方 validate.js 语义(adapters/opencode/validate.js:20-40),返回中文失败列表(空=通过):
 * provider/providers 形态存在性、2.0 package 必须 openai-compatible、baseURL 含 /opencode/
 * 且带 /v1、禁 /codebuddy/。CLI/测试可直接对模板或写入后的配置调用。
 */
export function validateOpencodeConfig(config: unknown): string[] {
  const failures: string[] = [];
  if (!isObj(config)) return ["配置顶层不是对象(opencode.json 应为 JSON 对象)"];
  const rawV2 = isObj(config.providers) ? config.providers[PROVIDER_KEY] : undefined;
  const v1 = isObj(config.provider) ? config.provider[PROVIDER_KEY] : undefined;
  const v2 = rawV2;
  if (!v1 && !v2) {
    failures.push("provider `tencentdb-agent-memory` 缺失(1.x 用 provider,2.0 用 providers)");
  }
  // 畸形 v2(非对象)不能跳过 package 校验——官方 validate.js 在无 v1 时会拦,
  // 本工具 v1+v2 并存时也须拦(审查 P3-2:否则合法 v1 掩盖畸形 v2 静默通过)
  if (rawV2 !== undefined && !isObj(rawV2)) {
    failures.push("2.0 provider `tencentdb-agent-memory` 必须是对象(package/settings 无法校验,stream_options.include_usage 语义无法保证)");
  }
  let baseURL: string | undefined;
  if (isObj(v2)) {
    if (v2.package !== V2_PACKAGE) {
      failures.push(
        `2.0 package 必须是 ${V2_PACKAGE}(chat/completions 才支撑流式 stream_options.include_usage)`,
      );
    }
    baseURL = isObj(v2.settings) && typeof v2.settings.baseURL === "string" ? v2.settings.baseURL : undefined;
  } else if (isObj(v1)) {
    baseURL = isObj(v1.options) && typeof v1.options.baseURL === "string" ? v1.options.baseURL : undefined;
  }
  if (!baseURL) {
    failures.push("provider `tencentdb-agent-memory` 的 baseURL 缺失(1.x=options.baseURL,2.0=settings.baseURL)");
  } else {
    if (!baseURL.includes("/opencode/")) {
      failures.push(`baseURL 必须包含 /opencode/(当前:${baseURL})`);
    }
    if (baseURL.includes("/codebuddy/")) {
      failures.push(`baseURL 绝不能包含 /codebuddy/(会被误分类,session-init question 表单失效;当前:${baseURL})`);
    }
    if (!baseURL.includes("/v1")) {
      failures.push(`baseURL 必须带 /v1(opencode 路由为 /opencode/<spaceId>/v1/chat/completions;当前:${baseURL})`);
    }
  }
  return failures;
}

export interface OpencodeResolveOpts {
  /** 配置文件路径(测试注入;默认 ~/.config/opencode/opencode.json) */
  configPath?: string;
  /** CLI --opencode-version(1.x|2.0;未给则读现有配置检测) */
  opencodeVersion?: unknown;
  instance?: string;
}

/** 解析版本并产出 descriptor:显式 flag 优先,否则读现有配置检测;无法判定抛中文明示两种选择。 */
export function resolveOpencodeDescriptor(opts: OpencodeResolveOpts = {}): HarnessDescriptor {
  const configPath = opts.configPath ?? joinHome(".config", "opencode", "opencode.json");
  const explicit = opts.opencodeVersion;
  let version: OpencodeVersion;
  if (explicit === "1.x" || explicit === "2.0") {
    version = explicit;
  } else if (explicit !== undefined) {
    throw new Error(`--opencode-version 取值非法:${String(explicit)}——仅支持 1.x 或 2.0`);
  } else {
    let detected: OpencodeVersion | "unknown" = "unknown";
    if (existsSync(configPath)) {
      try {
        detected = detectOpencodeVersion(JSON.parse(readFileSync(configPath, "utf-8")));
      } catch {
        // 配置损坏视为无法判定(不阻断检测),交由引擎写入前预解析报中文
      }
    }
    if (detected === "unknown") {
      throw new Error(
        `无法判定 OpenCode 版本(${configPath}):1.x 用 provider(单数)+options.baseURL,2.0 用 providers(复数)+package/settings——请用 --opencode-version 1.x 或 --opencode-version 2.0 明示后重试`,
      );
    }
    version = detected;
  }
  return opencodeDescriptor(version, opts.instance);
}
