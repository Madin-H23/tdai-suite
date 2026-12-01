import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync, symlinkSync, lstatSync, linkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { run, buildProgram, COMMANDS } from "./cli.js";

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * 输出通道实测(审查订正):commander 的 help/version 走 process.stdout.write,
 * 英文错误横幅已被 configureOutput 静默(不应再有 stderr.write 泄漏),
 * 本工具的中文错误统一走 console.error(vitest 接管 console 后须 spy console 本身)。
 */
function captureStdout(): string[] {
  const out: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
    out.push(String(chunk));
    return true;
  }) as typeof process.stdout.write);
  // vitest 接管 console:console.log 不直通 process.stdout.write(T01 stderr 教训对称),
  // 业务输出走 console.log 须 spy console 本身
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    out.push(args.map(String).join(" "));
  });
  return out;
}

function captureStderr(): { consoleErr: string[]; rawWrite: string[] } {
  const consoleErr: string[] = [];
  const rawWrite: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    consoleErr.push(args.join(" "));
  });
  vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
    rawWrite.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
  return { consoleErr, rawWrite };
}

describe("T01 CLI 骨架", () => {
  it("GWT: Given --help When 运行 Then 按命令行列出全部六命令且退出码 0", async () => {
    const out = captureStdout();
    const code = await run(["--help"]);
    const text = out.join("");
    expect(code).toBe(0);
    // 强断言:按命令行匹配(连接号裸词),排除 program description 恰好含 connect/adapt 的巧合
    for (const c of COMMANDS) expect(text).toMatch(new RegExp(`^\\s+${c}\\b`, "m"));
    // 且注册的命令集合与常量一致
    const names = buildProgram().commands.map((c) => c.name()).sort();
    expect(names).toEqual([...COMMANDS].sort());
  });

  it("GWT: Given 未知命令 When 运行 Then 非零退出+中文报错+无英文横幅泄漏", async () => {
    const { consoleErr, rawWrite } = captureStderr();
    const code = await run(["definitely-not-a-command"]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toContain("未知命令");
    // configureOutput 静默后,commander 的英文横幅不应出现在 stderr
    expect(rawWrite.join("")).not.toMatch(/error:/i);
  });

  it("GWT: Given connect 无参数 When 运行 Then 非零退出且中文报错缺 harness(T05b 接线后 connect 实装)", async () => {
    const { consoleErr } = captureStderr();
    const code = await run(["connect"]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toContain("harness");
  });

  it("GWT: Given --version When 运行 Then 退出码 0 且输出版本", async () => {
    const out = captureStdout();
    const code = await run(["--version"]);
    expect(code).toBe(0);
    expect(out.join("")).toContain("0.0.1");
  });

  it("审查补充: Given 子命令级未知选项 connect --bogus When 运行 Then 非零退出+中文报错(exitOverride 子命令覆盖)", async () => {
    const { consoleErr } = captureStderr();
    const code = await run(["connect", "--bogus"]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toContain("未知选项");
  });

  it("审查补充: Given 子命令超参 connect foo bar When 运行 Then 非零退出+中文报错", async () => {
    const { consoleErr } = captureStderr();
    const code = await run(["connect", "foo", "bar"]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toContain("参数过多");
  });

  it("审查补充: Given 子命令级 --help connect --help When 运行 Then 退出码 0", async () => {
    const out = captureStdout();
    const code = await run(["connect", "--help"]);
    expect(code).toBe(0);
    expect(out.join("")).toContain("connect");
  });

  // T16 后 status/doctor 已实装(占位命令全部清零),原「占位命令」用例删除;实装验证见 T16 describe。
});

/**
 * T05b connect 运行时交互 CLI 层(issue #23):flag 契约/--new 非交互落盘/
 * list--detect pi 注明/外挂描述文件 plan 降级明示/--best 接管代价提示。
 * 引擎六步本体在 engine.test.ts 覆盖,此处测 CLI→runtime→engine 接线。
 */
describe("T05b connect 运行时交互(CLI 层)", () => {
  let tmp: string;
  const mkTmp = (): string => {
    tmp = mkdtempSync(join(tmpdir(), "tdai-connect-t05b-"));
    return tmp;
  };

  afterEach(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    tmp = "";
  });

  it("GWT: Given connect --yes 且 M1 无 header 预选 When 运行 Then 非零退出且报仅限 header 预选", async () => {
    const { consoleErr } = captureStderr();
    const code = await run(["connect", "x", "--yes"]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toContain("--yes");
    expect(consoleErr.join("")).toContain("header 预选");
  });

  it("审查 P2-7 接线: Given header 预选双家 --yes When 运行 Then 放行(plan 正常输出)", async () => {
    const out = captureStdout();
    const code = await run(["connect", "hermes", "--yes"]);
    expect(code).toBe(0);
    expect(out.join("")).toContain("plan(hermes");
  });

  it("审查 P3-5: connect hermes plan 输出含凭据文案与硬约束(⚠ x-task-id/x-conversation-id)", async () => {
    const out = captureStdout();
    const code = await run(["connect", "hermes"]);
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain("凭据提示");
    expect(text).toContain("x-task-id");
    expect(text).toContain("手动更换");
    expect(text).toContain("8096"); // 官方 Proxy 端口(T08 审查 P2-6)
  });

  it("GWT: Given --new 全答案 flags(非交互)When 运行 Then 退出 0 且草稿+测试骨架落盘且 yaml 可加载", async () => {
    const out = captureStdout();
    const dir = mkTmp();
    const code = await run([
      "connect",
      "--new",
      "--id",
      "my-harness",
      "--config-file",
      join(dir, "config.json"),
      "--protocol",
      "openai-chat",
      "--proxy-base",
      "http://127.0.0.1:8420",
      "--proxy-client",
      "codebuddy",
      "--instance",
      "my-harness",
      "--out",
      dir,
    ]);
    expect(code).toBe(0);
    const yamlText = readFileSync(join(dir, "my-harness", "descriptor.yaml"), "utf-8");
    const skeleton = readFileSync(join(dir, "my-harness", "descriptor.test.ts"), "utf-8");
    expect(yamlText).toContain("my-harness");
    // 骨架自包含设计:parse yaml+绝对路径契约断言(不依赖本仓内部模块,用户侧可独立跑)
    expect(skeleton).toContain("isAbsolute");
    expect(skeleton).toContain("parse");
    expect(out.join("")).toContain("草稿");
  });

  it("GWT(边界): Given --new 缺必答 id When 运行 Then 非零退出且中文报错", async () => {
    const { consoleErr } = captureStderr();
    const code = await run(["connect", "--new", "--config-file", "C:\\x\\c.json"]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toContain("--new");
  });

  it("审查 P2-3: Given --new 同 id 二次生成 When 运行 Then 非零退出且报已存在不覆盖", async () => {
    const dir = mkTmp();
    const base = [
      "connect",
      "--new",
      "--id",
      "dup-harness",
      "--config-file",
      join(dir, "c.json"),
      "--proxy-base",
      "http://127.0.0.1:8420",
      "--proxy-client",
      "codebuddy",
      "--instance",
      "dup-harness",
      "--out",
      dir,
    ];
    const first = captureStdout();
    expect(await run(base)).toBe(0);
    vi.restoreAllMocks();
    const { consoleErr } = captureStderr();
    const second = await run(base);
    expect(second).toBe(1);
    expect(consoleErr.join("")).toContain("已存在");
    void first;
  });

  it("审查 P2-5: Given --new 与 --detect 同给 When 运行 Then 互斥中文报错(不静默吞 flag)", async () => {
    const { consoleErr } = captureStderr();
    const code = await run(["connect", "--new", "--detect"]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toContain("互斥");
  });

  it("审查 P2-2: Given --protocol 非法值 When 运行 Then 中文报错枚举", async () => {
    const { consoleErr } = captureStderr();
    const code = await run([
      "connect",
      "--new",
      "--id",
      "p-test",
      "--config-file",
      "C:\\x\\c.json",
      "--protocol",
      "bogus",
      "--proxy-base",
      "http://127.0.0.1:8420",
      "--proxy-client",
      "codebuddy",
      "--instance",
      "p-test",
    ]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toContain("--protocol");
  });

  it("GWT: Given list When 运行 Then 退出 0 且输出注明 pi 不进一期(header-only/无配置模板)", async () => {
    const out = captureStdout();
    const code = await run(["list"]);
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain("pi");
    expect(text).toContain("header-only");
    expect(text).toContain("无配置模板");
  });

  it("GWT: Given connect --detect When 运行 Then 退出 0 且输出含 pi 注明与通道模型提示", async () => {
    const out = captureStdout();
    const code = await run(["connect", "--detect"]);
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain("pi");
    expect(text).toContain("header-only");
  });

  it("GWT: Given 外挂描述文件 connect <路径>(默认 plan 只读)When 运行 Then 退出 0 且降级明示且不写盘", async () => {
    const out = captureStdout();
    const dir = mkTmp();
    const yamlPath = join(dir, "harness.yaml");
    writeFileSync(
      yamlPath,
      [
        "id: my-guide-harness",
        "detect:",
        "  configFile: " + JSON.stringify(join(dir, "config.json")),
        "channels:",
        "  - type: guide",
        "    protocol: openai-chat",
        "  - type: mcp",
        "    mcpServers:",
        "      file: " + JSON.stringify(join(dir, "mcp.json")),
        "      serverName: tdai-memory",
        "",
      ].join("\n"),
      "utf-8",
    );
    const code = await run(["connect", yamlPath]);
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain("降级");
    // plan 只读:不产生 mcp.json、不产生备份/账本
    expect(() => readFileSync(join(dir, "mcp.json"))).toThrow();
    expect(out.join("")).toContain("plan");
  });

  it("GWT: Given 现有配置指向非 proxy 自定义供应商 When connect --best Then plan 文案显著提示模型接管代价", async () => {
    const dir = mkTmp();
    const cfgPath = join(dir, "settings.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://my-relay.example.com" } }),
      "utf-8",
    );
    const yamlPath = join(dir, "harness.yaml");
    writeFileSync(
      yamlPath,
      [
        "id: my-best-harness",
        "detect:",
        "  configFile: " + JSON.stringify(cfgPath),
        "channels:",
        "  - type: proxy",
        "    protocol: anthropic-messages",
        "    write:",
        "      file: " + JSON.stringify(cfgPath),
        "      format: json",
        "    template:",
        "      env:",
        "        ANTHROPIC_BASE_URL: http://127.0.0.1:8420/my-best-harness/my-best-harness",
        "  - type: mcp",
        "    mcpServers:",
        "      file: " + JSON.stringify(join(dir, "mcp.json")),
        "      serverName: tdai-memory",
        "",
      ].join("\n"),
      "utf-8",
    );
    const out = captureStdout();
    const code = await run(["connect", yamlPath, "--best"]);
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain("⚠");
    expect(text).toContain("模型接管");
    expect(text).toContain("my-relay.example.com");
    // plan 只读:检测对象配置未被改写
    expect(readFileSync(cfgPath, "utf-8")).toContain("my-relay.example.com");
  });
});

/** T10 CLI 接线:版本显式指定/非法值中文枚举;list 含 opencode。 */
describe("T10 CLI opencode 版本分叉(--opencode-version)", () => {
  it("GWT: connect opencode --opencode-version 1.x plan 输出 v1 锚点", async () => {
    const out = captureStdout();
    const code = await run(["connect", "opencode", "--opencode-version", "1.x"]);
    expect(code).toBe(0);
    expect(out.join("")).toContain("provider.tencentdb-agent-memory");
  });

  it("GWT: connect opencode --opencode-version 2.0 plan 输出 v2 锚点", async () => {
    const out = captureStdout();
    const code = await run(["connect", "opencode", "--opencode-version", "2.0"]);
    expect(code).toBe(0);
    expect(out.join("")).toContain("providers.tencentdb-agent-memory");
  });

  it("GWT: 非法版本值 → 非零退出+中文枚举(不静默接受)", async () => {
    const err = captureStderr();
    const code = await run(["connect", "opencode", "--opencode-version", "3.0"]);
    expect(code).toBe(1);
    expect(err.consoleErr.join("")).toMatch(/1\.x/);
    expect(err.consoleErr.join("")).toMatch(/2\.0/);
  });

  it("GWT: list 输出含 opencode", async () => {
    const out = captureStdout();
    const code = await run(["list"]);
    expect(code).toBe(0);
    expect(out.join("")).toContain("opencode");
  });

  it("审查 P3-4: --opencode-version 对非 opencode 内置 id → 中文报错(不静默吞)", async () => {
    const err = captureStderr();
    const code = await run(["connect", "codex", "--opencode-version", "1.x"]);
    expect(code).toBe(1);
    expect(err.consoleErr.join("")).toMatch(/仅对内置 opencode 生效/);
  });

  it("审查 P3-4: --opencode-version 与 --detect 同给 → 中文互斥", async () => {
    const err = captureStderr();
    const code = await run(["connect", "--detect", "--opencode-version", "1.x"]);
    expect(code).toBe(1);
    expect(err.consoleErr.join("")).toMatch(/互斥/);
  });
});

/** T26 CLI rollback 命令接线(补票 #26):T03 账本回滚的用户可感知出口。 */
describe("T26 rollback CLI 接线(issue #26)", () => {
  let tmp: string;
  let ledgerPath: string;

  const setup = (): void => {
    tmp = mkdtempSync(join(tmpdir(), "tdai-t26-rollback-"));
    ledgerPath = join(tmp, "state.json");
  };

  afterEach(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it("GWT: apply 事务 txId → rollback <txId> 逐字节还原+账本留 rolledBack 标记", async () => {
    setup();
    const { recordChange, readLedger } = await import("./ledger/ledger.js");
    const file = join(tmp, "cfg.json");
    const original = '{"model":"orig","中文":"值"}';
    writeFileSync(file, original, "utf-8");
    const tx = recordChange(file, '{"model":"new","中文":"改"}', {
      ledgerPath,
      tool: "T05-engine",
      keys: ["model"],
    });
    const out = captureStdout();
    const code = await run(["rollback", tx.txId, "--ledger", ledgerPath]);
    expect(code).toBe(0);
    expect(readFileSync(file, "utf-8")).toBe(original); // 逐字节还原
    const state = readLedger({ ledgerPath });
    expect(state.entries.find((e) => e.txId === tx.txId)?.rolledBack).toBe(true);
    expect(out.join("")).toMatch(/已回滚/);
  });

  it("GWT: 重复回滚同 txId → 中文报错防重复(退出码 1)", async () => {
    setup();
    const { recordChange, rollback } = await import("./ledger/ledger.js");
    const file = join(tmp, "cfg.json");
    writeFileSync(file, "old", "utf-8");
    const tx = recordChange(file, "new", { ledgerPath, tool: "T05-engine" });
    rollback(tx.txId, { ledgerPath }); // 先回滚一次
    const err = captureStderr();
    const code = await run(["rollback", tx.txId, "--ledger", ledgerPath]);
    expect(code).toBe(1);
    expect(err.consoleErr.join("")).toMatch(/已回滚|重复/);
  });

  it("GWT: 账本损坏 → 中文报错拒绝执行(T03 语义透传)", async () => {
    setup();
    writeFileSync(ledgerPath, "{ corrupted!!", "utf-8");
    const err = captureStderr();
    const code = await run(["rollback", "any-tx", "--ledger", ledgerPath]);
    expect(code).toBe(1);
    expect(err.consoleErr.join("")).toMatch(/账本损坏|拒绝执行/);
  });

  it("GWT: 无参数 rollback → 列出账本事务清单(txId/时间/tool,标注已回滚)", async () => {
    setup();
    const { recordChange, rollback } = await import("./ledger/ledger.js");
    const f1 = join(tmp, "a.json");
    const f2 = join(tmp, "b.json");
    writeFileSync(f1, "a0", "utf-8");
    writeFileSync(f2, "b0", "utf-8");
    const t1 = recordChange(f1, "a1", { ledgerPath, tool: "T05-engine", keys: ["k1"] });
    const t2 = recordChange(f2, "b1", { ledgerPath, tool: "T12-hooks", keys: ["hooks"] });
    rollback(t1.txId, { ledgerPath }); // 一笔已回滚
    const out = captureStdout();
    const code = await run(["rollback", "--ledger", ledgerPath]);
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain(t1.txId);
    expect(text).toContain(t2.txId);
    expect(text).toMatch(/已回滚/);
    expect(text).toMatch(/T05-engine/);
    expect(text).toMatch(/T12-hooks/);
  });

  it("未知 txId → 中文报错(退出码 1)", async () => {
    setup();
    const err = captureStderr();
    const code = await run(["rollback", "no-such-tx", "--ledger", ledgerPath]);
    expect(code).toBe(1);
    expect(err.consoleErr.join("")).toMatch(/未知事务|不存在/);
  });

  // 审查闭环:漂移路径 CLI 透传(票面点名 T03 错误语义中文报错)
  it("审查:文件被外部改动 → 漂移拒绝+中文报错+外部内容保留", async () => {
    setup();
    const { recordChange } = await import("./ledger/ledger.js");
    const file = join(tmp, "cfg.json");
    writeFileSync(file, "orig", "utf-8");
    const tx = recordChange(file, "applied", { ledgerPath, tool: "T05-engine" });
    writeFileSync(file, "external-edit", "utf-8"); // apply 后外部改动 → 漂移
    const err = captureStderr();
    const code = await run(["rollback", tx.txId, "--ledger", ledgerPath]);
    expect(code).toBe(1);
    expect(err.consoleErr.join("")).toMatch(/外部改动|漂移|afterHash/);
    expect(readFileSync(file, "utf-8")).toBe("external-edit"); // 未被覆盖
  });

  // 审查闭环:默认账本路径(不传 --ledger)——与 connect 写入侧 <cwd>/.tdai-connect-ledger.json 一致
  it("审查:不传 --ledger → 用 cwd 默认账本路径(沙箱 chdir)", async () => {
    setup();
    const { recordChange, readLedger } = await import("./ledger/ledger.js");
    const cwd = process.cwd();
    const defaultLedger = join(tmp, ".tdai-connect-ledger.json");
    const file = join(tmp, "cfg.json");
    try {
      process.chdir(tmp);
      writeFileSync(file, "orig", "utf-8");
      const tx = recordChange(file, "new", {
        ledgerPath: defaultLedger,
        tool: "T05-engine",
      });
      const out = captureStdout();
      const code = await run(["rollback", tx.txId]); // 不传 --ledger
      expect(code).toBe(0);
      expect(readFileSync(file, "utf-8")).toBe("orig");
      expect(out.join("")).toMatch(/已回滚/);
      expect(readLedger({ ledgerPath: defaultLedger }).entries.find((e) => e.txId === tx.txId)?.rolledBack).toBe(true);
    } finally {
      process.chdir(cwd);
    }
  });

  // 审查闭环:同 txId 多 entry 聚合部分回滚态——CLI 不得误拒底层本应成功的回滚(P1)
  it("审查:同 txId 多 entry 部分回滚态 → CLI 聚合回滚不误拒", async () => {
    setup();
    const { recordChange, readLedger } = await import("./ledger/ledger.js");
    const f1 = join(tmp, "a.json");
    const f2 = join(tmp, "b.json");
    writeFileSync(f1, "a0", "utf-8");
    writeFileSync(f2, "b0", "utf-8");
    const tx = recordChange(f1, "a1", { ledgerPath, tool: "T12-hooks" });
    recordChange(f2, "b1", { ledgerPath, tool: "T12-hooks", txId: tx.txId });
    // 手工把首条标记 rolledBack(部分回滚态),次条 pending。
    // 须保留 version:1 账本结构(readLedger 只返回 entries/corrupted,不含 version,直接写回会损坏)。
    const state = readLedger({ ledgerPath });
    state.entries.find((e) => e.file === f1)!.rolledBack = true;
    const fs = await import("node:fs");
    fs.writeFileSync(ledgerPath, JSON.stringify({ version: 1, entries: state.entries }), "utf-8");

    const out = captureStdout();
    const code = await run(["rollback", tx.txId, "--ledger", ledgerPath]);
    expect(code).toBe(0); // 不被误拒
    expect(readFileSync(f2, "utf-8")).toBe("b0"); // 次条仍被还原
    expect(out.join("")).toContain(f1);
    expect(out.join("")).toContain(f2); // 成功输出聚合全部文件
  });

  // 审查闭环:账本损坏文案不含"删除账本"误导(安全 P1)
  it("审查:账本损坏提示不含删除账本建议", async () => {
    setup();
    writeFileSync(ledgerPath, "{ corrupted", "utf-8");
    const err = captureStderr();
    const code = await run(["rollback", "any", "--ledger", ledgerPath]);
    expect(code).toBe(1);
    const text = err.consoleErr.join("");
    expect(text).not.toMatch(/删除账本重建/); // 旧误导短语(删账本=永久丧失历史回滚)
    expect(text).toMatch(/请勿删除账本/); // 新安全指引
  });

  // 审查闭环:清单输出含 timestamp + keys(票面范围明确要求)
  it("审查:清单输出含时间戳与 keys", async () => {
    setup();
    const { recordChange } = await import("./ledger/ledger.js");
    const file = join(tmp, "cfg.json");
    writeFileSync(file, "orig", "utf-8");
    recordChange(file, "new", { ledgerPath, tool: "T12-hooks", keys: ["model", "hooks"] });
    const out = captureStdout();
    const code = await run(["rollback", "--ledger", ledgerPath]);
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toMatch(/\d{4}-\d{2}-\d{2}T/); // ISO 时间戳
    expect(text).toMatch(/keys=model,hooks/);
  });
});

/**
 * T13 adapt init/recon CLI 接线(issue #13):把已审内核 analyzeRecon/initRecon 接到 CLI,
 * 让用户可感知。沙箱纪律:root/fixtures 全部注入 tmp 目录,严禁触碰真实仓库或生产配置。
 * 判断类维度(session header/首帧真输入/options)经 CLI 输出仍须标 needsConfirm+候选,不替用户拍板。
 */
describe("T13 adapt init/recon CLI 接线(issue #13)", () => {
  let tmp: string;
  const setup = (): string => {
    tmp = mkdtempSync(join(tmpdir(), "tdai-t13-cli-"));
    return tmp;
  };
  afterEach(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    tmp = "";
  });

  // 与 recon.test.ts 对齐的 dsh fixture(4 条 role=user,真输入在 messages[1])
  const writeDshFixture = (dir: string): string => {
    const p = join(dir, "dsh.json");
    writeFileSync(
      p,
      JSON.stringify({
        client: "dsh",
        requests: [{
          headers: {
            "user-agent": "deepseek-harness/0.2.1",
            "x-deepseek-harness-session-id": "session-abcd-1234",
            "content-type": "application/json",
          },
          body: {
            model: "deepseek-chat",
            messages: [
              { role: "system", content: "You are a coding assistant." },
              { role: "user", content: "帮我实现一个登录接口" },
              { role: "assistant", content: "好的" },
              { role: "user", content: "&lt;system-reminder>current time...&lt;/system-reminder>" },
              { role: "user", content: "<runtime_context>workspace=/x</runtime_context>" },
              { role: "user", content: "available_skills: [a,b,c]" },
            ],
          },
        }],
        toolDefs: [{ name: "ask_user_question", schema: { required: ["question", "options"], case: "snake" } }],
      }),
      "utf-8",
    );
    return p;
  };

  it("GWT: Given adapt init dsh --root <沙箱> When 运行 Then 退出 0 + 产物目录对齐 MemoryProxy/docs/dsh-recon + 三文件齐", async () => {
    const root = setup();
    const out = captureStdout();
    const code = await run(["adapt", "init", "dsh", "--root", root]);
    expect(code).toBe(0);
    const dir = join(root, "MemoryProxy", "docs", "dsh-recon");
    expect(existsSync(dir)).toBe(true);
    for (const f of ["README.md", "fixture-dsh.json", "diff-table.md"]) {
      expect(existsSync(join(dir, f)), `文件 ${f}`).toBe(true);
    }
    const text = out.join("");
    expect(text).toContain(dir);
    expect(text).toMatch(/初建|已存在|复用/); // 幂等状态明示
  });

  it("GWT: Given 二次 adapt init 同 client When 运行 Then 幂等复用不覆盖用户 fixture", async () => {
    const root = setup();
    captureStdout();
    expect(await run(["adapt", "init", "dsh", "--root", root])).toBe(0);
    const dir = join(root, "MemoryProxy", "docs", "dsh-recon");
    const fixture = join(dir, "fixture-dsh.json");
    writeFileSync(fixture, '{"my":"captured"}', "utf-8");
    const out = captureStdout();
    const code = await run(["adapt", "init", "dsh", "--root", root]);
    expect(code).toBe(0);
    expect(readFileSync(fixture, "utf-8")).toBe('{"my":"captured"}'); // 不覆盖
    expect(out.join("")).toMatch(/复用|已存在/);
  });

  it("审查边界: Given 非法 client(路径穿越) When adapt init Then 非零退出 + 中文报错 + 不越界写盘", async () => {
    const root = setup();
    const { consoleErr } = captureStderr();
    // 用足够深的 ../../../evil:若 ID_PATTERN 校验失效,会被拼接落到 root 之外——断言才有意义
    // (审查 P3:原 ../evil 即使无校验也只落 root/MemoryProxy/evil-recon,断言恒真空转)
    const code = await run(["adapt", "init", "../../../evil", "--root", root]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/client 非法/);
    // 内核落点 join(root,MemoryProxy,docs,"../../../evil-recon")=root/../evil-recon——断言该真实越界点
    expect(existsSync(join(root, "..", "evil-recon"))).toBe(false);
  });

  it("GWT: Given dsh fixture When adapt recon --fixtures Then 退出 0 + 输出 5 处差异表(确定类实值+判断类需人工确认候选)", async () => {
    const dir = setup();
    const fp = writeDshFixture(dir);
    // 逐调用捕获保留行边界(captureStdout 用 join("") 抹掉换行→跨行假绿,变异②实证);
    // 每条 console.log 是一次调用=一行,断言才能真正落在「维度行本身」而非尾部说明行。
    const logLines: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logLines.push(args.map(String).join(" "));
    });
    const code = await run(["adapt", "recon", "dsh", "--fixtures", fp, "--root", dir]);
    logSpy.mockRestore();
    expect(code).toBe(0);
    const text = logLines.join("\n");
    // 5 处差异维度齐全
    for (const dim of ["body shape", "session", "首帧", "ask-user", "options"]) {
      expect(text.toLowerCase(), `维度 ${dim}`).toContain(dim.toLowerCase());
    }
    // 确定类:body=messages / ask-tool=ask_user_question
    expect(text).toContain("messages");
    expect(text).toContain("ask_user_question");
    // 判断类:须在「具体维度行」标注需人工确认 + 候选(逐行断言,尾部说明行蒙混不过)
    for (const dim of ["session header", "首帧 role=user", "options 上限"]) {
      const line = logLines.find((l) => l.includes(dim));
      expect(line, `判断类维度「${dim}」行应存在`).toBeDefined();
      expect(line, `判断类维度「${dim}」行须标需人工确认`).toContain("需人工确认");
    }
    expect(text).toContain("x-deepseek-harness-session-id");
  });

  it("非默认输入: Given alt-harness input[] fixture When adapt recon Then 不被 dsh 结论污染", async () => {
    const dir = setup();
    const fp = join(dir, "alt.json");
    writeFileSync(
      fp,
      JSON.stringify({
        client: "alt-harness",
        requests: [{
          headers: { "x-session": "abc", "content-type": "application/json" },
          body: { input: [{ role: "user", content: [{ type: "input_text", text: "问题" }] }] },
        }],
        toolDefs: [{ name: "ask_question", schema: { required: ["q"], case: "camel" } }],
      }),
      "utf-8",
    );
    const out = captureStdout();
    const code = await run(["adapt", "recon", "alt-harness", "--fixtures", fp, "--root", dir]);
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain("input");
    expect(text).toContain("x-session");
    expect(text).toContain("ask_question");
    expect(text).not.toContain("x-deepseek-harness-session-id");
  });

  it("审查边界: Given --fixtures 缺文件 When adapt recon Then 非零退出 + 中文报错不吐英文栈", async () => {
    const dir = setup();
    const { consoleErr } = captureStderr();
    const code = await run(["adapt", "recon", "dsh", "--fixtures", join(dir, "nope.json"), "--root", dir]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/fixture|文件不存在|找不到/);
    expect(consoleErr.join("")).not.toMatch(/ENOENT.*at /); // 不裸抛英文栈
  });

  it("审查边界: Given adapt 无子命令 When 运行 Then 中文用法提示(非占位错)", async () => {
    const { consoleErr } = captureStderr();
    const code = await run(["adapt"]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/init|recon|子命令/);
    expect(consoleErr.join("")).not.toMatch(/占位/);
  });

  it("审查边界: Given adapt init 缺 client When 运行 Then 中文报错缺客户端名", async () => {
    const { consoleErr } = captureStderr();
    const code = await run(["adapt", "init"]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/客户端名|client/);
  });

  it("审查边界: Given adapt recon 缺 --fixtures When 运行 Then 中文报错(非占位)", async () => {
    const dir = setup();
    const { consoleErr } = captureStderr();
    const code = await run(["adapt", "recon", "dsh", "--root", dir]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/--fixtures/);
    expect(consoleErr.join("")).not.toMatch(/占位/);
  });

  it("审查边界: Given 未知 adapt 子命令 When 运行 Then 中文报错含可用子命令", async () => {
    const { consoleErr } = captureStderr();
    const code = await run(["adapt", "bogus", "dsh"]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/init|recon/);
  });

  // 审查 P2(p3c/OCR)回归:--fixtures 指向目录 → 单独中文报错,不误诊「不是合法 JSON」
  it("审查 P2: Given --fixtures 指向目录 When adapt recon Then 中文报错是目录非 JSON", async () => {
    const dir = setup();
    const { consoleErr } = captureStderr();
    const code = await run(["adapt", "recon", "dsh", "--fixtures", dir, "--root", dir]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/目录/);
    expect(consoleErr.join("")).not.toMatch(/不是合法 JSON/);
  });

  // 审查 P2(p3c)回归:非法 JSON → 中文报错不吐栈
  it("审查 P2: Given fixture 非法 JSON When adapt recon Then 中文报错不吐英文栈", async () => {
    const dir = setup();
    const fp = join(dir, "bad.json");
    writeFileSync(fp, "{ not json", "utf-8");
    const { consoleErr } = captureStderr();
    const code = await run(["adapt", "recon", "dsh", "--fixtures", fp, "--root", dir]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/不是合法 JSON/);
    expect(consoleErr.join("")).not.toMatch(/SyntaxError.*at /);
  });

  // 审查 P2(OCR)回归:--root 是普通文件 → 中文报错不吐 ENOTDIR 英文栈
  it("审查 P2: Given --root 指向普通文件 When adapt init Then 中文报错不吐 ENOTDIR", async () => {
    const dir = setup();
    const rootFile = join(dir, "not-a-dir.txt");
    writeFileSync(rootFile, "x", "utf-8");
    const { consoleErr } = captureStderr();
    const code = await run(["adapt", "init", "dsh", "--root", rootFile]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/非目录|须指向目录/);
    expect(consoleErr.join("")).not.toMatch(/ENOTDIR|not a directory/);
  });

  // 审查 P2(code-review)回归:--root 生效——fixtures 相对 root 解析,不被 cwd 误导
  it("审查 P2: Given 相对 --fixtures + --root 沙箱 When adapt recon Then 按 root 解析成功", async () => {
    const dir = setup();
    writeDshFixture(dir); // 样本落在 dir/dsh.json
    const out = captureStdout();
    const code = await run(["adapt", "recon", "dsh", "--fixtures", "dsh.json", "--root", dir]);
    expect(code).toBe(0);
    expect(out.join("")).toContain("ask_user_question");
  });

  // 审查 P3(安全)加固:session header 值不得回显(只回显 header 名,凭据零回显)
  it("审查 P3: Given fixture 含 session-id 值 When adapt recon Then 输出只含 header 名不含值", async () => {
    const dir = setup();
    const fp = writeDshFixture(dir); // 值 = session-abcd-1234
    const out = captureStdout();
    const code = await run(["adapt", "recon", "dsh", "--fixtures", fp, "--root", dir]);
    expect(code).toBe(0);
    expect(out.join("")).toContain("x-deepseek-harness-session-id");
    expect(out.join("")).not.toContain("session-abcd-1234"); // header 值不回显
  });
});

/**
 * T14 adapt scaffold CLI 接线(issue #14):把已审内核 generateScaffold 接到 CLI。
 * 沙箱纪律:root(假锚点源码树)/out 全在 tmp,严禁触碰真实上游 v3-wt 工作树与真实配置。
 * 产物落 --out(patch/manifest/骨架),锚点源码树零改动(GWT③ 的 CLI 级断言)。
 */
describe("T14 adapt scaffold CLI 接线(issue #14)", () => {
  let root: string;
  let outDir: string;

  /** 造假锚点源码树(内容逐字取自 b26cd24 七落点片段,含 dsh golden 痕迹),绝不碰真实上游。 */
  const setup = (): void => {
    root = mkdtempSync(join(tmpdir(), "tdai-t14-anchor-"));
    // 审查 P2:--out 不得位于 root 内(否则产物写进锚点树破 GWT③)——测试也须分离
    outDir = mkdtempSync(join(tmpdir(), "tdai-t14-out-"));
    const files: Record<string, string> = {
      "MemoryProxy/src/agent-adapters/types.ts": `export type AgentKind =\n  | "claude-code" | "dsh" | "opencode"\n  | "unknown";`,
      "MemoryProxy/src/agent-adapters/index.ts": `import { dshAdapter } from "./dsh.js";\nimport { defaultAdapter } from "./default.js";\nexport function resolveAgentAdapter(x: string) {\n  switch (x) {\n    case "dsh": return dshAdapter;\n    default: return defaultAdapter;\n  }\n}`,
      "MemoryProxy/src/pipeline/strategies/agent/index.ts": `import { dshStrategy } from "./dsh.js";\nexport function resolveAgentStrategy(x: string) {\n  switch (x) {\n    case "dsh": return dshStrategy;\n    default: return defaultStrategy;\n  }\n}`,
      "MemoryProxy/src/credit-reporter.ts": `if (/^(claude-code|cursor|dsh|opencode|pi)$/i.test(agent)) {`,
      "MemoryProxy/src/supported-agents.ts": `export const DEFAULT_SUPPORTED_AGENTS = [\n  { agent_source: "dsh", protocol: "openai-chat", display_name: "DeepSeek" },\n];`,
      "MemoryCore/tdai-gateway.standalone.yaml": `upstream:\n  supportedAgents:\n    - agent_source: dsh\n      protocol: openai-chat\n      display_name: DeepSeek`,
      "MemoryProxy/src/session/session-key.ts": `const sid =\n  c.req.header("x-deepseek-harness-session-id") ??\n  c.req.header("x-chat-id");`,
      "MemoryProxy/src/session/preset.ts": `export const HEADER_ONLY_AGENTS: ReadonlySet<string> = new Set([\n  "hermes", "openclaw", "pi",\n]);`,
      "MemoryProxy/src/pipeline/runners/openai-chat.ts": `const _dshHeadless = agentSource === "dsh" && (() => {\n  return true;\n})();\nif (_dshHeadless) { /* bypass */ }`,
    };
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(root, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf-8");
    }
  };
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    if (outDir) rmSync(outDir, { recursive: true, force: true });
    root = "";
    outDir = "";
  });

  /** 递归采集锚点树全部文件的相对路径→内容快照(用于 GWT③ 整树零改动断言)。 */
  const snapshotTree = (base: string): Record<string, string> => {
    const snap: Record<string, string> = {};
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const abs = join(dir, e.name);
        if (e.isDirectory()) walk(abs);
        else snap[abs.slice(base.length + 1)] = readFileSync(abs, "utf-8");
      }
    };
    walk(base);
    return snap;
  };

  it("GWT: Given 假锚点树 When adapt scaffold --root --out Then 产物 patch/manifest/骨架落 out 且锚点树整树零改动", async () => {
    setup();
    const beforeTree = snapshotTree(root);
    const out = captureStdout();
    const code = await run([
      "adapt", "scaffold", "alt-harness", "--root", root, "--out", outDir,
      "--anchor-commit", "b26cd24", "--protocol", "openai-chat", "--display-name", "Alt Harness",
      "--session-form", "headless", "--session-header", "x-alt-session",
    ]);
    expect(code, out.join("")).toBe(0);
    // 产物落 out
    expect(existsSync(join(outDir, "manifest.json"))).toBe(true);
    expect(existsSync(join(outDir, "patches"))).toBe(true);
    expect(existsSync(join(outDir, "new-files"))).toBe(true);
    const manifest = JSON.parse(readFileSync(join(outDir, "manifest.json"), "utf-8"));
    expect(manifest.anchorCommit).toBe("b26cd24");
    // GWT③ 整树零改动:锚点树文件集合与内容逐项不变(审查 P2:原来只查 1 个文件太弱)
    expect(snapshotTree(root)).toEqual(beforeTree);
    const text = out.join("");
    expect(text).toContain("alt-harness");
    expect(text).toMatch(/落点|patch|manifest/);
  });

  it("审查 P2: Given --out 落在 --root 内 When scaffold Then 中文拒绝(守 GWT③ 锚点树零改动)", async () => {
    setup();
    const { consoleErr } = captureStderr();
    const code = await run([
      "adapt", "scaffold", "alt-harness", "--root", root, "--out", join(root, "inside"),
      "--anchor-commit", "b26cd24", "--protocol", "openai-chat", "--display-name", "Alt",
      "--session-form", "form", "--session-header", "",
    ]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/不得位于|须分离|零改动/);
  });

  it("★P1 回归: Given --out 经大小写变体/符号链接指向 root 内 When scaffold Then 仍中文拒绝(守 GWT③)", async () => {
    setup();
    const symlinkMod = await import("node:fs");
    // 分支1:大小写变体(NTFS/macOS 默认不敏感文件系统有效;Linux 区分大小写跳过该分支)
    if (process.platform === "win32" || process.platform === "darwin") {
      const { consoleErr } = captureStderr();
      const variant = join(root.toUpperCase(), "inside");
      const code = await run([
        "adapt", "scaffold", "alt-harness", "--root", root, "--out", variant,
        "--anchor-commit", "b26cd24", "--protocol", "openai-chat", "--display-name", "Alt",
        "--session-form", "form", "--session-header", "",
      ]);
      expect(code, "大小写变体应被拒").toBe(1);
      expect(consoleErr.join("")).toMatch(/不得位于|须分离|零改动/);
      vi.restoreAllMocks();
    }
    // 分支2:符号链接/junction 从 root 外指向 root 内(跨平台可建 symlink 即可测)
    let linkOutside: string | undefined;
    try {
      linkOutside = join(mkdtempSync(join(tmpdir(), "tdai-t14-link-")), "link-to-root");
      symlinkMod.symlinkSync(root, linkOutside, "junction");
      const nestedOut = join(linkOutside, "inside");
      const { consoleErr } = captureStderr();
      const code = await run([
        "adapt", "scaffold", "alt-harness", "--root", root, "--out", nestedOut,
        "--anchor-commit", "b26cd24", "--protocol", "openai-chat", "--display-name", "Alt",
        "--session-form", "form", "--session-header", "",
      ]);
      expect(code, "符号链接指向 root 内应被拒").toBe(1);
      expect(consoleErr.join("")).toMatch(/不得位于|须分离|零改动/);
    } catch (e) {
      // junction 在某些平台/权限下不可建——不误判为失败,明示跳过该分支
      if ((e as NodeJS.ErrnoException).code === "EPERM" || (e as NodeJS.ErrnoException).code === "EACCES") {
        // 跳过,由大小写分支覆盖主路径
      } else {
        throw e;
      }
    } finally {
      vi.restoreAllMocks();
      if (linkOutside) {
        try { symlinkMod.rmSync(dirname(linkOutside), { recursive: true, force: true }); } catch { /* 已清理 */ }
      }
    }
    // 锚点树仍整树零改动(即便拒绝路径也不触碰 root)
    expect(existsSync(join(root, "inside"))).toBe(false);
  });

  it("审查 P2: Given --anchor-commit 非法/--display-name 空白/数字开头 client → 中文拒绝", async () => {
    setup();
    for (const args of [
      ["--anchor-commit", "not-a-sha"],
      ["--display-name", "   "],
    ]) {
      const { consoleErr } = captureStderr();
      const code = await run([
        "adapt", "scaffold", "alt-harness", "--root", root, "--out", outDir,
        "--anchor-commit", "b26cd24", "--protocol", "openai-chat", "--display-name", "Alt",
        "--session-form", "form", "--session-header", "", ...args,
      ]);
      expect(code, `args=${args.join(" ")}`).toBe(1);
      expect(consoleErr.join("")).toMatch(/非法|缺少|空白/);
      vi.restoreAllMocks();
    }
    // 数字开头 client → 内核 camel 标识符校验拒绝
    const { consoleErr } = captureStderr();
    const code = await run([
      "adapt", "scaffold", "123agent", "--root", root, "--out", outDir,
      "--anchor-commit", "b26cd24", "--protocol", "openai-chat", "--display-name", "Alt",
      "--session-form", "form", "--session-header", "",
    ]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/client 非法|标识符/);
  });

  it("★P2 回归: Given 注入型 --display-name/--session-header When scaffold Then 中文拒绝(防生成代码/YAML 注入)", async () => {
    setup();
    const badInputs: [string, string[]][] = [
      ["--display-name", ['A"B', "A\\B", "A\nB", "A: B", "A #B", "[x]", "&anchor"]],
      ["--session-header", ['x-bad"header', "x bad", "x@bad", "a\\b"]],
    ];
    for (const [flag, vals] of badInputs) {
      for (const val of vals) {
        const { consoleErr } = captureStderr();
        const code = await run([
          "adapt", "scaffold", "alt-harness", "--root", root, "--out", outDir,
          "--anchor-commit", "b26cd24", "--protocol", "openai-chat", "--display-name", "Alt",
          "--session-form", "form", "--session-header", "", flag, val,
        ]);
        expect(code, `${flag}=${JSON.stringify(val)} 应被拒`).toBe(1);
        expect(consoleErr.join(""), `${flag}=${JSON.stringify(val)}`).toMatch(/非法/);
        vi.restoreAllMocks();
      }
    }
    // 合法显示名(含中文/常见标点)仍放行
    const { consoleErr } = captureStderr();
    const code = await run([
      "adapt", "scaffold", "alt-harness", "--root", root, "--out", outDir,
      "--anchor-commit", "b26cd24", "--protocol", "openai-chat", "--display-name", "深度求索(Alt)-v2",
      "--session-form", "form", "--session-header", "",
    ]);
    expect(code, consoleErr.join("")).toBe(0);
  });

  it("★P2 回归: Given 上次生成残留旧 patch When 换 session-form 重生成 Then 旧产物被清空(防误 apply)", async () => {
    setup();
    // 模拟上次 header-only 生成的陈旧产物
    mkdirSync(join(outDir, "patches"), { recursive: true });
    writeFileSync(join(outDir, "patches", "STALE-preset.patch"), "stale content", "utf-8");
    writeFileSync(join(outDir, "patches", "STALE-other.patch"), "stale content", "utf-8");
    mkdirSync(join(outDir, "new-files"), { recursive: true });
    writeFileSync(join(outDir, "new-files", "STALE-old.ts"), "stale", "utf-8");
    // 写一份 --out 根下的用户文件,验证不被误删
    writeFileSync(join(outDir, "user-notes.txt"), "keep me", "utf-8");
    const code = await run([
      "adapt", "scaffold", "alt-harness", "--root", root, "--out", outDir,
      "--anchor-commit", "b26cd24", "--protocol", "openai-chat", "--display-name", "Alt",
      "--session-form", "form", "--session-header", "",
    ]);
    expect(code).toBe(0);
    const patches = readdirSync(join(outDir, "patches"));
    expect(patches.some((f) => f.startsWith("STALE-")), "陈旧 patch 应被清空").toBe(false);
    expect(patches.length).toBeGreaterThan(0); // 新 patch 已生成
    const newFiles = readdirSync(join(outDir, "new-files"));
    expect(newFiles.some((f) => f.startsWith("STALE-")), "陈旧骨架应被清空").toBe(false);
    expect(existsSync(join(outDir, "user-notes.txt")), "--out 根下用户文件不应被删").toBe(true);
  });

  it("★P2 回归: Given CLI 产物 patch When git apply --check on 锚点树 Then 全部可 apply 且语义含新 client(钉死 EOF/最小 hunk)", async () => {
    setup();
    // 把假锚点树做成临时 git 仓库(纯沙箱,绝不碰真实上游)
    const git = (args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });
    git(["init", "-q"]);
    git(["config", "user.email", "test@local"]);
    git(["config", "user.name", "test"]);
    git(["add", "."]);
    git(["commit", "-qm", "anchor"]);

    const code = await run([
      "adapt", "scaffold", "alt-harness", "--root", root, "--out", outDir,
      "--anchor-commit", "b26cd24", "--protocol", "openai-chat", "--display-name", "Alt Harness",
      "--session-form", "headless", "--session-header", "x-alt-session",
    ]);
    expect(code, "scaffold 应成功").toBe(0);

    const patchDir = join(outDir, "patches");
    const patchFiles = readdirSync(patchDir).filter((f) => f.endsWith(".patch"));
    // headless + hasSessionHeader → 8 落点(L1-L7 + session-key)
    expect(patchFiles.length).toBe(8);
    for (const pf of patchFiles) {
      const patchPath = join(patchDir, pf);
      expect(() => git(["apply", "--check", patchPath]), `${pf} 应可 git apply --check`).not.toThrow();
    }
    // 实际 apply 后:逐文件语义正确(不只是格式可 apply)
    for (const pf of patchFiles) git(["apply", join(patchDir, pf)]);
    const factoryAfter = readFileSync(join(root, "MemoryProxy/src/agent-adapters/index.ts"), "utf-8");
    expect(factoryAfter).toContain('case "alt-harness": return altHarnessAdapter;');
    expect(factoryAfter).toMatch(/case "dsh":\s*\n?\s*return dshAdapter;/);
    const kindsAfter = readFileSync(join(root, "MemoryProxy/src/agent-adapters/types.ts"), "utf-8");
    expect(kindsAfter).toContain('| "alt-harness"');
    // ★P1 回归(四件套复核抓):gateway yaml 是唯一无末尾换行落点——apply 后新 entry 必须与 dsh 末行分行,
    // 不得粘成 `display_name: DeepSeek    - agent_source: alt-harness`(no-newline 标记打错→语义损坏)。
    const yamlAfter = readFileSync(join(root, "MemoryCore/tdai-gateway.standalone.yaml"), "utf-8");
    expect(yamlAfter, "dsh 末行不得与追加行粘连").not.toMatch(/DeepSeek[^\r\n]*- agent_source/);
    expect(yamlAfter).toMatch(/display_name: DeepSeek[\r]?\n/); // dsh 末行已变成有换行(独立行)
    expect(yamlAfter).toMatch(/^\s*- agent_source: alt-harness/m); // 新 entry 独占一行
    expect(yamlAfter).toContain("display_name: Alt Harness");
  });

  it("★P2 回归: Given out 根 manifest.json 是指向锚点树的硬链接/符号链接 When scaffold Then 原子替换不覆写 root(GWT③)", async () => {
    // 安全复核二轮抓:原 lstat 闸漏两类绕过(悬空符号链接 existsSync=false 短路 / 硬链接 isSymbolicLink=false)。
    // 根治=临时文件+renameSync 原子替换。本用例验证:即使 out 根预置指向 root 源码的链接,scaffold 成功后
    // root 源码逐字节不变、manifest 变成独立正常文件(链接被替换而非被写穿)。
    const runScaffoldWithLinkedManifest = async (linkKind: "hard" | "sym"): Promise<boolean> => {
      setup();
      const target = join(root, "MemoryProxy/src/agent-adapters/types.ts");
      const original = readFileSync(target, "utf-8");
      const manifestPath = join(outDir, "manifest.json");
      let linked = false;
      try {
        if (linkKind === "hard") {
          linkSync(target, manifestPath); // 硬链接跨平台可用(NTFS/posix)
          linked = true;
        } else {
          symlinkSync(target, manifestPath, "file"); // 符号链接在 Windows 需 dev mode
          linked = true;
        }
      } catch (e) {
        const c = (e as NodeJS.ErrnoException).code;
        if (c === "EPERM" || c === "EACCES" || c === "ENOTSUP" || c === "EEXIST") return false; // 平台不支持则跳过
        throw e;
      }
      if (!linked) return false;
      const { consoleErr } = captureStderr();
      const code = await run([
        "adapt", "scaffold", "alt-harness", "--root", root, "--out", outDir,
        "--anchor-commit", "b26cd24", "--protocol", "openai-chat", "--display-name", "Alt",
        "--session-form", "form", "--session-header", "",
      ]);
      expect(code, `${linkKind} 链接下 scaffold 应成功,consoleErr=${consoleErr.join("")}`).toBe(0);
      expect(readFileSync(target, "utf-8"), `${linkKind}: 锚点源码不得被覆写(GWT③)`).toBe(original);
      // manifest 应是独立正常 JSON 文件,不再是链接
      expect(lstatSync(manifestPath).isSymbolicLink()).toBe(false);
      expect(JSON.parse(readFileSync(manifestPath, "utf-8")).anchorCommit).toBe("b26cd24");
      return true;
    };
    // 硬链接必测(跨平台);符号链接平台不支持则跳过
    expect(await runScaffoldWithLinkedManifest("hard"), "硬链接用例应实际执行").toBe(true);
    await runScaffoldWithLinkedManifest("sym");
  });

  it("GWT: --anchor-commit 参数化 → manifest 记录指定 SHA(非写死默认)", async () => {
    setup();
    const code = await run([
      "adapt", "scaffold", "alt-harness", "--root", root, "--out", outDir,
      "--anchor-commit", "22dca42", "--protocol", "openai-chat", "--display-name", "Alt",
      "--session-form", "form", "--session-header", "",
    ]);
    expect(code).toBe(0);
    const manifest = JSON.parse(readFileSync(join(outDir, "manifest.json"), "utf-8"));
    expect(manifest.anchorCommit).toBe("22dca42"); // 倒逼内核 opts 支持 anchorCommit 参数化
  });

  it("非默认: --protocol anthropic + --session-form header-only → patch 按实生成", async () => {
    setup();
    const out = captureStdout();
    const code = await run([
      "adapt", "scaffold", "my-agent", "--root", root, "--out", outDir,
      "--protocol", "anthropic", "--display-name", "My Agent",
      "--session-form", "header-only", "--session-header", "",
    ]);
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain("anthropic");
    expect(text).toContain("header-only");
  });

  it("审查边界: Given 锚点树缺 dsh golden When scaffold Then 中文 fail-closed 错", async () => {
    setup();
    // 破坏 dsh 痕迹 → 内核 fail-closed
    writeFileSync(join(root, "MemoryProxy/src/agent-adapters/types.ts"), "export type AgentKind = | \"claude-code\" | \"unknown\";", "utf-8");
    const { consoleErr } = captureStderr();
    const code = await run([
      "adapt", "scaffold", "alt-harness", "--root", root, "--out", outDir,
      "--protocol", "openai-chat", "--display-name", "Alt", "--session-form", "form", "--session-header", "",
    ]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/锚点|golden|dsh/);
  });

  it("审查边界: Given scaffold 缺 --out When 运行 Then 中文报错", async () => {
    setup();
    const { consoleErr } = captureStderr();
    const code = await run([
      "adapt", "scaffold", "alt-harness", "--root", root,
      "--protocol", "openai-chat", "--display-name", "Alt", "--session-form", "form", "--session-header", "",
    ]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/--out/);
  });

  it("审查边界: Given --root 指向普通文件 When scaffold Then 中文报错不吐栈", async () => {
    setup();
    const file = join(root, "not-a-dir.txt");
    writeFileSync(file, "x", "utf-8");
    const { consoleErr } = captureStderr();
    const code = await run([
      "adapt", "scaffold", "alt-harness", "--root", file, "--out", outDir,
      "--protocol", "openai-chat", "--display-name", "Alt", "--session-form", "form", "--session-header", "",
    ]);
    expect(code).toBe(1);
    expect(consoleErr.join("")).toMatch(/非目录|须指向目录/);
    expect(consoleErr.join("")).not.toMatch(/ENOTDIR|not a directory/);
  });
});

/**
 * T15 adapt checklist+verify CLI 接线(issue #15):用户可达出口。
 * 沙箱纪律:verify 的 --root 假锚点树全在 tmp,严禁碰真实上游 v3-wt。
 * 逐行断言用 captureStdout 的逐调用 logLines(不用 join 抹边界,T13 教训)。
 */
describe("T15 adapt checklist+verify CLI 接线(issue #15)", () => {
  let root: string;

  const setup = (): void => {
    root = mkdtempSync(join(tmpdir(), "tdai-t15-anchor-"));
    const files: Record<string, string> = {
      "MemoryProxy/src/agent-adapters/types.ts": `export type AgentKind =\n  | "claude-code" | "dsh" | "opencode"\n  | "unknown";`,
      "MemoryProxy/src/agent-adapters/index.ts": `import { dshAdapter } from "./dsh.js";\nimport { defaultAdapter } from "./default.js";\nswitch (x) {\n  case "dsh": return dshAdapter;\n  default: return defaultAdapter;\n}`,
      "MemoryProxy/src/pipeline/strategies/agent/index.ts": `import { dshStrategy } from "./dsh.js";\nswitch (x) {\n  case "dsh": return dshStrategy;\n  default: return defaultStrategy;\n}`,
      "MemoryProxy/src/credit-reporter.ts": `if (/^(claude-code|cursor|dsh|opencode|pi)$/i.test(agent)) {`,
      "MemoryProxy/src/supported-agents.ts": `export const DEFAULT_SUPPORTED_AGENTS = [\n  { agent_source: "dsh", protocol: "openai-chat", display_name: "DeepSeek" },\n];`,
      "MemoryCore/tdai-gateway.standalone.yaml": `upstream:\n  supportedAgents:\n    - agent_source: dsh\n      protocol: openai-chat\n      display_name: DeepSeek`,
      "MemoryProxy/src/session/session-key.ts": `const sid =\n  c.req.header("x-deepseek-harness-session-id") ??\n  c.req.header("x-chat-id");`,
      "MemoryProxy/src/session/preset.ts": `export const HEADER_ONLY_AGENTS: ReadonlySet<string> = new Set([\n  "hermes", "openclaw", "pi",\n]);`,
      "MemoryProxy/src/pipeline/runners/openai-chat.ts": `const _dshHeadless = agentSource === "dsh" && (() => {\n  return true;\n})();`,
    };
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(root, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf-8");
    }
  };
  afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); root = ""; });

  it("GWT: adapt checklist <client> → 打印 20 步 + 阶段分组(auxKnown=false 含 aux 提醒)", async () => {
    setup();
    const out = captureStdout();
    const code = await run(["adapt", "checklist", "alt-harness", "--session-form", "form", "--session-header", "x-alt"]);
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain("alt-harness");
    expect(text).toContain("20 步");
    expect(text).toMatch(/\[2\.1\]/);
    expect(text).toMatch(/\[2\.6\]/);
    expect(text).toContain("aux 判据提醒"); // 缺省 auxKnown=false → 附提醒
  });

  it("checklist: --session-form headless → form 组标 N/A;--aux-known → 无 aux 提醒", async () => {
    setup();
    const out = captureStdout();
    const code = await run(["adapt", "checklist", "some-client", "--session-form", "headless", "--aux-known"]);
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toMatch(/2\.3[\s\S]*N\/A/); // form 组 N/A
    expect(text).not.toContain("aux 判据提醒"); // auxKnown=true → 无提醒
  });

  it("GWT②: adapt verify dsh --root 真实锚点 → golden PASS", async () => {
    setup();
    const out = captureStdout();
    const code = await run(["adapt", "verify", "dsh", "--root", root, "--session-form", "form"]);
    expect(code, out.join("")).toBe(0);
    const text = out.join("");
    expect(text).toContain("golden 校验:PASS");
    expect(text).toMatch(/golden:/);
    expect(text).toMatch(/structure:/);
  });

  it("verify: 锚点树缺 dsh golden → FAIL + 中文失败(exit 1,不假绿)", async () => {
    setup();
    writeFileSync(join(root, "MemoryProxy/src/agent-adapters/types.ts"), `export type AgentKind = | "claude-code" | "unknown";`, "utf-8");
    const out = captureStdout();
    const { consoleErr } = captureStderr();
    const code = await run(["adapt", "verify", "dsh", "--root", root]);
    expect(code).toBe(1);
    expect(out.join("") + consoleErr.join("")).toMatch(/FAIL|失败|缺 dsh|golden/);
  });

  it("checklist: 非法 --session-form / --session-header → 中文错", async () => {
    setup();
    for (const args of [["--session-form", "bogus"], ["--session-form", "form", "--session-header", "bad header"]]) {
      const { consoleErr } = captureStderr();
      const code = await run(["adapt", "checklist", "alt-harness", ...args]);
      expect(code, `args=${args.join(" ")}`).toBe(1);
      expect(consoleErr.join("")).toMatch(/非法|缺少/);
      vi.restoreAllMocks();
    }
  });

  it("verify 不写锚点树(GWT 零改动红线):整树快照前后一致", async () => {
    setup();
    const snap: Record<string, string> = {};
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const abs = join(d, e.name);
        if (e.isDirectory()) walk(abs);
        else snap[abs.slice(root.length + 1)] = readFileSync(abs, "utf-8");
      }
    };
    walk(root);
    const before = JSON.stringify(snap);
    captureStdout();
    await run(["adapt", "verify", "dsh", "--root", root]);
    const after: Record<string, string> = {};
    const walk2 = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const abs = join(d, e.name);
        if (e.isDirectory()) walk2(abs);
        else after[abs.slice(root.length + 1)] = readFileSync(abs, "utf-8");
      }
    };
    walk2(root);
    expect(JSON.stringify(after)).toBe(before);
  });
});

/**
 * T16 status/doctor CLI 接线(issue #16, M4 收口):用户可达出口。
 * 沙箱纪律:status --home 注入临时目录,只读存在性,严禁触碰真实配置。
 */
describe("T16 status/doctor CLI 接线(issue #16)", () => {
  let tmpHome: string;
  beforeEach(() => { tmpHome = mkdtempSync(join(tmpdir(), "tdai-t16-home-")); });
  afterEach(() => { if (tmpHome) rmSync(tmpHome, { recursive: true, force: true }); tmpHome = ""; });

  it("GWT: status --home <空沙箱> → 11 harness 全未接入(真实 home 配置不得串入)", async () => {
    const out = captureStdout();
    const code = await run(["status", "--home", tmpHome]);
    expect(code, out.join("")).toBe(0);
    const text = out.join("");
    expect(text).toMatch(/harness/i);
    for (const id of ["claude-code", "codex", "dsh", "opencode", "zcode"]) {
      expect(text, `矩阵含 ${id}`).toContain(id);
    }
    // 表头含「已接入/未接入」字样,只取数据行(两空格缩进)逐行断言——空沙箱下不得有任何行因真实 home 恰好有配置而假绿
    const rows = text.split("\n").filter((l) => /^  \S/.test(l));
    expect(rows.length, "11 行 harness 状态").toBe(11);
    for (const row of rows) expect(row, `空沙箱行应全未接入:${row}`).toMatch(/未接入/);
  });

  it("status:沙箱 home 预置配置 → 仅该 harness 已接入(真实 home 配置不得串入)", async () => {
    // claude-code 配置 = <home>/.claude/settings.json
    const cfg = join(tmpHome, ".claude", "settings.json");
    mkdirSync(dirname(cfg), { recursive: true });
    writeFileSync(cfg, "{}", "utf-8");
    const out = captureStdout();
    const code = await run(["status", "--home", tmpHome]);
    expect(code, out.join("")).toBe(0);
    const rows = out.join("").split("\n").filter((l) => /^  \S/.test(l));
    const cc = rows.find((l) => l.includes("claude-code"))!;
    expect(cc, "预置配置的 claude-code 应已接入").toMatch(/已接入/);
    const cx = rows.find((l) => l.includes("codex"))!;
    expect(cx, "沙箱未预置 codex 配置,不得被真实 home 配置污染").toMatch(/未接入/);
  });

  it("GWT: adapt doctor <harness> → PASS(本机 Node>=22.16),逐项输出", async () => {
    const out = captureStdout();
    const code = await run(["doctor", "claude-code"]);
    expect(code, out.join("")).toBe(0);
    const text = out.join("");
    expect(text).toMatch(/doctor\(claude-code\)/);
    expect(text).toMatch(/PASS|pass/i);
    expect(text).toMatch(/Node 版本前置/);
  });

  it("doctor:opencode 1.x → EOL warn 提示(判断类不阻断,exit 0)", async () => {
    const out = captureStdout();
    const code = await run(["doctor", "opencode", "--harness-version", "1.2.0"]);
    expect(code, out.join("")).toBe(0);
    expect(out.join("")).toMatch(/EOL|warn|2\.0/i);
  });

  it("doctor:缺 harness 参数 → 缺省 claude-code(不报错)", async () => {
    const out = captureStdout();
    const code = await run(["doctor"]);
    expect(code, out.join("")).toBe(0);
    expect(out.join("")).toContain("doctor(claude-code)");
  });
});
