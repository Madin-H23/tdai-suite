/**
 * T08 hermes 内置描述(官方接入文档 agents/hermes/README.md 实证):
 * ~/.hermes/config.yaml(YAML 格式——T08 放开 format 契约,T02 yaml 合并承接);
 * 锚点 model,写 base_url+default_headers 四 header。凭据 api_key(sk-mem- user_key)
 * 不进内置模板(Q12 明文落盘档:三件套文案)。
 * 协议仲裁(挂 issue #8):管线层 protocol=anthropic-messages(白名单:59-60+hermes.ts
 * 自订正),接入层按文档 openai 端点形态写(base_url 由客户端拼 /v1/chat/completions)。
 * 硬约束(文档 §已知限制):x-task-id 当前必填;x-conversation-id 需每对话手动更换。
 */
import type { HarnessDescriptor } from "../engine/descriptor.js";
import { builtInProxyUrl, joinHome, HEADER_PLACEHOLDERS } from "./index.js";

export function hermesDescriptor(instance = "default"): HarnessDescriptor {
  return {
    id: "hermes",
    memoryProvider: "tdai",
    // Q12 明文落盘档(api_key=sk-mem- user_key):三件套=明文+不入库+CLI 不持有;
    // T08 审查 P2-8:回滚备份 .bak-* 为原文件全文快照(含 api_key 明文)如实告知
    credentialNote:
      "凭据提示(Q12 明文落盘档):本模板不含 api_key;接入后请在 ~/.hermes/config.yaml 的 model.api_key 自行补填业务 user_key(明文落盘为本凭据档位:该文件属用户本机配置,请勿提交进版本库;tdai-connect 不读取、不上传该值,但回滚备份 .bak-* 为原文件全文快照,将含该明文)。",
    hardNotes: [
      "硬约束:x-task-id 当前必填——从面板获取;若暂无 task,可按官方约定在 sessionInit.defaultTaskId 配 no-task 作固定值",
      "硬约束:x-conversation-id 为用户静态指定,hermes 不自动管理 session ID——每次新对话须手动更换,否则记忆串话",
      "提示:模板未含 model.default/provider 等字段,首接请按官方文档示例补齐完整 provider 配置",
    ],
    detect: { configFile: joinHome(".hermes", "config.yaml") },
    channels: [
      {
        type: "proxy",
        protocol: "anthropic-messages",
        write: {
          file: joinHome(".hermes", "config.yaml"),
          format: "yaml",
          anchor: "model",
        },
        template: {
          // patch 为锚内内容(anchor=model 下钻后合并;T07 实证:带壳+anchor 会双层嵌套)
          base_url: builtInProxyUrl("hermes", instance),
          default_headers: { ...HEADER_PLACEHOLDERS },
        },
      },
    ],
  };
}
