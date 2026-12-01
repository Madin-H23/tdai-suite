// 角色门禁安全回归（security-audit 修复项 F1/F2/F3 的防回归用例）
// 注意：锁定用例会污染进程内登录计数，必须放在「正确口令登录」用例之后
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import supertest from "supertest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createApp, type PanelDeps } from "../server/app.js";

let dir: string;
let app: ReturnType<typeof createApp>;

const ADMIN_TOKEN = "test-admin-token";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "auth-gate-test-"));
  writeFileSync(join(dir, "tdai-gateway.yaml"), 'llm:\n  activeProvider: "x"\n  providers: []\n');
  const authPath = join(dir, "console-auth.json");
  const deps: PanelDeps = {
    yamlPath: join(dir, "tdai-gateway.yaml"),
    dataDir: join(dir, "data"),
    logOutPath: join(dir, "out.log"),
    gatewayBaseUrl: "http://127.0.0.1:1",
    quotaDbPath: join(dir, "db.sqlite"),
    consoleAuthPath: authPath,
  };
  // 预置正确口令哈希
  writeFileSync(
    authPath,
    JSON.stringify({ adminTokenSha256: createHash("sha256").update(ADMIN_TOKEN).digest("hex"), sessions: {} }),
    "utf-8",
  );
  app = createApp(deps);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("API 门禁（F1/F2/F3 修复回归）", () => {
  it("正确口令登录 → 会话可用（访问 admin 路由不再 403）", async () => {
    const login = await supertest(app).post("/api/auth/login").send({ token: ADMIN_TOKEN });
    expect(login.status).toBe(200);
    expect(login.body.role).toBe("admin");
    const cookie = ((login.headers["set-cookie"]?.[0] ?? "").split(";")[0]) as string;
    const me = await supertest(app).get("/api/auth/me").set("Cookie", cookie);
    expect(me.body.role).toBe("admin");
  });

  it("游客 GET /api/relays → 403（本机拓扑不外泄）", async () => {
    const res = await supertest(app).get("/api/relays");
    expect(res.status).toBe(403);
  });

  it("游客 GET /api/quota/local → 200（白名单）", async () => {
    const res = await supertest(app).get("/api/quota/local?range=7");
    expect(res.status).toBe(200);
  });

  it("非白名单 Host → 403 非法访问来源", async () => {
    const res = await supertest(app).get("/api/quota/local?range=1").set("Host", "evil.example.com");
    expect(res.status).toBe(403);
    expect(res.body.error).toContain("非法访问来源");
  });

  it("连续 5 次错误口令 → 第 6 次 429 锁定（放最后：会污染登录计数）", async () => {
    let last = 0;
    for (let i = 0; i < 6; i++) {
      const r = await supertest(app).post("/api/auth/login").send({ token: "wrong-" + i });
      last = r.status;
    }
    expect(last).toBe(429);
  });
});
