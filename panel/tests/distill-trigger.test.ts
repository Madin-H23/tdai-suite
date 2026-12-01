import { describe, it, expect, beforeEach, afterEach } from "vitest";
import supertest from "supertest";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app.js";

let dir: string;

function buildApp(opts: { fetchImpl?: typeof fetch; timeoutMs?: number; pollMs?: number } = {}) {
  return supertest(
    createApp({
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: dir,
      logOutPath: join(dir, "gateway.out"),
      gatewayBaseUrl: "http://127.0.0.1:8420",
      fetchImpl:
        opts.fetchImpl ??
        (async () => ({ ok: true, status: 200, json: async () => ({ status: "ok" }) })) as unknown as typeof fetch,
      acceptanceOpts: { timeoutMs: opts.timeoutMs ?? 300, pollMs: 10 },
    }),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-dtrig-"));
  mkdirSync(join(dir, ".metadata"), { recursive: true });
  writeFileSync(join(dir, "tdai-gateway.yaml"), "llm:\n  activeProvider: x\n  providers: []\n", "utf-8");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /api/distill/trigger + GET /api/distill/:id（立即触发蒸馏）", () => {
  it("触发后轮询到 ok:true + extracted 数；不改动 yaml activeProvider", async () => {
    const captureFetch = (async (url: unknown) => {
      if (String(url).endsWith("/capture")) {
        return { ok: true, status: 200, json: async () => ({ l0_recorded: 2, scheduler_notified: true }) };
      }
      return { ok: true, status: 200, json: async () => ({ status: "ok" }) };
    }) as unknown as typeof fetch;
    const app = buildApp({ fetchImpl: captureFetch });
    // 预置 checkpoint 基线，capture 后写入增长（模拟蒸馏完成）
    writeFileSync(join(dir, ".metadata", "checkpoint.json"), JSON.stringify({ total_memories_extracted: 10 }), "utf-8");

    const start = await app.post("/api/distill/trigger").expect(200);
    const id: string = start.body.distillId;
    expect(start.body.state).toBe("running");

    let result: Record<string, unknown> = {};
    for (let i = 0; i < 50; i++) {
      const r = await app.get(`/api/distill/${id}`).expect(200);
      result = r.body;
      if (result.state !== "running") break;
      // 模拟蒸馏落账
      writeFileSync(
        join(dir, ".metadata", "checkpoint.json"),
        JSON.stringify({ total_memories_extracted: 12 }),
        "utf-8",
      );
      await new Promise((s) => setTimeout(s, 10));
    }
    expect(result.state).toBe("ok");
    expect(result.extracted).toBe(2);
    // yaml 不受影响
    const text = await import("node:fs").then((fs) => fs.readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8"));
    expect(text).toContain("activeProvider: x");
  });

  it("超时未见增长 → state:error 带摘要", async () => {
    const app = buildApp({ timeoutMs: 100 });
    writeFileSync(join(dir, ".metadata", "checkpoint.json"), JSON.stringify({ total_memories_extracted: 1 }), "utf-8");
    const start = await app.post("/api/distill/trigger").expect(200);
    const id: string = start.body.distillId;
    let result: Record<string, unknown> = {};
    for (let i = 0; i < 100; i++) {
      const r = await app.get(`/api/distill/${id}`).expect(200);
      result = r.body;
      if (result.state !== "running") break;
      await new Promise((s) => setTimeout(s, 10));
    }
    expect(result.state).toBe("error");
    expect(result.error).toMatch(/超时/);
  });

  it("蒸馏轮完成（cursor 出现）→ ok:true + extracted:0（中性探针预期，09-17 语义）", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const captureFetch = (async (url: unknown, init?: { body?: string }) => {
      if (String(url).endsWith("/capture")) {
        capturedBodies.push(JSON.parse(init?.body ?? "{}") as Record<string, unknown>);
        return { ok: true, status: 200, json: async () => ({ l0_recorded: 2, scheduler_notified: true }) };
      }
      return { ok: true, status: 200, json: async () => ({ status: "ok" }) };
    }) as unknown as typeof fetch;
    const app = buildApp({ fetchImpl: captureFetch, timeoutMs: 60_000 });
    writeFileSync(join(dir, ".metadata", "checkpoint.json"), JSON.stringify({ total_memories_extracted: 10 }), "utf-8");
    const start = await app.post("/api/distill/trigger").expect(200);
    const id: string = start.body.distillId;
    const session: string = start.body.session;
    let result: Record<string, unknown> = {};
    for (let i = 0; i < 60; i++) {
      const r = await app.get(`/api/distill/${id}`).expect(200);
      result = r.body;
      if (result.state !== "running") break;
      if (i === 5) {
        // 模拟 markL1ExtractionComplete 落账：本 session cursor 出现但 total 无增量
        writeFileSync(
          join(dir, ".metadata", "checkpoint.json"),
          JSON.stringify({ total_memories_extracted: 10, runner_states: { [session]: { last_l1_cursor: 123 } } }),
          "utf-8",
        );
      }
      await new Promise((s) => setTimeout(s, 20));
    }
    expect(result.state).toBe("ok"); // 管道走完一轮=绿，extracted=0 是中性探针的预期
    expect(result.extracted).toBe(0);
    expect(Number(result.elapsedMs)).toBeLessThan(30_000);
    // 防回归：探针文本不得含指令性句式（旧版冒充"用户要求记住约定"，蒸出 3 条假 L1）
    const userContent = String(capturedBodies[0]?.user_content ?? "");
    expect(userContent).not.toMatch(/请记住|从现在起|都要遵守/);
    expect(userContent).toContain("自动验收探针");
  });

  it("查询不存在的 id → 404", async () => {
    await buildApp().get("/api/distill/none").expect(404);
  });
});
