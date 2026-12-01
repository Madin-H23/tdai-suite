/**
 * T11 antigravity-cli 内置描述(issue #11,联网取证 2026-11-18 落盘 issue 评论):
 * - proxy 通道不可行:官方 modelProvider 仅接受 gemini,自定义端点走 GOOGLE_GEMINI_BASE_URL
 *   (Gemini 协议),与 TDAI Proxy 的 openai-chat 不匹配;社区方案(二进制 patch)不纳入一期
 *   ⇒ 仅声明 mcp 通道(纯检索,沉淀靠模型主动 capture)
 * - MCP 配置路径:官方文档称全局 ~/.gemini/config/mcp_config.json + workspace .agents/mcp_config.json
 *   均支持,但 issue#60 + agy1.2.10 实测 CLI 静默忽略 workspace 级 ⇒ 写全局路径
 * - transport=stdio:T06 薄 MCP server(src/mcp/mcp-server.ts startStdio)为行分隔 JSON-RPC 桥,
 *   注册 command/args(#24 transport 声明),不写 url
 * 形态依据:antigravity.google/docs/mcp + antigravity-cli#60 + qcode.cc/docs/ide/antigravity
 */
import type { HarnessDescriptor } from "../engine/descriptor.js";
import { joinHome } from "./index.js";

export function antigravityDescriptor(): HarnessDescriptor {
  const configFile = joinHome(".gemini", "config", "mcp_config.json");
  return {
    id: "antigravity-cli",
    memoryProvider: "tdai",
    credentialNote:
      "凭据提示:mcp 通道不持有任何 harness 凭据——薄 MCP server 经 localhost 桥接本机 Memory Gateway, Gateway 侧凭据由用户在其配置中自行维护;tdai-connect 不写入/不读取/不上传凭据值。",
    hardNotes: [
      "通道局限:antigravity-cli 仅 mcp 通道(主动检索)。官方 modelProvider 仅接受 gemini、自定义端点走 GOOGLE_GEMINI_BASE_URL(Gemini 协议),与 TDAI Proxy 的 openai-chat 不匹配 ⇒ 无 proxy 全量注入/自动沉淀;沉淀靠模型在会话内主动调用 capture 工具(出处:issue #11 评论 / 官方 troubleshooting)",
      "MCP 路径:写全局 ~/.gemini/config/mcp_config.json;workspace 级 .agents/mcp_config.json 虽在官方文档列出,但 agy CLI(issue#60,1.2.10 实测)静默忽略——勿用 workspace 级",
      "注册后请在 agy 内用 /mcp 查看 server 状态;工具面 recall/search/capture 若未列出,先确认 serverName 未被占用并重启 agy",
      "transport=stdio:注册 command/args(薄 MCP server),不写 url/httpUrl;本机需可用 npx(未安装 tdai-connect 时由 npx 自动拉取)",
    ],
    detect: { configFile },
    channels: [
      {
        type: "mcp",
        mcpServers: {
          file: configFile,
          serverName: "tdai-memory",
          transport: "stdio",
          command: "npx",
          args: ["-y", "tdai-connect", "mcp"],
        },
      },
    ],
  };
}
