/**
 * T08 openclaw 内置描述(官方接入文档 agents/openclaw/README.md 实证):
 * ~/.openclaw/openclaw.json(JSON),深锚点 models.providers.memory-proxy,
 * 写 baseUrl+headers 四 header+api=openai-completions。凭据 apiKey(sk-mem-
 * user_key)不进内置模板(Q12 明文落盘档)。协议仲裁同 hermes(挂 issue #8):
 * 管线层 protocol=anthropic-messages,接入层按文档 openai-completions 形态写。
 * 硬约束:x-task-id 当前必填;x-conversation-id 需每对话手动更换。
 */
import type { HarnessDescriptor } from "../engine/descriptor.js";
import { builtInProxyUrl, joinHome, HEADER_PLACEHOLDERS } from "./index.js";

export function openclawDescriptor(instance = "default"): HarnessDescriptor {
  return {
    id: "openclaw",
    memoryProvider: "tdai",
    credentialNote:
      "凭据提示(Q12 明文落盘档):本模板不含 apiKey;接入后请在 ~/.openclaw/openclaw.json 的 models.providers.memory-proxy.apiKey 自行补填业务 user_key(明文落盘为本凭据档位:该文件属用户本机配置,请勿提交进版本库;tdai-connect 不读取、不上传该值,但回滚备份 .bak-* 为原文件全文快照,将含该明文)。",
    hardNotes: [
      "硬约束:x-task-id 当前必填——从面板获取;若暂无 task,可按官方约定在 sessionInit.defaultTaskId 配 no-task 作固定值",
      "硬约束:x-conversation-id 为用户静态指定,openclaw 不自动管理 session ID——每次新对话须手动更换,否则记忆串话",
      "提示:模板未含 models[].id 列表(官方要求 id 与上游模型匹配),首接请按官方文档示例补齐",
    ],
    detect: { configFile: joinHome(".openclaw", "openclaw.json") },
    channels: [
      {
        type: "proxy",
        protocol: "anthropic-messages",
        write: {
          file: joinHome(".openclaw", "openclaw.json"),
          format: "json",
          anchor: "models.providers.memory-proxy",
        },
        template: {
          baseUrl: builtInProxyUrl("openclaw", instance),
          api: "openai-completions",
          headers: { ...HEADER_PLACEHOLDERS },
          request: { allowPrivateNetwork: true },
        },
      },
    ],
  };
}
