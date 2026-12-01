// 票1 API 字段集成：/api/ops/l2 顶层暴露 l2FailureKinds24h / l2FailureSamples，旧字段零改动。
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import supertest from "supertest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createApp, type PanelDeps } from "../server/app.js";

describe("/api/ops/l2 · L2 失败分类新字段（issue #1 票1）", () => {
  let dir: string;
  let app: ReturnType<typeof createApp>;
  let cookie = "";
  const TOKEN = "ops-l2-fields-admin";
  const fakeKey = "TESTTOKEN" + "003"; // 拼接构造，避免静态凭据闸误判 fixture
  const iso = (h: number, m = 0) => new Date(Date.now() - h * 3600e3 - m * 60e3).toISOString();

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ops-l2-fields-"));
    const err = [
      `${iso(2)} ERROR [tdai-gateway] [memory-tdai] [standalone-runner] run() failed: Cannot connect to API: Connect Timeout url=https://opencode.ai/zen/go/v1?key=${fakeKey}`,
      `${iso(3)} ERROR [tdai-gateway] [memory-tdai] [extractor] No output generated. Check the stream`,
      `${iso(4)} ERROR [tdai-gateway] [memory-tdai] [standalone-runner] run() failed: Failed to process successful response`,
      `${iso(5)} WARN  [tdai-gateway] [pipeline-worker] parked lock-conflict retry limit → dead letter`,
    ].join("\n");
    writeFileSync(join(dir, "out.log"), "", "utf-8");
    writeFileSync(join(dir, "err.log"), err, "utf-8");
    const authPath = join(dir, "console-auth.json");
    writeFileSync(authPath, JSON.stringify({ adminTokenSha256: createHash("sha256").update(TOKEN).digest("hex"), sessions: {} }), "utf-8");
    writeFileSync(join(dir, "tdai-gateway.yaml"), "llm:\n  activeProvider: x\n  providers: []\nmemory:\n  persona:\n    sceneCharCap: 400000\n", "utf-8");
    const deps: PanelDeps = {
      yamlPath: join(dir, "tdai-gateway.yaml"), dataDir: dir,
      logOutPath: join(dir, "out.log"), logErrPath: join(dir, "err.log"),
      gatewayBaseUrl: "http://127.0.0.1:1", consoleAuthPath: authPath,
    };
    app = createApp(deps);
    const login = await supertest(app).post("/api/auth/login").send({ token: TOKEN });
    const sc = login.headers["set-cookie"];
    cookie = (Array.isArray(sc) ? sc : []).map((c: string) => c.split(";")[0]).join("; ");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));

  it("顶层两字段在位，四形态正确计数", async () => {
    const res = await supertest(app).get("/api/ops/l2").set("Cookie", cookie).expect(200);
    expect(res.body.l2FailureKinds24h).toEqual({
      connect_timeout: 1, l2_no_output: 1, l2_response_parse: 1, l2_dead_letter: 1,
    });
    expect(Array.isArray(res.body.l2FailureSamples)).toBe(true);
    expect(res.body.l2FailureSamples.length).toBe(4);
  });

  it("样本含中文说明且凭据脱敏（零回显）", async () => {
    const res = await supertest(app).get("/api/ops/l2").set("Cookie", cookie).expect(200);
    const samples = res.body.l2FailureSamples;
    const ct = samples.find((s: { kind: string }) => s.kind === "connect_timeout");
    expect(ct.cn.label).toBe("厂商网络超时");
    expect(ct.cn.impact).toContain("原始对话未丢");
    expect(JSON.stringify(samples)).not.toContain(fakeKey);
  });

  it("GWT-1b 接线：健康卡 text 随主因类别变化（app.ts 传入 kinds）", async () => {
    const res = await supertest(app).get("/api/ops/l2").set("Cookie", cookie).expect(200);
    const c = res.body.health.concerns.find((x: { id: string }) => x.id === "l2Failures");
    expect(c).toBeDefined();
    // fixture 含 connect_timeout/l2_no_output/l2_response_parse/l2_dead_letter 各 1（并列）
    // → 主因按固定顺序取 connect_timeout（厂商网络超时），证明 app.ts 确实把 kinds 接到了 computeHealth。
    expect(c.text).toContain("厂商网络超时");
    expect(c.text).toContain("原始对话未丢");
  });

  it("既有字段形状零改动 + failures 基线 deep-equal（P2-1 回归护栏）", async () => {
    const res = await supertest(app).get("/api/ops/l2").set("Cookie", cookie).expect(200);
    expect(typeof res.body.l2Failures24h).toBe("number");
    expect(typeof res.body.trends.l2Failures24h).toBe("number");
    expect(typeof res.body.anchors.current).toBe("number");
    // 票面强制回归护栏：既有 failures 容器逐字段 deep-equal 基线（本 fixture 的 ISO-Z 时间戳
    // 不匹配旧 FAIL_LINE_RE 的 +08:00 → 基线为 {}），新 L2 分区独立计数绝不污染它。
    expect(res.body.failures).toEqual({});
    expect(res.body.l2FailureKinds24h.l2_no_output).toBe(1); // 新分区独立计数，旧容器仍为空
  });
});
