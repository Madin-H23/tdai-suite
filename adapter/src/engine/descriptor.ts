import { isAbsolute } from "node:path";
import { parse as parseYaml } from "yaml";

/**
 * T05 描述文件(通用适配器核心,GWT issue #5):声明式 harness 描述(YAML)+ schema 校验。
 * memoryProvider 为多记忆系统抽象预留字段(一期只实现 tdai)。
 * 安全模型(T05 审查 P1-3 裁决):外挂描述文件 = 信任其声明的写入路径——描述文件
 * 由用户/社区提供,加载方(T05/CLI)在 plan 文案中展示完整绝对目标路径,由人工确认
 * 后才写入;写入前按声明格式预解析既有目标(格式不符即抛错,不做格式转换)。
 * format 契约(T05 审查 P1-2):M1 显式只支持 json;其余格式(toml/yaml/env)立票。
 */
export type ChannelType = "proxy" | "hook+mcp" | "mcp" | "guide";

export interface ChannelWrite {
  file: string;
  format: ConfigFormat;
  anchor?: string;
}

export type ConfigFormat = "json" | "toml" | "yaml" | "env";

export interface ChannelSpec {
  type: ChannelType;
  protocol?: "anthropic-messages" | "openai-chat" | "openai-responses";
  /** proxy 通道的声明式写入(无此项=需代码钩子;外挂描述文件无钩子时降级) */
  write?: ChannelWrite;
  /** proxy 通道写入的键值模板(anchor 之下) */
  template?: Record<string, unknown>;
  /** mcp 通道注册信息(T11/#24:transport 声明决定写入键形态) */
  mcpServers?: {
    file: string;
    serverName: string;
    url?: string;
    /** stdio=command+args / httpUrl=httpUrl / sse=url(旧式) / 缺省=url 向后兼容 */
    transport?: "stdio" | "httpUrl" | "sse" | "url-legacy";
    /** stdio:启动命令 */
    command?: string;
    /** stdio:启动参数 */
    args?: string[];
  };
  /**
   * hook+mcp 通道安装声明(T12):代码钩子安装器(非声明式写入)。
   * 引擎 apply 分派到内置安装器,在调用方注入的沙箱 HOME 下落位脚本+注册 config;
   * gatewayUrl 是 capture/recall 端点(MemoryCore 数据面 8420),nodeBin 缺省 process.execPath。
   */
  hook?: {
    /** 内置安装器白名单标识(未知值拒绝,防静默空转) */
    installer: string;
    /** Gateway URL(capture/recall 端点) */
    gatewayUrl: string;
    /** node 可执行文件;缺省 process.execPath */
    nodeBin?: string;
  };
}

export interface HarnessDescriptor {
  id: string;
  detect: {
    configFile: string;
    /** 旧配置否决(T09):legacy 文件存在即拒绝写入并明示(如 dsh v0.1 旧 shape 已作废) */
    veto?: { file: string; message: string };
  };
  channels: ChannelSpec[];
  /** 多记忆系统预留(一期固定 tdai) */
  memoryProvider?: string;
  /** 代码钩子声明(T05 预留,T09 兑现):apply 走内置钩子替代声明式合并(如 dsh-patch-merge) */
  hooks?: Record<string, string>;
  /** 凭据提示(Q12 分档):内置 adapter 告知用户凭据谁填/填哪/防入库——CLI plan 输出 */
  credentialNote?: string;
  /** 硬约束文案(如 header 预选双家的 x-task-id 必填/x-conversation-id 手动更换)——plan 确认与 verify 提示 */
  hardNotes?: string[];
}

const CHANNEL_TYPES = new Set(["proxy", "hook+mcp", "mcp", "guide"]);
/** format 支持集(T09 审查 P2-5:提为模块常量,消 per-channel 循环内新建) */
const FORMATS = new Set(["json", "yaml", "toml"]);
/** 内置钩子白名单(T09 审查 P2-3:未知 hooks.apply 静默落标准合并=语义分歧) */
const KNOWN_HOOKS = new Set(["dsh-patch-merge"]);
/** mcp transport 白名单(T11/#24:未知值静默落旧 url 会语义分歧) */
const MCP_TRANSPORTS = new Set(["stdio", "httpUrl", "sse", "url-legacy"]);
/** 内置 hook 安装器白名单(T12:未知值静默空转会误导用户,显式拒绝) */
const HOOK_INSTALLERS = new Set(["zcode-process-hooks"]);

export function loadDescriptor(yamlText: string): HarnessDescriptor {
  // 空/非对象 YAML 文档 → 空对象,交由 validateDescriptor 报缺字段(不裸崩,审查 P2-4)
  const doc = (parseYaml(yamlText) ?? {}) as HarnessDescriptor;
  return doc;
}

export function validateDescriptor(d: HarnessDescriptor): string[] {
  const errors: string[] = [];
  if (!d || typeof d !== "object") return ["描述文件不是对象"];
  if (!d.id || typeof d.id !== "string") errors.push("缺少 id(harness 标识)");
  if (!Array.isArray(d.channels) || d.channels.length === 0) {
    errors.push("缺少 channels(通道声明,至少一项)");
  }
  if (!d.detect?.configFile) errors.push("缺少 detect.configFile");
  // detect.veto 校验(T09 审查 P2-4):message 必填(防报错文案 undefined)+file 绝对路径
  if (d.detect?.veto) {
    if (!d.detect.veto.message) errors.push("detect.veto.message 必填(否则报错文案缺失)");
    if (d.detect.veto.file && !isAbsolute(d.detect.veto.file)) {
      errors.push(`detect.veto.file 须为绝对路径: ${String(d.detect.veto.file)}`);
    }
  }
  // hooks.apply 校验(T09 审查 P2-3):未知钩子值静默落标准合并会造成语义分歧
  if (d.hooks?.apply && !KNOWN_HOOKS.has(d.hooks.apply)) {
    errors.push(`hooks.apply 非法: ${String(d.hooks.apply)}(已知钩子:${[...KNOWN_HOOKS].join("/")})`);
  }
  if (Array.isArray(d.channels)) {
    for (const ch of d.channels) {
      if (!CHANNEL_TYPES.has(ch.type)) {
        errors.push(`channel.type 非法: ${String(ch.type)}(允许 ${[...CHANNEL_TYPES].join("/")})`);
      }
      // format 契约(T05 审查 P1-2 立票,T08 兑现 yaml,T09 兑现 toml);其余仍拒绝
      if (ch.write && !FORMATS.has(ch.write.format)) {
        errors.push(
          `write.format 仅支持 json/yaml/toml(${ch.write.format} 不在支持集)`,
        );
      }
      // 路径防护(T05 审查 P1-3):写入目标须绝对路径,plan 文案将展示完整路径供人工确认
      if (ch.write && !isAbsolute(ch.write.file)) {
        errors.push(`write.file 须为绝对路径: ${String(ch.write.file)}`);
      }
      if (ch.mcpServers && !isAbsolute(ch.mcpServers.file)) {
        errors.push(`mcpServers.file 须为绝对路径: ${String(ch.mcpServers.file)}`);
      }
      // T11/#24:transport 非法值拒绝(未知值静默落 url 会语义分歧)
      if (ch.mcpServers?.transport && !MCP_TRANSPORTS.has(ch.mcpServers.transport)) {
        errors.push(
          `mcpServers.transport 非法: ${String(ch.mcpServers.transport)}(允许 ${[...MCP_TRANSPORTS].join("/")})`,
        );
      }
      // stdio:command 缺省由引擎兜底,但显式给的 args 必须是数组(否则写出畸形配置)
      if (ch.mcpServers?.transport === "stdio" && ch.mcpServers.args !== undefined && !Array.isArray(ch.mcpServers.args)) {
        errors.push("mcpServers.transport=stdio 时 args 须为数组");
      }
      if (ch.mcpServers?.command !== undefined && typeof ch.mcpServers.command !== "string") {
        errors.push("mcpServers.command 须为字符串");
      }
      // hook+mcp 通道(T12):须声明 hook 安装器,否则不可执行(避免静默降级/空转)
      if (ch.type === "hook+mcp") {
        if (!ch.hook) {
          errors.push("hook+mcp 通道须声明 hook 安装信息(installer/gatewayUrl)");
        } else {
          if (!HOOK_INSTALLERS.has(ch.hook.installer)) {
            errors.push(
              `hook.installer 非法: ${String(ch.hook.installer)}(允许 ${[...HOOK_INSTALLERS].join("/")})`,
            );
          }
          if (!ch.hook.gatewayUrl || typeof ch.hook.gatewayUrl !== "string") {
            errors.push("hook.gatewayUrl 须为非空字符串(capture/recall 端点)");
          }
          if (ch.hook.nodeBin !== undefined && typeof ch.hook.nodeBin !== "string") {
            errors.push("hook.nodeBin 须为字符串");
          }
        }
      }
    }
  }
  return errors;
}
