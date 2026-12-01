## Parent

#7（SPEC: tdai-panel 本地运维面板，批次 2）

## What to build

面板骨架立起来并打通第一屏总览：打开 `http://127.0.0.1:8460` 即见四个真实数字——Gateway 健康灯（/health 轮询）、当前厂商·模型（读 yaml 的 activeProvider+model）、最近蒸馏 extracted 数、未蒸馏积压量（checkpoint 游标 vs L0 文件）。Node 门面提供对应只读 API；Vite+React18+Tailwind 脚手架可 dev/build/test。

## Acceptance criteria

- [ ] 脚手架就绪，门面只绑 127.0.0.1:8460，dev/build/test 命令可用，git 仓初始化（develop 分支，中文提交）
- [ ] 一屏总览四数字显示真实数据（非 mock）：健康灯随 Gateway 存活变绿/红；厂商·模型与 yaml 当前值一致；extracted 数与未蒸馏积压量与磁盘/检查点数据一致
- [ ] 门面只读 API 有 vitest 覆盖（注入临时 yaml 副本与 fixture checkpoint，绝不触碰真实 yaml）
- [ ] 面板自身配置（端口/yaml 路径/数据目录/Gateway 地址/日志路径）收敛为单一模块，默认值=SPEC §2 实测值，允许环境变量覆盖
- [ ] key 零接触纪律生效：代码与依赖中无任何明文 key

## Blocked by

None — can start immediately
