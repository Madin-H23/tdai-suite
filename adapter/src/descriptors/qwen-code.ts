/**
 * T11 qwen-code 内置描述(issue #11,联网取证 2026-11-18 落盘 issue 评论):
 * - 配置 ~/.qwen/settings.json;自定义 provider 走 modelProviders.openai 数组
 *   (id/name/baseUrl/envKey),security.auth.selectedType=openai,model.name(官方 QwenLM docs)
 * - proxy 通道=伪装 codebuddy(官方 agents/README.md:186 背书:其他平台可伪装白名单之一接入);
 *   baseUrl 落在 /codebuddy/<spaceId>,写 /qwen-code/ 会 404(白名单不含 qwen-code)
 * - 伪装代价须明示:Langfuse trace 的 agent_source 标签失真、aux 分类与 mem 命令按 codebuddy 判据
 * - 凭据(Q12 env 机制档):envKey 引用环境变量,配置文件无明文;security.auth.selectedType=openai
 * 形态依据:qwen-code/docs/users/configuration/model-providers.md + 官方 README:186
 */
import type { HarnessDescriptor } from "../engine/descriptor.js";
import { builtInProxyUrl, joinHome } from "./index.js";

export function qwenCodeDescriptor(instance = "default"): HarnessDescriptor {
  const configFile = joinHome(".qwen", "settings.json");
  return {
    id: "qwen-code",
    memoryProvider: "tdai",
    credentialNote:
      "凭据提示(Q12 env 机制档):模板以 envKey 引用环境变量持有 sk-mem- user_key,配置文件不含明文——请在启动 qwen 的环境导出该 envKey 对应变量(或在 ~/.qwen/.env 配置);tdai-connect 不写入/不读取/不上传该值。凭据形态匹配 Qwen Code 官方 modelProviders 约定。",
    hardNotes: [
      "伪装代价(必读):qwen-code 未进 Proxy 白名单,本模板伪装为 codebuddy 走 /codebuddy/ 路由——Langfuse trace 的 agent_source 标签失真、aux 分类与 mem 命令按 codebuddy 判据执行",
      "baseUrl 落点 /codebuddy/<spaceId>,切勿改为 /qwen-code/(白名单外,404)",
      "凭据走 envKey(环境变量),勿把明文写进 settings.json;security.auth.selectedType 须为 openai",
      "模型 ID 须与部署方 PROXY_UPSTREAM_MODEL 一致:首次接入请把 modelProviders.openai[0].id 与 model.name 都改成上游模型 ID;该键受冲突保护,复跑 apply 不会覆盖你的修改(若模板默认值与你的不同,属预期保护行为,不视为错误)",
      "已知问题:ACP 场景可能忽略 settings(官方 issue LLM-27117),verify 探活兜底",
    ],
    detect: { configFile },
    channels: [
      {
        type: "proxy",
        protocol: "openai-chat",
        // 无 anchor:template 三键(modelProviders/security/model)均在 settings.json 根层(官方形态)
        write: { file: configFile, format: "json" },
        template: {
          // 官方形态:modelProviders.openai 数组(伪装 codebuddy 落点)
          modelProviders: {
            openai: [
              {
                id: "tdai-memory-codebuddy",
                name: "TDAI Memory (via codebuddy disguise)",
                baseUrl: builtInProxyUrl("codebuddy", instance),
                envKey: "TDAI_MEMORY_KEY",
              },
            ],
          },
          // 审查 P2-1:selectedType/model.name 必写,否则 provider 不被选中、sessionInit 无法完成
          security: { auth: { selectedType: "openai" } },
          model: { name: "tdai-memory-codebuddy" },
        },
      },
    ],
  };
}
