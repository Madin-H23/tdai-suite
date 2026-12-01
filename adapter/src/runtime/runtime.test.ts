import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  draftFromAnswers,
  detectCustomProvider,
  takeoverNotice,
  PI_NOTE,
  yesGuard,
  missingNewAnswers,
  draftPaths,
  validateDraft,
} from "./runtime.js";
import { loadDescriptor, validateDescriptor } from "../engine/descriptor.js";
import { runEngine } from "../engine/engine.js";

/**
 * T05b connect 运行时交互(issue #23,GWT):
 * - --new 问答生成草稿(草稿须能被 T05 引擎加载校验;测试骨架可自校验)
 * - --best 检测非 proxy 自定义供应商 → 显著提示模型接管代价
 * - --yes 仅限 header 预选(flag 契约,M1 报错)
 * - list/--detect 注明 pi 不进一期原因
 * - gemini-cli 外挂描述文件示例(examples/,须过 schema 且通道降级明示)
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("T05b --new 问答生成草稿(draftFromAnswers)", () => {
  it("GWT: 生成的描述文件草稿可被 loadDescriptor+validateDescriptor 零错误加载", () => {
    const d = draftFromAnswers({
      id: "my-harness",
      // 平台无关路径形态(posix 形态在 win/lin 两端 isAbsolute 均 true;CI 为 linux)
      configFile: "/home/me/.myagent/config.json",
      protocol: "openai-chat",
      proxyBase: "http://127.0.0.1:8420",
      proxyClient: "codebuddy",
      instance: "my-harness",
    });
    const doc = loadDescriptor(d.descriptorYaml);
    expect(validateDescriptor(doc)).toEqual([]);
    expect(doc.id).toBe("my-harness");
    expect(doc.channels[0]?.type).toBe("proxy");
  });

  it("GWT: proxy 通道模板含 baseUrl(官方 parseProxyUrl 内核形态 <base>/<client>/<instance>,伪装 client 须白名单之一)", () => {
    const d = draftFromAnswers({
      id: "my-harness",
      configFile: "/home/me/.myagent/config.json",
      protocol: "openai-chat",
      proxyBase: "http://127.0.0.1:8420",
      proxyClient: "codebuddy",
      instance: "my-harness",
    });
    const doc = loadDescriptor(d.descriptorYaml);
    const ch = doc.channels[0] as {
      write?: { file: string; format: string; anchor?: string };
      template?: Record<string, unknown>;
    };
    expect(ch.write).toBeTruthy();
    // 契约:写入目标必须绝对路径(T05 审查 P1-3),格式 json-only(M1)
    expect(ch.write?.format).toBe("json");
    const template = ch.template ?? {};
    expect(JSON.stringify(template)).toContain("8420/codebuddy/my-harness");
  });

  it("GWT: 生成测试骨架为自包含可执行 vitest 文件(解析草稿 yaml+schema 基元断言+绝对路径契约)", () => {
    const d = draftFromAnswers({
      id: "my-harness",
      configFile: "C:\\x\\config.json",
      protocol: "openai-chat",
      proxyBase: "http://127.0.0.1:8420",
      proxyClient: "codebuddy",
      instance: "my-harness",
    });
    // 验收:草稿在其合成 fixture 上 vitest 通过——骨架自包含(不依赖本仓内部模块),
    // 机械判据 = 骨架含 vitest/yaml 解析/绝对路径契约断言且回显 id
    expect(d.testSkeleton).toContain("vitest");
    expect(d.testSkeleton).toContain("isAbsolute");
    expect(d.testSkeleton).toContain("my-harness");
    expect(d.testSkeleton).toContain("descriptor.yaml");
  });

  it("GWT(非默认输入): channelType=mcp 时生成 mcpServers 形状而非 proxy write", () => {
    const d = draftFromAnswers({
      id: "mcp-only",
      configFile: "/home/me/.x/mcp.json",
      protocol: "openai-chat",
      channelType: "mcp",
      serverName: "tdai-memory",
      mcpFile: "/home/me/.x/mcp.json",
    });
    const doc = loadDescriptor(d.descriptorYaml);
    expect(validateDescriptor(doc)).toEqual([]);
    expect(doc.channels[0]?.type).toBe("mcp");
    expect((doc.channels[0] as { write?: unknown }).write).toBeUndefined();
    expect((doc.channels[0] as { mcpServers?: unknown }).mcpServers).toBeTruthy();
  });
});

describe("T05b --best 自定义供应商检测(detectCustomProvider+takeoverNotice)", () => {
  it("GWT: claude-code env 指向非官方 ANTHROPIC_BASE_URL → found 且文案显著提示模型接管代价", () => {
    const cfg = {
      env: { ANTHROPIC_BASE_URL: "https://my-relay.example.com", ANTHROPIC_AUTH_TOKEN: "sk-x" },
    };
    const r = detectCustomProvider(cfg);
    expect(r.found).toBe(true);
    expect(r.provider).toContain("my-relay.example.com");
    const notice = takeoverNotice(r.provider ?? "");
    // 「显著」机械化为:提示含风险词与接管词,且以醒目标记开头
    expect(notice).toContain("模型接管");
    expect(notice).toContain("代价");
    expect(notice.startsWith("⚠")).toBe(true);
  });

  it("官方默认端点(api.anthropic.com)不算自定义供应商,不误报", () => {
    const r = detectCustomProvider({
      env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" },
    });
    expect(r.found).toBe(false);
  });

  it("GWT(边界): 空/损坏配置不误报且不抛错", () => {
    expect(detectCustomProvider({}).found).toBe(false);
    expect(detectCustomProvider({ env: {} }).found).toBe(false);
    expect(detectCustomProvider({ env: { ANTHROPIC_BASE_URL: "" } }).found).toBe(false);
  });

  it("OPENAI_BASE_URL 亦被识别(多协议覆盖)", () => {
    const r = detectCustomProvider({ env: { OPENAI_BASE_URL: "http://127.0.0.1:9999/v1" } });
    expect(r.found).toBe(true);
  });

  it("审查 P2-4: 官方端点子串伪装(api.anthropic.com.evil.com)不误放行,hostname 精确判定", () => {
    const r = detectCustomProvider({
      env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com.evil.com" },
    });
    expect(r.found).toBe(true);
  });

  it("审查 P2-4: 官方端点子域(api.anthropic.com 的上级域?否——子域 own.api.anthropic.com)仍放行", () => {
    const r = detectCustomProvider({ env: { OPENAI_BASE_URL: "https://relay.api.openai.com" } });
    expect(r.found).toBe(false);
  });
});

describe("T05b 审查闭环(id 白名单/validateDraft 中文出口)", () => {
  it("P1-2: --id 含路径穿越(../evil)被 missingNewAnswers 拒绝且报中文", () => {
    const r = missingNewAnswers({
      id: "../evil",
      configFile: "C:\\x\\c.json",
      proxyBase: "http://127.0.0.1:8420",
      proxyClient: "codebuddy",
      instance: "x",
    });
    expect(r).toContain("--id");
    expect(r).toContain("路径穿越");
  });

  it("P1-2: draftPaths 对非法 id 抛中文错误(双防)", () => {
    expect(() => draftPaths("C:\\tmp", "a/b")).toThrow(/路径穿越/);
    expect(() => draftPaths("C:\\tmp", 'x"y')).toThrow(/非法/);
  });

  it("P1-2 通过项: 合法 id(gemini-cli / my_harness.2)不受白名单误伤", () => {
    expect(missingNewAnswers({ id: "gemini-cli", configFile: "C:\\x\\c.json" })).toContain(
      "--proxy-base",
    ); // id 合法,继续查下一缺项
    expect(() => draftPaths("C:\\tmp", "my_harness.2")).not.toThrow();
  });

  it("P2-2: 配置路径含单引号时 validateDraft 返回中文错误而非英文异常直通", () => {
    const d = draftFromAnswers({
      id: "quote-test",
      configFile: "C:\\it's\\config.json",
      protocol: "openai-chat",
      proxyBase: "http://127.0.0.1:8420",
      proxyClient: "codebuddy",
      instance: "quote-test",
    });
    // 单引号在 YAML 单引号标量内须转义为两个单引号;草稿生成器不转义→解析异常→须中文兜底
    const errs = validateDraft(d.descriptorYaml);
    expect(errs.length).toBeGreaterThan(0);
    expect(errs[0]).toContain("无法解析");
  });

  it("P0-1: 骨架头明示前置依赖 yaml(devDependencies),不再宣称自包含", () => {
    const d = draftFromAnswers({
      id: "my-harness",
      configFile: "C:\\x\\config.json",
      protocol: "openai-chat",
      proxyBase: "http://127.0.0.1:8420",
      proxyClient: "codebuddy",
      instance: "my-harness",
    });
    expect(d.testSkeleton).toContain("npm i -D yaml");
  });
});

describe("T05b pi 注明与 --yes 契约(PI_NOTE+yesGuard)", () => {
  it("PI_NOTE 注明不进一期原因(header-only、无配置模板可写)", () => {
    expect(PI_NOTE).toContain("pi");
    expect(PI_NOTE).toContain("header-only");
    expect(PI_NOTE).toContain("无配置模板");
    expect(PI_NOTE).toContain("不进一期");
  });

  it("GWT: --yes 无 header 预选上下文 → yesGuard 报错文案明示仅限 header 预选", () => {
    const r = yesGuard({ yes: true, hasHeaderPreset: false });
    expect(r.ok).toBe(false);
    expect(r.message).toContain("--yes");
    expect(r.message).toContain("header 预选");
  });

  it("--yes 关闭或已有 header 预选 → 放行", () => {
    expect(yesGuard({ yes: false, hasHeaderPreset: false }).ok).toBe(true);
    expect(yesGuard({ yes: true, hasHeaderPreset: true }).ok).toBe(true);
  });
});

describe("T05b 审查 P0-1:草稿+骨架真实执行(验收机械判据)", () => {
  it("Given 草稿+骨架写入仓内 fixture When 子进程 vitest 真实运行 Then 通过(非文本断言)", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const d = draftFromAnswers({
      id: "draft-selfcheck",
      configFile: join(repoRoot, "fixture-config.json"),
      protocol: "openai-chat",
      proxyBase: "http://127.0.0.1:8420",
      proxyClient: "codebuddy",
      instance: "draft-selfcheck",
    });
    // 放 src/ 下:仓库 vitest config include 限 src/**/*.test.ts,根下临时目录会被过滤
    const fixtureDir = mkdtempSync(join(repoRoot, "src", ".tmp-draft-"));
    writeFileSync(join(fixtureDir, "descriptor.yaml"), d.descriptorYaml, "utf-8");
    writeFileSync(join(fixtureDir, "descriptor.test.ts"), d.testSkeleton, "utf-8");
    try {
      // cwd=仓库根:yaml/vitest 从仓库 node_modules 解析(shell:true 兼容 win npx.cmd)
      execFileSync("npx", ["vitest", "run", join(fixtureDir, "descriptor.test.ts")], {
        cwd: repoRoot,
        encoding: "utf-8",
        timeout: 180000,
        stdio: "pipe",
        shell: true,
      });
    } finally {
      rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
});

describe("T05b gemini-cli 外挂描述文件示例(examples/gemini-cli.yaml)", () => {
  const examplePath = join(repoRoot, "examples", "gemini-cli.yaml");

  /** 示例按平台改写(win 形态示例在 linux 校验须按注释替换为 posix 形态——与示例头注释语义一致)。 */
  function exampleForPlatform(): string {
    const yaml = readFileSync(examplePath, "utf-8");
    if (process.platform === "win32") return yaml;
    // 全量归一+前缀全替换(两处路径字段:detect.configFile 与 mcpServers.file,replace 单次不够)
    return yaml.replaceAll("\\", "/").replaceAll("C:/Users/<you>", "/home/<you>");
  }

  it("GWT: 示例真实存在且(按平台改写后)loadDescriptor+validateDescriptor 零错误", () => {
    const doc = loadDescriptor(exampleForPlatform());
    expect(doc.id).toBe("gemini-cli");
    expect(validateDescriptor(doc)).toEqual([]);
  });

  it("GWT: 首选通道不可执行 → runEngine plan 自动降级 mcp 并明示(通道降级明示)", async () => {
    const yaml = readFileSync(examplePath, "utf-8");
    const doc = loadDescriptor(yaml);
    const result = await runEngine(doc, {
      workDir: repoRoot,
      ledgerPath: join(repoRoot, ".ledger-test.json"),
      mode: "plan",
    });
    // gemini-cli 无官方 proxy 接入文档:首选 guide(引导)通道,缺声明式写入 → 降级 mcp
    expect(result.selectedChannel.type).toBe("mcp");
    expect(result.degradedFrom).toBe("guide");
    expect(result.degradeNotice).toBeTruthy();
    expect(result.degradeNotice).toContain("降级");
  });
});
