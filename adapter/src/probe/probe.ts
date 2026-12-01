/**
 * T04 健康探针(GWT,issue #4):mock 三态(健康/拒绝/超时)+不可达各自给出
 * 明确结论,不静默;模型一致性校验走 GET /v1/models(pricing 表,需 user key),
 * 不一致时报错含两端取值(期望模型 + 可用列表)。
 * 探针口径:健康=GET /health 2xx;auth=401/403;超时=AbortSignal 触发;
 * 不可达=网络层错误(连接拒绝/DNS);其余非 2xx= http。
 * 安全前提(审查文档化):探针仅本地 CLI 使用,baseUrl 来自本机用户配置;
 * 非 localhost 的 http 目标会明文发送 Bearer userKey——本工具不为此提供告警外
 * 的额外防护,调用方(T05/CLI)须在 plan 文案中明示。
 * timeoutMs:须为正整数(毫秒);库层不做值域校验,CLI 接线层负责校验。
 */

export interface ProbeResult {
  ok: boolean;
  /** auth | timeout | unreachable | http;ok=true 时缺省 */
  reason?: "auth" | "timeout" | "unreachable" | "http";
  /** 人类可读细节(含状态码等,供 doctor 报告) */
  detail: string;
}

export interface ProbeOptions {
  baseUrl: string;
  timeoutMs: number;
}

export async function probeProxy(opts: ProbeOptions): Promise<ProbeResult> {
  const url = `${opts.baseUrl.replace(/\/+$/, "")}/health`;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(opts.timeoutMs),
      headers: { "user-agent": "tdai-connect-probe" },
    });
    if (res.ok) {
      return { ok: true, detail: `GET /health → ${res.status}` };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, reason: "auth", detail: `GET /health → ${res.status}(凭据被拒)` };
    }
    return { ok: false, reason: "http", detail: `GET /health → ${res.status}` };
  } catch (e) {
    return classifyNetworkError(e, opts.timeoutMs);
  }
}

function classifyNetworkError(e: unknown, timeoutMs: number): ProbeResult {
  const msg = e instanceof Error ? e.message : String(e);
  const name = e instanceof Error ? e.name : "";
  if (name === "TimeoutError" || name === "AbortError" || /abort/i.test(msg)) {
    return { ok: false, reason: "timeout", detail: `GET /health 超时(>${timeoutMs}ms)` };
  }
  // 审查 P2:下钻 cause 取真实原因(fetch failed 的 cause.code 才是 ECONNREFUSED/ENOTFOUND)
  const cause = (e as { cause?: unknown }).cause;
  const causeCode =
    cause instanceof Error ? String((cause as { code?: string }).code ?? cause.message) : "";
  const causeDetail = causeCode ? ` ${causeCode}` : "";
  return { ok: false, reason: "unreachable", detail: `GET /health 不可达: ${msg}${causeDetail}` };
}

export interface ModelCheckOptions {
  baseUrl: string;
  /** 业务用户 key(sk-mem-…);/v1/models 需鉴权 */
  userKey: string;
  expectedModel: string;
  timeoutMs: number;
}

export interface ModelCheckResult {
  ok: boolean;
  /** 不一致时含期望模型与可用列表(两端取值) */
  detail: string;
}

export async function checkModelConsistency(
  opts: ModelCheckOptions,
): Promise<ModelCheckResult> {
  const url = `${opts.baseUrl.replace(/\/$/, "")}/v1/models`;
  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(opts.timeoutMs),
      headers: { authorization: `Bearer ${opts.userKey}` },
    });
  } catch (e) {
    const probe = classifyNetworkError(e, opts.timeoutMs);
    return { ok: false, detail: `模型列表获取失败: ${probe.detail}` };
  }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      return { ok: false, detail: `GET /v1/models → ${res.status}(user key 被拒)` };
    }
    return { ok: false, detail: `GET /v1/models → ${res.status}` };
  }
  // 审查 P1-1:解析失败面兜底(2xx 但 body 非 JSON/data 非数组),全部失败走 result 返回
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, detail: "模型列表响应非 JSON(检查 baseUrl 是否指向真实 proxy)" };
  }
  const data = (body as { data?: unknown }).data;
  if (!Array.isArray(data)) {
    return { ok: false, detail: "模型列表响应结构异常(data 非数组)" };
  }
  const ids = data.map((m) => (m as { id?: unknown }).id).filter((id): id is string => typeof id === "string");
  if (ids.includes(opts.expectedModel)) {
    return { ok: true, detail: `模型 ${opts.expectedModel} 在上游可用列表中(${ids.length} 个)` };
  }
  return {
    ok: false,
    detail: `模型不一致:配置期望 ${opts.expectedModel},上游可用 [${ids.join(", ") || "(空)"}]`,
  };
}
