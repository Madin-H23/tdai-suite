import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  renderHookScripts,
  buildHookConfig,
  installHooks,
  hookSmokeTest,
} from "./zcode.js";

/**
 * T12 zcode hook+mcp 实证载体(issue #12):
 * 收编用户自建 tdai-capture / tdai-recall-inject 逻辑为去用户化的通用 hook 模板
 * (env 驱动、无硬编码绝对路径/凭据),落位到沙箱 HOME + 注册到 config.json 的 hooks.events。
 * mcp 检索载体统一为 T06 产物(bridge 脚本不落位,工具契约已在 T06 实现)。
 * 红线:所有测试在沙箱 HOME(临时目录)下进行,严禁触碰真实 ~/.zcode/cli/config.json。
 */
describe("T12 zcode hook 安装模块", () => {
  let home: string;
  let configPath: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "tdai-t12-home-"));
    configPath = join(home, ".zcode", "cli", "config.json");
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it("GWT: renderHookScripts 产出两脚本,env 驱动无硬编码路径/凭据", () => {
    const scripts = renderHookScripts({ gatewayUrl: "http://127.0.0.1:8420", sessionKey: "test-session" });
    expect(Object.keys(scripts).sort()).toEqual(["tdai-capture.mjs", "tdai-recall-inject.mjs"]);
    const capture = scripts["tdai-capture.mjs"];
    const recall = scripts["tdai-recall-inject.mjs"];
    // 去用户化:无 C:/Users 硬编码、无真实凭据字面量
    expect(capture).not.toMatch(/C:\\Users|C:\/Users/);
    expect(recall).not.toMatch(/C:\\Users|C:\/Users/);
    expect(capture + recall).not.toMatch(/sk-[A-Za-z0-9]{8,}/);
    // env 驱动 + Gateway 契约(user_content/assistant_content + session_key)
    expect(capture).toContain("TDAI_GATEWAY_URL");
    expect(capture).toContain("user_content");
    expect(capture).toContain("assistant_content");
    expect(recall).toContain("additionalContext");
    expect(recall).toContain("AbortSignal.timeout");
  });

  it("GWT: buildHookConfig 产出 ZCode hooks.events 注册片段(process 类型 command+args)", () => {
    const nodeBin = "D:/node/node.exe";
    const hooksDir = join(home, ".zcode", "hooks");
    const cfg = buildHookConfig({ nodeBin, hooksDir });
    expect(cfg.enabled).toBe(true);
    expect(cfg.events.UserPromptSubmit).toBeDefined();
    expect(cfg.events.Stop).toBeDefined();
    const up = cfg.events.UserPromptSubmit[0].hooks[0];
    expect(up.type).toBe("process");
    expect(up.command).toBe(nodeBin);
    expect(up.args.some((a: string) => a.includes("tdai-recall-inject.mjs"))).toBe(true);
    const stop = cfg.events.Stop[0].hooks[0];
    expect(stop.args.some((a: string) => a.includes("tdai-capture.mjs"))).toBe(true);
  });

  it("GWT: installHooks 在沙箱 HOME 落位两脚本 + 注册 config.json(幂等不重复)", async () => {
    const r1 = await installHooks({
      home,
      gatewayUrl: "http://127.0.0.1:8420",
      nodeBin: "D:/node/node.exe",
    });
    expect(r1.txId).toBeTruthy();
    expect(r1.scripts).toHaveLength(2);
    for (const p of r1.scripts) expect(existsSync(p), `脚本落位 ${p}`).toBe(true);
    expect(existsSync(configPath), "config.json 已建").toBe(true);
    const cfg = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(cfg.hooks.enabled).toBe(true);
    expect(cfg.hooks.events.UserPromptSubmit[0].hooks[0].args[0]).toContain("tdai-recall-inject.mjs");

    // 二次 install:幂等,不重复注册/不抛错
    const r2 = await installHooks({
      home,
      gatewayUrl: "http://127.0.0.1:8420",
      nodeBin: "D:/node/node.exe",
    });
    expect(r2.scanReused).toBe(true);
    const cfg2 = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(cfg2.hooks.events.UserPromptSubmit[0].hooks).toHaveLength(1);
    expect(cfg2.hooks.events.Stop[0].hooks).toHaveLength(1);
  });

  it("GWT: rollback 全还原(脚本删除 + config 恢复)", async () => {
    // 预置用户自有 config(含其他 hooks),验证合并不覆盖
    const original = { plugins: {}, hooks: { enabled: true, events: { SessionStart: [{ hooks: [{ type: "process", command: "x", args: ["other.mjs"] }] }] } } };
    const cliDir = join(home, ".zcode", "cli");
    const fs = await import("node:fs");
    fs.mkdirSync(cliDir, { recursive: true });
    writeFileSync(configPath, JSON.stringify(original), "utf-8");

    const r = await installHooks({ home, gatewayUrl: "http://127.0.0.1:8420", nodeBin: "D:/node/node.exe" });
    const { rollback } = await import("../ledger/ledger.js");
    const ledgerPath = join(home, ".tdai-connect-ledger.json");
    // installHooks 用默认账本路径(home 下),rollback 同路径
    rollback(r.txId as string, { ledgerPath });

    for (const p of r.scripts) expect(existsSync(p), `回滚后脚本删除 ${p}`).toBe(false);
    const cfgRestored = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(cfgRestored.hooks.events.SessionStart[0].hooks[0].args[0]).toBe("other.mjs");
    expect(cfgRestored.hooks.events.UserPromptSubmit).toBeUndefined();
  });

  it("GWT: hookSmokeTest 模拟 UserPromptSubmit 事件触发 recall 注入契约", async () => {
    // 起一个假 Gateway(只读内存),验证 recall 请求发出 + additionalContext 回传
    const { createServer } = await import("node:http");
    let recallCalled = false;
    const server = createServer((req, res) => {
      if (req.url === "/recall") {
        recallCalled = true;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ context: "[测试记忆] x", memory_count: 1, strategy: "test" }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    try {
      const result = await hookSmokeTest({
        home,
        gatewayUrl: `http://127.0.0.1:${addr.port}`,
        nodeBin: process.execPath,
        prompt: "测试问题",
      });
      expect(recallCalled).toBe(true);
      expect(result.ok).toBe(true);
      expect(result.injected).toContain("[相关记忆");
      expect(result.injected).toContain("[测试记忆]");
    } finally {
      server.close();
    }
  });

  // 审查 P0-1:合并不得压平用户自有 hook 的多个事件分组/丢失 matcher/强制 enabled
  it("审查 P0:多分组+matcher+enabled=false 原样保留,TDAI hook 仅追加不破坏", async () => {
    const fs = await import("node:fs");
    fs.mkdirSync(join(home, ".zcode", "cli"), { recursive: true });
    const original = {
      plugins: {},
      hooks: {
        enabled: false, // 用户显式关闭,不得强制翻 true
        events: {
          UserPromptSubmit: [
            { matcher: "user-A", hooks: [{ type: "process", command: "x", args: ["userA.mjs"] }] },
            { matcher: "user-B", hooks: [{ type: "process", command: "x", args: ["userB.mjs"] }] },
          ],
          Stop: [{ matcher: "user-stop", hooks: [{ type: "process", command: "x", args: ["userStop.mjs"] }] }],
        },
      },
    };
    writeFileSync(configPath, JSON.stringify(original), "utf-8");
    await installHooks({ home, gatewayUrl: "http://127.0.0.1:8420", nodeBin: "D:/node/node.exe" });
    const cfg = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(cfg.hooks.enabled).toBe(false); // 不强制覆盖
    expect(cfg.hooks.events.UserPromptSubmit).toHaveLength(2); // 两分组保留
    expect(cfg.hooks.events.UserPromptSubmit[0].matcher).toBe("user-A");
    expect(cfg.hooks.events.UserPromptSubmit[1].matcher).toBe("user-B");
    expect(cfg.hooks.events.UserPromptSubmit[0].hooks[0].args[0]).toBe("userA.mjs");
    expect(cfg.hooks.events.Stop[0].matcher).toBe("user-stop");
    // TDAI hook 追加到首组,用户 hook 不被删(用类型注解替代 any)
    const groups = cfg.hooks.events.UserPromptSubmit as Array<{ hooks: Array<{ args: string[] }> }>;
    const allArgs = groups.flatMap((g) => g.hooks.map((h) => h.args[0]));
    expect(allArgs).toContain("userA.mjs");
    expect(allArgs).toContain("userB.mjs");
    expect(allArgs.some((a: string) => a.includes("tdai-recall-inject.mjs"))).toBe(true);
  });

  // 审查 P1:损坏 config 拒绝覆盖(全仓「损坏不静默覆盖」契约)
  it("审查 P1:损坏 config 抛中文错且不覆盖原字节", async () => {
    const fs = await import("node:fs");
    fs.mkdirSync(join(home, ".zcode", "cli"), { recursive: true });
    const broken = '{"hooks": { BROKEN <not json>';
    writeFileSync(configPath, broken, "utf-8");
    await expect(
      installHooks({ home, gatewayUrl: "http://127.0.0.1:8420", nodeBin: "D:/node/node.exe" }),
    ).rejects.toThrow(/配置.*损坏|解析失败/);
    expect(readFileSync(configPath, "utf-8")).toBe(broken); // 原字节未动
  });

  // 复核 P1:合法 JSON 但顶层非映射(null/数组/标量)须中文拒绝,不英文裸抛、不静默覆盖
  it("复核 P1:config 顶层 null/数组/标量 → 中文错且不覆盖", async () => {
    const fs = await import("node:fs");
    fs.mkdirSync(join(home, ".zcode", "cli"), { recursive: true });
    for (const bad of ["null", "[]", '"str"', "123"]) {
      writeFileSync(configPath, bad, "utf-8");
      await expect(
        installHooks({ home, gatewayUrl: "http://127.0.0.1:8420", nodeBin: "D:/node/node.exe" }),
      ).rejects.toThrow(/顶层不是映射|配置/);
      expect(readFileSync(configPath, "utf-8")).toBe(bad);
    }
  });

  // 审查 P2:脚本被篡改后重装修复(脱账本静默修复会导致 gatewayUrl 变化时回滚漂移)
  it("审查 P2:脚本内容被篡改后 apply 重装为新 txId(不再 scanReused)", async () => {
    const first = await installHooks({ home, gatewayUrl: "http://127.0.0.1:8420", nodeBin: "D:/node/node.exe" });
    expect(first.txId).toBeTruthy();
    const recallPath = join(home, ".zcode", "hooks", "tdai-recall-inject.mjs");
    writeFileSync(recallPath, "// tampered", "utf-8"); // 篡改每次 prompt 都执行的脚本
    const second = await installHooks({ home, gatewayUrl: "http://127.0.0.1:8420", nodeBin: "D:/node/node.exe" });
    expect(second.scanReused).toBe(false);
    expect(second.txId).toBeTruthy();
    expect(readFileSync(recallPath, "utf-8")).toContain("TDAI_GATEWAY_URL"); // 已重装为正确模板
  });
});
