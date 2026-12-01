/**
 * T07 内置描述文件注册表(issue #7):工厂+查询 API。
 * 设计(run38 定账):内置描述以 TS 模块交付——路径运行时由 homedir 展开,
 * 静态 yaml 无法表达平台相关绝对路径(T05b gemini-cli 示例已实证平台语义坑)。
 * T10:opencode 版本分叉(1.x/2.0)由 opencode.ts 的检测/解析函数承接,清单展示
 * 用默认 2.0 模板(不读配置,避免 list 在无版本场景抛错)。
 *
 * 形态依据与待考证(留账):
 * - claude-code:官方 setup-claude-code.sh 实证(settings.json env 双键)——
 *   本模板只写 ANTHROPIC_BASE_URL;tdai 用户 token(header X-Tdai-User-Token)
 *   由用户补填 ANTHROPIC_CUSTOM_HEADERS(Q12 有 env 机制档:CLI 不持有凭据,
 *   内置模板无明文——测试机械断言)。plan 文案明示凭据补填步骤。
 * - codebuddy / workbuddy:白名单协议实证(supported-agents.ts:46/48),但
 *   **配置文件路径与键形状无官方脚本可证**——按协议标准形态给惯例路径,
 *   T11(qwen-code 伪装依赖 codebuddy 模板)落地前须官方取证补正(挂 issue #7)。
 */
import { join } from "node:path";
import { homedir } from "node:os";
import type { HarnessDescriptor } from "../engine/descriptor.js";
import { claudeCodeDescriptor } from "./claude-code.js";
import { codebuddyDescriptor } from "./codebuddy.js";
import { workbuddyDescriptor } from "./workbuddy.js";
import { hermesDescriptor } from "./hermes.js";
import { openclawDescriptor } from "./openclaw.js";
import { codexDescriptor } from "./codex.js";
import { dshDescriptor } from "./dsh.js";
import { opencodeDescriptor, resolveOpencodeDescriptor } from "./opencode.js";
import { qwenCodeDescriptor } from "./qwen-code.js";
import { antigravityDescriptor } from "./antigravity.js";
import { zcodeDescriptor } from "./zcode.js";

export const BUILT_IN_IDS = [
  "claude-code",
  "codebuddy",
  "workbuddy",
  "hermes",
  "openclaw",
  "codex",
  "dsh",
  "opencode",
  "qwen-code",
  "antigravity-cli",
  "zcode",
] as const;

export type BuiltInId = (typeof BUILT_IN_IDS)[number];

const FACTORIES: Record<Exclude<BuiltInId, "opencode">, (instance?: string) => HarnessDescriptor> = {
  "claude-code": claudeCodeDescriptor,
  codebuddy: codebuddyDescriptor,
  workbuddy: workbuddyDescriptor,
  hermes: hermesDescriptor,
  openclaw: openclawDescriptor,
  codex: codexDescriptor,
  dsh: dshDescriptor,
  "qwen-code": qwenCodeDescriptor,
  "antigravity-cli": antigravityDescriptor,
  zcode: zcodeDescriptor,
};

/** 内置清单(每次调用返回新鲜对象,防调用方改动污染注册表)。opencode 用默认 2.0 模板展示。 */
export function listBuiltIn(): HarnessDescriptor[] {
  return BUILT_IN_IDS.map((id) => (id === "opencode" ? opencodeDescriptor("2.0") : getBuiltIn(id)));
}

export interface BuiltInOpts {
  instance?: string;
  /** CLI --opencode-version(1.x|2.0) */
  opencodeVersion?: unknown;
  /** 测试注入配置文件路径(版本检测) */
  configPath?: string;
}

export function getBuiltIn(id: string, opts: BuiltInOpts = {}): HarnessDescriptor {
  if (id === "opencode") {
    return resolveOpencodeDescriptor({
      configPath: opts.configPath,
      opencodeVersion: opts.opencodeVersion,
      instance: opts.instance,
    });
  }
  const factory = (FACTORIES as Record<string, ((instance?: string) => HarnessDescriptor) | undefined>)[id];
  if (!factory) {
    throw new Error(
      `未内置 harness「${id}」(内置清单:${BUILT_IN_IDS.join("/")});外挂描述文件路径须以 .yaml/.yml 结尾(connect <路径>),或用 --new 生成草稿`,
    );
  }
  return factory(opts.instance);
}

/** 内置 proxy 接入 URL(官方 parseProxyUrl 内核形态 <base>/<client>/<instance>)。
 * 默认 8096(T08 审查 P2-6:官方文档+INSTALL_CN 端口表+server.ts 三层一致——
 * Proxy=8096 承接 LLM 代理;8420 是 MemoryCore 数据面)。 */
export function builtInProxyUrl(client: BuiltInId, instance: string, base = "http://127.0.0.1:8096"): string {
  return `${base.replace(/\/+$/, "")}/${client}/${instance}`;
}

/** header 预选四键占位符(T08 两家共享,消重复字面量)。 */
export const HEADER_PLACEHOLDERS = {
  "x-team-id": "<从面板获取的 team_id>",
  "x-agent-id": "<从面板获取的 agent_id>",
  "x-task-id": "<从面板获取的 task_id>",
  "x-conversation-id": "<自定义的会话标识>",
} as const;

export const userHome = (): string => homedir();
export const joinHome = (...p: string[]): string => join(homedir(), ...p);
