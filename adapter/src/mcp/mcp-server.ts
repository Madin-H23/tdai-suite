/**
 * T06 薄 MCP server(GWT,issue #6):Memory Gateway HTTP → MCP。
 * 传输层(stdio 行分隔 JSON-RPC)为薄壳,核心逻辑全部在
 * createMcpMessageHandler(纯消息级,可测)。
 * 工具面最小集 = recall / search / capture——T06 审查口径:「沉淀 = 模型在
 * 会话内主动调用 capture 工具,非自动」,得失须向用户明示。
 *
 * **契约对齐(T06 审查 P1,实证自官方源码 server.ts 路由表 + 本机 Gateway 实测;
 * 复踩自建桥 2026-10-19 已知坑,勿再回退)**:
 *   recall  → POST /recall         必填 query + session_key;响应 {context, strategy, memory_count}
 *   search  → POST /search/memories 必填 query;响应 {results: "格式化文本"(字符串非数组), total, strategy}
 *   capture → POST /capture        必填 user_content + assistant_content + session_key(role/content 旧形状必 400)
 * 鉴权:除 /health 外全过 checkAuth(可选 Bearer)——opts.apiKey(env TDAI_GATEWAY_API_KEY
 *   注入,对齐自建桥)存在时带 Authorization 头。
 * 安全前提:仅本地 CLI 使用;session_key 由调用方(T11/T12 接线)经 env/参数注入。
 */
export interface McpServerOptions {
  /** Memory Gateway 地址(如 http://127.0.0.1:8420) */
  gatewayUrl: string;
  /** Gateway API key(可选;Gateway 开启 checkAuth 时必填) */
  apiKey?: string;
  /** 默认 session_key(recall/capture 必填;T11/T12 接线时由 harness 会话注入) */
  sessionKey?: string;
  /** Gateway 调用超时毫秒(默认 8000;真实 recall/embedding 链路可能更慢,可调) */
  timeoutMs?: number;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: number | string;
  method: string;
  params?: {
    name?: string;
    arguments?: Record<string, unknown>;
    protocolVersion?: string;
    [k: string]: unknown;
  };
}

const TOOLS = [
  {
    name: "recall",
    description: "按语义检索记忆(返回 context 文本;需要 session_key)",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "检索问题" },
        session_key: { type: "string", description: "会话键(缺省用 server 注入值)" },
      },
      required: ["query"],
    },
  },
  {
    name: "search",
    description: "关键词搜索记忆库(返回格式化文本结果)",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "关键词" },
        session_key: { type: "string", description: "会话键(缺省用 server 注入值)" },
      },
      required: ["query"],
    },
  },
  {
    name: "capture",
    description:
      "写入对话到记忆沉淀管线(L0;由模型在会话内主动调用,非自动;需要 user_content 与 assistant_content)",
    inputSchema: {
      type: "object",
      properties: {
        user_content: { type: "string", description: "用户消息原文" },
        assistant_content: { type: "string", description: "助手消息原文" },
        session_key: { type: "string", description: "会话键(缺省用 server 注入值)" },
      },
      required: ["user_content", "assistant_content"],
    },
  },
] as const;

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

async function gatewayCall(
  base: string,
  path: string,
  body: Record<string, unknown>,
  opts: McpServerOptions,
): Promise<unknown> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
  const res = await fetch(`${base.replace(/\/+$/, "")}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 8000),
  });
  if (!res.ok) throw new Error(`Gateway ${path} → ${res.status}`);
  return (await res.json()) as unknown;
}

export function createMcpMessageHandler(
  opts: McpServerOptions,
): (raw: string) => Promise<string> {
  const respond = (id: number | string, result: unknown): string =>
    JSON.stringify({ jsonrpc: "2.0", id, result });

  return async (raw: string): Promise<string> => {
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(raw) as JsonRpcRequest;
    } catch {
      return JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "请求非合法 JSON" },
      });
    }
    const { id, method } = req;

    // 通知(无 id)短路:T06 审查 P2——notifications/initialized 握手必发,不响应
    if (id === undefined && method.startsWith("notifications/")) return "";

    if (method === "initialize") {
      return respond(id as number | string, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "tdai-memory", version: "0.0.1" },
      });
    }
    if (method === "tools/list") {
      return respond(id as number | string, { tools: TOOLS });
    }
    if (method === "tools/call") {
      const name = req.params?.name ?? "";
      const args = req.params?.arguments ?? {};
      // 入参最小校验(审查 P2:脏数据到网关才报错不如本地先拒)
      for (const k of Object.keys(args)) {
        if (DANGEROUS_KEYS.has(k)) {
          return respond(id as number | string, {
            content: [{ type: "text", text: `禁止写入危险键 ${k}(原型污染防护)` }],
            isError: true,
          });
        }
      }
      const sessionKey =
        (args.session_key as string | undefined) ?? opts.sessionKey ?? "default";
      try {
        let text: string;
        if (name === "recall") {
          if (typeof args.query !== "string" || !args.query) {
            return respond(id as number | string, {
              content: [{ type: "text", text: "recall 缺少必填参数 query" }],
              isError: true,
            });
          }
          const r = (await gatewayCall(
            opts.gatewayUrl,
            "/recall",
            { query: args.query, session_key: sessionKey },
            opts,
          )) as { context?: string };
          text = typeof r.context === "string" ? r.context : JSON.stringify(r);
        } else if (name === "search") {
          if (typeof args.query !== "string" || !args.query) {
            return respond(id as number | string, {
              content: [{ type: "text", text: "search 缺少必填参数 query" }],
              isError: true,
            });
          }
          const r = (await gatewayCall(
            opts.gatewayUrl,
            "/search/memories",
            { query: args.query, session_key: sessionKey },
            opts,
          )) as { results?: unknown };
          // 真实契约:results 是格式化文本(字符串),非数组
          text =
            typeof r.results === "string"
              ? r.results
              : JSON.stringify(r.results ?? r);
        } else if (name === "capture") {
          const uc = args.user_content;
          const ac = args.assistant_content;
          if (typeof uc !== "string" || typeof ac !== "string") {
            return respond(id as number | string, {
              content: [
                { type: "text", text: "capture 缺少必填参数 user_content / assistant_content" },
              ],
              isError: true,
            });
          }
          await gatewayCall(
            opts.gatewayUrl,
            "/capture",
            { user_content: uc, assistant_content: ac, session_key: sessionKey },
            opts,
          );
          text = "capture 已写入记忆沉淀管线";
        } else {
          return respond(id as number | string, {
            content: [{ type: "text", text: `未知工具: ${name}` }],
            isError: true,
          });
        }
        return respond(id as number | string, {
          content: [{ type: "text", text }],
          isError: false,
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // Gateway 不可达不静默——isError 明示
        return respond(id as number | string, {
          content: [{ type: "text", text: `Memory Gateway 不可达或调用失败: ${msg}` }],
          isError: true,
        });
      }
    }
    return JSON.stringify({
      jsonrpc: "2.0",
      id: id ?? null,
      error: { code: -32601, message: `方法不存在: ${method}` },
    });
  };
}

const MAX_LINE_BYTES = 8 * 1024 * 1024; // 审查 P2:对齐自建桥 8MiB 行上限

/** stdio 传输薄壳:行分隔 JSON-RPC(ndjson)。bin 入口调用(T11/T12 自接线),不参与单测。 */
export function startStdio(opts: McpServerOptions): void {
  const handler = createMcpMessageHandler(opts);
  let buf = "";
  process.stdin.setEncoding("utf-8");
  process.stdin.on("data", (c: string) => {
    buf += c;
    let idx: number;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      if (line.length > MAX_LINE_BYTES) {
        process.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: `单行超限(>${MAX_LINE_BYTES} 字节),缓冲已重置` },
          }) + "\n",
        );
        buf = "";
        continue;
      }
      void handler(line).then((out) => process.stdout.write(out + "\n"));
    }
  });
}
