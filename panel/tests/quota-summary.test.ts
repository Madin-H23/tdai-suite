// 脚本出口（/api/quota/summary）测试：长效只读 token + 汇总构建纯函数。
// 端点层用 supertest + 临时 keyStore/token 文件注入；run() 只喂假实现与
// 未知厂商（不发真实网络请求）；env 覆盖用于验证「env 优先」。
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import supertest from "supertest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type PanelDeps } from "../server/app.js";
import {
  DEFAULT_SUMMARY_TOKEN_PATH, SUMMARY_TOKEN_ENV,
  resolveSummaryToken, tokenMatches, buildVendorSummary,
} from "../server/quota/summary.js";

const YAML_FIXTURE = `llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go
      baseUrl: "https://opencode.ai/zen/go/v1"
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "deepseek-v4-flash"
`;

let dir: string;
let app: ReturnType<typeof createApp>;
let tokenPath: string;
let keysPath: string;

function makeDeps(extra: Partial<PanelDeps> = {}): PanelDeps {
  return {
    yamlPath: join(dir, "tdai-gateway.yaml"),
    dataDir: join(dir, "data"),
    logOutPath: join(dir, "out.log"),
    gatewayBaseUrl: "http://127.0.0.1:1",
    quotaDbPath: join(dir, "db.sqlite"),
    quotaKeysPath: keysPath,
    quotaSummaryTokenPath: tokenPath,
    ...extra,
  };
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "quota-summary-test-"));
  writeFileSync(join(dir, "tdai-gateway.yaml"), YAML_FIXTURE);
  tokenPath = join(dir, "quota-readonly-token.txt");
  keysPath = join(dir, "quota-keys.json");
  writeFileSync(tokenPath, "test-readonly-token-123", "utf-8");
  app = createApp(makeDeps());
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  writeFileSync(keysPath, JSON.stringify({}), "utf-8");
});

describe("resolveSummaryToken（文件/env 优先）/ tokenMatches", () => {
  // 本组用独立临时路径，绝不碰 tokenPath（端点 app 的共享 token 文件）
  it("文件已有值：原样返回（不重新生成）", () => {
    const p = join(dir, "unit-file.txt");
    writeFileSync(p, "tok-file", "utf-8");
    expect(resolveSummaryToken(p, {})).toBe("tok-file");
  });

  it("env 优先于文件（优先级回归）", () => {
    const p = join(dir, "unit-file.txt");
    writeFileSync(p, "tok-file", "utf-8");
    expect(resolveSummaryToken(p, { [SUMMARY_TOKEN_ENV]: "tok-env" })).toBe("tok-env");
  });

  it("文件缺失：生成随机 token 落盘（64 位 hex）", () => {
    const p = join(dir, "gen-token.txt");
    const t = resolveSummaryToken(p, {});
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(p, "utf-8").trim()).toBe(t);
  });

  it("文件为空/仅空白：视为未配置，生成新值", () => {
    const p = join(dir, "blank-token.txt");
    writeFileSync(p, "   \n", "utf-8");
    const t = resolveSummaryToken(p, {});
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(p, "utf-8").trim()).toBe(t);
  });

  it("目录不存在导致写盘失败：env 仍优先；无 env 时回退进程内 token（可重复命中）", () => {
    const badDir = join(dir, "no-such-dir", "token.txt");
    expect(resolveSummaryToken(badDir, { [SUMMARY_TOKEN_ENV]: "tok-env" })).toBe("tok-env");
    const t1 = resolveSummaryToken(badDir, {});
    const t2 = resolveSummaryToken(badDir, {});
    expect(t1).toMatch(/^[0-9a-f]{64}$/);
    expect(t2).toBe(t1); // 进程内回退缓存，脚本可重复认证
  });

  it("默认路径常量指向 ~/.zcode/quota-readonly-token.txt", () => {
    expect(DEFAULT_SUMMARY_TOKEN_PATH.replace(/\\/g, "/")).toMatch(/\.zcode\/quota-readonly-token\.txt$/);
  });

  it("tokenMatches：正确/错误/缺失均判负（含大小写敏感与 trim）", () => {
    expect(tokenMatches("abc123", "abc123")).toBe(true);
    expect(tokenMatches("abc123", "abc124")).toBe(false);
    expect(tokenMatches("abc123", null)).toBe(false);
    expect(tokenMatches("abc123", undefined)).toBe(false);
    expect(tokenMatches("abc123", "")).toBe(false);
    expect(tokenMatches("", "abc123")).toBe(false);
    expect(tokenMatches("abc123", " abc123 ")).toBe(true); // trim 容忍
    expect(tokenMatches("ABC123", "abc123")).toBe(false);
  });
});

describe("buildVendorSummary（汇总构建纯函数，假 run 注入）", () => {
  const providers = [
    { id: "zhipu", name: "智谱 / Z.ai" },
    { id: "volcano", name: "火山方舟 Coding Plan" },
  ];
  const creds: Record<string, Record<string, string>> = { zhipu: { token: "k1" } };

  it("已配厂商：实时查询结果映射为窗口百分比+resetAt", async () => {
    const s = await buildVendorSummary({
      providers,
      keys: [{ providerId: "zhipu", fields: ["token"] }],
      getCreds: (id) => creds[id] ?? {},
      run: async () => ({
        ok: true, updatedAt: "2026-10-09T00:00:00Z", details: [],
        windows: [
          { label: "5h Rolling", percentage: 12.5, resetAt: "2026-10-09T05:00:00Z" },
          { label: "Weekly", percentage: null, resetAt: null },
        ],
      }),
    });
    expect(s.ok).toBe(true);
    expect(s.skipped).toBe(0);
    expect(s.vendors).toEqual([{
      instanceId: "zhipu", name: "智谱 / Z.ai", ok: true,
      windows: [
        { label: "5h Rolling", percentage: 12.5, resetAt: "2026-10-09T05:00:00Z" },
        { label: "Weekly", percentage: null, resetAt: null },
      ],
    }]);
  });

  it("查询失败：单厂商 ok:false 带 error，不影响其他厂商与整体 ok", async () => {
    const s = await buildVendorSummary({
      providers,
      keys: [{ providerId: "zhipu", fields: ["token"] }, { providerId: "volcano", fields: ["token"] }],
      getCreds: (id) => creds[id] ?? { token: "k2" },
      run: async (id) => {
        if (id === "zhipu") throw new Error("HTTP 401 凭证无效");
        return { ok: true, updatedAt: "x", details: [], windows: [{ label: "5h", percentage: 3, resetAt: null }] };
      },
    });
    expect(s.ok).toBe(true);
    expect(s.vendors).toHaveLength(2);
    expect(s.vendors[0]).toMatchObject({ instanceId: "zhipu", ok: false, error: "HTTP 401 凭证无效" });
    expect(s.vendors[1]).toMatchObject({ instanceId: "volcano", ok: true });
  });

  it("未知/自定义实例 id（如 custom-xxx）：无法解析后端 → skipped 计数，不进 vendors", async () => {
    const s = await buildVendorSummary({
      providers,
      keys: [{ providerId: "custom-abc", fields: ["token"] }],
      getCreds: () => ({ token: "x" }),
      run: async () => { throw new Error("不应被调用"); },
    });
    expect(s.vendors).toEqual([]);
    expect(s.skipped).toBe(1);
  });

  it("查询挂起：超时计入 ok:false（error 含超时字样），不拖死整体", async () => {
    const s = await buildVendorSummary({
      providers,
      keys: [{ providerId: "zhipu", fields: ["token"] }],
      getCreds: () => ({ token: "x" }),
      run: () => new Promise(() => {}), // 永不 resolve
      timeoutMs: 50,
    });
    expect(s.vendors[0]).toMatchObject({ instanceId: "zhipu", ok: false });
    expect(s.vendors[0]?.error).toContain("超时");
  });

  it("空 keyStore：空 vendors、skipped 0，不报错", async () => {
    const s = await buildVendorSummary({
      providers, keys: [], getCreds: () => ({}),
      run: async () => { throw new Error("不应被调用"); },
    });
    expect(s).toMatchObject({ ok: true, vendors: [], skipped: 0 });
    expect(s.generatedAt).toBeTruthy();
  });

  it("非有限 percentage / 缺 windows 字段：归一为 null，不崩", async () => {
    const s = await buildVendorSummary({
      providers,
      keys: [{ providerId: "zhipu", fields: ["token"] }],
      getCreds: () => ({}),
      run: async () => ({ ok: true, windows: [{ label: "5h", percentage: "abc" }, { label: "6h" }] }) as never,
    });
    expect(s.vendors[0]?.windows).toEqual([
      { label: "5h", percentage: null, resetAt: null },
      { label: "6h", percentage: null, resetAt: null },
    ]);
  });

  it("resetAt 多口径：ISO 串原样；epoch ms/秒数字统一转 ISO（zhipu 透传数字，Date.parse 会 NaN）", async () => {
    const s = await buildVendorSummary({
      providers,
      keys: [{ providerId: "zhipu", fields: ["token"] }],
      getCreds: () => ({}),
      run: async () => ({
        ok: true, windows: [
          { label: "A", percentage: 1, resetAt: "2026-10-09T12:00:00Z" },
          { label: "B", percentage: 2, resetAt: 1791533386898 },        // zhipu：epoch ms
          { label: "C", percentage: 3, resetAt: 1791533386 },           // 秒级
          { label: "D", percentage: 4, resetAt: "  " },
          { label: "E", percentage: 5, resetAt: 0 },
        ],
      }) as never,
    });
    expect(s.vendors[0]?.windows).toEqual([
      { label: "A", percentage: 1, resetAt: "2026-10-09T12:00:00Z" },
      { label: "B", percentage: 2, resetAt: new Date(1791533386898).toISOString() },
      { label: "C", percentage: 3, resetAt: new Date(1791533386000).toISOString() },
      { label: "D", percentage: 4, resetAt: null },
      { label: "E", percentage: 5, resetAt: null },
    ]);
  });
});

describe("GET /api/quota/summary（端点 + token 门禁）", () => {
  it("无 token → 401（而非 admin 门禁的 403：白名单入口 + 自有鉴权）", async () => {
    const res = await supertest(app).get("/api/quota/summary");
    expect(res.status).toBe(401);
  });

  it("错误 token（query / header 两种传法都试）→ 401", async () => {
    expect((await supertest(app).get("/api/quota/summary?token=wrong")).status).toBe(401);
    expect((await supertest(app).get("/api/quota/summary").set("Authorization", "Bearer wrong")).status).toBe(401);
    // 非 Bearer 前缀的 Authorization 头也不认
    expect((await supertest(app).get("/api/quota/summary").set("Authorization", "Basic dXNlcjpwYXNz")).status).toBe(401);
  });

  it("?token= 正确 → 200 汇总（游客身份，无会话）", async () => {
    const res = await supertest(app).get("/api/quota/summary?token=test-readonly-token-123");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, vendors: [], skipped: 0 });
  });

  it("Authorization: Bearer 正确 → 200", async () => {
    const res = await supertest(app).get("/api/quota/summary").set("Authorization", "Bearer test-readonly-token-123");
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it("已配厂商查询失败（已知厂商+空凭证，adapters 本地守卫零网络）→ vendors 有 ok:false 条目", async () => {
    writeFileSync(keysPath, JSON.stringify({ zhipu: {} }), "utf-8");
    const res = await supertest(app).get("/api/quota/summary?token=test-readonly-token-123");
    expect(res.status).toBe(200);
    expect(res.body.skipped).toBe(0);
    expect(res.body.vendors).toHaveLength(1);
    expect(res.body.vendors[0]).toMatchObject({ instanceId: "zhipu", ok: false });
    expect(res.body.vendors[0].error).toContain("API Token");
  });

  it("自定义实例 id 混在 keyStore 里：skipped 计数、vendors 不受污染", async () => {
    writeFileSync(keysPath, JSON.stringify({ zhipu: {}, "custom-abc": { token: "x" } }), "utf-8");
    const res = await supertest(app).get("/api/quota/summary?token=test-readonly-token-123");
    expect(res.status).toBe(200);
    expect(res.body.vendors.map((v: { instanceId: string }) => v.instanceId)).toEqual(["zhipu"]);
    expect(res.body.skipped).toBe(1);
  });

  it("env 覆盖：TDAI_QUOTA_TOKEN 设置时文件 token 失效、env token 生效", async () => {
    const envApp = createApp(makeDeps({ quotaSummaryEnv: { TDAI_QUOTA_TOKEN: "env-token-wins" } }));
    // 文件 token 被 env 顶掉
    expect((await supertest(envApp).get("/api/quota/summary?token=test-readonly-token-123")).status).toBe(401);
    const ok = await supertest(envApp).get("/api/quota/summary?token=env-token-wins");
    expect(ok.status).toBe(200);
  });

  it("admin 会话无 token 也不放行（只读 token 是唯一通道）", async () => {
    const authApp = createApp(makeDeps({ consoleAuthPath: join(dir, "console-auth.json") }));
    const login = await supertest(authApp)
      .post("/api/auth/login")
      .send({ token: readFileSync(join(dir, "console-admin-token.txt"), "utf-8").trim() });
    expect(login.status).toBe(200);
    const cookie = login.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";
    const res = await supertest(authApp).get("/api/quota/summary").set("Cookie", cookie);
    expect(res.status).toBe(401); // 有 admin 会话但没带只读 token → 仍需 token
    const ok = await supertest(authApp).get("/api/quota/summary?token=test-readonly-token-123").set("Cookie", cookie);
    expect(ok.status).toBe(200);
  });

  it("令牌文件 mtime 变化即时生效（外部轮换 token 无需重启）", async () => {
    const res = await supertest(app).get("/api/quota/summary?token=test-readonly-token-123");
    expect(res.status).toBe(200);
    writeFileSync(tokenPath, "rotated-token-456", "utf-8");
    expect((await supertest(app).get("/api/quota/summary?token=test-readonly-token-123")).status).toBe(401);
    expect((await supertest(app).get("/api/quota/summary?token=rotated-token-456")).status).toBe(200);
    writeFileSync(tokenPath, "test-readonly-token-123", "utf-8"); // 复位
  });

  it("token 文件落盘权限（POSIX 0600；Windows 忽略）", () => {
    const p = join(dir, "perm-token.txt");
    resolveSummaryToken(p, {});
    const mode = statSync(p).mode & 0o777;
    // Windows 上 statSync.mode 无实际权限位，仅 POSIX 断言 0600
    if (process.platform !== "win32") expect(mode).toBe(0o600);
  });
});
