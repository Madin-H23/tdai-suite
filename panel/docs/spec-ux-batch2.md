## Parent

#7（SPEC: tdai-panel 本地运维面板）——UX 批次二（#13 续）

## What to build

1. **未蒸馏进度可视化**：未蒸馏 Tab 每个会话卡片加 `pending/everyN` 进度条（`min(pending/everyN,1)` 填充；达 100% 即已达标显示绿色），保留"还差 N 轮"文字。
2. **yaml 备份管理**：后端 `GET /api/backups`（列出 yaml 同目录下 `tdai-gateway.yaml.bak-<ts>` 文件：名称/大小/mtime，时间倒序）与 `DELETE /api/backups`（保留最近 N 个，默认 3）及 `DELETE /api/backups/:name`（删单个，仅接受严格匹配 `tdai-gateway.yaml.bak-<数字>` 的文件名，杜绝路径注入）。前端：厂商区块标题右侧「备份管理」按钮展开面板——列表（时间北京时间到秒）+「清理（保留最近 3 个）」+ 单个删除。

## Acceptance criteria

- [ ] 未蒸馏 Tab 每会话显示进度条，pending≥everyN 时满格绿色
- [ ] GET /api/backups 只列出严格匹配 `tdai-gateway.yaml.bak-<数字>` 的文件，倒序；其他文件（含 yaml 本体）不受影响
- [ ] 清理保留最近 3 个（默认），单个删除仅限合法文件名，非法名 400
- [ ] vitest 覆盖列表/清理/单删/非法名拒绝；全量回归绿

## Blocked by

None — can start immediately
