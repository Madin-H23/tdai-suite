## Parent

#7（SPEC: tdai-panel 本地运维面板）——设计优化批次（frontend-design）

## What to build

前端视觉与交互全面升级为「观测仪器面板」设计语言（零后端改动、零逻辑改动）：

1. **设计 token 化**：index.css 用 Tailwind v4 `@theme inline` + CSS 变量定义双主题色板（深色仪器 `#0A0F1E` 底/磷光青 `#3EE6C1` 强调；浅色图纸 `#F4F7FB`/teal-700），组件删除散落的 dark: 前缀改用语义 token 类。
2. **Signature：蒸馏管线流**——替换现行配置条：L0→L1→L2→L3 四节点连接线 + 流动数据点动画（`prefers-reduced-motion` 时静止），每节点显示该层模型·思考·maxTokens，数据沿用 /api/config。
3. **总览卡片仪器读数化**：大号 mono 数字 + mono uppercase 铭牌标签 + 状态色 ring，hover 抬升微交互，保留点击直达。
4. **全局排版与动效**：mono 用于数字/时间戳/标签；统一 transition；骨架/空态统一样式；键盘焦点可见。
5. 覆盖面：App.tsx / DataTabs.tsx / ProviderForm.tsx / index.css。

## Acceptance criteria

- [ ] 深浅双主题截图对比（改前 vs 改后各留档）
- [ ] 正文对比度 ≥4.5:1；键盘 Tab 焦点环可见；`prefers-reduced-motion` 下无动画
- [ ] 管线流组件在双主题下正确渲染且显示三层真实参数
- [ ] 逻辑零改动：vitest 71/71 全绿；tsc/build 通过
- [ ] 交互流畅：卡片 hover/过渡/进度条动画无跳变

## Blocked by

None — can start immediately
