## Parent

#7（SPEC: tdai-panel 本地运维面板）——UX 批次：分层配置编辑

## What to build

1. **PipelineFlow L1 节点补显示模型名**（与 L2/L3 格式一致：`模型 · 思考X · maxTokens`）。
2. **分层配置编辑**：L1/L2/L3 节点可点击（L0 除外）→ 编辑对话框（model datalist 选项=当前厂商 models；maxTokens 数字；思考 checkbox）。开思考而 maxTokens<16384 时显示软警告（handoff 纪律：reasoning 烧穿预算致 extracted=0）。
3. **后端**：`PUT /api/layers/:layer`（layer∈l1|l2|l3，写 yaml llm.layers.lN，三保险同厂商写路径）；`POST /api/gateway/restart`（后台任务+轮询：stop→wait-stopped→launch→wait-healthy，从 switcher 抽取复用）。
4. **生效闭环**：保存提示"需重启生效"，对话框内附「保存并重启」与保存后「立即重启」入口；重启过程状态可见。

## Acceptance criteria

- [ ] L1 节点显示模型名；三层节点点击弹出编辑框且预填当前生效值
- [ ] 保存写入 yaml llm.layers.lN（备份+注释保真+回读校验）；非法 layer 名 400
- [ ] 思考开+maxTokens<16384 显示警告文案
- [ ] 保存后一键重启：轮询至健康，面板与 Gateway 状态可见
- [ ] vitest 覆盖 upsertLayer/端点/重启编排（stub）；全量回归绿

## Blocked by

None — can start immediately
