import { describe, it, expect, beforeEach, afterAll } from "vitest";
import supertest from "supertest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type PanelDeps } from "../server/app.js";
import { isAuthFailure, authFallbackFields } from "../server/quota/authFallback.js";

// ---------------------------------------------------------------------------
// 认证失败兜底（2026-10-20）：浏览器本机凭证副本失效时，它会盖住服务端已存
// 凭证（mergeCreds=表单非空优先）→ 401/403。服务端应改用已存凭证重试一次，
// 并回报 serverCredsUsed 让前端清掉本机失效副本。
// 零网络：runProvider 由测试注入。
// ---------------------------------------------------------------------------

let dir: string;

const GOOD = "oc_sk_good_key_value_0000000000000000000000000";
const STALE = "oc_sk_stale_key_value_1111111111111111111111111";

const YAML_FIXTURE = `llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go
      baseUrl: "https://opencode.ai/zen/go/v1"
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "deepseek-v4-flash"
`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "quota-fallback-"));
  writeFileSync(join(dir, "tdai-gateway.yaml"), YAML_FIXTURE);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function makeApp(
  storedKey: string | null,
  runProvider: (id: string, creds: Record<string, string>) => Promise<Record<string, unknown>>,
) {
  const keysPath = join(dir, "quota-keys.json");
  if (storedKey) writeFileSync(keysPath, JSON.stringify({ opencode: { apiKey: storedKey } }), "utf-8");
  const deps: PanelDeps = {
    yamlPath: join(dir, "tdai-gateway.yaml"),
    dataDir: join(dir, "data"),
    logOutPath: join(dir, "out.log"),
    gatewayBaseUrl: "http://127.0.0.1:1",
    quotaDbPath: join(dir, "fixture.sqlite"),
    quotaKeysPath: keysPath,
    quotaRunProvider: runProvider,
  };
  return createApp(deps);
}

describe("authFallback 纯函数", () => {
  it("isAuthFailure 只认认证类错误", () => {
    expect(isAuthFailure("认证失败 (HTTP 403)，请检查 API Key")).toBe(true);
    expect(isAuthFailure("认证失败 (HTTP 401)，请检查 API Key")).toBe(true);
    // 2026-10-20 语义收紧：裸 403（无 key/凭据字样）不再算认证失败——
    // 额度耗尽/风控 403 会命中同一分支，兜底重试会把**别的账号**的额度显示出来。
    expect(isAuthFailure("Usage API 返回 HTTP 403：forbidden")).toBe(false);
    expect(isAuthFailure("Usage API 返回 HTTP 403：invalid api key")).toBe(true);
    expect(isAuthFailure("This API key has expired")).toBe(true);
    expect(isAuthFailure("未知厂家: foo")).toBe(false);
    expect(isAuthFailure("The operation was aborted due to timeout")).toBe(false);
  });

  it("authFallbackFields 只取服务端有值且与提交不同的字段", () => {
    expect(authFallbackFields({ apiKey: GOOD }, { apiKey: STALE })).toEqual(["apiKey"]);
    // 提交值与服务端相同 → 重试无意义
    expect(authFallbackFields({ apiKey: GOOD }, { apiKey: GOOD })).toEqual([]);
    // 服务端没这个字段 → 无从兜底
    expect(authFallbackFields({}, { apiKey: STALE })).toEqual([]);
    // 提交为空 → 服务端值本来就在用，不需兜底
    expect(authFallbackFields({ apiKey: GOOD }, {})).toEqual([]);
    // 服务端值为空串 → 视为未存
    expect(authFallbackFields({ apiKey: "  " }, { apiKey: STALE })).toEqual([]);
  });
});

describe("POST /api/quota/query 认证兜底", () => {
  it("本机副本失效 → 用服务端已存凭证重试成功并回报 serverCredsUsed", async () => {
    const calls: Array<Record<string, string>> = [];
    const app = makeApp(GOOD, async (_id, creds) => {
      calls.push(creds);
      if (creds.apiKey === STALE) throw new Error("认证失败 (HTTP 401)，请检查 API Key");
      return { windows: [{ label: "5h Rolling", percentage: 0 }] };
    });

    const res = await supertest(app)
      .post("/api/quota/query")
      .send({ provider: "opencode", instanceId: "opencode", credentials: { apiKey: STALE } });

    expect(res.status).toBe(200);
    expect(res.body?.ok).toBe(true);
    expect(res.body?.serverCredsUsed).toBe(true);
    expect(res.body?.serverCredsFields).toEqual(["apiKey"]);
    expect(res.body?.windows).toHaveLength(1);
    // 第一次带本机副本（失败），第二次用服务端已存凭证（成功）
    expect(calls).toHaveLength(2);
    expect(calls[0]?.apiKey).toBe(STALE);
    expect(calls[1]?.apiKey).toBe(GOOD);
  });

  it("本机副本与服务端相同 → 不触发兜底（只查一次）", async () => {
    let calls = 0;
    const app = makeApp(GOOD, async () => {
      calls += 1;
      throw new Error("认证失败 (HTTP 401)，请检查 API Key");
    });

    const res = await supertest(app)
      .post("/api/quota/query")
      .send({ provider: "opencode", instanceId: "opencode", credentials: { apiKey: GOOD } });

    expect(res.body?.ok).toBe(false);
    expect(res.body?.serverCredsUsed).toBeUndefined();
    expect(calls).toBe(1);
  });

  it("服务端没有存凭证 → 保持原错误，不重试", async () => {
    let calls = 0;
    const app = makeApp(null, async () => {
      calls += 1;
      throw new Error("认证失败 (HTTP 403)，请检查 API Key");
    });

    const res = await supertest(app)
      .post("/api/quota/query")
      .send({ provider: "opencode", instanceId: "opencode", credentials: { apiKey: STALE } });

    expect(res.body?.ok).toBe(false);
    expect(res.body?.error).toContain("HTTP 403");
    expect(calls).toBe(1);
  });

  it("非认证类错误不重试（避免把真错误盖掉）", async () => {
    let calls = 0;
    const app = makeApp(GOOD, async () => {
      calls += 1;
      throw new Error("Usage API 返回非 JSON 内容");
    });

    const res = await supertest(app)
      .post("/api/quota/query")
      .send({ provider: "opencode", instanceId: "opencode", credentials: { apiKey: STALE } });

    expect(res.body?.ok).toBe(false);
    expect(res.body?.error).toContain("非 JSON");
    expect(calls).toBe(1);
  });

  it("兜底重试也失败 → 报原错误 + 重试错误", async () => {
    const app = makeApp(GOOD, async (_id, creds) => {
      if (creds.apiKey === STALE) throw new Error("认证失败 (HTTP 401)，请检查 API Key");
      throw new Error("Usage API 返回 HTTP 500");
    });

    const res = await supertest(app)
      .post("/api/quota/query")
      .send({ provider: "opencode", instanceId: "opencode", credentials: { apiKey: STALE } });

    expect(res.body?.ok).toBe(false);
    expect(res.body?.error).toContain("HTTP 401");
    expect(res.body?.serverCredsRetryError).toContain("HTTP 500");
  });

  it("表单留空 → 直接用服务端已存凭证，ok=true 且不标记兜底", async () => {
    const calls: Array<Record<string, string>> = [];
    const app = makeApp(GOOD, async (_id, creds) => {
      calls.push(creds);
      return { windows: [] };
    });

    const res = await supertest(app)
      .post("/api/quota/query")
      .send({ provider: "opencode", instanceId: "opencode", credentials: {} });

    expect(res.body?.ok).toBe(true);
    expect(res.body?.serverCredsUsed).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.apiKey).toBe(GOOD);
  });
});

describe("403 不再一律当认证失败（2026-10-20 修正：额度/风控 403 会把别的账号额度显示出来）", () => {
  it("401 一律算认证类", () => {
    expect(isAuthFailure("HTTP401: unauthorized")).toBe(true);
    expect(isAuthFailure("认证失败 (HTTP 401)，请检查 API Key")).toBe(true);
  });

  it("403 只有错误体指向 key/凭据失效时才算", () => {
    expect(isAuthFailure("HTTP403: invalid api key")).toBe(true);
    expect(isAuthFailure("HTTP403: This API key has expired")).toBe(true);
    expect(isAuthFailure("认证失败 (HTTP 403)，请检查 API Key")).toBe(true);
    // 额度耗尽 / 风控 / 地域限制 → 不是凭据问题，不兜底
    expect(isAuthFailure("HTTP403: insufficient balance")).toBe(false);
    expect(isAuthFailure("HTTP403: quota exhausted for this account")).toBe(false);
    expect(isAuthFailure("HTTP403: forbidden by region policy")).toBe(false);
  });

  it("非 HTTP 错误不误判", () => {
    expect(isAuthFailure("网络超时")).toBe(false);
    expect(isAuthFailure("")).toBe(false);
  });
});

describe("兜底重试用合并凭据（保留服务端没存、用户本地有效的其它字段）", () => {
  it("重试时把失效字段换回服务端那份，其余字段保留提交值", async () => {
    const seen: Array<Record<string, string>> = [];
    const app = makeApp(GOOD, async (_id, creds) => {
      seen.push(creds);
      if (creds.apiKey === STALE) throw new Error("HTTP401: invalid api key");
      return { windows: [] };
    });
    const res = await supertest(app)
      .post("/api/quota/query")
      .send({
        provider: "opencode",
        instanceId: "opencode",
        credentials: { apiKey: STALE, workspaceId: "wrk_local_only" },
      });
    expect(res.body.ok).toBe(true);
    expect(res.body.serverCredsUsed).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[1]!.apiKey).toBe(GOOD);        // 失效字段换回服务端那份
    expect(seen[1]!.workspaceId).toBe("wrk_local_only"); // 用户本地独有的字段不丢
  });
});
