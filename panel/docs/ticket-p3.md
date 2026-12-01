## Parent

#7（SPEC: tdai-panel 本地运维面板，批次 2）

## What to build

厂商管理闭环：增改厂商表单对话框（name/baseUrl/apiKeyEnv/model/models/extra.headers/disableThinking），表单内集成 list-models 拉取可用模型清单辅助选择；每张卡片"测连通"按钮代发 GET /models 显示结果（标注不替代蒸馏验收）。可选增量：layers.l1/l2/l3 分层覆盖图形编辑（开思考时提示 maxTokens≥16384 纪律）。

## Acceptance criteria

- [ ] 表单新增厂商→写 yaml→卡片列表出现；编辑既有厂商→yaml 对应字段更新
- [ ] apiKeyEnv 只存环境变量名：表单不出现、不接受明文 key
- [ ] 表单校验：必填缺失/厂商重名拒绝并提示
- [ ] 测连通显示成功（模型清单）/失败（错误摘要），文案标注"不替代蒸馏验收"
- [ ] list-models 与 MemoryCore 现有脚本同语义（baseUrl+key 从环境变量解析→GET /models→清单），失败不影响表单其他功能
- [ ] （若做 layers 编辑）开思考即提示同步调大该层 maxTokens≥16384，否则 reasoning 烧穿预算致 extracted=0
- [ ] vitest 覆盖增改路径与校验规则（临时 yaml 副本）

## Blocked by

- #9（P2 厂商切换——表单与测连通挂在卡片列表上）
