// 组件测试公共 fetch 桩（P6 2026-10-30）：按 URL 子串路由到 fixture，未命中回 { ok: true }。
// 只服务 tests/*.test.tsx；node 环境服务端测试不 import 本文件。
import { vi } from "vitest";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/** 面板前端全端点 fixture（形状与各页消费方对齐；缺字段用 ?? 兜底的页面给最小体） */
const ROUTES: Array<[string, unknown]> = [
  ["/api/auth/me", { role: "admin" }],
  [
    "/api/overview",
    {
      ok: true,
      gateway: { healthy: true, gateway: { status: "ok", uptime: 20490 } },
      provider: { active: "zhipu", model: "glm-5.3-flash" },
      lastDistill: { extracted: 3, stored: 2, at: "2026-10-30T07:05:20.000Z" },
      pending: { total: 10, everyN: 5, sessions: [], activeSessions: 4 },
      pipeline: { l0Count: 10164, l1Count: 2321, l2Count: 14, sceneMax: 15, l3UpdatedAt: "2026-10-30T03:11:44.000Z" },
      generatedAt: "2026-10-30T07:06:00.000Z",
    },
  ],
  [
    "/api/config",
    {
      layers: {
        l1: { model: "glm-5.3-flash", maxTokens: 64000, disableThinking: false, thinkingLevel: "low" },
        l2: { model: "glm-5.3-flash", maxTokens: 128000, disableThinking: false, thinkingLevel: "max" },
        l3: { model: "glm-5.3-flash", maxTokens: 64000, disableThinking: false, thinkingLevel: "low" },
      },
    },
  ],
  [
    "/api/data/distill-rounds",
    {
      rounds: [
        { at: "2026-10-30T07:05:20.000Z", session: "s-1", status: "ok", extracted: 3, stored: 2, model: "glm-5.3-flash", provider: "zhipu", sessionTitle: "组件测试会话" },
      ],
      deadLetters: [],
      layerErrors: [],
      worker: { tasksFailed: 0, tasksRetried: 0, tasksDeadLettered: 0, lockConflicts: 0 },
    },
  ],
  [
    "/api/data/decision-audit",
    {
      entries: [],
      incidents: [],
      kpi: {
        today: { merge: 1, update: 1, fallback: 0, fingerprint: 0 },
        total: { merge: 9, update: 9, fallback: 0, fingerprint: 3 },
        fallbackAlert: false,
      },
      windowEvents: 5,
    },
  ],
  [
    "/api/ops/l2",
    {
      readBudget: { events: 2, overFile: 1, overRun: 1, byTask: [{ taskId: "scene-extract-1", chars: 70000, reads: 2 }] },
      cache: { events: 2, hits: 1, distinctPaths: 2 },
      l2Triples: { runs: 2, noop: 1 },
      capRejections: { count: 0, items: [] },
      noop: { count: 1, items: [{ at: "2026-10-30T01:00:00.000+08:00", instance: "default" }] },
      iterationCapWarn: { count: 0, items: [] },
      failures: { quota_5h: 1 },
      snapshots: { sceneCount: 10, metaCount: 10 },
      // 写侧硬帽生效值（非默认，钉住前端消费 caps 而非写死 32K）
      caps: { sceneCharCap: 300000 },
      // ── 批1 新字段（2026-11-04）：体检条/徽章消费形状钉 ──
      trends: {
        buckets: [
          { hour: "2026-11-03T16:00", capRejections: 0, readEvents: 2, overRun: 1, l2Runs: 1, captureGate: 0, l2Supersede: 0, l2FormatV2: 0, l2RecallRank: 0 },
        ],
        trendWindowHours: 8.1,
        capRejections24h: 0,
        failopen24h: 0,
        noop24h: 0,
        l2Runs24h: 2,
        readEvents24h: 2,
        overRun24h: 1,
        iterationCapWarn24h: 0,
        l2Failures24h: 2,
      },
      sceneFiles: [{ name: "AI-Agent开发与团队知识库.md", chars: 265190, ratio: 0.884 }],
      health: {
        level: "alert",
        headline: "近 24h L2 失败 2 次：场景抽取轮次报错或零输出；读取 over_run 占比 50%：单轮读取超帽成常态",
        concerns: [
          { id: "l2Failures", level: "alert", text: "近 24h L2 失败 2 次：场景抽取轮次报错或零输出", targetTab: "快照与失败分类" },
          { id: "overRun", level: "watch", text: "读取 over_run 占比 50%：单轮读取超帽成常态", targetTab: "读取预算" },
        ],
      },
      l2Failures24h: 2,
    },
  ],
  ["/api/quota/providers", [{ id: "zhipu", name: "智谱 / Z.ai", fields: [{ key: "token", label: "API Token", type: "password", required: true, placeholder: "粘贴你的智谱 / Z.ai token" }] }]],
  ["/api/quota/keys", []],
  [
    "/api/quota/local",
    {
      ok: true,
      rangeDays: 7,
      window: { requests: 10, input: 100, output: 50, cacheRead: 0, total: 150 },
      sessions: [{ sid: "s-1", title: "组件测试会话", directory: "D:\\p\\w", requests: 2, total: 150, lastActive: 1760000000000 }],
      current: null,
      speed: null,
      models: [{ provider: "zhipu", providerName: "智谱", model: "glm-5.3-flash", requests: 10, input: 100, cacheRead: 0, cacheWrite: 0, output: 50, total: 150 }],
      tools: { allTime: { calls: 30, errors: 1 }, window: [{ name: "Bash", calls: 12, errors: 0, durationMs: 9000 }] },
    },
  ],
  ["/api/relays", { ok: true, services: [] }],
  ["/api/backups", { backups: [] }],
  ["/api/data/pending-detail", { total: 0, everyN: 5, sessions: [] }],
  ["/api/data/persona", { content: "" }],
  ["/api/data/scenes", { scenes: [] }],
  ["/api/data/last-distill-items", { items: [] }],
  ["/api/models/fetch", { models: [] }],
  ["/api/quota/snapshot", { ok: true }],
];

/** 安装 fetch 桩；overrides 可按 URL 子串覆盖单条 fixture（覆盖优先于默认路由）。返回 mock 供断言调用次数。 */
export function installApiMock(overrides: Record<string, unknown> = {}) {
  const routes = [...Object.entries(overrides), ...ROUTES];
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    for (const [pattern, body] of routes) {
      if (url.includes(pattern)) return json(body);
    }
    return json({ ok: true });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
