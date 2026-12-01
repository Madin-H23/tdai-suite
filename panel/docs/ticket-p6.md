## Parent

技术栈评估结论（2026-10-30 会话）：框架层面不需优化（React19+TS+Vite8+Tailwind v4+Express5 对 13K 行单机面板合身），真正缺口在验证层——同日 4 个 UI 缺陷中 2 个（记忆观测台空白页 cbb578f、切页滚动 11df9ba/58707fe）是组件级可测却上线后才被浏览器发现，492 个服务端测试全覆盖仍放过。

## What to build

补组件测试层：vitest + jsdom + @testing-library/react，先钉 App 壳与一个代表页，把「页注册了但渲染数组漏了」「切页滚动不同步」这类缺陷关进 `npm test`。浏览器验证保留给 jsdom 测不了的布局类缺陷（如管线裁切 ee0e679）。

## Acceptance criteria

- [ ] devDeps 增加 jsdom / @testing-library/react（@testing-library/jest-dom 可选），package-lock.json 同步更新
- [ ] vitest 配置按文件类型分流环境：服务端/纯函数测试保持 node（现 492 例运行时长量级不变），仅 `*.test.tsx` 走 jsdom
- [ ] 回归钉 1：App keep-alive 壳——`ALL_PAGES` 中每个页在选中时都渲染出主内容（直接钉 cbb578f：页注册了但 keep-alive 渲染数组漏 `memory-ops` 致整页空白）
- [ ] 回归钉 2：`navigate` 滚动行为——离开页存档 scrollY、切回恢复、首次访问回顶（钉 11df9ba→58707fe 的用户需求反转终态）
- [ ] 冒烟钉 3：任选一个数据页（建议 MemoryOpsPage 或 LocalUsagePage）fetch 注入 fixture → KPI 与表格渲染断言，证明组件测试基建端到端可用
- [ ] 全量 `npm test` 绿（492 + 新增），typecheck 干净，`npm run build` 通过
- [ ] 测试文件放 `tests/`，命名与既有 `*.test.ts` 惯例一致（组件测试用 `.test.tsx`）

## Blocked by

None — can start immediately（P7 CI 建议排在其后，CI 才能第一时间守这批新测试）
