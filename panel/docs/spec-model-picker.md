## Parent

#7（SPEC: tdai-panel 本地运维面板）——UX 小批次

## What to build

厂商表单（新增/编辑）的模型选择体验：

1. **当前使用模型改组合输入**：`<input list>` + `<datalist>`——下拉提示可选模型（来源=表单"可用模型"字段的解析结果），同时保留自由输入（清单可能过期）。
2. **「拉取最新清单」按钮**：新增后端 `POST /api/models/fetch`（body: baseUrl + apiKeyEnv 名；key 从面板进程 env 解析，零落盘），代发 GET {baseUrl}/models 返回模型清单。表单按钮点击后：成功→自动填充"可用模型"输入框（逗号分隔）并更新 datalist 选项；失败→行内错误摘要。baseUrl/apiKeyEnv 未填时按钮禁用。
3. 既有卡片"测连通"端点（POST /api/providers/:name/test-connection）保留不动，内部与新增端点共享拉取逻辑。

## Acceptance criteria

- [ ] 编辑既有厂商：datalist 下拉展示该厂商 models 清单，选择即填入；仍可手动输入清单外模型
- [ ] 「拉取最新清单」：真实环境 opencode-go 拉取 35 个模型并自动填充；env 缺 key 时行内提示须经理启动器启动
- [ ] 非法 baseUrl（非 http[s]）→ 400
- [ ] vitest 覆盖新端点（成功/缺 key/非法 baseUrl）；全量回归绿
- [ ] key 零落盘零回显纪律不破

## Blocked by

None — can start immediately
