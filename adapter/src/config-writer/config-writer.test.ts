import { describe, it, expect } from "vitest";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import {
  mergeConfig,
  ConfigConflictError,
  ConfigParseError,
  ConfigUnsafeKeyError,
} from "./config-writer.js";

/**
 * T02 配置写入器(GWT 按格式分流,方案 §8.1):
 * JSON=重解析深比较+未知字段键序保留;TOML=键值语义等价;YAML=注释逐字保留;
 * env=键值文本手术;损坏配置一律 throw 不产出文本(落盘由调用方负责)。
 */

describe("T02 JSON 写入器", () => {
  it("GWT: Given 已有配置 When 写入目标字段 Then 目标更新且未知字段键序保留", () => {
    const original = JSON.stringify({
      apiKey_env: "OPENAI_API_KEY",
      name: "my-harness",
      customUnknown: { keep: true },
      zLast: 1,
    });
    const out = mergeConfig("json", original, { name: "renamed", newTop: "x" });
    const parsed = JSON.parse(out) as Record<string, unknown>;
    expect(parsed.name).toBe("renamed");
    expect(parsed.newTop).toBe("x");
    expect(parsed.customUnknown).toEqual({ keep: true });
    expect(parsed.zLast).toBe(1);
    expect(Object.keys(parsed)).toEqual([
      "apiKey_env",
      "name",
      "customUnknown",
      "zLast",
      "newTop",
    ]);
  });

  it("GWT: Given anchor When 写入 Then patch 落在 anchor 下且顶层其他字段不动", () => {
    const original = JSON.stringify({ provider: { old: 1 }, theme: "dark" });
    const out = mergeConfig(
      "json",
      original,
      { baseUrl: "http://127.0.0.1:8096/cb/default/v1", model: "m1" },
      { anchor: "provider" },
    );
    const parsed = JSON.parse(out) as {
      provider: Record<string, unknown>;
      theme: string;
    };
    expect(parsed.provider.baseUrl).toContain("/cb/default/v1");
    expect(parsed.provider.old).toBe(1);
    expect(parsed.theme).toBe("dark");
  });

  it("GWT: Given 受保护键(guardKeys)值不同 When 写入 Then 报错并给出两端取值", () => {
    const original = JSON.stringify({ model: "gpt-a" });
    expect(() =>
      mergeConfig("json", original, { model: "gpt-b" }, { guardKeys: ["model"] }),
    ).toThrow(ConfigConflictError);
    try {
      mergeConfig("json", original, { model: "gpt-b" }, { guardKeys: ["model"] });
    } catch (e) {
      const ce = e as ConfigConflictError;
      expect(ce.key).toBe("model");
      expect(ce.originalValue).toBe("gpt-a");
      expect(ce.patchValue).toBe("gpt-b");
      expect(String(ce.message)).toContain("gpt-a");
      expect(String(ce.message)).toContain("gpt-b");
    }
  });

  it("守卫边界: guardKeys 之外的键值不同 → 正常更新(写入器本职)", () => {
    const out = mergeConfig(
      "json",
      JSON.stringify({ model: "gpt-a", other: 1 }),
      { model: "gpt-b" },
      { guardKeys: ["unrelated.key"] },
    );
    expect(JSON.parse(out)).toEqual({ model: "gpt-b", other: 1 });
  });

  it("GWT: Given 损坏 JSON When 写入 Then 报配置损坏且不产出文本", () => {
    expect(() => mergeConfig("json", "{ not valid", { a: 1 })).toThrow(
      ConfigParseError,
    );
  });

  it("GWT(非默认输入): Given 数字键与深层嵌套 anchor When 写入 Then 语义正确", () => {
    const original = JSON.stringify({ m: { "1": { deep: true }, "2": {} } });
    const out = mergeConfig(
      "json",
      original,
      { deep: false, added: 1 },
      { anchor: "m.1" },
    );
    const parsed = JSON.parse(out) as {
      m: Record<string, { deep: boolean; added?: number }>;
    };
    expect(parsed.m["1"].deep).toBe(false);
    expect(parsed.m["1"].added).toBe(1);
    expect(parsed.m["2"]).toEqual({});
  });
});

describe("T02 TOML 写入器(键值语义等价)", () => {
  const tomlFixture = `# 顶层注释:codex 配置
model = "gpt-5"
model_provider = "official"

[model_providers.official]
name = "OpenAI"
base_url = "https://api.openai.com/v1"
`;

  it("GWT: Given 已有 TOML When 写入新 provider 段 Then 语义等价且未知键保留", () => {
    const out = mergeConfig(
      "toml",
      tomlFixture,
      {
        name: "Team Proxy",
        base_url: "http://127.0.0.1:8096/codex/default",
        wire_api: "responses",
      },
      { anchor: "model_providers.tdai" },
    );
    const parsed = parseToml(out) as {
      model: string;
      model_provider: string;
      model_providers: Record<string, Record<string, string>>;
    };
    expect(parsed.model).toBe("gpt-5");
    expect(parsed.model_provider).toBe("official");
    expect(parsed.model_providers.official.base_url).toBe("https://api.openai.com/v1");
    expect(parsed.model_providers.tdai.base_url).toContain("/codex/default");
    expect(parsed.model_providers.tdai.wire_api).toBe("responses");
  });

  it("GWT: Given 损坏 TOML When 写入 Then 报配置损坏", () => {
    expect(() => mergeConfig("toml", "key = [unclosed", { a: 1 })).toThrow(
      ConfigParseError,
    );
  });

  it("GWT: Given 受保护键值不同 When 写入 Then 报错含两端取值", () => {
    expect(() =>
      mergeConfig("toml", tomlFixture, { model: "other" }, { guardKeys: ["model"] }),
    ).toThrow(ConfigConflictError);
  });
});

describe("T02 YAML 写入器(注释逐字保留)", () => {
  const yamlFixture = `# dsh 主配置(v0.2)
gateway:
  host: 127.0.0.1
  port: 8420  # 网关端口,勿改
name: dsh-dev
`;

  it("GWT: Given 含注释 YAML When 写入 Then 注释逐字保留且键值正确", () => {
    const out = mergeConfig("yaml", yamlFixture, { name: "dsh-via-proxy", extra: 1 });
    expect(out).toContain("# dsh 主配置(v0.2)");
    expect(out).toContain("# 网关端口,勿改");
    const parsed = parseYaml(out) as {
      gateway: { host: string; port: number };
      name: string;
      extra: number;
    };
    expect(parsed.gateway.host).toBe("127.0.0.1");
    expect(parsed.gateway.port).toBe(8420);
    expect(parsed.name).toBe("dsh-via-proxy");
    expect(parsed.extra).toBe(1);
  });

  it("GWT: Given anchor When 写入 Then patch 落在 anchor 下且注释保留", () => {
    const out = mergeConfig(
      "yaml",
      yamlFixture,
      { baseURL: "http://127.0.0.1:8096/dsh/default" },
      { anchor: "gateway" },
    );
    expect(out).toContain("# 网关端口,勿改");
    const parsed = parseYaml(out) as { gateway: Record<string, unknown> };
    expect(parsed.gateway.baseURL).toContain("/dsh/default");
  });

  it("GWT: Given 损坏 YAML When 写入 Then 报配置损坏", () => {
    expect(() => mergeConfig("yaml", "a: [unclosed", { b: 1 })).toThrow(
      ConfigParseError,
    );
  });
});

describe("T02 env 写入器(文本手术)", () => {
  const envFixture = `# harness 环境变量
ANTHROPIC_BASE_URL=http://127.0.0.1:8096/claude-code/default
ANTHROPIC_AUTH_TOKEN=sk-mem-old
# 尾注释
`;

  it("GWT: Given 已有 env When 写入 Then 目标键替换+新键追加+注释行保留", () => {
    const out = mergeConfig("env", envFixture, {
      ANTHROPIC_AUTH_TOKEN: "sk-mem-new",
      ANTHROPIC_MODEL: "glm-5.3",
    });
    expect(out).toContain("ANTHROPIC_BASE_URL=http://127.0.0.1:8096/claude-code/default");
    expect(out).toContain("ANTHROPIC_AUTH_TOKEN=sk-mem-new");
    expect(out).not.toContain("sk-mem-old");
    expect(out).toContain("ANTHROPIC_MODEL=glm-5.3");
    expect(out).toContain("# harness 环境变量");
    expect(out).toContain("# 尾注释");
  });

  it("GWT: Given 非法 env 行(无=)When 写入 Then 报配置损坏", () => {
    expect(() => mergeConfig("env", "THIS_LINE_IS_BROKEN\n", { A: "1" })).toThrow(
      ConfigParseError,
    );
  });
});

describe("T02 审查修复(四件套闭环)", () => {
  it("P0: Given patch 含 __proto__ When 写入 Then 抛 ConfigUnsafeKeyError 且无原型污染", () => {
    const original = JSON.stringify({ a: 1 });
    const patch = JSON.parse('{"__proto__":{"polluted":"yes"}}') as Record<string, unknown>;
    expect(() => mergeConfig("json", original, patch)).toThrow(ConfigUnsafeKeyError);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getOwnPropertyNames(Object.prototype)).not.toContain("polluted");
  });

  it("P0: Given anchor 途经 __proto__ When 写入 Then 抛错不污染", () => {
    const original = JSON.stringify({ a: 1 });
    expect(() =>
      mergeConfig("json", original, { sub: 1 }, { anchor: "__proto__.x" }),
    ).toThrow(ConfigUnsafeKeyError);
    expect(({} as Record<string, unknown>).sub).toBeUndefined();
  });

  it("P0: Given patch 顶层键为 constructor/prototype When 写入 Then 抛错", () => {
    expect(() => mergeConfig("json", "{}", { constructor: 1 })).toThrow(ConfigUnsafeKeyError);
    expect(() => mergeConfig("json", "{}", { prototype: 1 })).toThrow(ConfigUnsafeKeyError);
  });

  it("P1: YAML 嵌套 patch 深合并——兄弟键与行尾注释保留(不整树替换)", () => {
    const fixture = `# dsh 主配置(v0.2)
gateway:
  host: 127.0.0.1
  port: 8420  # 网关端口,勿改
name: dsh-dev
`;
    const out = mergeConfig("yaml", fixture, { gateway: { host: "0.0.0.0" } });
    expect(out).toContain("# dsh 主配置(v0.2)");
    expect(out).toContain("# 网关端口,勿改");
    const parsed = parseYaml(out) as { gateway: { host: string; port: number }; name: string };
    expect(parsed.gateway.host).toBe("0.0.0.0");
    expect(parsed.gateway.port).toBe(8420);
    expect(parsed.name).toBe("dsh-dev");
  });

  it("P1: YAML 标量覆盖已有对象 → 结构冲突(与 JSON/TOML 一致)", () => {
    const fixture = "gateway:\n  host: 127.0.0.1\n";
    expect(() => mergeConfig("yaml", fixture, { gateway: "replaced" })).toThrow(
      ConfigConflictError,
    );
  });

  it("P1: YAML guardKeys 嵌套路径生效", () => {
    const fixture = "gateway:\n  host: 127.0.0.1\n";
    expect(() =>
      mergeConfig("yaml", fixture, { gateway: { host: "h2" } }, { guardKeys: ["gateway.host"] }),
    ).toThrow(ConfigConflictError);
  });

  it("P1: env 兼容 CRLF 输入(不再误报非法行)", () => {
    const out = mergeConfig("env", "A=old\r\nB=keep\r\n", { A: "new" });
    expect(out).toContain("A=new");
    expect(out).toContain("B=keep");
    expect(out).not.toContain("A=old");
  });

  it("P1: JSON 数字类键与字符串键混排 → 语义等价断言(键序重排为已知局限)", () => {
    const original = '{"b":1,"1":2,"a":3}';
    const out = mergeConfig("json", original, { c: 4 });
    const parsed = JSON.parse(out) as Record<string, number>;
    // 语义等价:全部键值保留且目标字段写入
    expect(parsed).toEqual({ b: 1, "1": 2, a: 3, c: 4 });
  });

  it("P2: TOML guard 冲突消息含两端取值", () => {
    const fixture = 'model = "gpt-5"\n';
    try {
      mergeConfig("toml", fixture, { model: "other" }, { guardKeys: ["model"] });
      expect.unreachable("应抛冲突");
    } catch (e) {
      expect(String((e as Error).message)).toContain("gpt-5");
      expect(String((e as Error).message)).toContain("other");
    }
  });
});
