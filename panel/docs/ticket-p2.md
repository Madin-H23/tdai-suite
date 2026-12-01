## Parent

#7（SPEC: tdai-panel 本地运维面板，批次 2）

## What to build

核心价值闭环——厂商卡片列表（activeProvider 高亮）+ 两步切换 + 自动验收徽章 + 删除保护：点非活跃卡片→确认对话框明示将改 yaml 哪一行、将重启 Gateway→确认后面板自动完成「写 yaml（备份+注释保真+回读校验）→自动重启（找 8420 PID→Stop-Process→拉起启动脚本→等 /health）→capture→等蒸馏→回读 extracted」，全程页面内完成并以绿/红徽章收尾；失败摘要直接打在卡片上。

## Acceptance criteria

- [ ] 卡片列表展示 yaml 全部 providers 及 activeProvider 高亮
- [ ] 两步切换全流程页面内完成；成功徽章绿（extracted>0）；写 yaml/重启/等待/验收任一步失败徽章红且失败摘要显示在对应卡片
- [ ] yaml 写入三保险：写入前自动备份（带时间戳）、注释保真（Document 模式）、写入后回读 parse 校验，校验失败不落半态
- [ ] 重启自动化有超时上限，期间进度状态可见；停进程走 PowerShell（不用 Git Bash taskkill）；本机请求绕系统代理
- [ ] activeProvider 指向的条目删除被拒并给明确提示
- [ ] 验收流程以 L1 基线增量判定 extracted，不依赖 v2 session 过滤字段（已知失效）
- [ ] vitest 覆盖：切换状态机（stub Gateway 客户端）、yaml 写入三保险（临时副本）、删除保护
- [ ] 批次验收第一程：真实切换 opencode-go → deepseek-official 全流程走通 + 截图留档至项目 docs/

## Blocked by

- #8（P1 骨架）
