// 本地用量「供应商显示名」映射（2026-10-22 用户反馈「表里有些 provider 显示成裸 id」）。
// 背景：ZCode 的显示名登记在 **provider_config.json**（config.providerConfigRules.
// providerRules[] 的 providerId→providerName），而面板此前只读 config.json 的
// provider 字典 ⇒ StepFun-1/2、OpenCode Zen Free 等 id 无名，前端回退显示原始 id。
// 另：`account:bigmodel-*` 是**账户** id（providerName 为 null），走静态兜底表。
import { describe, it, expect } from "vitest";
import { parseProviderNames, providerDisplayName } from "../server/quota/localUsage.js";

describe("parseProviderNames", () => {
  it("provider_config.json 形状：providerRules 的 providerId→providerName", () => {
    const doc = {
      config: {
        providerConfigRules: {
          providerRules: [
            { providerId: "new-provider-2", providerName: "StepFun-1-6758" },
            { providerId: "new-provider-3", providerName: "StepFun-2-9421" },
            { providerId: "zen-free-relay", providerName: "OpenCode Zen Free" },
          ],
        },
      },
    };
    const m = parseProviderNames(doc);
    expect(m.get("new-provider-2")).toBe("StepFun-1-6758");
    expect(m.get("new-provider-3")).toBe("StepFun-2-9421");
    expect(m.get("zen-free-relay")).toBe("OpenCode Zen Free");
  });

  it("config.json 形状：provider 字典的 id→name", () => {
    const doc = { provider: { "builtin:bigmodel-coding-plan": { name: "BigModel - Coding Plan" } } };
    expect(parseProviderNames(doc).get("builtin:bigmodel-coding-plan")).toBe("BigModel - Coding Plan");
  });

  it("provider_config 形状优先于 provider 字典（同 id 不被后者覆盖）", () => {
    const doc = {
      config: { providerConfigRules: { providerRules: [{ providerId: "x", providerName: "来自 provider_config" }] } },
      provider: { x: { name: "来自 config.json" } },
    };
    expect(parseProviderNames(doc).get("x")).toBe("来自 provider_config");
  });

  it("providerName 为 null/空白的账户 id 被跳过（交给兜底表）", () => {
    const doc = {
      config: {
        providerConfigRules: {
          providerRules: [
            { providerId: "account:bigmodel-individual-coding-plan", providerName: null },
            { providerId: "account:bigmodel-start-plan", providerName: "   " },
          ],
        },
      },
    };
    const m = parseProviderNames(doc);
    expect(m.has("account:bigmodel-individual-coding-plan")).toBe(false);
    expect(m.has("account:bigmodel-start-plan")).toBe(false);
  });

  it("非法输入不抛：null / 字符串 / 空对象都得到空映射", () => {
    expect(parseProviderNames(null).size).toBe(0);
    expect(parseProviderNames("not-an-object").size).toBe(0);
    expect(parseProviderNames({}).size).toBe(0);
    expect(parseProviderNames({ config: { providerConfigRules: { providerRules: "x" } } }).size).toBe(0);
  });
});

describe("providerDisplayName", () => {
  const names = new Map([["zen-free-relay", "OpenCode Zen Free"]]);

  it("命中权威映射 → 显示名", () => {
    expect(providerDisplayName("zen-free-relay", names)).toBe("OpenCode Zen Free");
  });

  it("未命中但有兜底 → 兜底名（账户 id）", () => {
    expect(providerDisplayName("account:bigmodel-individual-coding-plan", names)).toBe("BigModel 个人 Coding Plan");
    expect(providerDisplayName("account:bigmodel-start-plan", names)).toBe("BigModel Coding Plan");
    expect(providerDisplayName("account:bigmodel-offpeak-idle-plan", names)).toBe("BigModel 闲时计划");
  });

  it("都没有 → null（前端回退显示原始 id，不报错）", () => {
    expect(providerDisplayName("some-unknown-id", names)).toBeNull();
  });

  it("权威映射优先于兜底表", () => {
    const m = new Map([["account:bigmodel-start-plan", "权威名"]]);
    expect(providerDisplayName("account:bigmodel-start-plan", m)).toBe("权威名");
  });
});
