/**
 * T12 zcode 内置描述(issue #12):zcode 是 hook+mcp 通道唯一实证载体。
 * - hook+mcp 通道:引擎分派到 installHooks(src/hooks/zcode.ts),把用户自建
 *   tdai-capture/tdai-recall-inject 收编为去用户化 env 驱动通用模板,落位到调用方
 *   注入的沙箱 HOME(测试)/真实 HOME(CLI 生产),注册到 config.json 的 hooks.events。
 * - Gateway URL=8420(MemoryCore 数据面,capture/recall 端点);Proxy=8096 是 LLM 面,
 *   两者分工见 T08 端口取证(官方文档+INSTALL_CN+server.ts 三层一致)。
 * - mcp 检索载体统一为 T06 产物(thin mcp server 五工具),自建 bridge 不落位(逻辑并入 T06)。
 * - 安全:脚本无硬编码绝对路径/凭据,暂存路径由 TDAI_PENDING_STORE 注入 env;
 *   CLI apply 会写真实 ~/.zcode/cli/config.json——测试必须注入沙箱 HOME(红线)。
 */
import type { HarnessDescriptor } from "../engine/descriptor.js";
import { joinHome } from "./index.js";

/** MemoryCore 数据面 Gateway(capture/recall 端点);非 Proxy 8096。 */
export const ZCODE_GATEWAY_URL = "http://127.0.0.1:8420";

export function zcodeDescriptor(): HarnessDescriptor {
  const configFile = joinHome(".zcode", "cli", "config.json");
  return {
    id: "zcode",
    memoryProvider: "tdai",
    credentialNote:
      "凭据提示(env 机制):hook 脚本经 TDAI_GATEWAY_API_KEY 环境变量读取 Gateway 凭据,脚本文件不含明文;请在启动 ZCode 的环境中导出该变量(或由 Gateway 侧配置维护)。tdai-connect 不写入/不读取/不上传凭据值。mcp 检索由 T06 薄 server 经 localhost 桥接,Gateway 侧凭据由用户自维护。",
    hardNotes: [
      "通道类型=hook+mcp:UserPromptSubmit 触发 recall 注入(additionalContext),Stop 触发 capture 沉淀 L0;脚本为 env 驱动通用模板,无硬编码用户路径/凭据,暂存经 TDAI_PENDING_STORE 注入",
      "生产写入提示:CLI apply 会在真实 HOME 落位 ~/.zcode/hooks/tdai-{capture,recall-inject}.mjs 并注册 ~/.zcode/cli/config.json 的 hooks.events(UserPromptSubmit/Stop)。测试/演练须注入沙箱 HOME,严禁触碰真实配置(PII/凭据红线)",
      "mcp 检索载体统一为 T06 产物(thin server 五工具 recall/search/capture 等);自建 mcp-bridges 脚本不落位,逻辑已并入 T06",
      "幂等与回滚:重复 apply 不重复注册 hook;rollback <txId> 经聚合事务一次还原脚本落位与 config 注册(单 txId 覆盖三文件)",
    ],
    detect: { configFile },
    channels: [
      {
        type: "hook+mcp",
        hook: {
          installer: "zcode-process-hooks",
          gatewayUrl: ZCODE_GATEWAY_URL,
        },
      },
    ],
  };
}
