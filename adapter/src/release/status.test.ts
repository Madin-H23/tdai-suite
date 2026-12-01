import { describe, it, expect } from "vitest";
import {
  nodeVersionStatus,
  harnessEolStatus,
  buildStatusMatrix,
  renderStatusMatrix,
  envCheck,
  type ScanRow,
} from "./status.js";
import { BUILT_IN_IDS } from "../descriptors/index.js";

/**
 * T16 status 矩阵 + doctor 版本/EOL/环境检测(issue #16, M4 收口)。
 * 纪律:纯函数、输入注入、不碰真实配置(生产不可触碰);判断类(EOL)给明示提示不替用户拍板。
 */

describe("T16 status 矩阵", () => {
  it("buildStatusMatrix:11 内置 harness 全覆盖,扫描结果映射到对应行", () => {
    const rows: ScanRow[] = [
      { name: "claude-code", connected: true, proxyBase: "http://127.0.0.1:8096", instance: "default" },
      { name: "codex", connected: false },
    ];
    const matrix = buildStatusMatrix(rows, [...BUILT_IN_IDS]);
    expect(matrix.length).toBe(BUILT_IN_IDS.length); // 11 行全覆盖
    const cc = matrix.find((m) => m.harness === "claude-code")!;
    expect(cc.connected).toBe(true);
    expect(cc.proxyBase).toBe("http://127.0.0.1:8096");
    const cx = matrix.find((m) => m.harness === "codex")!;
    expect(cx.connected).toBe(false);
    // 未在扫描结果里的 harness → 默认未接入
    expect(matrix.find((m) => m.harness === "dsh")!.connected).toBe(false);
  });

  it("renderStatusMatrix:表头+每 harness 一行+状态标记,确定性", () => {
    const matrix = buildStatusMatrix([{ name: "claude-code", connected: true }], [...BUILT_IN_IDS]);
    const text = renderStatusMatrix(matrix);
    expect(text).toMatch(/harness/i);
    expect(text).toMatch(/claude-code/);
    expect(text).toMatch(/已接入|connected|✓/i);
    expect(text).toMatch(/未接入|disconnected|✗/i);
    expect(text).toBe(renderStatusMatrix(buildStatusMatrix([{ name: "claude-code", connected: true }], [...BUILT_IN_IDS])));
  });
});

describe("T16 doctor Node 版本 / EOL / 环境检测", () => {
  it("nodeVersionStatus:>=22.16 OK,低于则过低,EOL 老版本明示", () => {
    expect(nodeVersionStatus("22.16.0").level).toBe("ok");
    expect(nodeVersionStatus("24.0.0").level).toBe("ok");
    expect(nodeVersionStatus("22.15.0").level).toBe("low");
    expect(nodeVersionStatus("20.0.0").level).toBe("eol");
    expect(nodeVersionStatus("18.0.0").level).toBe("eol");
    expect(nodeVersionStatus("bogus").level).toBe("unknown");
  });

  it("harnessEolStatus:已知 EOL harness 给提示,未知不改判", () => {
    // 判断类:只给候选+提示,不替用户拍板(coerce 类)
    const eol = harnessEolStatus("opencode", "1.x");
    expect(eol.eol).toBe(true);
    expect(eol.note).toMatch(/EOL|升级|2\.0/i);
    const ok = harnessEolStatus("claude-code", undefined);
    expect(ok.eol).toBe(false);
  });

  it("envCheck:TDAI_PROXY_MAIN_MODEL_FILE 存在/缺失两态,不读真实环境", () => {
    const withEnv = envCheck({ TDAI_PROXY_MAIN_MODEL_FILE: "/tmp/model.json" });
    expect(withEnv.mainModelFileSet).toBe(true);
    expect(withEnv.items.some((i) => i.name === "TDAI_PROXY_MAIN_MODEL_FILE")).toBe(true);
    const without = envCheck({});
    expect(without.mainModelFileSet).toBe(false);
  });

  it("envCheck:USERPROFILE 与 homedir 双路径提示(Windows e2e 双覆盖前置)", () => {
    const r = envCheck({ USERPROFILE: "C:\\Users\\test" });
    expect(r.items.some((i) => /USERPROFILE|homedir/i.test(i.name))).toBe(true);
  });
});
