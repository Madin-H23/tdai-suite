// Gateway 健康与数据面客户端。v2 数据面必须带双头（handoff §2）：
//   Authorization: Bearer <任意值> + x-tdai-service-id: default
// Node 原生 fetch 不读 Windows 系统代理（3067 劫持只影响 curl），localhost 直连无需绕行。
export const V2_HEADERS: Record<string, string> = {
  Authorization: "Bearer tdai-panel-local",
  "x-tdai-service-id": "default",
};

export interface HealthResult {
  healthy: boolean;
  error?: string;
  gateway?: { status: string; uptime?: number; version?: string };
}

export async function checkHealth(
  gatewayBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<HealthResult> {
  try {
    const res = await fetchImpl(`${gatewayBaseUrl}/health`, {
      signal: AbortSignal.timeout(5_000),
    });
    const body = (await res.json().catch(() => ({}))) as { status?: string; uptime?: number; version?: string };
    return {
      healthy: res.ok && body.status === "ok",
      gateway: { status: String(body.status ?? "unknown"), uptime: body.uptime, version: body.version },
    };
  } catch (e) {
    return { healthy: false, error: e instanceof Error ? e.message : String(e) };
  }
}
