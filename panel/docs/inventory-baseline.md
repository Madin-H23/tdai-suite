# 能力基线（迁移对账用）

> 由 `node scripts/gen-capability-inventory.mjs` 于迁移前从旧版生成；
> 迁移后执行 `node scripts/gen-capability-inventory.mjs --baseline docs/inventory-baseline.md`
> 会逐条对账，**旧版有、新版没有**即 exit 1 并列出。
> 覆盖范围：HTTP 路由 + UI 数据视图（配置键与副作用仍需人工四清单）。

<!-- inventory:start -->
<!-- 由 scripts/gen-capability-inventory.mjs 生成于 2026-10-20T09:47:46.987Z；请勿手改本区间 -->

- 面板 HTTP 路由：**56** 条（扫 server/** 全量，含 app.use 挂载的子路由）
- 面板 UI 数据视图：**7** 个（取自 DataTabs 的 TAB_INFO）
- 网关在役 yaml 能力键：llm 块 **10** / memory 块 **8**（第一层键）

### 面板 HTTP 路由（代码实际存在）

| 方法 | 路径 | 定义位置 |
|---|---|---|
| `DELETE` | `/api/backups` | `server/app.ts` |
| `DELETE` | `/api/backups/:name` | `server/app.ts` |
| `DELETE` | `/api/llm/catalog/:name` | `server/app.ts` |
| `DELETE` | `/api/providers/:name` | `server/app.ts` |
| `DELETE` | `/api/quota/keys/:providerId` | `server/quota/router.ts` |
| `GET` | `/api/auth/me` | `server/app.ts` |
| `GET` | `/api/backups` | `server/app.ts` |
| `GET` | `/api/config` | `server/app.ts` |
| `GET` | `/api/data/distill-rounds` | `server/app.ts` |
| `GET` | `/api/data/last-distill-items` | `server/app.ts` |
| `GET` | `/api/data/pending-detail` | `server/app.ts` |
| `GET` | `/api/data/persona` | `server/app.ts` |
| `GET` | `/api/data/scenes` | `server/app.ts` |
| `GET` | `/api/distill/:id` | `server/app.ts` |
| `GET` | `/api/gateway/restart/:id` | `server/app.ts` |
| `GET` | `/api/health` | `server/app.ts` |
| `GET` | `/api/llm/catalog` | `server/app.ts` |
| `GET` | `/api/logs/:kind` | `server/app.ts` |
| `GET` | `/api/overview` | `server/app.ts` |
| `GET` | `/api/providers/:name/preview` | `server/app.ts` |
| `GET` | `/api/quota/keys` | `server/quota/router.ts` |
| `GET` | `/api/quota/local` | `server/quota/router.ts` |
| `GET` | `/api/quota/local/workspace` | `server/quota/router.ts` |
| `GET` | `/api/quota/providers` | `server/quota/router.ts` |
| `GET` | `/api/quota/snapshot` | `server/app.ts` |
| `GET` | `/api/quota/summary` | `server/quota/router.ts` |
| `GET` | `/api/relays` | `server/relays/router.ts` |
| `GET` | `/api/switches/:id` | `server/app.ts` |
| `GET` | `/api/version` | `server/app.ts` |
| `POST` | `/api/auth/login` | `server/app.ts` |
| `POST` | `/api/auth/logout` | `server/app.ts` |
| `POST` | `/api/data/drain-l1` | `server/app.ts` |
| `POST` | `/api/data/l0-list` | `server/app.ts` |
| `POST` | `/api/data/l0-search` | `server/app.ts` |
| `POST` | `/api/data/l1-list` | `server/app.ts` |
| `POST` | `/api/data/l1-search` | `server/app.ts` |
| `POST` | `/api/distill/trigger` | `server/app.ts` |
| `POST` | `/api/gateway/restart` | `server/app.ts` |
| `POST` | `/api/keys` | `server/app.ts` |
| `POST` | `/api/llm/catalog` | `server/app.ts` |
| `POST` | `/api/llm/switch` | `server/app.ts` |
| `POST` | `/api/llm/test` | `server/app.ts` |
| `POST` | `/api/models/fetch` | `server/app.ts` |
| `POST` | `/api/providers` | `server/app.ts` |
| `POST` | `/api/providers/:name/activate` | `server/app.ts` |
| `POST` | `/api/providers/:name/test-connection` | `server/app.ts` |
| `POST` | `/api/quota/query` | `server/quota/router.ts` |
| `POST` | `/api/quota/snapshot` | `server/app.ts` |
| `POST` | `/api/relays/:id/start` | `server/relays/router.ts` |
| `POST` | `/api/relays/:id/stop` | `server/relays/router.ts` |
| `PUT` | `/api/auth/token` | `server/app.ts` |
| `PUT` | `/api/layers/:layer` | `server/app.ts` |
| `PUT` | `/api/llm/catalog/:name` | `server/app.ts` |
| `PUT` | `/api/llm/current` | `server/app.ts` |
| `PUT` | `/api/providers/:name` | `server/app.ts` |
| `PUT` | `/api/quota/keys/:providerId` | `server/quota/router.ts` |

### 面板 UI 数据视图（7）

- L0 对话
- L1 记录
- L2 场景块
- L3 画像
- 最近蒸馏
- 未蒸馏
- 蒸馏记录

### 网关在役 yaml 能力键（第一层）

- llm：`baseUrl`、`apiKey`、`providerLabel`、`model`、`maxTokens`、`timeoutMs`、`maxConcurrency`、`callDeadlineMs`、`layers`、`headers`
- memory：`capture`、`extraction`、`persona`、`pipeline`、`recall`、`storeBackend`、`embedding`、`bm25`

