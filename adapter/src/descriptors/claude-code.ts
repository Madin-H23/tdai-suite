/**
 * T07 claude-code 内置描述(官方形态,setup-claude-code.sh 实证):
 * ~/.claude/settings.json 的 env 键写 ANTHROPIC_BASE_URL(anchor=env 深合并,
 * 用户已有 env 其余键保留);tdai 用户 token 经 ANTHROPIC_CUSTOM_HEADERS 由
 * 用户补填(CLI 不持有凭据,Q12 有 env 机制档——内置模板无明文)。
 * settings 双形态(user/project):默认 user scope;project scope 由用户以
 * 外挂描述文件或 --new 定制(project 路径因目录而异,不作内置)。
 */
import type { HarnessDescriptor } from "../engine/descriptor.js";
import { builtInProxyUrl, joinHome } from "./index.js";

export function claudeCodeDescriptor(instance = "default"): HarnessDescriptor {
  return {
    id: "claude-code",
    memoryProvider: "tdai",
    // Q12 有 env 机制档:CLI 不持有凭据,模板无明文——补填由用户在本机配置完成
    credentialNote:
      '凭据补填(Q12):CLI 不写入任何凭据;请在 ~/.claude/settings.json 的 env 中自行补填 ANTHROPIC_CUSTOM_HEADERS = "X-Tdai-User-Token: <你的 tdai 用户 token>"。若改用项目级 .claude/settings.json,勿将 token 提交进版本库。',
    detect: { configFile: joinHome(".claude", "settings.json") },
    channels: [
      {
        type: "proxy",
        protocol: "anthropic-messages",
        // 顶层合并(patch 自带 env 壳)——T02 anchor 语义是「patch 写入 anchor 路径之下」,
        // 若再设 anchor="env" 会双层嵌套(T07 测试实证);与 T05b --new 草稿形态保持一致
        write: {
          file: joinHome(".claude", "settings.json"),
          format: "json",
        },
        template: {
          env: { ANTHROPIC_BASE_URL: builtInProxyUrl("claude-code", instance) },
        },
      },
    ],
  };
}
