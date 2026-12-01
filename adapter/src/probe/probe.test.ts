import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeProxy, checkModelConsistency } from "./probe.js";
import { scanExistingConfigs, parseProxyUrl } from "./scan.js";

/**
 * T04 健康探针与 scan 复用(GWT,issue #4):
 * - mock 服务三态(健康/拒绝/超时)+403+不可达各自明确结论
 * - 已接入配置 scan 识别并复用不重写(URL 反解走 parseProxyUrl 内核,首中即停)
 * - 模型不一致报错含两端取值;解析失败面兜底(审查 P1-1)
 */

let server: Server | undefined;
let baseUrl = "";

/** 起临时 mock server:behavior 决定 /health 与 /v1/models 的响应 */
function startMock(behavior: "ok" | "auth-fail" | "auth-forbidden" | "hang" | "bad-body" | "wrong-shape"): Promise<void> {
  return new Promise((resolve) => {
    server = createServer((req, res) => {
      if (behavior === "hang") return; // 永不响应,触发客户端超时
      if (req.url === "/health") {
        const status =
          behavior === "auth-fail" ? 401 : behavior === "auth-forbidden" ? 403 : 200;
        res.writeHead(status, { "content-type": "application/json" });
        res.end(status === 200 ? '{"status":"ok"}' : `{"error":"rejected ${status}"}`);
        return;
      }
      if (req.url?.startsWith("/v1/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        if (behavior === "bad-body") {
          res.end("<html>gateway page</html>"); // 非 JSON(审查 P1-1)
          return;
        }
        if (behavior === "wrong-shape") {
          res.end(JSON.stringify({ data: "oops" })); // data 非数组(审查 P1-1)
          return;
        }
        res.end(JSON.stringify({ data: [{ id: "claude-sonnet-4" }, { id: "glm-5.3" }] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server?.address();
      if (addr && typeof addr === "object") baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
}

afterEach(() => {
  server?.close(); // 审查 P2:每例必关,防 server 泄漏
  server = undefined;
});

describe("T04 proxy 健康探针", () => {
  it("GWT: Given 健康 mock When 探测 Then 结论 ok 且含 /health 200", async () => {
    await startMock("ok");
    const r = await probeProxy({ baseUrl, timeoutMs: 2000 });
    expect(r.ok).toBe(true);
    expect(r.detail).toContain("200");
  });

  it("GWT: Given 401 拒绝 When 探测 Then 明确 auth 失败结论(不静默当成功)", async () => {
    await startMock("auth-fail");
    const r = await probeProxy({ baseUrl, timeoutMs: 2000 });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("auth");
    expect(r.detail).toContain("401");
  });

  it("审查补充: Given 403 When 探测 Then 同归 auth 分类(分支全覆盖)", async () => {
    await startMock("auth-forbidden");
    const r = await probeProxy({ baseUrl, timeoutMs: 2000 });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("auth");
    expect(r.detail).toContain("403");
  });

  it("GWT: Given 服务不响应 When 探测 Then 明确超时结论", async () => {
    await startMock("hang");
    const r = await probeProxy({ baseUrl, timeoutMs: 500 });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("timeout");
  });

  it("GWT: Given 服务不可达(端口未开)When 探测 Then 明确不可达结论", async () => {
    const r = await probeProxy({ baseUrl: "http://127.0.0.1:1", timeoutMs: 800 });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("unreachable");
  });

  it("GWT: Given /v1/models 返回列表 When 校验模型 Then 一致通过;不一致时报错含两端取值", async () => {
    await startMock("ok");
    const ok = await checkModelConsistency({
      baseUrl,
      userKey: "sk-mem-test",
      expectedModel: "glm-5.3",
      timeoutMs: 2000,
    });
    expect(ok.ok).toBe(true);
    const bad = await checkModelConsistency({
      baseUrl,
      userKey: "sk-mem-test",
      expectedModel: "not-in-list",
      timeoutMs: 2000,
    });
    expect(bad.ok).toBe(false);
    expect(bad.detail).toContain("not-in-list");
    expect(bad.detail).toContain("glm-5.3"); // 可用列表含期望相近项
  });

  it("审查 P1-1: Given /v1/models 返回非 JSON When 校验 Then 走 result 返回不抛 SyntaxError", async () => {
    await startMock("bad-body");
    const r = await checkModelConsistency({
      baseUrl,
      userKey: "sk-mem-test",
      expectedModel: "glm-5.3",
      timeoutMs: 2000,
    });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("非 JSON");
  });

  it("审查 P1-1: Given data 非数组 When 校验 Then 走 result 返回不抛 TypeError", async () => {
    await startMock("wrong-shape");
    const r = await checkModelConsistency({
      baseUrl,
      userKey: "sk-mem-test",
      expectedModel: "glm-5.3",
      timeoutMs: 2000,
    });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("data 非数组");
  });
});

describe("T04 parseProxyUrl 内核(审查 P1-2:URL 反解统一化)", () => {
  it("标准形态反解 proxyBase/client/instance", () => {
    const r = parseProxyUrl("http://127.0.0.1:8096/claude-code/default");
    expect(r).toEqual({
      proxyBase: "http://127.0.0.1:8096",
      client: "claude-code",
      instance: "default",
    });
  });

  it("带尾部路径段时仍可反解(实例后可挂 API 路径)", () => {
    const r = parseProxyUrl("http://127.0.0.1:8096/opencode/default/v1");
    expect(r?.proxyBase).toBe("http://127.0.0.1:8096");
    expect(r?.client).toBe("opencode");
  });

  it("非该形态返回 null(裸域名/路径不足)", () => {
    expect(parseProxyUrl("http://127.0.0.1:8096")).toBeNull();
    expect(parseProxyUrl("http://127.0.0.1:8096/only-one-seg")).toBeNull();
    expect(parseProxyUrl("ftp://x/a/b")).toBeNull();
  });
});

describe("T04 scan 复用(首中即停 + parseProxyUrl 真实反解)", () => {
  const mkDir = (): string => mkdtempSync(join(tmpdir(), "tdai-scan-test-"));

  it("GWT: Given claude-code 配置已指向 proxy When scan Then 经 parseProxyUrl 真实反解", () => {
    const d = mkDir();
    const settingsPath = join(d, "settings.json");
    mkdirSync(d, { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:8096/claude-code/default" },
      }),
      "utf-8",
    );
    const r = scanExistingConfigs({
      configs: [
        {
          name: "claude-code",
          exists: () => existsSync(settingsPath), // 真读文件(消灭死 fixture)
          read: () => {
            const cfg = JSON.parse(readFileSync(settingsPath, "utf-8")) as {
              env?: { ANTHROPIC_BASE_URL?: string };
            };
            const url = cfg.env?.ANTHROPIC_BASE_URL;
            const parsed = url ? parseProxyUrl(url) : null;
            return parsed
              ? { found: true, proxyBase: parsed.proxyBase, instance: parsed.instance }
              : { found: false };
          },
        },
      ],
    });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({
      name: "claude-code",
      connected: true,
      proxyBase: "http://127.0.0.1:8096",
      instance: "default",
    });
    rmSync(d, { recursive: true, force: true });
  });

  it("GWT: Given 未接入 When scan Then connected=false 不误报", () => {
    const r = scanExistingConfigs({
      configs: [{ name: "codex", exists: () => false, read: () => ({ found: false }) }],
    });
    expect(r[0].connected).toBe(false);
  });

  it("审查补充: Given exists=true 但 found=false(配置存在未接入)Then 中间态正确继续扫描", () => {
    const r = scanExistingConfigs({
      configs: [
        { name: "codex", exists: () => true, read: () => ({ found: false }) },
        { name: "dsh", exists: () => true, read: () => ({ found: true, proxyBase: "http://p", instance: "i" }) },
      ],
    });
    expect(r).toHaveLength(1);
    expect(r[0].name).toBe("dsh");
  });

  it("GWT(优先级): Given 多家配置并存 When scan Then 按声明顺序首中即停返回首个已接入", () => {
    const order: string[] = [];
    const r = scanExistingConfigs({
      configs: [
        {
          name: "claude-code",
          exists: () => true,
          read: () => {
            order.push("claude");
            return { found: true, proxyBase: "http://p1", instance: "default" };
          },
        },
        {
          name: "codex",
          exists: () => true,
          read: () => {
            order.push("codex");
            return { found: true, proxyBase: "http://p2", instance: "default" };
          },
        },
      ],
    });
    expect(order).toEqual(["claude"]); // 首中即停,codex 未被读
    expect(r).toHaveLength(1);
    expect(r[0].name).toBe("claude-code");
  });

  it("GWT(非默认输入): 首家未接入时继续扫描第二家", () => {
    const r = scanExistingConfigs({
      configs: [
        { name: "claude-code", exists: () => false, read: () => ({ found: false }) },
        { name: "dsh", exists: () => true, read: () => ({ found: true, proxyBase: "http://dsh-p", instance: "inst1" }) },
      ],
    });
    expect(r).toHaveLength(1);
    expect(r[0].name).toBe("dsh");
    expect(r[0].instance).toBe("inst1");
  });
});
