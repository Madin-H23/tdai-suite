## Parent

技术栈评估结论（2026-10-30 会话）：私有仓无 `.github`，push 不跑任何检查——测试全绿也拦不住缺陷上线（P6 的动因）。配套 P6 组件测试层，让 push/PR 时 `tsc + vitest + build` 自动守门。

## What to build

GitHub Actions CI：push/PR 到 develop 时在 GitHub 托管 runner 上跑 typecheck、全量测试、前端构建。另把本次评估发现的两个非栈坑写进 README：① `npm start` 不 watch `server/`，改服务端代码必须手动重启面板（生产不该热重载，属正确行为，需文档防踩）；② 测试分 node/jsdom 两环境的原因。

## Acceptance criteria

- [ ] `.github/workflows/ci.yml` 存在并被 git 跟踪：触发条件 = push + pull_request（develop 分支），job = checkout → setup-node（锁定 LTS 大版本）→ `npm ci` → `npm run typecheck` → `npm test` → `npm run build`
- [ ] 本地可复算 CI 等价命令串（`npm ci && npm run typecheck && npm test && npm run build`）全绿——不许「CI 能过但本地没跑过」
- [ ] README 增补「改 server/ 后需手动重启面板」与「测试双环境」两节（简短，各一小节）
- [ ] 不引入 CI 密钥/凭据（workflow 无 secrets 需求；面板凭证走本机文件，与 CI 无关）

## Blocked by

建议 P6（组件测试层）之后——CI 守的应是含组件测试的全量套件；若 P6 未合，CI 仍可先上（守现有 492 例），但价值减半
