// REQ-2026-003: v3 切厂商走 runSwitch 验收闭环（capture→蒸馏→回读）回归钉。
// 聚焦：验收闭环存在 + 无重复重启 + 验收失败 red + 202 半态 + git 基线零 diff + 并发互斥。
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import supertest from "supertest";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app.js";
import type { ProcessOps } from "../server/gatewayProcess.js";
import { resolveRuntimeOverridesPath, ensureOverlayFile } from "../server/runtimeConfig.js";

let dir: string;
let basePath: string;
let overlayPath: string;
let baselineContent: string;

const BASE_YAML = `llm:
  baseUrl: "https://old.example.com/v1"
  apiKey: "\${TDAI_KEY_OLD}"
  model: old-model
  providerLabel: old-vendor
  layers:
    l1:
      model: old-l1
`;

const healthyFetch = (async () => ({ ok: true, status: 200, json: async () => ({ status: "ok" }) })) as unknown as typeof fetch;

interface BuildOpts {
  acceptOverride?: (t: string) => Promise<{ ok: boolean; extracted?: number; error?: string }>;
  launchCounter?: { count: number };
  withProcessOps?: boolean;
}

function buildApp(opts: BuildOpts = {}) {
  const processOps: ProcessOps = {
    findGatewayPid: async () => 4200,
    stopProcess: async () => {},
    launchGateway: () => { if (opts.launchCounter) opts.launchCounter.count++; },
    isGatewayListening: async () => false,
  };
  return supertest(createApp({
    yamlPath: basePath,
    writeYamlPath: overlayPath,
    readYamlView: undefined,
    dataDir: dir,
    logOutPath: join(dir, "gw.out"),
    gatewayBaseUrl: "http://127.0.0.1:8420",
    fetchImpl: healthyFetch,
    processOps: opts.withProcessOps === false ? undefined : processOps,
    healthPollMs: 5,
    healthTimeoutMs: 300,
    acceptOverride: opts.acceptOverride ?? (async () => ({ ok: true, extracted: 3, session: "s-test" })),
  }));
}

async function drainSwitch(app: ReturnType<typeof supertest>, id: string) {
  for (let i = 0; i < 100; i++) {
    const r = await app.get(`/api/switches/${id}`);
    if (r.body.state !== "running") return r.body;
    await new Promise((s) => setTimeout(s, 10));
  }
  return { state: "timeout" };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sw-v3-"));
  basePath = join(dir, "tdai-gateway.yaml");
  overlayPath = resolveRuntimeOverridesPath(dir);
  writeFileSync(basePath, BASE_YAML, "utf-8");
  ensureOverlayFile(overlayPath, basePath);
  baselineContent = readFileSync(basePath, "utf-8");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("REQ-2026-003 v3 切换验收闭环", () => {
  it("happy：切换后 steps 含 acceptance 且 green，extracted 进 detail", async () => {
    const app = buildApp();
    const r = await app.post("/api/llm/switch").send({ name: "opencode-go" }).expect(200);
    expect(r.body.switchId).toBeTruthy();
    const final = await drainSwitch(app, r.body.switchId);
    expect(final.state).toBe("green");
    const names = (final.steps ?? []).map((s: { name: string }) => s.name);
    expect(names).toContain("acceptance"); // AC-06：验收闭环存在
    const acc = (final.steps ?? []).find((s: { name: string }) => s.name === "acceptance");
    expect(acc.detail).toContain("extracted=3");
  });

  it("无重复重启：切换全程 launchGateway 恰好 1 次", async () => {
    const counter = { count: 0 };
    const app = buildApp({ launchCounter: counter });
    const r = await app.post("/api/llm/switch").send({ name: "opencode-go" }).expect(200);
    await drainSwitch(app, r.body.switchId);
    expect(counter.count).toBe(1); // runSwitch 内 runRestart 唯一一次
  });

  it("验收失败 → red，acceptance step failed + 错误 detail", async () => {
    const app = buildApp({ acceptOverride: async () => ({ ok: false, error: "等待蒸馏超时" }) });
    const r = await app.post("/api/llm/switch").send({ name: "opencode-go" }).expect(200);
    const final = await drainSwitch(app, r.body.switchId);
    expect(final.state).toBe("red");
    const acc = (final.steps ?? []).find((s: { name: string }) => s.name === "acceptance");
    expect(acc.status).toBe("failed");
    expect(acc.detail).toContain("等待蒸馏超时");
  });

  it("202 半态：无 processOps → 仍返回 202（写已落地），不调 runSwitch", async () => {
    const app = buildApp({ withProcessOps: false });
    const r = await app.post("/api/llm/switch").send({ name: "opencode-go" }).expect(202);
    expect(r.body.switchId ?? r.body.restartId).toBeFalsy();
    expect(r.body.note).toContain("手动重启");
  });

  it("覆盖层写入 + git 基线零 diff：切换后基线逐字节不变、层模型被清", async () => {
    const app = buildApp();
    const r = await app.post("/api/llm/switch").send({ name: "opencode-go" }).expect(200);
    await drainSwitch(app, r.body.switchId);
    expect(readFileSync(basePath, "utf-8")).toBe(baselineContent); // 基线零 diff
    const ov = readFileSync(overlayPath, "utf-8");
    expect(ov).toContain("opencode-go"); // 覆盖层落新厂商
    expect(ov).not.toContain("old-l1");  // 旧层模型被清
  });

  it("并发互斥：验收挂起时第二次切换被 409", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((res) => { release = res; });
    const app = buildApp({ acceptOverride: async () => { await gate; return { ok: true, extracted: 1 }; } });
    const r1 = await app.post("/api/llm/switch").send({ name: "opencode-go" }).expect(200);
    // 确认第一次切换仍在 running（acceptOverride 挂起 → 验收阶段未终态）
    let stillRunning = false;
    for (let i = 0; i < 50; i++) {
      const st = await app.get(`/api/switches/${r1.body.switchId}`);
      if (st.body.state === "running") { stillRunning = true; break; }
      await new Promise((s) => setTimeout(s, 10));
    }
    expect(stillRunning).toBe(true); // 前置：验收挂起态确实存在
    const r2 = await app.post("/api/llm/switch").send({ name: "deepseek-official" }).expect(409);
    expect(r2.body.error).toContain("进行中");
    release!();
  });
});
