/**
 * T09 codex 内置描述(官方接入文档 agents/codex/README.md 实证):
 * ~/.codex/config.toml(TOML——T09 兑现 format=toml,T02 smol-toml 承接);
 * 锚点 [model_providers.team-proxy],wire_api="responses" 必填,base_url 不带 /v1
 * (/v1 双陷阱:server.ts:229-246 codex base 自带 /v1 拼 responses,proxy 双路径兼容,
 * 统一惯例 base 都填 /<agent>/<spaceId>)。
 * 凭据(Q12 无 env 机制档):experimental_bearer_token 为明文凭据三件套
 * (明文落盘+权限提示+得失明示)——CLI 不持有凭据,模板不含 token 值,hardNotes 提示必填。
 * Plan 模式 gate(文档 §对比表):「首次需手动切 Plan 模式」——hardNotes 提示。
 */
import type { HarnessDescriptor } from "../engine/descriptor.js";
import { builtInProxyUrl, joinHome } from "./index.js";

export function codexDescriptor(instance = "default"): HarnessDescriptor {
  return {
    id: "codex",
    memoryProvider: "tdai",
    // Q12 无 env 机制档:官方形态即明文(experimental_bearer_token)——三件套=明文+权限提示+得失明示
    credentialNote:
      "凭据提示(Q12 无 env 机制档):codex 使用 TOML experimental_bearer_token 明文存凭据(官方形态,无 env 间接引用机制)——请自行补填业务 user_key;权限提示:config.toml 请确保仅当前用户可读写(明文凭据档的得失明示:便捷但泄漏面大于 env 方案);该文件属用户本机配置,请勿提交进版本库;tdai-connect 不写入凭据值、不读取、不上传该值,但回滚备份 .bak-* 为原文件全文快照,将含该明文。",
    hardNotes: [
      "硬约束:experimental_bearer_token 必填(业务 user_key,从面板获取)——模板不含该值,首接请按官方文档示例补齐",
      "硬约束:顶层 model_provider = \"team-proxy\" 必填(模板只写 [model_providers.team-proxy] 段,不含顶层键)——另建议 disable_response_storage = true(官方 README)",
      "提示:codex 首次使用需手动切换 Plan 模式(官方对比表:Session init 非自动);TOML 写入为键值语义等价,注释不保留",
    ],
    detect: { configFile: joinHome(".codex", "config.toml") },
    channels: [
      {
        type: "proxy",
        protocol: "openai-responses",
        write: {
          file: joinHome(".codex", "config.toml"),
          format: "toml",
          anchor: "model_providers.team-proxy",
        },
        template: {
          name: "TDAI team-proxy",
          wire_api: "responses",
          base_url: builtInProxyUrl("codex", instance),
        },
      },
    ],
  };
}
