import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeActiveProvider, readGatewayYaml, readSceneMax, readSceneCharCap, writeLlmBlock, readLlmHeaders } from "../server/yamlStore.js";

// 三保险契约（票 #9）：写入前自动备份（带时间戳）、注释保真（Document 模式）、
// 写入后回读 parse 校验。测试只操作临时目录副本，绝不触碰真实 yaml。
let dir: string;

const YAML_WITH_COMMENTS = `# 顶部文档注释：TDAI Gateway 配置
# 多行头部说明也必须保留
server:
  port: 8420
llm:
  # activeProvider 选当前生效厂商,切换=改这一行+重启 Gateway
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go          # 行内注释：OpenCode Go 中转
      baseUrl: "https://opencode.ai/zen/go/v1"
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "deepseek-v4-flash"
    - name: deepseek-official    # 行内注释：DeepSeek 官方
      baseUrl: "https://api.deepseek.com/v1"
      apiKeyEnv: "TDAI_KEY_DEEPSEEK"
      model: "deepseek-v4-flash"
      extra:
        disableThinking: true    # 官方侧必须关思考
  maxTokens: 4096
memory:
  pipeline:
    everyNConversations: 5       # 未蒸馏阈值
`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-yaml-"));
  writeFileSync(join(dir, "tdai-gateway.yaml"), YAML_WITH_COMMENTS, "utf-8");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("writeActiveProvider（三保险）", () => {
  it("切换后 activeProvider 变更且注释保真", () => {
    const p = join(dir, "tdai-gateway.yaml");
    writeActiveProvider(p, "deepseek-official");
    const text = readFileSync(p, "utf-8");
    expect(text).toContain('# activeProvider 选当前生效厂商');
    expect(text).toContain("# 行内注释：OpenCode Go 中转");
    expect(text).toContain("# 行内注释：DeepSeek 官方");
    expect(text).toContain("# 官方侧必须关思考");
    expect(text).toContain("# 未蒸馏阈值");
    expect(text).toContain("# 顶部文档注释");
    const view = readGatewayYaml(p);
    expect(view.activeProvider).toBe("deepseek-official");
    // 其余配置值不受影响
    expect(view.providers).toHaveLength(2);
    expect(view.everyNConversations).toBe(5);
  });

  it("写入前生成带时间戳的备份且内容等于原文", () => {
    const p = join(dir, "tdai-gateway.yaml");
    writeActiveProvider(p, "deepseek-official");
    const backups = readdirSync(dir).filter((f) => f.startsWith("tdai-gateway.yaml.bak-"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(dir, backups[0]!), "utf-8")).toBe(YAML_WITH_COMMENTS);
  });

  it("目标厂商不存在时抛错且不写盘（无备份无变更）", () => {
    const p = join(dir, "tdai-gateway.yaml");
    expect(() => writeActiveProvider(p, "no-such-provider")).toThrow(/no-such-provider/);
    expect(readFileSync(p, "utf-8")).toBe(YAML_WITH_COMMENTS);
    expect(readdirSync(dir).filter((f) => f.includes(".bak-"))).toHaveLength(0);
  });

  it("回读校验失败时不落半态（原样保留+报错）", () => {
    // 损坏 yaml 验证 fail-fast：解析失败即抛错、原文件不动
    const p = join(dir, "tdai-gateway.yaml");
    writeFileSync(p, "llm: [broken", "utf-8");
    expect(() => writeActiveProvider(p, "deepseek-official")).toThrow(/解析失败/);
    expect(readFileSync(p, "utf-8")).toBe("llm: [broken");
  });

  it("重复写入同值仍安全（幂等）", () => {
    const p = join(dir, "tdai-gateway.yaml");
    writeActiveProvider(p, "opencode-go");
    const view = readGatewayYaml(p);
    expect(view.activeProvider).toBe("opencode-go");
  });
});

describe("readSceneMax：场景块上限读 yaml 真值（2026-10-16 修面板误报）", () => {
  const YAML_WITH_PERSONA = `llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go
      baseUrl: "https://opencode.ai/zen/go/v1"
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "m"
memory:
  persona:
    maxScenes: 20
  pipeline:
    everyNConversations: 5
`;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tdai-panel-scenemax-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("yaml memory.persona.maxScenes=20 → 读 20（不返回硬编码 15）", () => {
    const p = join(dir, "gw.yaml");
    writeFileSync(p, YAML_WITH_PERSONA, "utf-8");
    expect(readSceneMax(p)).toBe(20);
  });

  it("无 persona 段 → 回落 15（与 MemoryCore config.ts ?? 15 同口径）", () => {
    const p = join(dir, "gw.yaml");
    writeFileSync(p, "llm:\n  activeProvider: x\nmemory:\n  pipeline:\n    everyNConversations: 5\n", "utf-8");
    expect(readSceneMax(p)).toBe(15);
  });

  it("maxScenes 非数字/非法值 → 回落 15（不把 NaN/0/负数当上限）", () => {
    const p = join(dir, "gw.yaml");
    writeFileSync(p, "memory:\n  persona:\n    maxScenes: \"abc\"\n", "utf-8");
    expect(readSceneMax(p)).toBe(15);
    writeFileSync(p, "memory:\n  persona:\n    maxScenes: 0\n", "utf-8");
    expect(readSceneMax(p)).toBe(15);
  });

  it("损坏 yaml → 抛错（调用方兜底回落，不静默返回 15 冒充真值）", () => {
    const p = join(dir, "gw.yaml");
    writeFileSync(p, "llm: [broken", "utf-8");
    expect(() => readSceneMax(p)).toThrow(/解析失败/);
  });
});

describe("readGatewayYaml.current：当前厂商合成视图（v3 单厂商兼容，2026-10-16）", () => {
  const YAML_V3 = `llm:
  baseUrl: "https://opencode.ai/zen/go/v1"
  apiKey: "\${TDAI_KEY_OPENCODE}"
  providerLabel: "opencode-go"
  model: "deepseek-v4.1-flash"
  maxTokens: 65536
  headers:
    x-opencode-session: "8ae1bd54-2614-41ae-9ada-c21a2a3e7a00"
  layers:
    l1:
      model: "deepseek-v4.1-flash"
      maxTokens: 32768
      disableThinking: true
memory:
  pipeline:
    everyNConversations: 5
`;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tdai-panel-current-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("v3 单厂商 yaml：current 由 llm 块合成（providerLabel→name，apiKeyEnv 从插值提取）", () => {
    const p = join(dir, "gw.yaml");
    writeFileSync(p, YAML_V3, "utf-8");
    const y = readGatewayYaml(p);
    expect(y.current).toEqual({
      name: "opencode-go",
      model: "deepseek-v4.1-flash",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiKeyEnv: "TDAI_KEY_OPENCODE",
      // headers 现值透出（2026-10-16 审计 P1-1：编辑表单预填，防专项头被静默抹掉）
      headers: { "x-opencode-session": "8ae1bd54-2614-41ae-9ada-c21a2a3e7a00" },
    });
    // v3 形态的 activeProvider/providers 仍为空（诚实：没有可切换列表）
    expect(y.activeProvider).toBe("");
    expect(y.providers).toEqual([]);
  });

  it("v2 形态（activeProvider+providers）：current 取命中项（行为不回退）", () => {
    const p = join(dir, "gw.yaml");
    writeFileSync(p, YAML_WITH_COMMENTS, "utf-8");
    const y = readGatewayYaml(p);
    expect(y.current.name).toBe("opencode-go");
    expect(y.current.model).toBe("deepseek-v4-flash");
    expect(y.current.apiKeyEnv).toBe("TDAI_KEY_OPENCODE");
  });

  it("providerLabel 缺失 → name 回落 baseUrl 主机名（2026-10-16 审计 P2-5：防空名误判 v2 死路径）", () => {
    const p = join(dir, "gw.yaml");
    writeFileSync(
      p,
      `llm:\n  baseUrl: "https://relay.example.com/v1"\n  apiKey: "\${TDAI_KEY_X}"\n  model: "m1"\n`,
      "utf-8",
    );
    expect(readGatewayYaml(p).current.name).toBe("relay.example.com");
  });

  it("providerLabel 与 baseUrl 都缺失 → name 回落 custom（不再走 v2 分支）", () => {
    const p = join(dir, "gw.yaml");
    writeFileSync(p, `llm:\n  apiKey: "\${TDAI_KEY_X}"\n  model: "m1"\n`, "utf-8");
    const y = readGatewayYaml(p);
    expect(y.current.name).toBe("custom");
    expect(y.current.baseUrl).toBe("");
  });

  it("v2 形态 current.headers 取命中条目 extra.headers", () => {
    const p = join(dir, "gw.yaml");
    writeFileSync(
      p,
      `llm:\n  activeProvider: "a"\n  providers:\n    - name: a\n      baseUrl: "https://a.example/v1"\n      apiKeyEnv: "K_A"\n      model: "m"\n      extra:\n        headers:\n          x-sess: "s-1"\n`,
      "utf-8",
    );
    expect(readGatewayYaml(p).current.headers).toEqual({ "x-sess": "s-1" });
  });
});

describe("writeLlmBlock/readLlmHeaders：headers 写读往返（2026-10-16 审计 P1-1）", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tdai-panel-llmhdr-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("带 headers 写入 → readLlmHeaders 读回原值（切换/编辑后专项头在位）", () => {
    const p = join(dir, "gw.yaml");
    writeFileSync(p, `llm:\n  baseUrl: "https://a.example/v1"\n  apiKey: "\${K}"\n  model: "m"\n`, "utf-8");
    writeLlmBlock(p, {
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiKey: "${TDAI_KEY_OPENCODE}",
      model: "deepseek-v4.1-flash",
      providerLabel: "opencode-go",
      headers: { "x-opencode-session": "sess-9" },
    });
    expect(readLlmHeaders(p)).toEqual({ "x-opencode-session": "sess-9" });
  });

  it("headers 缺省写入 → 删除键（防上一家专项头残留踩 400），readLlmHeaders 返回 undefined", () => {
    const p = join(dir, "gw.yaml");
    writeFileSync(
      p,
      `llm:\n  baseUrl: "https://a.example/v1"\n  apiKey: "\${K}"\n  model: "m"\n  headers:\n    x-old: "1"\n`,
      "utf-8",
    );
    writeLlmBlock(p, { baseUrl: "https://b.example/v1", apiKey: "${K}", model: "m2", providerLabel: "b" });
    expect(readLlmHeaders(p)).toBeUndefined();
    const text = readFileSync(p, "utf-8");
    expect(text).not.toContain("x-old");
  });

  it("maxConcurrency：带值落盘、缺省保留现值（2026-10-18 按厂商并发）", () => {
    const p = join(dir, "gw.yaml");
    writeFileSync(p, `llm:\n  baseUrl: "https://a.example/v1"\n  apiKey: "\${K}"\n  model: "m"\n  maxConcurrency: 2\n`, "utf-8");
    writeLlmBlock(p, { baseUrl: "https://b.example/v1", apiKey: "\${K}", model: "m2", providerLabel: "b" });
    expect(readGatewayYaml(p).maxConcurrency).toBe(2); // 缺省=保留
    writeLlmBlock(p, { baseUrl: "https://c.example/v1", apiKey: "\${K}", model: "m3", providerLabel: "c", maxConcurrency: 1 });
    expect(readGatewayYaml(p).maxConcurrency).toBe(1); // 带值=覆盖
  });

  it("损坏 yaml → readLlmHeaders 返回 undefined（不抛，调用方按无头处理）", () => {
    const p = join(dir, "gw.yaml");
    writeFileSync(p, "llm: [broken", "utf-8");
    expect(readLlmHeaders(p)).toBeUndefined();
  });

  it("readSceneCharCap：yaml 显式值生效；缺失/非法回落代码默认 32000", () => {
    const p = join(dir, "cap.yaml");
    writeFileSync(p, `memory:\n  persona:\n    sceneCharCap: 300000\n`, "utf-8");
    expect(readSceneCharCap(p)).toBe(300000);

    writeFileSync(p, `memory:\n  persona:\n    maxScenes: 24\n`, "utf-8");
    expect(readSceneCharCap(p)).toBe(32000);

    writeFileSync(p, `memory:\n  persona:\n    sceneCharCap: -5\n`, "utf-8");
    expect(readSceneCharCap(p)).toBe(32000);

    writeFileSync(p, "memory: [broken", "utf-8");
    expect(readSceneCharCap(p)).toBe(32000);
  });
});
