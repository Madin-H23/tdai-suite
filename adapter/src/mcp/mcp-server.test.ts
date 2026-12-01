import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import { createMcpMessageHandler } from "./mcp-server.js";

/**
 * T06 薄 MCP server(GWT,issue #6):Gateway HTTP → MCP(JSON-RPC over stdio,
 * 传输层薄壳;测试直接测消息处理器——async,tools/call 需 await)。
 * **mock 契约 = 真实 Gateway 对齐契约(T06 审查 P1 修复:路径 /recall·/search/memories·
 * /capture;recall 必填 query+session_key;capture 必填 user_content+assistant_content+
 * session_key;search.results 为格式化文本字符串)**——勿回退到 /api/* 旧形状(自建桥
 * 2026-10-19 已知坑)。
 */

let gateway: Server;
let gatewayUrl = "";
/** 记录收到的请求(契约断言用) */
let lastReq: { url: string; body: Record<string, unknown> } | null = null;

/** mock Memory Gateway:对齐真实契约的三端点 */
function startGateway(mode: "ok" | "http-error"): Promise<void> {
  return new Promise((resolve) => {
    gateway = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/health") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end('{"status":"ok"}');
          return;
        }
        const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
        lastReq = { url: req.url ?? "", body: parsed };
        if (req.url === "/recall") {
          // 真实契约:必填 query + session_key
          if (!parsed.query || !parsed.session_key) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end('{"code":400,"error":"Missing required fields: query, session_key"}');
            return;
          }
          if (parsed.query === "force-400") {
            res.writeHead(400, { "content-type": "application/json" });
            res.end('{"code":400,"error":"forced"}');
            return;
          }
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          res.end(
            JSON.stringify({
              context: "中文记忆上下文:不要重构旧鉴权模块",
              strategy: "hybrid",
              memory_count: 1,
            }),
          );
          return;
        }
        if (req.url === "/search/memories") {
          if (!parsed.query) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end('{"code":400,"error":"Missing required fields: query"}');
            return;
          }
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ results: "格式化搜索结果文本", total: 1, strategy: "hybrid" }));
          return;
        }
        if (req.url === "/capture" && req.method === "POST") {
          // 真实契约:必填 user_content + assistant_content + session_key
          if (!parsed.user_content || !parsed.assistant_content || !parsed.session_key) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(
              '{"code":400,"error":"Missing required fields: user_content, assistant_content, session_key"}',
            );
            return;
          }
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ accepted: true, captured: true }));
          return;
        }
        res.writeHead(404);
        res.end(`Not found: ${req.method} ${req.url}`);
      });
    });
    gateway.listen(0, "127.0.0.1", () => {
      const addr = gateway.address();
      if (addr && typeof addr === "object") gatewayUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
}

beforeAll(async () => {
  await startGateway("ok");
});

afterAll(() => {
  gateway?.close();
});

const jsonRpc = (id: number, method: string, params?: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });

describe("T06 薄 MCP server(契约对齐真实 Gateway)", () => {
  it("GWT: tools/list 列出 recall/search/capture 三工具且 schema 含真实契约字段", async () => {
    const handler = createMcpMessageHandler({ gatewayUrl, sessionKey: "sess-test" });
    const resp = JSON.parse(await handler(jsonRpc(1, "tools/list"))) as {
      result: { tools: Array<{ name: string }> };
    };
    const names = resp.result.tools.map((t) => t.name).sort();
    expect(names).toEqual(["capture", "recall", "search"]);
    const capture = resp.result.tools.find((t) => t.name === "capture") as unknown as {
      inputSchema: { required: string[] };
    };
    expect(capture.inputSchema.required).toEqual(
      expect.arrayContaining(["user_content", "assistant_content"]),
    );
  });

  it("GWT: tools/call recall 走 /recall 并回传 context 文本(中文往返)", async () => {
    const handler = createMcpMessageHandler({ gatewayUrl, sessionKey: "sess-test" });
    const resp = JSON.parse(
      await handler(jsonRpc(2, "tools/call", { name: "recall", arguments: { query: "鉴权模块" } })),
    ) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(resp.result.isError).toBeFalsy();
    expect(resp.result.content[0].text).toContain("不要重构旧鉴权模块");
    // 契约断言:真实路径 + session_key 注入
    expect(lastReq?.url).toBe("/recall");
    expect(lastReq?.body.session_key).toBe("sess-test");
    expect(lastReq?.body.query).toBe("鉴权模块");
  });

  it("GWT: tools/call search 走 /search/memories 并回传格式化文本字符串", async () => {
    const handler = createMcpMessageHandler({ gatewayUrl, sessionKey: "sess-test" });
    const resp = JSON.parse(
      await handler(jsonRpc(3, "tools/call", { name: "search", arguments: { query: "命中" } })),
    ) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(resp.result.isError).toBeFalsy();
    expect(resp.result.content[0].text).toContain("格式化搜索结果文本");
    expect(lastReq?.url).toBe("/search/memories");
  });

  it("GWT: tools/call capture 走 /capture 且形状为 user_content/assistant_content(审查 P1 契约)", async () => {
    const handler = createMcpMessageHandler({ gatewayUrl, sessionKey: "sess-test" });
    const resp = JSON.parse(
      await handler(
        jsonRpc(4, "tools/call", {
          name: "capture",
          arguments: { user_content: "用户问", assistant_content: "助手答" },
        }),
      ),
    ) as { result: { isError?: boolean } };
    expect(resp.result.isError).toBeFalsy();
    expect(lastReq?.url).toBe("/capture");
    expect(lastReq?.body.user_content).toBe("用户问");
    expect(lastReq?.body.assistant_content).toBe("助手答");
    expect(lastReq?.body.session_key).toBe("sess-test");
  });

  it("GWT: Gateway 不可达 → isError=true 明确报错,不静默", async () => {
    const handler = createMcpMessageHandler({ gatewayUrl: "http://127.0.0.1:1" });
    const resp = JSON.parse(
      await handler(jsonRpc(5, "tools/call", { name: "recall", arguments: { query: "x" } })),
    ) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(resp.result.isError).toBe(true);
    expect(resp.result.content[0].text).toContain("不可达");
  });

  it("GWT: Gateway 4xx → isError 透传(含状态码)", async () => {
    const handler = createMcpMessageHandler({ gatewayUrl, sessionKey: "sess-test" });
    const resp = JSON.parse(
      await handler(
        jsonRpc(6, "tools/call", { name: "recall", arguments: { query: "force-400" } }),
      ),
    ) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(resp.result.isError).toBe(true);
    expect(resp.result.content[0].text).toContain("400");
  });

  it("协议: initialize 握手返回协议版本与能力", async () => {
    const handler = createMcpMessageHandler({ gatewayUrl, sessionKey: "s" });
    const resp = JSON.parse(
      await handler(jsonRpc(7, "initialize", { protocolVersion: "2024-11-05", capabilities: {} })),
    ) as { result: { protocolVersion: string; capabilities: Record<string, unknown> } };
    expect(resp.result.protocolVersion).toBeTruthy();
    expect(resp.result.capabilities.tools).toBeTruthy();
  });

  it("审查 P2: notifications/initialized(无 id)短路不响应", async () => {
    const handler = createMcpMessageHandler({ gatewayUrl, sessionKey: "s" });
    const out = await handler(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    );
    expect(out).toBe("");
  });

  it("审查 P2: 非法 JSON → -32700;未知方法 → -32601;未知工具 → isError", async () => {
    const handler = createMcpMessageHandler({ gatewayUrl, sessionKey: "s" });
    const bad = JSON.parse(await handler("not-json")) as { error: { code: number } };
    expect(bad.error.code).toBe(-32700);
    const unknownMethod = JSON.parse(await handler(jsonRpc(8, "resources/list"))) as {
      error: { code: number };
    };
    expect(unknownMethod.error.code).toBe(-32601);
    const unknownTool = JSON.parse(
      await handler(jsonRpc(9, "tools/call", { name: "nope", arguments: {} })),
    ) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(unknownTool.result.isError).toBe(true);
    expect(unknownTool.result.content[0].text).toContain("未知工具");
  });

  it("GWT(非默认输入): 长文本(5000 字)capture 往返无损", async () => {
    const handler = createMcpMessageHandler({ gatewayUrl, sessionKey: "sess-long" });
    const long = "长".repeat(5000);
    const resp = JSON.parse(
      await handler(
        jsonRpc(10, "tools/call", {
          name: "capture",
          arguments: { user_content: long, assistant_content: "答" },
        }),
      ),
    ) as { result: { isError?: boolean } };
    expect(resp.result.isError).toBeFalsy();
    expect(lastReq?.body.user_content).toBe(long); // 全文比对(审查 P2:非单字)
  });

  it("安全: patch 危险键(__proto__)→ isError 本地先拒(须模拟 JSON.parse 产物——字面量 __proto__ 是原型 setter 非 own 键)", async () => {
    const handler = createMcpMessageHandler({ gatewayUrl, sessionKey: "s" });
    const args = JSON.parse(
      '{"__proto__":{"x":1},"user_content":"u","assistant_content":"a"}',
    ) as Record<string, unknown>;
    const resp = JSON.parse(
      await handler(jsonRpc(11, "tools/call", { name: "capture", arguments: args })),
    ) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(resp.result.isError).toBe(true);
    expect(resp.result.content[0].text).toContain("危险键");
  });
});
