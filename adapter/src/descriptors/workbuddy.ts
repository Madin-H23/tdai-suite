/**
 * T07 workbuddy 内置描述:白名单协议 openai-responses(supported-agents.ts:48 实证,
 * 票面「模板按实写」=按白名单实际协议而非可能漂移的文档)。
 * ⚠ 形态待考证(挂 issue #7;若 T11 及后续票复用 responses 形态,落地前同须补证):
 * 配置路径与键形状无官方脚本可证,按 responses 惯例给 baseURL 键;凭据不进内置模板。
 */
import type { HarnessDescriptor } from "../engine/descriptor.js";
import { builtInProxyUrl, joinHome } from "./index.js";

export function workbuddyDescriptor(instance = "default"): HarnessDescriptor {
  return {
    id: "workbuddy",
    memoryProvider: "tdai",
    // Q12 分档待官方取证:先按无 env 机制档给「明文+不入库+不持有」三件套文案
    credentialNote:
      "凭据提示(Q12):本模板不含凭据键;接入后请在 ~/.workbuddy/config.json 按官方凭据机制自行补填(明文落盘为本工具凭据档位:请勿提交进版本库;tdai-connect 不读取、不存储、不上传该值)。凭据机制待官方取证后在 #7 回填。",
    detect: { configFile: joinHome(".workbuddy", "config.json") },
    channels: [
      {
        type: "proxy",
        protocol: "openai-responses",
        write: {
          file: joinHome(".workbuddy", "config.json"),
          format: "json",
        },
        template: { baseURL: builtInProxyUrl("workbuddy", instance) },
      },
    ],
  };
}
