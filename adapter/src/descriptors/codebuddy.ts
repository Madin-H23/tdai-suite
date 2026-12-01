/**
 * T07 codebuddy 内置描述:白名单协议 openai-chat(supported-agents.ts:46 实证)。
 * ⚠ 形态待考证(挂 issue #7,T11 qwen-code 伪装依赖本模板前须补证):
 * 配置路径与键形状无官方脚本可证,按 openai-chat 惯例给 ~/.codebuddy/config.json
 * 的 baseURL 键;凭据(apiKey)不进内置模板(Q12:CLI 不持有凭据,无明文)。
 */
import type { HarnessDescriptor } from "../engine/descriptor.js";
import { builtInProxyUrl, joinHome } from "./index.js";

export function codebuddyDescriptor(instance = "default"): HarnessDescriptor {
  return {
    id: "codebuddy",
    memoryProvider: "tdai",
    // Q12 无 env 机制档(待官方取证):凭据须明文落配置文件——三件套之「得失明示」
    credentialNote:
      "凭据提示(Q12):本模板不含 apiKey;接入后请在 ~/.codebuddy/config.json 自行补填 apiKey 字段(明文落盘为本工具凭据档位:该文件属用户本机配置,请勿提交进版本库;tdai-connect 不读取、不存储、不上传该值)。",
    detect: { configFile: joinHome(".codebuddy", "config.json") },
    channels: [
      {
        type: "proxy",
        protocol: "openai-chat",
        write: {
          file: joinHome(".codebuddy", "config.json"),
          format: "json",
        },
        template: { baseURL: builtInProxyUrl("codebuddy", instance) },
      },
    ],
  };
}
