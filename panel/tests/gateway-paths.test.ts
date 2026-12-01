// 生产路径防呆回归（2026-10-16 全面迁移 v3）：面板的网关启动件/yaml 默认值
// 必须指向 v3。历史缺口：v3 迁移（10-14）只换了网关启动链，面板四处路径
// （gatewayProcess BAT_PATH / keyStore batPath / config yamlPath+batPath /
// start-panel.bat）一直指 v2——点面板「重启网关」= 生产静默回滚 v2，
// 10-15 09:14 与 10-16 10:30 两度真实误触发。本测试钉防呆。
import { describe, it, expect } from "vitest";

import { loadConfig } from "../server/config.js";
import { GATEWAY_BAT_PATH } from "../server/gatewayProcess.js";

const V3_BAT_SUFFIX = "start-gateway-hidden-v3.bat";
// 分隔符无关（CI 在 ubuntu 上跑，path.join 产出正斜杠；本机 Windows 为反斜杠）
const V3_YAML_SUFFIX_RE = /v3-wt[/\\]MemoryCore[/\\]tdai-gateway\.yaml$/;

describe("面板生产路径指向 v3（全面迁移回归）", () => {
  it("config 默认 yamlPath = v3 yaml（env 未覆盖时）", () => {
    const cfg = loadConfig({});
    expect(V3_YAML_SUFFIX_RE.test(cfg.yamlPath)).toBe(true);
  });

  it("config 默认 batPath = v3 启动件", () => {
    const cfg = loadConfig({});
    expect(cfg.batPath.endsWith(V3_BAT_SUFFIX)).toBe(true);
  });

  it("env TDAI_GATEWAY_CONFIG 仍可覆盖 yamlPath（部署灵活性不回退）", () => {
    const cfg = loadConfig({ TDAI_GATEWAY_CONFIG: "D:\\some\\other\\gw.yaml" });
    expect(cfg.yamlPath).toBe("D:\\some\\other\\gw.yaml");
  });

  it("面板重启拉起的启动件 = v3（GATEWAY_BAT_PATH 导出常量）", () => {
    expect(GATEWAY_BAT_PATH.endsWith(V3_BAT_SUFFIX)).toBe(true);
    expect(GATEWAY_BAT_PATH).not.toBe("D:\\develop\\TencentDB-Agent-Memory\\start-gateway-hidden.bat");
  });
});
