# tdai-panel

TDAI Gateway 本地运维面板（AI 基建控制台）：yaml 图形编辑 + 只读数据视图 + 记忆观测台。

- 技术栈：TypeScript · React 19 · Vite 8 · Tailwind CSS v4 · Express 5 · Vitest 5（组件测试 jsdom + @testing-library/react）
- 访问：<http://127.0.0.1:8460>（仅绑回环；admin Token 登录一次 90 天免登，游客见只读白名单）

## 命令

| 命令 | 用途 |
|---|---|
| `npm run dev` | 开发（vite + tsx watch 双进程） |
| `npm start` | 生产起服（Express 同端口出静态包 + API） |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest 全量（服务端/纯函数 = node 环境；`*.test.tsx` 组件测试文件头 `// @vitest-environment jsdom` 声明走 jsdom） |
| `npm run build` | Vite 产物到 `dist/` |

## 两个必须知道的坑

### 改 `server/` 后要手动重启面板

`npm start` 不 watch 服务端代码（生产不该热重载）。改 `server/*.ts` 后必须停掉 8460 进程重新 `npm start`，否则跑的还是旧逻辑——曾出现「SQL 已改、接口仍返旧数据」的误判。前端改动只需 `npm run build`（Express 静态直读 `dist/`，无需重启）。

同理，跑 `npm ci`（整树重装）前也要先停面板：在役进程锁着 `node_modules` 里的 tsx/esbuild，Windows 下删不动会报 permissions 错误。

### 测试双环境
- `tests/*.test.ts`（492 例起）：node 环境，打服务端路由与纯函数，fixture 全走临时目录/临时库，不碰真实数据。
- `tests/*.test.tsx`（组件测试）：文件头 `// @vitest-environment jsdom` docblock 声明；fetch 桩在 `tests/api-mock.ts`（`installApiMock()`，按 URL 子串路由 fixture，overrides 优先）。
- 布局类缺陷（如居中裁切、滚动同步）jsdom 测不了，仍以浏览器实测为准；组件测试钉的是「注册页必须渲染」「切页滚动存档/恢复」这类逻辑面。
- **时区假定 +08:00（北京）**：仓内设计「北京时间=本机时区」（面板只部署在本机）。跨时区跑测试需设 `TZ=Asia/Shanghai`（CI 已在 workflow env 钉）；UTC 环境裸跑时区类断言（scene-utc-markers / time-year）会差 8 小时——2026-10-30 CI 首跑实证。

## CI

`.github/workflows/ci.yml`：push/PR 到 develop 跑 `npm ci → typecheck → test → build`（Node 22）。
