/**
 * T09 dsh 内置描述(官方接入文档 agents/dsh/README.md 实证,v0.2+ 形态):
 * 双文件=引擎写一+引导一——
 * - 引擎写:~/.dsh/profiles/web/cordis.patch.yml(顶层数组 YAML,超出声明式锚点
 *   表达力→hooks.apply="dsh-patch-merge" 内置钩子:按 id=llm-deepseek 替换/追加,
 *   其他 patch 项保留)
 * - 引导:~/.dsh/.credentials.yaml(refs 段,chmod 600 硬要求)+chmod 700 ~/.dsh
 *   (credentialNote+hardNotes 提示,CLI 不写凭据文件)
 * baseURL 不带 /v1(adapter 内部拼 ${baseURL}/v1/messages,源码 messages-api.ts:14-17)。
 * v0.1 旧 shape(~/.dsh/settings.yaml)检测:detect.veto 拒绝写入明示作废(票面 GWT)。
 * 协议仲裁:dsh v0.2+ 走 Anthropic Messages(文档头部明示)→protocol=anthropic-messages。
 */
import type { HarnessDescriptor } from "../engine/descriptor.js";
import { builtInProxyUrl, joinHome } from "./index.js";

export function dshDescriptor(instance = "default"): HarnessDescriptor {
  return {
    id: "dsh",
    memoryProvider: "tdai",
    // Q12 明文落盘档(credentials.yaml refs 段):CLI 不写凭据文件,用户手填+chmod
    credentialNote:
      "凭据提示(Q12 明文落盘档):请在 ~/.dsh/.credentials.yaml 的 refs.PROXY_USER_KEY 自行补填业务 user_key(明文落盘为本凭据档位);该文件请勿提交进版本库;tdai-connect 不读取、不上传该值,且不写该文件(权限硬要求 chmod 600 由用户自行设置)。",
    hardNotes: [
      "硬约束:权限要求 chmod 700 ~/.dsh 与 chmod 600 ~/.dsh/.credentials.yaml(dsh 启动时校验)",
      "双文件:引擎写入 cordis.patch.yml;凭据文件 .credentials.yaml 请按官方 §1.2 手工创建并填 refs.PROXY_USER_KEY",
      "提示:复跑 apply 会对 id=llm-deepseek 整项替换(你在该项内的 models 等自定义会丢失,请先备份);yaml 重序列化不保留注释",
      "提示:模板未含 models[] 列表(官方要求 id 与上游匹配),请按官方示例补齐",
    ],
    detect: {
      configFile: joinHome(".dsh", "profiles", "web", "cordis.patch.yml"),
      veto: {
        file: joinHome(".dsh", "settings.yaml"),
        message:
          "这是 dsh v0.1.x 旧 shape(setup-proxy.sh 生成,官方已于 2026-09-29 作废)——请先按官方文档 §0.3 迁移到 v0.2(cordis.patch.yml + .credentials.yaml)后重试,本工具不写入 v0.2 目标文件以免双态混用",
      },
    },
    hooks: { apply: "dsh-patch-merge" },
    channels: [
      {
        type: "proxy",
        protocol: "anthropic-messages",
        write: {
          file: joinHome(".dsh", "profiles", "web", "cordis.patch.yml"),
          format: "yaml",
        },
        // 整个 patch 项即 template(hooks.dsh-patch-merge 按 template.id 替换/追加)
        template: {
          id: "llm-deepseek",
          name: "@deepseek-ai/dsh-llm-deepseek-api-key",
          config: {
            apiKeyEnv: "PROXY_USER_KEY",
            baseURL: builtInProxyUrl("dsh", instance),
            reasoningEffort: "high",
          },
        },
      },
    ],
  };
}
