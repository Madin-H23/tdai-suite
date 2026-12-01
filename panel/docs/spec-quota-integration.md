# Spec：AI 基建控制台——quota-tool 并入 tdai-panel（一期）

> 09-16 grill R1 全案按推荐定稿（Q1 tdai-panel 为宿主扩展 / Q2 8460 唯一入口、7788 退役 / Q3 取公司风骨架不像素复刻 / Q4 一期含简版总览 / Q5 79 用例零回归+新模块带测试）。
> 分支：feature/quota-integration（自 develop）→ --no-ff 合回。
> **状态：一期已实现并验收**（合并见 git log；98 用例全过含 quota 10 例；playwright 四页截图+console 零警告；7788 已退役，8460 守卫入链；晨检清单更新在另一工作区 automation，待该侧同步）。

## Problem Statement

用户的两个本地面板分居两端口两技术栈：额度监控（quota-tool，7788，vanilla 单文件）与 TDAI 记忆运维（tdai-panel，8460，React+Express）。切换要换地址、两套主题两套交互，无法在一个系统里像公司环境那样按模块导航。

## Solution

以 tdai-panel 为宿主，建公司风导航壳（顶栏+分组侧栏）：「总览」「记忆运维」（现有功能整体成页）「额度监控」（厂商额度 + 本地用量两个新页）。quota-tool 后端资产（7 家厂商适配器 + 本地用量只读查询）迁入 Express 复用，7788 退役。单应用、单端口（8460）、单守卫、统一主题。

## User Stories

1. As a 使用者, I want 打开 8460 先看到总览页（KPI 卡），so that 一眼掌握基建状态
2. As a 使用者, I want 左侧分组导航在 总览/记忆运维/额度监控 间切换, so that 一个系统内完成全部运维操作
3. As a 使用者, I want 厂商额度页保留 填凭证→查询→窗口卡片→明细 的完整流程, so that 原 7788 能力无损
4. As a 使用者, I want 本地用量页保留 五卡片/统计窗口/排行/模型分布/工具调用/workspace 聚合, so that 本期能力无损
5. As a 使用者, I want 凭证与查询结果仍存本机浏览器 localStorage, so that key 不经过任何上传
6. As a 运维者, I want 7788 退役后晨检把 8460 纳入端口清单, so例行情报告覆盖唯一入口
7. As a 维护者, I want 79 个既有用例零回归且新增 quota 路由带测试, so that 重构不伤记忆面板

## Implementation Decisions

- **后端**：新增 `server/quota/`（独立 Express Router，挂 `/api/quota`）——providers 适配器原样拷贝为 .mjs（+.d.ts 声明）；local_usage 以 TS 重新落盘并注入 dbPath（测试 seam）；路由：GET providers / POST query / GET local?range / GET local/workspace。app.ts 一行挂载。
- **前端**：App.tsx 改为壳（顶栏「AI 开发者基建控制台」+分组侧栏：总览 / 记忆运维 / 额度监控→厂商额度·本地用量）；现 App 内容整体迁为 `pages/MemoryPage.tsx`；新页复用既有设计令牌（bg/panel/ink/phos/ring-line、StatCard、font-mono eyebrow）。
- **localStorage 键沿用** `q_<id>_<field>` / `q_result_<id>` / `q_autorefresh`：同键不同源（7788→8460），**旧凭证无法跨源迁移，首次使用需重录**（spec 明示，一次性成本）。
- **窗口/口径**：本地用量全部口径照抄已验收版（completed 过滤、distinct turn_id、水位=最近 completed input、1M 兜底、日历窗口 1/7/30、workspace 主/子归并、provider 名称映射含 account: 回退）。
- **总览（简版）**：今日 token/请求（/api/quota/local range=1）+ 当前会话水位 + 工具全历史错误 + TDAI Gateway 健康（/api/health）+ 各厂商最近查询缓存窗口（localStorage 有则显）。
- **退役**：start_relay.bat 摘除 start_quota_tool 行（先备份 .bak）；晨检 automation 端口清单 7788→8460（CronUpdate）；quota-tool 仓库保留不删（历史资产+学习样本）。

## Testing Decisions

- 唯一新 seam：/api/quota/* 路由（supertest + 临时 fixture sqlite 注入 dbPath）：local 三档窗口数值、workspace 归并、providers 元数据、query 缺凭证报错。
- 前端：playwright 截图（总览/记忆运维/额度两页 × 浅深）+ console 零错误；`npm run test`（vitest 79 例）+ `typecheck` 零回归。

## Out of Scope

多实例管理（customInstances）、自动刷新设置页、凭证导出迁移工具、移动端深度适配、认证体系。

## Further Notes

- providers .mjs 为纯 JS：tsconfig 不开 allowJs，以 providers.d.ts 通配声明（隐式 any 边界收口在 router 内）。
- 现有 8460 服务在重构期间保持旧版可用：feature 分支开发，验收合并后重启切换。
