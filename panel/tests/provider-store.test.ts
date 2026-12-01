import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { upsertProvider, readGatewayYaml } from "../server/yamlStore.js";

let dir: string;
const YAML = `# 头部注释
llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go          # 行内注释
      baseUrl: "https://opencode.ai/zen/go/v1"
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "deepseek-v4-flash"
      models:
        - deepseek-v4-flash
      extra:
        headers:
          x-opencode-session: "sess-1"
    - name: deepseek-official
      baseUrl: "https://api.deepseek.com/v1"
      apiKeyEnv: "TDAI_KEY_DEEPSEEK"
      model: "deepseek-v4-flash"
      extra:
        disableThinking: true
`;

const NEW_P = {
  name: "new-vendor",
  baseUrl: "https://api.newvendor.com/v1",
  apiKeyEnv: "TDAI_KEY_NEWVENDOR",
  model: "flash",
  models: ["flash", "pro"],
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-pstore-"));
  writeFileSync(join(dir, "tdai-gateway.yaml"), YAML, "utf-8");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("upsertProvider（P3 厂商管理写路径）", () => {
  it("新增厂商：条目落 yaml、既有注释保真、生成备份", () => {
    const p = join(dir, "tdai-gateway.yaml");
    upsertProvider(p, NEW_P);
    const view = readGatewayYaml(p);
    expect(view.providers.map((x) => x.name)).toContain("new-vendor");
    expect(view.providers).toHaveLength(3);
    const text = readFileSync(p, "utf-8");
    expect(text).toContain("# 头部注释");
    expect(text).toContain("# 行内注释");
    expect(text).toContain("x-opencode-session");
    expect(text).toContain("disableThinking: true");
    expect(readdirSync(dir).filter((f) => f.includes(".bak-"))).toHaveLength(1);
  });

  it("新增重名厂商 → 抛错不写盘", () => {
    const p = join(dir, "tdai-gateway.yaml");
    expect(() => upsertProvider(p, { ...NEW_P, name: "opencode-go" })).toThrow(/已存在/);
    expect(readGatewayYaml(p).providers).toHaveLength(2);
  });

  it("修改既有厂商（originalName）→ 字段更新且条目顺序不变", () => {
    const p = join(dir, "tdai-gateway.yaml");
    upsertProvider(
      p,
      { ...NEW_P, name: "deepseek-official", models: ["deepseek-v4-flash", "deepseek-v4-pro", "new-model"] },
      "deepseek-official",
    );
    const view = readGatewayYaml(p);
    expect(view.providers.map((x) => x.name)).toEqual(["opencode-go", "deepseek-official"]);
    const ds = view.providers.find((x) => x.name === "deepseek-official")!;
    expect(ds.baseUrl).toBe("https://api.newvendor.com/v1");
    expect(ds.models).toContain("new-model");
  });

  it("修改不存在的厂商 → 抛错", () => {
    const p = join(dir, "tdai-gateway.yaml");
    expect(() => upsertProvider(p, NEW_P, "ghost")).toThrow(/不存在/);
  });

  it("必填缺失（name/baseUrl/apiKeyEnv 为空）→ 抛错", () => {
    const p = join(dir, "tdai-gateway.yaml");
    expect(() => upsertProvider(p, { ...NEW_P, name: "" })).toThrow(/name/);
    expect(() => upsertProvider(p, { ...NEW_P, baseUrl: "" })).toThrow(/baseUrl/);
    expect(() => upsertProvider(p, { ...NEW_P, apiKeyEnv: "" })).toThrow(/apiKeyEnv/);
  });

  it("新增条目带 disableThinking/headers → 回读一致", () => {
    const p = join(dir, "tdai-gateway.yaml");
    upsertProvider(p, {
      ...NEW_P,
      disableThinking: true,
      headers: { "x-custom": "v1" },
    });
    const v = readGatewayYaml(p).providers.find((x) => x.name === "new-vendor")!;
    expect(v.disableThinking).toBe(true);
    expect(v.extraHeaders).toEqual({ "x-custom": "v1" });
  });
});
