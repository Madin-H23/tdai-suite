## Parent

#7（SPEC: tdai-panel 本地运维面板，批次 2）——体验优化小批次

## What to build

日常使用体验四项优化：

1. **一键启动**：`start-panel.bat` 增强为"探活拉起+自动开浏览器"——探 8460（面板）未监听则用仓库本地 `node_modules\.bin\tsx.cmd` 后台拉起（替代 npx 提速）；探 8420（Gateway）未监听则经 PowerShell Start-Process 拉起官方 bat；最后自动打开浏览器到面板页。env 注入逻辑保留。桌面创建快捷方式指向该 bat。
2. **总览卡片可点击**：最近蒸馏卡片 → 跳「最近蒸馏」Tab；未蒸馏积压卡片 → 跳「未蒸馏」Tab；健康灯卡片 → 展开gateway.err 日志。tab 状态提升至 App 受控。
3. **Tab 刷新按钮**：六个数据 Tab 各自支持手动刷新（重新拉取列表/明细），解决"列表加载后不更新"。
4. **立即触发蒸馏按钮**：后端新增 `POST /api/distill/trigger`（后台任务+轮询模式，复用 runAcceptance，不切厂商）；前端放「未蒸馏」Tab 顶部，触发后轮询显示 extracted 结果。

## Acceptance criteria

- [ ] 桌面快捷方式双击 ≤5s 内浏览器打开面板（服务已跑时直接打开；未跑时先拉起再打开）；重复双击不产生第二个服务实例
- [ ] 8460/8420 任一未监听时双击快捷方式能自动拉起对应服务
- [ ] 总览三张卡片点击后视图正确切换（最近蒸馏/未蒸馏 Tab、err 日志展开）
- [ ] 六个 Tab 刷新按钮各自可用，蒸馏完成后点刷新可见新数据
- [ ] 「立即触发蒸馏」：点击后显示进行中，蒸馏完成显示 extracted 数；不改变 activeProvider
- [ ] vitest 覆盖新增后端端点；全量回归绿；tsc/build 通过

## Blocked by

None — can start immediately
