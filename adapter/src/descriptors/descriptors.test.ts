import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify, parse } from "yaml";
import { listBuiltIn, getBuiltIn, BUILT_IN_IDS } from "./index.js";
import {
  opencodeDescriptor,
  detectOpencodeVersion,
  validateOpencodeConfig,
  resolveOpencodeDescriptor,
} from "./opencode.js";
import { qwenCodeDescriptor } from "./qwen-code.js";
import { antigravityDescriptor } from "./antigravity.js";
import { zcodeDescriptor } from "./zcode.js";
import { validateDescriptor, loadDescriptor } from "../engine/descriptor.js";
import { runEngine } from "../engine/engine.js";

/**
 * T07 纯 JSON 配置三家 adapter(issue #7,GWT):
 * 内置描述文件以 TS 模块交付(运行时展开 homedir——静态 yaml 无法表达平台相关
 * 绝对路径,T05b gemini-cli 示例已实证路径平台语义坑);schema 校验复用 T05。
 * 官方形态取证(白名单 supported-agents.ts:45-48 + setup-claude-code.sh):
 * - claude-code: anthropic 协议;~/.claude/settings.json 写 env.ANTHROPIC_BASE_URL
 *   + env.ANTHROPIC_CUSTOM_HEADERS(header token 形态,官方 setup 脚本实证)
 * - codebuddy: openai-chat 协议
 * - workbuddy: openai-responses 协议(票面:模板按实写)
 */

describe("T07 内置描述文件注册表(index.ts)", () => {
  it("GWT: 内置清单含 claude-code/codebuddy/workbuddy 三家(T08-T12 追加后为十一家)", () => {
    const expected = [
      "antigravity-cli",
      "claude-code",
      "codebuddy",
      "codex",
      "dsh",
      "hermes",
      "openclaw",
      "opencode",
      "qwen-code",
      "workbuddy",
      "zcode",
    ];
    expect([...BUILT_IN_IDS].sort()).toEqual(expected);
    expect(listBuiltIn().map((d) => d.id).sort()).toEqual(expected);
  });

  it("GWT: 每家 loadDescriptor+validateDescriptor 零错误且写入目标为运行时绝对路径", () => {
    for (const id of BUILT_IN_IDS) {
      // opencode 无版本时按设计抛「无法判定」;此用例只验 schema/路径,显式给默认版本
      const d = getBuiltIn(id, { opencodeVersion: "2.0" });
      expect(validateDescriptor(d), `${id} schema 校验`).toEqual([]);
      for (const ch of d.channels) {
        if (ch.write) expect(isAbs(ch.write.file), `${id} write.file`).toBe(true);
        if (ch.mcpServers) expect(isAbs(ch.mcpServers.file), `${id} mcp.file`).toBe(true);
      }
    }
  });

  it("票面 GWT: 协议逐家断言(claude-code=anthropic-messages/codebuddy=openai-chat/workbuddy=openai-responses)", () => {
    expect(getBuiltIn("claude-code").channels[0]?.protocol).toBe("anthropic-messages");
    expect(getBuiltIn("codebuddy").channels[0]?.protocol).toBe("openai-chat");
    expect(getBuiltIn("workbuddy").channels[0]?.protocol).toBe("openai-responses");
  });

  it("官方形态对齐+Q12: 模板写 env.ANTHROPIC_BASE_URL,凭据键(CUSTOM_HEADERS 含 token)不进模板且由 CLI 文案明示补填", () => {
    const d = getBuiltIn("claude-code");
    const ch = d.channels[0] as {
      write?: { file: string; anchor?: string };
      template?: Record<string, unknown>;
    };
    const json = JSON.stringify(ch.template ?? {});
    expect(json).toContain("ANTHROPIC_BASE_URL");
    // Q12 有 env 机制档:CLI 不持有凭据——内置模板无 token 字面量/凭据键
    expect(json).not.toContain("ANTHROPIC_CUSTOM_HEADERS");
    expect(json).not.toMatch(/sk-|token/i);
    // 合并形态:patch 自带 env 壳顶层合并(T02 anchor 语义=写入 anchor 之下,设 anchor 会双层嵌套,测试实证)
    expect(ch.write?.anchor).toBeUndefined();
  });

  it("未知 id 明确报错中文", () => {
    expect(() => getBuiltIn("nope")).toThrow(/未内置/);
  });
});

describe("T07 三家 fixture 矩阵(引擎 plan/apply 全行为,票面验收)", () => {
  let tmp = "";
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "tdai-connect-t07-"));
  });
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  /** 用临时目录覆盖描述文件的 detect/写入目标(沙箱:不触真实用户配置)。 */
  function sandbox(id: string, preexisting?: string): { d: ReturnType<typeof getBuiltIn>; cfg: string; ledger: string } {
    const d = getBuiltIn(id);
    const cfg = join(tmp, `${id}-settings.json`);
    if (preexisting !== undefined) writeFileSync(cfg, preexisting, "utf-8");
    const ch = d.channels[0] as { write?: { file: string } };
    if (ch.write) ch.write.file = cfg;
    d.detect.configFile = cfg;
    return { d, cfg, ledger: join(tmp, `${id}-ledger.json`) };
  }

  it("GWT: 未配置 → apply 新建写入(configFileFound=false→写后存在)", async () => {
    const { d, cfg, ledger } = sandbox("claude-code");
    const plan = await runEngine(d, { workDir: tmp, ledgerPath: ledger, mode: "plan" });
    expect(plan.configFileFound).toBe(false);
    const applied = await runEngine(d, { workDir: tmp, ledgerPath: ledger, mode: "apply" });
    expect(applied.txId).toBeTruthy();
    const after = JSON.parse(readFileSync(cfg, "utf-8")) as { env?: Record<string, string> };
    expect(after.env?.ANTHROPIC_BASE_URL).toBeTruthy();
  });

  it("GWT: 已配置幂等 → scanReused 不重复写(changes=[])", async () => {
    const { d, cfg, ledger } = sandbox("codebuddy");
    const ch = d.channels[0] as { write?: { file: string }; template?: Record<string, unknown> };
    const tpl = ch.template ?? {};
    writeFileSync(cfg, JSON.stringify({ ...tpl, apiKey: "k" }), "utf-8");
    const r = await runEngine(d, { workDir: tmp, ledgerPath: ledger, mode: "plan" });
    expect(r.scanReused).toBe(true);
    expect(r.changes).toEqual([]);
  });

  it("审查 P1-1 回归: claude-code 同值+其他 env 键(真实形态)→ 幂等不谎报变更", async () => {
    const { d, cfg, ledger } = sandbox("claude-code");
    const ch = d.channels[0] as { write?: { file: string }; template?: Record<string, unknown> };
    const tpl = ch.template ?? {};
    // 真实用户 env 必含其他键(T07 审查 NEG4 实证:旧实现要求整棵子树键集全等→谎报)
    writeFileSync(
      cfg,
      JSON.stringify({ env: { ...(tpl as { env: object }).env, OTHER: "1", MINE: "2" }, userKey: "x" }),
      "utf-8",
    );
    const r = await runEngine(d, { workDir: tmp, ledgerPath: ledger, mode: "plan" });
    expect(r.scanReused).toBe(true);
    expect(r.changes).toEqual([]);
  });

  it("审查 P1-1 反向: 同键不同值 → scanReused=false 且 changes 非空(防幂等判定恒真假绿)", async () => {
    const { d, cfg, ledger } = sandbox("codebuddy");
    const ch = d.channels[0] as { write?: { file: string }; template?: Record<string, unknown> };
    const tpl = ch.template ?? {};
    writeFileSync(cfg, JSON.stringify({ ...tpl, baseURL: "http://127.0.0.1:9999/other/val" }), "utf-8");
    const r = await runEngine(d, { workDir: tmp, ledgerPath: ledger, mode: "plan" });
    expect(r.scanReused).toBe(false);
    expect(r.changes.length).toBe(1);
  });

  it("GWT(损坏输入): 损坏 JSON → apply 抛中文错且不静默覆盖", async () => {
    const { d, cfg, ledger } = sandbox("claude-code", "{broken-json!!");
    await expect(
      runEngine(d, { workDir: tmp, ledgerPath: ledger, mode: "apply" }),
    ).rejects.toThrow(/配置文件 JSON 解析失败|损坏/);
    expect(readFileSync(cfg, "utf-8")).toBe("{broken-json!!");
  });

  it("审查 P2-7: plan 模式损坏配置 → 同样中文报错(含底层定位)且不写盘", async () => {
    const { d, cfg, ledger } = sandbox("workbuddy", "{broken!!");
    await expect(
      runEngine(d, { workDir: tmp, ledgerPath: ledger, mode: "plan" }),
    ).rejects.toThrow(/解析失败.*底层:/s);
    expect(readFileSync(cfg, "utf-8")).toBe("{broken!!");
  });

  it("审查 P2-1: verify 探针收到 harness 实际接入 URL(非恒探根)", async () => {
    const { d, cfg, ledger } = sandbox("codebuddy");
    // 清前序用例残留(guardKeys 接入后,残留的非模板值会触发冲突而非覆盖)
    writeFileSync(cfg, JSON.stringify({}), "utf-8");
    let got = "";
    const applied = await runEngine(d, {
      workDir: tmp,
      ledgerPath: ledger,
      mode: "apply",
      probe: async (o: { baseUrl: string }) => {
        got = o.baseUrl;
        return { ok: true, detail: "stub" };
      },
    });
    expect(applied.verify?.ok).toBe(true);
    expect(got).toContain("/codebuddy/");
  });

  it("GWT(非默认输入): 既有配置含其他键 → 深合并保留不误删(三家抽两家)", async () => {
    for (const id of ["claude-code", "workbuddy"] as const) {
      const { d, cfg, ledger } = sandbox(id, JSON.stringify({ userKey: "keep", env: { MINE: "1" } }));
      await runEngine(d, { workDir: tmp, ledgerPath: ledger, mode: "apply" });
      const after = JSON.parse(readFileSync(cfg, "utf-8")) as Record<string, unknown>;
      expect(after.userKey, id).toBe("keep");
      expect((after.env as Record<string, unknown>)?.MINE, id).toBe("1");
    }
  });

  it("沙箱 e2e 三态: connect apply→verify(probe stub)→rollback 逐字节还原(票面验收)", async () => {
    const { d, cfg, ledger } = sandbox("codebuddy", JSON.stringify({ apiKey: "k" }));
    const before = readFileSync(cfg, "utf-8");
    // verify 用 stub 探针(沙箱不真连网络)
    const applied = await runEngine(d, {
      workDir: tmp,
      ledgerPath: ledger,
      mode: "apply",
      probe: async () => ({ ok: true, detail: "stub" }),
    });
    expect(applied.verify?.ok).toBe(true);
    expect(readFileSync(cfg, "utf-8")).not.toBe(before);
    const { rollback } = await import("../ledger/ledger.js");
    rollback(applied.txId as string, { ledgerPath: ledger });
    expect(readFileSync(cfg, "utf-8")).toBe(before);
  });

  it("票面 GWT: workbuddy 模板协议字段=openai-responses 且对象→YAML→loadDescriptor 往返一致", () => {
    const d = getBuiltIn("workbuddy");
    const doc = loadDescriptor(stringify(d));
    expect(doc.channels[0]?.protocol).toBe("openai-responses");
    expect(validateDescriptor(doc)).toEqual([]);
  });
});

describe("T08 header 预选双家(issue #8,hermes/openclaw)", () => {
  it("仲裁写回: 两家 protocol=anthropic-messages(源码三层证据:白名单:59-60+hermes.ts:22-24 自订正+openclaw.ts:6-7)", () => {
    expect(getBuiltIn("hermes").channels[0]?.protocol).toBe("anthropic-messages");
    expect(getBuiltIn("openclaw").channels[0]?.protocol).toBe("anthropic-messages");
  });

  it("hermes 形态(文档实证): format=yaml+锚点 model+default_headers 四 header(patch 为锚内内容,不带壳)", () => {
    const d = getBuiltIn("hermes");
    expect(validateDescriptor(d)).toEqual([]);
    const ch = d.channels[0] as {
      write?: { file: string; format: string; anchor?: string };
      template?: Record<string, unknown>;
    };
    expect(ch.write?.format).toBe("yaml");
    expect(ch.write?.anchor).toBe("model");
    // T07 实证同型坑:anchor 下钻后 patch 须为锚内内容(不带 model 壳)
    const headers = ((ch.template ?? {}).default_headers ?? {}) as Record<string, string>;
    expect((ch.template ?? {}).base_url).toBeTruthy();
    for (const h of ["x-team-id", "x-agent-id", "x-task-id", "x-conversation-id"]) {
      expect(headers[h], `hermes header ${h}`).toBeTruthy();
    }
  });

  it("openclaw 形态(文档实证): JSON 深锚点 models.providers.memory-proxy+headers 四 header", () => {
    const d = getBuiltIn("openclaw");
    expect(validateDescriptor(d)).toEqual([]);
    const ch = d.channels[0] as {
      write?: { format: string; anchor?: string };
      template?: Record<string, unknown>;
    };
    expect(ch.write?.format).toBe("json");
    expect(ch.write?.anchor).toBe("models.providers.memory-proxy");
    const tpl = (ch.template as Record<string, unknown>) ?? {};
    expect(tpl.api).toBe("openai-completions");
    const headers = (tpl.headers ?? {}) as Record<string, string>;
    for (const h of ["x-team-id", "x-agent-id", "x-task-id", "x-conversation-id"]) {
      expect(headers[h], `openclaw header ${h}`).toBeTruthy();
    }
  });

  it("硬约束文案(票面: plan 确认与 verify 提示): x-task-id 必填+x-conversation-id 手动更换", () => {
    for (const id of ["hermes", "openclaw"] as const) {
      const notes = getBuiltIn(id).hardNotes ?? [];
      expect(notes.join("|"), id).toContain("x-task-id");
      expect(notes.join("|"), id).toContain("必填");
      expect(notes.join("|"), id).toContain("x-conversation-id");
      expect(notes.join("|"), id).toContain("手动");
    }
  });

  it("凭据分档: sk-mem- user_key 明文落盘档→三件套文案(明文+不入库+不持有)", () => {
    for (const id of ["hermes", "openclaw"] as const) {
      const note = getBuiltIn(id).credentialNote ?? "";
      expect(note).toContain("明文");
      expect(note).not.toMatch(/sk-mem-[A-Za-z0-9]{8,}/); // 无真实凭据字面量
    }
  });

  it("GWT: 两家 fixture 矩阵——hermes yaml 幂等+损坏 yaml 中文报错;openclaw JSON 深锚点幂等", async () => {
    let tmp = mkdtempSync(join(tmpdir(), "tdai-t08-"));
    try {
      // hermes yaml 幂等:模板内容写入→scanReused
      const d = getBuiltIn("hermes");
      const cfg = join(tmp, "config.yaml");
      const ch = d.channels[0] as {
        write?: { file: string; format?: string; anchor?: string };
        template?: Record<string, unknown>;
      };
      ch.write!.file = cfg;
      d.detect.configFile = cfg;
      const tpl: Record<string, unknown> = ch.template ?? {};
      const yaml = stringify({ model: { ...tpl }, other: "keep" });
      writeFileSync(cfg, yaml, "utf-8");
      const r1 = await runEngine(d, { workDir: tmp, ledgerPath: join(tmp, "l.json"), mode: "plan" });
      expect(r1.scanReused).toBe(true);

      // 损坏 yaml → 中文报错不覆盖
      writeFileSync(cfg, "model:\n  broken: [unclosed", "utf-8");
      await expect(
        runEngine(d, { workDir: tmp, ledgerPath: join(tmp, "l.json"), mode: "plan" }),
      ).rejects.toThrow(/解析失败.*底层:/s);
      expect(readFileSync(cfg, "utf-8")).toContain("broken");

      // openclaw JSON 深锚点幂等(同值+其他键)
      const d2 = getBuiltIn("openclaw");
      const cfg2 = join(tmp, "openclaw.json");
      const ch2 = d2.channels[0] as { write?: { file: string; format?: string; anchor?: string }; template?: Record<string, unknown> };
      ch2.write!.file = cfg2;
      d2.detect.configFile = cfg2;
      const tpl2: Record<string, unknown> = ch2.template ?? {};
      writeFileSync(
        cfg2,
        JSON.stringify({
          models: { mode: "merge", providers: { "memory-proxy": { ...tpl2 } } },
          extra: "keep",
        }),
        "utf-8",
      );
      const r2 = await runEngine(d2, { workDir: tmp, ledgerPath: join(tmp, "l2.json"), mode: "plan" });
      expect(r2.scanReused).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("审查 P1-1: 用户已填真实值后复跑 apply → guardKeys 冲突拒绝(不静默打回占位符)", async () => {
    const tmp2 = mkdtempSync(join(tmpdir(), "tdai-t08-guard-"));
    try {
      const d = getBuiltIn("hermes");
      const cfg = join(tmp2, "config.yaml");
      const ch = d.channels[0] as {
        write?: { file: string; anchor?: string };
        template?: Record<string, unknown>;
      };
      ch.write!.file = cfg;
      d.detect.configFile = cfg;
      const tpl = ch.template ?? {};
      // 用户已按占位符填入真实值(手工编辑是官方设计的工作流)
      const userYaml = stringify({
        model: {
          ...(tpl as Record<string, object>),
          default_headers: {
            "x-team-id": "team-real-123",
            "x-agent-id": "agent-real-456",
            "x-task-id": "task-real-789",
            "x-conversation-id": "conv-20261117",
          },
        },
        other: "keep",
      });
      writeFileSync(cfg, userYaml, "utf-8");
      await expect(
        runEngine(d, { workDir: tmp2, ledgerPath: join(tmp2, "l.json"), mode: "apply" }),
      ).rejects.toThrow(/冲突|guard/);
      // 文件未被静默覆盖
      expect(readFileSync(cfg, "utf-8")).toContain("team-real-123");
    } finally {
      rmSync(tmp2, { recursive: true, force: true });
    }
  });

  it("审查 P2-4: 非映射 yaml(空文件/顶层标量)→ 中文报错或新建语义,不英文崩溃", async () => {
    const tmp3 = mkdtempSync(join(tmpdir(), "tdai-t08-yaml-"));
    try {
      const d = getBuiltIn("hermes");
      const cfg = join(tmp3, "config.yaml");
      const ch = d.channels[0] as { write?: { file: string; anchor?: string } };
      ch.write!.file = cfg;
      d.detect.configFile = cfg;
      // 空文件 → 新建语义(plan 可走,apply 写入完整内容)
      writeFileSync(cfg, "", "utf-8");
      const r = await runEngine(d, { workDir: tmp3, ledgerPath: join(tmp3, "l.json"), mode: "plan" });
      expect(r.configFileFound).toBe(true);
      // 顶层标量 → 中文结构报错
      writeFileSync(cfg, "just-a-scalar", "utf-8");
      await expect(
        runEngine(d, { workDir: tmp3, ledgerPath: join(tmp3, "l.json"), mode: "plan" }),
      ).rejects.toThrow(/顶层不是映射/);
    } finally {
      rmSync(tmp3, { recursive: true, force: true });
    }
  });

  it("审查 P2-5: hermes verify 探针收到实际接入 URL(含 base_url snake_case 提取)", async () => {
    const tmp4 = mkdtempSync(join(tmpdir(), "tdai-t08-v-"));
    try {
      const d = getBuiltIn("hermes");
      const cfg = join(tmp4, "config.yaml");
      const ch = d.channels[0] as { write?: { file: string; anchor?: string } };
      ch.write!.file = cfg;
      d.detect.configFile = cfg;
      let got = "";
      const applied = await runEngine(d, {
        workDir: tmp4,
        ledgerPath: join(tmp4, "l.json"),
        mode: "apply",
        probe: async (o: { baseUrl: string }) => {
          got = o.baseUrl;
          return { ok: true, detail: "stub" };
        },
      });
      expect(applied.verify?.ok).toBe(true);
      expect(got).toContain("/hermes/");
    } finally {
      rmSync(tmp4, { recursive: true, force: true });
    }
  });

  it("票面验收(沙箱 e2e 三态): 两家 apply→verify(stub)→rollback 逐字节还原", async () => {
    const tmp5 = mkdtempSync(join(tmpdir(), "tdai-t08-e2e-"));
    try {
      const { rollback } = await import("../ledger/ledger.js");
      for (const id of ["hermes", "openclaw"] as const) {
        const d = getBuiltIn(id);
        const cfg = join(tmp5, `${id}-cfg`);
        const ch = d.channels[0] as { write?: { file: string; anchor?: string; format?: string } };
        ch.write!.file = cfg;
        d.detect.configFile = cfg;
        writeFileSync(cfg, ch.write!.format === "yaml" ? "other: keep\n" : JSON.stringify({ other: "keep" }), "utf-8");
        const before = readFileSync(cfg, "utf-8");
        const applied = await runEngine(d, {
          workDir: tmp5,
          ledgerPath: join(tmp5, `${id}-ledger.json`),
          mode: "apply",
          probe: async () => ({ ok: true, detail: "stub" }),
        });
        expect(applied.txId, id).toBeTruthy();
        expect(applied.verify?.ok, id).toBe(true);
        expect(readFileSync(cfg, "utf-8"), id).not.toBe(before);
        rollback(applied.txId as string, { ledgerPath: join(tmp5, `${id}-ledger.json`) });
        expect(readFileSync(cfg, "utf-8"), `${id} rollback`).toBe(before);
      }
    } finally {
      rmSync(tmp5, { recursive: true, force: true });
    }
  });
});

describe("T09 格式保真双家(issue #9,codex/dsh)", () => {
  let tmp = "";
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "tdai-t09-"));
  });
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("codex 形态(官方文档实证): format=toml+锚点 model_providers.team-proxy+wire_api=responses+base_url 不带 /v1", () => {
    const d = getBuiltIn("codex");
    expect(validateDescriptor(d)).toEqual([]);
    const ch = d.channels[0] as {
      write?: { format: string; anchor?: string };
      template?: Record<string, unknown>;
    };
    expect(ch.write?.format).toBe("toml");
    expect(ch.write?.anchor).toBe("model_providers.team-proxy");
    const tpl = ch.template ?? {};
    expect(tpl.wire_api).toBe("responses"); // 必填:OpenAI Responses API 协议
    expect(String(tpl.base_url)).not.toContain("/v1"); // /v1 双陷阱:统一惯例不带
    expect(String(tpl.base_url)).toContain("/codex/");
  });

  it("票面 GWT: codex 明文凭据三件套(无 env 机制→明文+权限提示+得失明示)", () => {
    const note = getBuiltIn("codex").credentialNote ?? "";
    expect(note).toContain("明文"); // 官方形态 experimental_bearer_token 即明文
    expect(note).toContain("权限");
    expect(note).toContain("不写入"); // CLI 不持有凭据
    // 模板不含凭据值(占位符形态也不进——hardNotes 提示必填)
    const codexCh = getBuiltIn("codex").channels[0] as { template?: Record<string, unknown> } | undefined;
    const json = JSON.stringify(codexCh?.template ?? {});
    expect(json).not.toMatch(/sk-mem-[A-Za-z0-9]{8,}/);
  });

  it("dsh 形态(官方文档实证): baseURL 不带 /v1(adapter 内部拼 /v1/messages)+hardNotes 含 chmod 硬要求", () => {
    const d = getBuiltIn("dsh");
    expect(validateDescriptor(d)).toEqual([]);
    const ch = d.channels[0] as {
      write?: { format: string; template?: Record<string, unknown> };
      template?: Record<string, unknown>;
    };
    expect(ch.write?.format).toBe("yaml");
    const tpl = ch.template ?? {};
    expect(String(tpl.baseURL)).not.toContain("/v1"); // 票面 GWT:client 硬编码拼接
    const notes = (d.hardNotes ?? []).join("|");
    expect(notes).toContain("chmod");
    expect(notes).toContain("600");
    expect(notes).toContain("双文件");
  });

  it("票面 GWT: dsh v0.1 旧 shape fixture When detect Then 报错明示作废且不写入", async () => {
    const d = getBuiltIn("dsh");
    const cfg = join(tmp, "cordis.patch.yml");
    const ch = d.channels[0] as { write?: { file: string } };
    ch.write!.file = cfg;
    d.detect.configFile = cfg;
    // v0.1 旧配置(~/.dsh/settings.yaml)存在 → 拒绝写入
    const legacy = join(tmp, "settings.yaml");
    writeFileSync(legacy, "plugin:\n  old: v0.1\n", "utf-8");
    (d.detect as { veto?: unknown }).veto = { file: legacy, message: "检测到 dsh v0.1 旧配置,已作废" };
    await expect(
      runEngine(d, { workDir: tmp, ledgerPath: join(tmp, "l.json"), mode: "plan" }),
    ).rejects.toThrow(/v0.1|作废/);
    expect(existsSyncSafe(cfg)).toBe(false); // 未写入
  });

  it("dsh hooks: cordis.patch.yml 顶层数组→按 id 替换/追加且保留其他 patch 项(hooks.dsh-patch-merge)", async () => {
    const d = getBuiltIn("dsh");
    const cfg = join(tmp, "patch-merge.yml");
    const ch = d.channels[0] as {
      write?: { file: string; template?: Record<string, unknown> };
      template?: Record<string, unknown>;
    };
    ch.write!.file = cfg;
    d.detect.configFile = cfg;
    // 审查 P2-7:隔离内置 veto(真机存在 ~/.dsh/settings.yaml 时用例不因环境挂)
    (d.detect as { veto?: unknown }).veto = { file: join(tmp, "no-such-legacy.yaml"), message: "x" };
    // 既有:其他 patch 项 + 无 llm-deepseek → apply 后追加且其他项保留
    writeFileSync(
      cfg,
      stringify([{ id: "other-patch", name: "@x/other" }]),
      "utf-8",
    );
    await runEngine(d, { workDir: tmp, ledgerPath: join(tmp, "l1.json"), mode: "apply" });
    const after = (parse(readFileSync(cfg, "utf-8")) as unknown[]) as Array<{ id: string; config?: Record<string, unknown> }>;
    expect(after.some((p) => p.id === "other-patch")).toBe(true); // 其他 patch 项保留
    const mine = after.find((p) => p.id === "llm-deepseek");
    expect(mine, "追加 llm-deepseek").toBeTruthy();
    expect(String(mine?.config?.baseURL)).not.toContain("/v1");
    // 再跑:替换既有项(不重复追加)
    await runEngine(d, { workDir: tmp, ledgerPath: join(tmp, "l2.json"), mode: "apply" });
    const after2 = (parse(readFileSync(cfg, "utf-8")) as unknown[]) as Array<{ id: string }>;
    expect(after2.filter((p) => p.id === "llm-deepseek").length).toBe(1);
  });

  it("审查 P0 回归: 首次接入(目标文件不存在)→ codex/dsh apply 正常新建不报损坏", async () => {
    const tmp4 = mkdtempSync(join(tmpdir(), "tdai-t09-fresh-"));
    try {
      const { rollback } = await import("../ledger/ledger.js");
      for (const id of ["codex", "dsh"] as const) {
        const d = getBuiltIn(id);
        const cfg = join(tmp4, `${id}-fresh${id === "codex" ? ".toml" : ".yml"}`);
        const ch = d.channels[0] as { write?: { file: string; format?: string } };
        ch.write!.file = cfg;
        d.detect.configFile = cfg;
        // 审查 P2-7:隔离内置 veto
        (d.detect as { veto?: unknown }).veto = { file: join(tmp4, "no-legacy.yaml"), message: "x" };
        const before = existsSync(cfg);
        void before;
        const applied = await runEngine(d, {
          workDir: tmp4,
          ledgerPath: join(tmp4, `${id}-l.json`),
          mode: "apply",
          probe: async () => ({ ok: true, detail: "stub" }),
        });
        expect(applied.txId, `${id} 首次 apply`).toBeTruthy();
        expect(readFileSync(cfg, "utf-8").length, `${id} 文件已生成`).toBeGreaterThan(0);
        // rollback 逐字节还原(新建文件回滚=删除)
        rollback(applied.txId as string, { ledgerPath: join(tmp4, `${id}-l.json`) });
        expect(existsSync(cfg), `${id} 首次回滚=文件删除`).toBe(false);
      }
    } finally {
      rmSync(tmp4, { recursive: true, force: true });
    }
  });

  it("codex TOML fixture: 幂等+损坏 toml 中文报错", async () => {
    const d = getBuiltIn("codex");
    const cfg = join(tmp, "config.toml");
    const ch = d.channels[0] as {
      write?: { file: string; anchor?: string; template?: Record<string, unknown> };
      template?: Record<string, unknown>;
    };
    ch.write!.file = cfg;
    d.detect.configFile = cfg;
    // 幂等:写入模板等价 TOML(顶层 model_provider + 锚内段)
    const tpl = ch.template ?? {};
    const anchor = ch.write!.anchor ?? "";
    writeFileSync(
      cfg,
      `model_provider = "team-proxy"\n\n[${anchor}]\n` +
        Object.entries(tpl)
          .map(([k, v]) => `${k} = ${JSON.stringify(v)}`)
          .join("\n") +
        "\n",
      "utf-8",
    );
    const r = await runEngine(d, { workDir: tmp, ledgerPath: join(tmp, "l.json"), mode: "plan" });
    expect(r.scanReused).toBe(true);
    // 损坏 toml → 中文报错
    writeFileSync(cfg, "[broken\ntoml===", "utf-8");
    await expect(
      runEngine(d, { workDir: tmp, ledgerPath: join(tmp, "l2.json"), mode: "plan" }),
    ).rejects.toThrow(/解析失败.*底层:/s);
  });
});

function existsSyncSafe(p: string): boolean {
  try {
    return existsSync(p);
  } catch {
    return false;
  }
}

function isAbs(p: string): boolean {
  // 跨平台绝对性:posix 形态两端皆真;win 盘符形态仅 win 真(内置路径运行时由 homedir 生成,两端皆真)
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("/") || p.startsWith("\\\\");
}

/** T10 opencode 双模板(issue #10):官方 adapters/opencode/ 双模板+validate.js 语义收编。 */
describe("T10 opencode 双模板(版本分叉+validate.js 语义吸收)", () => {
  it("GWT: 内置清单含 opencode(T12 后为十一家)", () => {
    const ids = [...BUILT_IN_IDS].sort();
    expect(ids).toContain("opencode");
    expect(ids).toHaveLength(11);
    expect(listBuiltIn().map((d) => d.id)).toContain("opencode");
  });

  it("GWT: 1.x/2.0 fixture 各自写入正确形状(provider. vs providers.)", () => {
    const v1 = opencodeDescriptor("1.x");
    const v2 = opencodeDescriptor("2.0");
    expect(validateDescriptor(v1), "v1 schema").toEqual([]);
    expect(validateDescriptor(v2), "v2 schema").toEqual([]);
    expect(v1.id).toBe("opencode");
    expect(v2.id).toBe("opencode");
    const c1 = v1.channels[0];
    const c2 = v2.channels[0];
    expect(c1.write?.anchor).toBe("provider.tencentdb-agent-memory");
    expect(c2.write?.anchor).toBe("providers.tencentdb-agent-memory");
    expect(c1.protocol).toBe("openai-chat");
    expect(c2.protocol).toBe("openai-chat");
    // v1: options.baseURL + npm;无 package/settings(官方 opencode.json)
    const t1 = c1.template as Record<string, any>;
    expect(t1.npm).toBe("@ai-sdk/openai-compatible");
    expect(t1.options.baseURL).toMatch(/\/opencode\/default\/v1$/);
    expect(t1).not.toHaveProperty("package");
    expect(t1).not.toHaveProperty("settings");
    // v2: package + settings.baseURL + env;无 npm/options(官方 opencode.v2.json)
    const t2 = c2.template as Record<string, any>;
    expect(t2.package).toBe("@opencode/ai/providers/openai-compatible");
    expect(t2.settings.baseURL).toMatch(/\/opencode\/default\/v1$/);
    expect(t2.env).toEqual(["TDAI_MEMORY_KEY"]);
    expect(t2).not.toHaveProperty("npm");
    expect(t2).not.toHaveProperty("options");
    // 共同:base 带 /v1、路由 /opencode/、禁 /codebuddy/
    for (const t of [t1, t2]) {
      const base = t.options?.baseURL ?? t.settings?.baseURL;
      expect(base).toContain("/opencode/");
      expect(base).not.toContain("/codebuddy/");
    }
    // 审查 P3-3:逐键锁 headers/models(官方两模板落位不同:v1 在 options 内,v2 在 provider 顶层)
    expect(t1.options.headers["x-tdai-service-id"]).toBe("default");
    expect(t2.headers["x-tdai-service-id"]).toBe("default");
    expect(t1.models).toHaveProperty("claude-sonnet-4-20250514");
    expect(t2.models).toHaveProperty("claude-sonnet-4-20250514");
  });

  it("GWT: 版本无法判定明示两种选择(检测三态+resolve 中文报错)", () => {
    expect(detectOpencodeVersion({})).toBe("unknown");
    expect(detectOpencodeVersion({ provider: { "tencentdb-agent-memory": {} } })).toBe("1.x");
    expect(detectOpencodeVersion({ providers: { "tencentdb-agent-memory": {} } })).toBe("2.0");
    // 两者并存=无法判定(不擅自猜)——fixture 须两版都含目标 provider 键,
    // 否则走的是「皆无」分支而非「并存」分支(审查 P2-1:避免默认值巧合通过)
    expect(
      detectOpencodeVersion({
        provider: { "tencentdb-agent-memory": {} },
        providers: { "tencentdb-agent-memory": {} },
      }),
    ).toBe("unknown");
    const tmp10 = mkdtempSync(join(tmpdir(), "tdai-t10-ver-"));
    try {
      const missing = join(tmp10, "opencode.json");
      for (const msg of [/1\.x/, /2\.0/, /--opencode-version/]) {
        expect(() => resolveOpencodeDescriptor({ configPath: missing })).toThrow(msg);
      }
      // 审查 P2-2:配置损坏/空文件 → 视为无法判定,中文报错含两种选择(非裸崩)
      for (const bad of ["{broken!!", ""]) {
        writeFileSync(missing, bad, "utf-8");
        for (const msg of [/无法判定 OpenCode 版本/, /1\.x/, /2\.0/]) {
          expect(() => resolveOpencodeDescriptor({ configPath: missing })).toThrow(msg);
        }
      }
      // 显式版本优先(即使配置不存在)
      const forced = resolveOpencodeDescriptor({ configPath: missing, opencodeVersion: "1.x" });
      expect(forced.channels[0].write?.anchor).toBe("provider.tencentdb-agent-memory");
    } finally {
      rmSync(tmp10, { recursive: true, force: true });
    }
  });

  it("GWT: 吸收校验器对 2.0 模板断言通过(含 stream_options.include_usage 语义)", () => {
    const t2 = opencodeDescriptor("2.0").channels[0].template as Record<string, any>;
    const t1 = opencodeDescriptor("1.x").channels[0].template as Record<string, any>;
    const cfg2 = { $schema: "https://opencode.ai/config.json", providers: { "tencentdb-agent-memory": t2 } };
    const cfg1 = { $schema: "https://opencode.ai/config.json", provider: { "tencentdb-agent-memory": t1 } };
    expect(validateOpencodeConfig(cfg2)).toEqual([]);
    expect(validateOpencodeConfig(cfg1)).toEqual([]);
    // 反例1: 路由误指 /codebuddy/ → 必报错(validate.js 核心守卫)
    const badRoute = structuredClone(cfg2);
    badRoute.providers["tencentdb-agent-memory"].settings.baseURL = "http://127.0.0.1:8096/codebuddy/default/v1";
    expect(validateOpencodeConfig(badRoute).join(" ")).toMatch(/codebuddy/);
    // 反例2: v2 缺 package → 报错含 include_usage 语义(2.0 CLI 流式带该字段,须 openai-compatible)
    const badPkg = structuredClone(cfg2);
    delete badPkg.providers["tencentdb-agent-memory"].package;
    expect(validateOpencodeConfig(badPkg).join(" ")).toMatch(/include_usage/);
    // 反例3: 无 provider 段 → 报错明示 provider/providers
    expect(validateOpencodeConfig({}).join(" ")).toMatch(/provider/);
    // 反例4: baseURL 缺 /v1 → 报错(官方路由 /opencode/<space>/v1)
    const noV1 = structuredClone(cfg2);
    noV1.providers["tencentdb-agent-memory"].settings.baseURL = "http://127.0.0.1:8096/opencode/default";
    expect(validateOpencodeConfig(noV1).join(" ")).toMatch(/v1/);
    // 审查 P3-2:畸形 v2(非对象)不得被合法 v1 掩盖静默通过(对齐官方 validate.js)
    const badV2Type: Record<string, unknown> = structuredClone(cfg2);
    (badV2Type.providers as Record<string, unknown>)["tencentdb-agent-memory"] = "oops";
    expect(validateOpencodeConfig(badV2Type).join(" ")).toMatch(/对象|include_usage/);
  });

  it("fixture e2e: 1.x/2.0 各自 apply→verify(stub 捕获 URL)→rollback 逐字节", async () => {
    const { rollback } = await import("../ledger/ledger.js");
    const tmp10 = mkdtempSync(join(tmpdir(), "tdai-t10-e2e-"));
    try {
      for (const version of ["1.x", "2.0"] as const) {
        const d = opencodeDescriptor(version);
        const cfg = join(tmp10, `opencode-${version}.json`);
        const ch = d.channels[0];
        ch.write!.file = cfg;
        d.detect.configFile = cfg;
        const before = existsSync(cfg) ? readFileSync(cfg, "utf-8") : undefined;
        let probed = "";
        const applied = await runEngine(d, {
          workDir: tmp10,
          ledgerPath: join(tmp10, `l-${version}.json`),
          mode: "apply",
          probe: async (o) => { probed = o.baseUrl; return { ok: true, detail: "stub" }; },
        });
        expect(applied.txId, `${version} txId`).toBeTruthy();
        const written = JSON.parse(readFileSync(cfg, "utf-8"));
        expect(validateOpencodeConfig(written), `${version} 写入形状经校验器`).toEqual([]);
        // verify 探到 opencode 专有 URL(含 /opencode/ 与 /v1),不退化探根
        expect(probed, `${version} verify URL`).toContain("/opencode/");
        expect(probed, `${version} verify URL v1`).toContain("/v1");
        rollback(applied.txId as string, { ledgerPath: join(tmp10, `l-${version}.json`) });
        if (before === undefined) expect(existsSync(cfg), `${version} 回滚删除新建`).toBe(false);
        else expect(readFileSync(cfg, "utf-8"), `${version} 回滚逐字节`).toBe(before);
      }
    } finally {
      rmSync(tmp10, { recursive: true, force: true });
    }
  });
});

/** T11 伪装+mcp 特殊双家(issue #11):qwen-code 伪装 codebuddy + antigravity-cli mcp 通道。 */
describe("T11 qwen-code 伪装 + antigravity-cli mcp 双家", () => {
  it("GWT: 内置清单演进为十一家(含 qwen-code/antigravity-cli/zcode)", () => {
    const ids = [...BUILT_IN_IDS];
    expect(ids).toContain("qwen-code");
    expect(ids).toContain("antigravity-cli");
    expect(ids).toContain("zcode");
    expect(ids).toHaveLength(11);
    expect(listBuiltIn().map((d) => d.id)).toContain("qwen-code");
    expect(listBuiltIn().map((d) => d.id)).toContain("antigravity-cli");
  });

  it("qwen-code 伪装形态:写 ~/.qwen/settings.json + modelProviders.openai + baseUrl 落点 /codebuddy/", () => {
    const d = qwenCodeDescriptor();
    expect(validateDescriptor(d), "qwen schema").toEqual([]);
    expect(d.id).toBe("qwen-code");
    expect(d.detect.configFile).toMatch(/\.qwen[\\/]settings\.json$/);
    const ch = d.channels[0];
    expect(ch.type).toBe("proxy");
    expect(ch.protocol).toBe("openai-chat");
    expect(ch.write?.format).toBe("json");
    // qwen 官方形态:modelProviders/security/model 三键在 settings.json 根层(无 anchor)
    expect(ch.write?.anchor).toBeUndefined();
    const tpl = ch.template as Record<string, any>;
    const item = tpl.modelProviders.openai[0];
    expect(Array.isArray(tpl.modelProviders.openai)).toBe(true);
    // 伪装落点 /codebuddy/<spaceId>(非 /qwen-code/,后者 404)
    expect(item.baseUrl).toMatch(/\/codebuddy\/default$/);
    expect(item.baseUrl).not.toMatch(/\/qwen-code\//);
    expect(item.id).toBeTruthy();
    expect(item.name).toBeTruthy();
    expect(item.envKey).toBeTruthy();
    // 审查 P2-1:selectedType/model.name 必写
    expect(tpl.security.auth.selectedType).toBe("openai");
    expect(tpl.model.name).toBeTruthy();
    // 凭据分档:envKey 引用,模板无明文凭据字面量
    expect(JSON.stringify(tpl)).not.toMatch(/sk-|token/i);
    // 伪装代价文案须在 hardNotes
    expect(d.hardNotes?.join(" ")).toMatch(/伪装|失真|codebuddy/);
  });

  it("antigravity-cli:仅 mcp 通道(无 proxy)+ 全局 mcp_config.json + transport=stdio", () => {
    const d = antigravityDescriptor();
    expect(validateDescriptor(d), "antigravity schema").toEqual([]);
    expect(d.id).toBe("antigravity-cli");
    // 取证结论:proxy 不可行,仅 mcp 通道
    const types = d.channels.map((c) => c.type);
    expect(types).not.toContain("proxy");
    expect(types).toContain("mcp");
    // 全局路径(workspace 级被 CLI 忽略)
    const mcp = d.channels.find((c) => c.type === "mcp")!.mcpServers!;
    expect(mcp.file).toMatch(/\.gemini[\\/]config[\\/]mcp_config\.json$/);
    expect(mcp.transport).toBe("stdio");
    expect(mcp.serverName).toBeTruthy();
    // hardNotes 明示路径漂移 + 无 proxy 全量通道
    expect(d.hardNotes?.join(" ")).toMatch(/ignore|忽略|workspace|agents/);
    expect(d.hardNotes?.join(" ")).toMatch(/proxy|检索|mcp/);
  });

  it("GWT: transport 非法值被 schema 拒绝", () => {
    const d = antigravityDescriptor();
    const mcp = d.channels.find((c) => c.type === "mcp")!.mcpServers!;
    (mcp as { transport?: string }).transport = "bogus";
    expect(validateDescriptor(d).some((e) => e.includes("transport"))).toBe(true);
  });

  it("fixture e2e: qwen 伪装写入 + antigravity mcp stdio 注册,各自 apply→verify→rollback", async () => {
    const { rollback } = await import("../ledger/ledger.js");
    const tmp11 = mkdtempSync(join(tmpdir(), "tdai-t11-e2e-"));
    try {
      // qwen-code:写入 modelProviders.openai 数组
      const qd = qwenCodeDescriptor();
      const qcfg = join(tmp11, "qwen-settings.json");
      const qch = qd.channels[0];
      qch.write!.file = qcfg;
      qd.detect.configFile = qcfg;
      const qApplied = await runEngine(qd, {
        workDir: tmp11,
        ledgerPath: join(tmp11, "q.json"),
        mode: "apply",
        probe: async () => ({ ok: true, detail: "stub" }),
      });
      expect(qApplied.txId).toBeTruthy();
      const qWritten = JSON.parse(readFileSync(qcfg, "utf-8"));
      expect(qWritten.modelProviders.openai[0].baseUrl).toMatch(/\/codebuddy\/default$/);
      rollback(qApplied.txId as string, { ledgerPath: join(tmp11, "q.json") });
      expect(existsSync(qcfg)).toBe(false);

      // antigravity:mcp stdio 注册(command/args,非 url)
      const ad = antigravityDescriptor();
      const acfg = join(tmp11, "mcp_config.json");
      const amcp = ad.channels.find((c) => c.type === "mcp")!.mcpServers!;
      amcp.file = acfg;
      ad.detect.configFile = acfg;
      const aApplied = await runEngine(ad, {
        workDir: tmp11,
        ledgerPath: join(tmp11, "a.json"),
        mode: "apply",
        probe: async () => ({ ok: true, detail: "stub" }),
      });
      expect(aApplied.txId).toBeTruthy();
      const aWritten = JSON.parse(readFileSync(acfg, "utf-8"));
      const server = aWritten.mcpServers[amcp.serverName];
      expect(server.command).toBe("npx");
      expect(server.args).toEqual(["-y", "tdai-connect", "mcp"]);
      expect(server.url).toBeUndefined(); // stdio 不写 url
      expect(aApplied.verify?.ok).toBe(true); // 审查 P2-2:verify 验形状非仅存在
      rollback(aApplied.txId as string, { ledgerPath: join(tmp11, "a.json") });
      expect(existsSync(acfg)).toBe(false);
    } finally {
      rmSync(tmp11, { recursive: true, force: true });
    }
  });

  it("审查 P1: qwen 同配置二次 apply 不抛假冲突(plan 已 scanReused 时 apply 亦应跳过写)", async () => {
    const tmp11b = mkdtempSync(join(tmpdir(), "tdai-t11-idem-"));
    try {
      const d = qwenCodeDescriptor();
      const cfg = join(tmp11b, "q.json");
      d.channels[0].write!.file = cfg;
      d.detect.configFile = cfg;
      const opts = {
        workDir: tmp11b,
        ledgerPath: join(tmp11b, "l.json"),
        probe: async () => ({ ok: true, detail: "stub" }),
      };
      const first = await runEngine(d, { ...opts, mode: "apply" });
      expect(first.txId).toBeTruthy();
      // 二次 apply:数组 patch 深合并相等,不应抛 ConfigConflictError(P1)
      const second = await runEngine(d, { ...opts, mode: "apply" });
      expect(second.scanReused).toBe(true);
      expect(second.changes).toEqual([]);
    } finally {
      rmSync(tmp11b, { recursive: true, force: true });
    }
  });
});

/** T12 zcode hook+mcp 实证载体(issue #12):收编三脚本为 env 驱动通用模板,引擎分派安装。 */
describe("T12 zcode hook+mcp 实证载体", () => {
  it("descriptor 形态: hook+mcp 通道 + hook 安装声明 + 沙箱隔离文案", () => {
    const d = zcodeDescriptor();
    expect(validateDescriptor(d), "zcode schema").toEqual([]);
    expect(d.id).toBe("zcode");
    expect(d.detect.configFile).toMatch(/\.zcode[\\/]cli[\\/]config\.json$/);
    const ch = d.channels[0];
    expect(ch.type).toBe("hook+mcp");
    expect(ch.hook?.installer).toBe("zcode-process-hooks");
    expect(ch.hook?.gatewayUrl).toMatch(/8420/);
    expect(d.hardNotes?.join(" ")).toMatch(/mcp|recall|capture/);
    expect(d.hardNotes?.join(" ")).toMatch(/HOME|沙箱|PII|凭据/);
  });

  it("反向: hook+mcp 缺 hook 安装声明 → apply 抛错(不静默空产出)", async () => {
    const d = zcodeDescriptor();
    d.channels[0].hook = undefined;
    expect(validateDescriptor(d).some((e) => e.includes("hook+mcp"))).toBe(true);
    const invalidHome = mkdtempSync(join(tmpdir(), "tdai-t12-invalid-"));
    try {
      await expect(
        runEngine(d, {
          workDir: invalidHome,
          ledgerPath: join(invalidHome, "l.json"),
          home: invalidHome,
          mode: "apply",
        }),
      ).rejects.toThrow(/不可执行|hook/i);
    } finally {
      rmSync(invalidHome, { recursive: true, force: true });
    }
  });

  it("审查 P1: hook+mcp apply/plan 遇损坏 config → 抛中文错且不覆盖(对齐全仓契约)", async () => {
    const tmpBad = mkdtempSync(join(tmpdir(), "tdai-t12-badcfg-"));
    const home = join(tmpBad, "home");
    const cfgPath = join(home, ".zcode", "cli", "config.json");
    try {
      mkdirSync(join(home, ".zcode", "cli"), { recursive: true });
      const bad = '{"hooks": { BROKEN';
      writeFileSync(cfgPath, bad, "utf-8"); // 沙箱 HOME 下的损坏配置
      const d = zcodeDescriptor();
      const base = { workDir: tmpBad, ledgerPath: join(tmpBad, "l.json"), home };
      await expect(runEngine(d, { ...base, mode: "plan" })).rejects.toThrow(/配置.*损坏|解析失败/);
      await expect(runEngine(d, { ...base, mode: "apply" })).rejects.toThrow(/配置.*损坏|解析失败/);
      expect(readFileSync(cfgPath, "utf-8")).toBe(bad); // 原字节未动
    } finally {
      rmSync(tmpBad, { recursive: true, force: true });
    }
  });

  it("GWT e2e: 沙箱 HOME apply→脚本落位+config 注册→幂等不重复→rollback 全还原", async () => {
    const { rollback } = await import("../ledger/ledger.js");
    const tmp12 = mkdtempSync(join(tmpdir(), "tdai-t12-e2e-"));
    const home = join(tmp12, "home");
    const ledgerPath = join(tmp12, "l.json");
    try {
      const d = zcodeDescriptor();
      const base = {
        workDir: tmp12,
        ledgerPath,
        home,
        probe: async () => ({ ok: true, detail: "stub" }),
      };
      // plan: hook+mcp 通道可执行(不再 unexecutable 抛错)
      const plan = await runEngine(d, { ...base, mode: "plan" });
      expect(plan.selectedChannel.type).toBe("hook+mcp");
      expect(plan.unexecutable).toBeUndefined();

      // apply:脚本落位 + config hooks 注册
      const applied = await runEngine(d, { ...base, mode: "apply" });
      expect(applied.txId).toBeTruthy();
      expect(existsSync(join(home, ".zcode", "hooks", "tdai-capture.mjs"))).toBe(true);
      expect(existsSync(join(home, ".zcode", "hooks", "tdai-recall-inject.mjs"))).toBe(true);
      const cfgPath = join(home, ".zcode", "cli", "config.json");
      const cfg = JSON.parse(readFileSync(cfgPath, "utf-8"));
      expect(cfg.hooks.enabled).toBe(true);
      expect(cfg.hooks.events.UserPromptSubmit[0].hooks[0].args[0]).toMatch(/tdai-recall-inject\.mjs$/);
      expect(cfg.hooks.events.Stop[0].hooks[0].args[0]).toMatch(/tdai-capture\.mjs$/);

      // 幂等:二次 apply 不重复写、scanReused=true
      const second = await runEngine(d, { ...base, mode: "apply" });
      expect(second.scanReused).toBe(true);
      const cfg2 = JSON.parse(readFileSync(cfgPath, "utf-8"));
      expect(cfg2.hooks.events.UserPromptSubmit[0].hooks).toHaveLength(1);

      // rollback:三文件全还原(首次 apply 三文件皆新建→回滚全删除,恢复未安装态)
      rollback(applied.txId as string, { ledgerPath });
      expect(existsSync(join(home, ".zcode", "hooks", "tdai-capture.mjs"))).toBe(false);
      expect(existsSync(join(home, ".zcode", "hooks", "tdai-recall-inject.mjs"))).toBe(false);
      expect(existsSync(cfgPath), "config 回滚删除(新建文件)").toBe(false);
    } finally {
      rmSync(tmp12, { recursive: true, force: true });
    }
  });
});
