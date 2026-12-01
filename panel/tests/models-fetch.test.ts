import { describe, it, expect, beforeEach, afterEach } from "vitest";
import supertest from "supertest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app.js";

let dir: string;

function buildApp(opts: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv } = {}) {
  return supertest(
    createApp({
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: dir,
      logOutPath: join(dir, "gateway.out"),
      gatewayBaseUrl: "http://127.0.0.1:8420",
      providerEnv: opts.env,
      fetchImpl:
        opts.fetchImpl ??
        (async () => ({ ok: true, status: 200, json: async () => ({ status: "ok" }) })) as unknown as typeof fetch,
    }),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-mf-"));
  writeFileSync(join(dir, "tdai-gateway.yaml"), "llm:\n  activeProvider: x\n  providers: []\n", "utf-8");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /api/models/fetch（表单拉取最新模型清单）", () => {
  it("成功：返回模型清单，Bearer 取自 env，不回显 key", async () => {
    let seenAuth = "";
    let seenUrl = "";
    const spy = (async (url: unknown, init?: { headers?: Record<string, string> }) => {
      seenAuth = init?.headers?.Authorization ?? "";
      seenUrl = String(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: "model-a" }, { id: "model-b" }] }),
      };
    }) as unknown as typeof fetch;
    const res = await buildApp({ fetchImpl: spy, env: { TDAI_KEY_X: "secret" } })
      .post("/api/models/fetch")
      .send({ baseUrl: "https://api.x.com/v1/", apiKeyEnv: "TDAI_KEY_X" })
      .expect(200);
    expect(seenAuth).toBe("Bearer secret");
    expect(seenUrl).toBe("https://api.x.com/v1/models"); // 尾部斜杠已规范化
    expect(res.body.models).toEqual(["model-a", "model-b"]);
    expect(JSON.stringify(res.body)).not.toContain("secret");
  });

  it("env 缺 key → 409 提示须经理启动器启动", async () => {
    const res = await buildApp({ env: {} })
      .post("/api/models/fetch")
      .send({ baseUrl: "https://api.x.com/v1", apiKeyEnv: "TDAI_KEY_X" })
      .expect(409);
    expect(res.body.error).toMatch(/start-panel\.bat/);
  });

  it("非法 baseUrl（非 http）或缺 apiKeyEnv → 400", async () => {
    const app = buildApp({ env: { K: "v" } });
    await app.post("/api/models/fetch").send({ baseUrl: "ftp://x", apiKeyEnv: "K" }).expect(400);
    await app.post("/api/models/fetch").send({ baseUrl: "https://api.x.com/v1", apiKeyEnv: "" }).expect(400);
  });

  it("上游失败 → ok:false 带摘要", async () => {
    const f = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const res = await buildApp({ fetchImpl: f, env: { K: "v" } })
      .post("/api/models/fetch")
      .send({ baseUrl: "https://api.x.com/v1", apiKeyEnv: "K" })
      .expect(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toMatch(/ECONNREFUSED/);
  });
});
