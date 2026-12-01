## Parent

#7（SPEC: tdai-panel 本地运维面板，批次 2）

## What to build

数据只读视图五个 Tab，各带搜索：L3 画像（persona.md 直读）、L2 场景块（scene_blocks 直读+列表）、L1 记录（Gateway /v2/atomic/search）、L0 对话（Gateway /v2/conversation/search）、未蒸馏（checkpoint 游标对照 L0 文件，逐会话显示"距下轮自动蒸馏还差 N 轮"行动指引）。

## Acceptance criteria

- [ ] 五 Tab 数据与磁盘/Gateway 真实数据抽样核对一致
- [ ] 每个 Tab 搜索可用：磁盘类按内容过滤，Gateway 类走对应 search API；L2/L3 场景块原文可展开阅读
- [ ] 未蒸馏 Tab 逐会话显示未蒸馏条数与"还差 N 轮"（everyNConversations 实时读取）
- [ ] v2 请求带双头（Bearer 任意值 + x-tdai-service-id: default）且绕系统代理；不使用已知失效的 session 过滤字段
- [ ] 只读纪律：数据视图对数据目录零写操作
- [ ] vitest 覆盖：未蒸馏计算（fixture checkpoint + 假 L0 文件树）、门面数据装配（stub Gateway 响应）

## Blocked by

- #8（P1 骨架——只依赖门面，可与 P2/P3 并行）
