import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDescriptor, validateDescriptor } from "./descriptor.js";
import { runEngine } from "./engine.js";

/**
 * T05 描述文件引擎(通用适配器核心,GWT issue #5):
 * - 合成 harness 描述文件走通 detect→scan→plan→apply→verify→rollback 全流程
 * - schema 校验(缺 id/channels 报错;memoryProvider 预留字段)
 * - 通道降级:受支持通道缺代码钩子时自动降级下一通道并明示
 * - 与 T02 写入器/T03 账本集成:apply 经账本事务(可回滚),guardKeys 来自账本叶子键
 */

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-engine-test-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const syntheticDescriptor = (configFile: string): string => `
id: synthetic-harness
memoryProvider: tdai
detect:
  configFile: ${configFile}
channels:
  - type: proxy
    protocol: openai-chat
    write:
      file: ${configFile}
      format: json
      anchor: modelProviders.tdai
    template:
      baseUrl: "http://127.0.0.1:8096/synthetic-harness/default"
      model: "test-model"
  - type: mcp
    mcpServers:
      file: ${configFile}
      serverName: tdai-memory
`;

describe("T05 描述文件 schema 校验", () => {
  it("合法描述文件(含 memoryProvider 预留字段)加载成功", () => {
    const d = loadDescriptor(syntheticDescriptor(join(dir, "cfg.json")));
    expect(d.id).toBe("synthetic-harness");
    expect(d.memoryProvider).toBe("tdai");
    expect(validateDescriptor(d)).toEqual([]);
  });

  it("缺 id → 校验报错;缺 channels → 校验报错", () => {
    const noId = loadDescriptor(syntheticDescriptor(join(dir, "cfg.json")).replace("id: synthetic-harness\n", ""));
    expect(validateDescriptor(noId).length).toBeGreaterThan(0);
    const noChannels = loadDescriptor(
      syntheticDescriptor(join(dir, "cfg.json")).replace(/channels:[\s\S]*$/, ""),
    );
    expect(validateDescriptor(noChannels).some((e) => e.includes("channels"))).toBe(true);
  });
});

describe("T05 引擎六步全流程(合成 harness)", () => {
  it("GWT: detect→scan→plan→apply→verify→rollback 全流程走通且 rollback 还原", async () => {
    const configFile = join(dir, "cfg.json");
    writeFileSync(configFile, JSON.stringify({ theme: "dark", custom: { a: 1 } }), "utf-8");
    const d = loadDescriptor(syntheticDescriptor(configFile));
    expect(validateDescriptor(d)).toEqual([]);

    // probe stub:注入假探针(引擎支持探针注入,不真连网络)
    const probeStub = async () => ({ ok: true, detail: "stub 200" });

    const plan = await runEngine(d, {
      workDir: dir,
      ledgerPath: join(dir, "state.json"),
      probe: probeStub,
      mode: "plan",
    });
    expect(plan.changes.length).toBeGreaterThan(0);
    expect(plan.descriptorId).toBe("synthetic-harness");

    const applied = await runEngine(d, {
      workDir: dir,
      ledgerPath: join(dir, "state.json"),
      probe: probeStub,
      mode: "apply",
    });
    expect(applied.txId).toBeTruthy();
    // 配置被写入(anchor 下),未知字段保留
    const written = JSON.parse(readFileSync(configFile, "utf-8")) as {
      theme: string;
      custom: { a: number };
      modelProviders: { tdai: { baseUrl: string; model: string } };
    };
    expect(written.modelProviders.tdai.baseUrl).toContain("/synthetic-harness/default");
    expect(written.theme).toBe("dark");
    expect(written.custom).toEqual({ a: 1 });

    // verify(apply 模式内已含 verify 步,此处直接断言结果)
    expect(applied.verify?.ok).toBe(true);

    // rollback 还原
    const { rollback } = await import("../ledger/ledger.js");
    rollback(applied.txId as string, { ledgerPath: join(dir, "state.json") });
    expect(readFileSync(configFile, "utf-8")).toBe(
      JSON.stringify({ theme: "dark", custom: { a: 1 } }),
    );
  });

  it("GWT(幂等): 已配置过再 apply Then scan 复用不重写", async () => {
    const configFile = join(dir, "cfg.json");
    writeFileSync(
      configFile,
      JSON.stringify({ modelProviders: { tdai: { baseUrl: "http://127.0.0.1:8096/synthetic-harness/default", model: "test-model" } } }),
      "utf-8",
    );
    const d = loadDescriptor(syntheticDescriptor(configFile));
    const applied = await runEngine(d, {
      workDir: dir,
      ledgerPath: join(dir, "state.json"),
      probe: async () => ({ ok: true, detail: "stub" }),
      mode: "apply",
    });
    expect(applied.scanReused).toBe(true); // 引擎识别已接入,复用不重复写
    expect(applied.changes.length).toBe(0);
  });

  it("通道降级: 受支持通道无写入锚点(钩子缺失)→ 降级下一通道并明示", async () => {
    // proxy 通道无 write(= 需要 hooks 代理,外挂描述文件无钩子)→ 降级 mcp
    const desc = `
id: hookless
detect:
  configFile: ${dir}/x.json
channels:
  - type: proxy
    protocol: openai-chat
  - type: mcp
    mcpServers:
      file: ${dir}/mcp.json
      serverName: tdai-memory
`;
    const d = loadDescriptor(desc);
    const result = await runEngine(d, {
      workDir: dir,
      ledgerPath: join(dir, "state.json"),
      probe: async () => ({ ok: true, detail: "stub" }),
      mode: "plan",
    });
    expect(result.selectedChannel.type).toBe("mcp");
    expect(result.degradedFrom).toBe("proxy");
    expect(result.degradeNotice).toContain("降级");
  });
});

describe("T05 审查修复(四件套闭环)", () => {
  it("P1-1: 全通道不可执行 → plan 带 unexecutable 显式标记,apply 抛错不空转假成功", async () => {
    const desc = `
id: nothing-works
detect:
  configFile: ${dir}/nw.json
channels:
  - type: proxy
    protocol: openai-chat
`;
    const d = loadDescriptor(desc);
    const plan = await runEngine(d, {
      workDir: dir,
      ledgerPath: join(dir, "state.json"),
      mode: "plan",
    });
    expect(plan.unexecutable).toBe(true);
    expect(plan.changes).toEqual([]);
    await expect(
      runEngine(d, {
        workDir: dir,
        ledgerPath: join(dir, "state.json"),
        mode: "apply",
      }),
    ).rejects.toThrow(/所有通道均不可执行/);
  });

  it("P1-2: format 不在支持集 → validateDescriptor 拒绝(M1 契约立票,T08 兑现 yaml、T09 兑现 toml;样本更新为 ini)", () => {
    const desc = `
id: ini-harness
detect:
  configFile: ${dir}/x.ini
channels:
  - type: proxy
    write:
      file: ${dir}/x.ini
      format: ini
    template:
      a: 1
`;
    const d = loadDescriptor(desc);
    const errors = validateDescriptor(d);
    expect(errors.some((e) => e.includes("仅支持 json/yaml/toml"))).toBe(true);
  });

  it("P1-3: write.file 非绝对路径 → validateDescriptor 拒绝", () => {
    const desc = `
id: rel-path
detect:
  configFile: ${dir}/x.json
channels:
  - type: proxy
    write:
      file: relative/path.json
      format: json
    template:
      a: 1
`;
    const d = loadDescriptor(desc);
    expect(validateDescriptor(d).some((e) => e.includes("绝对路径"))).toBe(true);
  });

  it("P2-4: 空 YAML → validateDescriptor 报缺字段不裸崩", () => {
    const d = loadDescriptor("# 只有注释\n");
    const errors = validateDescriptor(d);
    expect(errors.length).toBeGreaterThan(0);
  });

  it("P2-5: channel.type 拼写错误 → validateDescriptor 报枚举错误", () => {
    const desc = `
id: typo
detect:
  configFile: ${dir}/x.json
channels:
  - type: proxee
`;
    const d = loadDescriptor(desc);
    expect(validateDescriptor(d).some((e) => e.includes("channel.type 非法"))).toBe(true);
  });

  it("P1-1: detect.configFile 存在性入 EngineResult(detect 步不空转)", async () => {
    const configFile = join(dir, "exists.json");
    writeFileSync(configFile, "{}", "utf-8");
    const d = loadDescriptor(syntheticDescriptor(configFile));
    const applied = await runEngine(d, {
      workDir: dir,
      ledgerPath: join(dir, "state.json"),
      probe: async () => ({ ok: true, detail: "stub" }),
      mode: "apply",
    });
    expect(applied.configFileFound).toBe(true);
  });
});

/** T11 随带 #24:引擎 mcpServers transport 声明——按声明写入对应键,缺省 url 向后兼容。 */
describe("T11/#24 mcpServers transport 分派", () => {
  const tpl = (file: string, transport?: string): string => `id: mcp-transport-harness
detect:
  configFile: ${file}
channels:
  - type: mcp
    mcpServers:
      file: ${file}
      serverName: tdai-memory
${transport ? `      transport: ${transport}` : ""}`;

  const applyAndRead = async (transport: string | undefined, tag: string): Promise<Record<string, unknown>> => {
    const file = join(dir, `mcp-${tag}.json`);
    const d = loadDescriptor(tpl(file, transport));
    expect(validateDescriptor(d)).toEqual([]);
    await runEngine(d, {
      workDir: dir,
      ledgerPath: join(dir, `mcp-${tag}-state.json`),
      probe: async () => ({ ok: true, detail: "stub" }),
      mode: "apply",
    });
    const cfg = JSON.parse(readFileSync(file, "utf-8")) as Record<string, unknown>;
    return ((cfg.mcpServers as Record<string, unknown>)?.["tdai-memory"] ?? {}) as Record<string, unknown>;
  };

  it("transport=stdio → 写 command+args,不写 url", async () => {
    const server = await applyAndRead("stdio", "stdio");
    expect(server.command).toBe("npx");
    expect(server.args).toEqual(["-y", "tdai-connect", "mcp"]);
    expect(server.url).toBeUndefined();
  });

  it("transport=httpUrl → 写 httpUrl 键", async () => {
    const server = await applyAndRead("httpUrl", "httpurl");
    expect(server.httpUrl).toBeTruthy();
    expect(server.url).toBeUndefined();
  });

  it("transport=sse → 写 url 键(旧式 SSE)", async () => {
    const server = await applyAndRead("sse", "sse");
    expect(server.url).toBeTruthy();
    expect(server.httpUrl).toBeUndefined();
  });

  it("未声明 transport → 写 url 键(向后兼容 T05)", async () => {
    const server = await applyAndRead(undefined, "default");
    expect(server.url).toBeTruthy();
  });

  it("非法 transport → schema 拒绝", () => {
    const d = loadDescriptor(tpl(join(dir, "mcp-bad.json"), "bogus"));
    expect(validateDescriptor(d).some((e) => e.includes("transport"))).toBe(true);
  });
});
