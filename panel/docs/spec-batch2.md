# SPEC: tdai-panel 本地运维面板（批次 2）

> 对应 handoff: `handoff-tdai-panel-batch23-20260908.md` §3（设计已定稿，本 SPEC 忠实转写，不重开设计讨论）
> 代码位置: `D:\Develop\tdai-panel`（独立目录/独立仓，与 Gateway 仓分离）

## Problem Statement

TDAI Gateway（127.0.0.1:8420）的多厂商 LLM 配置目前只能改 yaml + 手动重启 + 手动验证，蒸馏数据只能翻磁盘文件和 curl API。日常运维（切厂商、看蒸馏进度、排查故障）全程依赖终端，步骤多、易错、无验收闭环。

## Solution

一个只绑 `127.0.0.1:8460` 的本地运维面板（Node 门面 + React 前端），作为 `tdai-gateway.yaml` 的图形编辑器与 Gateway 数据的只读视图。四个 UX 承诺（优先级高于一切）：

1. **一屏总览**：打开即见 4 个数字——Gateway 健康灯 / 当前厂商·模型 / 最近蒸馏 extracted 数 / 未蒸馏积压量
2. **全程零终端**：切换、重启、验收、排错全在页面内；失败摘要直接打在卡片徽章上，日志尾部是折叠的二级信息
3. **验收自动化**：切换后自动 capture→等蒸馏→回读 extracted，徽章绿/红是流程一部分
4. **未蒸馏页给行动指引**：显示"距下轮自动蒸馏还差 N 轮"（everyN=5 实时进度）

## User Stories

1. 作为运维者，我打开面板第一屏就看到 Gateway 健康灯、当前厂商·模型、最近蒸馏 extracted 数、未蒸馏积压量四个数字，以便 3 秒内判断系统状态。
2. 作为运维者，我在厂商卡片列表中看到所有已配置厂商且 activeProvider 高亮，以便一眼知道当前生效厂商。
3. 作为运维者，我点击非活跃厂商卡片后看到确认对话框，明示将改 yaml 哪一行、将重启 Gateway，以便确认后才真正切换。
4. 作为运维者，切换确认后面板自动完成：写 yaml → 重启 Gateway → capture → 等蒸馏 → 回读 extracted，并给出绿/红徽章，以便我无需任何终端操作即完成带验收的切换。
5. 作为运维者，验收失败时徽章变红并在卡片上显示失败摘要（含日志尾部链接），以便快速定位原因。
6. 作为运维者，我无法删除 activeProvider 指向的厂商条目（删除保护），以便系统不会进入无生效厂商状态。
7. 作为运维者，我通过表单对话框新增/修改厂商条目（name/baseUrl/apiKeyEnv/model/models/extra），以便不改 yaml 文本也能维护厂商。
8. 作为运维者，我在每张厂商卡片上点"测连通"按钮，面板代发 GET /models 并显示结果，以便快速判断该厂商可达（不替代蒸馏验收）。
9. 作为运维者，我点重启按钮后面板自动执行"找 8420 PID → 停进程 → 拉起启动脚本 → 等健康"，以便零终端重启。
10. 作为运维者，我在数据视图的五个 Tab（L3 画像 / L2 场景块 / L1 记录 / L0 对话 / 未蒸馏）中各自搜索与浏览，以便排查记忆数据问题。
11. 作为运维者，未蒸馏 Tab 显示每个会话"距下轮自动蒸馏还差 N 轮"（基于 everyNConversations 与 checkpoint 游标），以便知道何时会被蒸馏。
12. 作为运维者，我在健康页看到 /health 轮询结果与 gateway.out / gateway.err 的尾部（折叠的二级信息），以便排错不用开终端。
13. 作为运维者，面板支持深浅色主题，以便长时间使用舒适。
14. 作为运维者，任何面板操作失败时错误直达对应卡片（而非全局报错），以便失败影响范围一目了然。
15. 作为运维者（可选增量），我以图形方式编辑 layers.l1/l2/l3 分层覆盖（model/maxTokens/disableThinking），以便低频操作也有界面兜底。

## Implementation Decisions

- **技术栈**: Vite + React 18 + Tailwind；Node 门面（后端 API 服务，框架选型在票内定，倾向 Express）；前端薄 UI、逻辑下沉门面。只绑 `127.0.0.1:8460`，手动启动，不进自启不进例行。
- **yaml 唯一事实源**: 面板不建自己的库、不存任何配置。所有读写直接作用于 `D:\develop\TencentDB-Agent-Memory\repo\MemoryCore\tdai-gateway.yaml`。
- **yaml 写入保真**: 使用 `yaml` npm 包 Document 模式（注释保真）读写；写入前自动备份为 `tdai-gateway.yaml.bak-<时间戳>`；写入后回读 parse 校验成功才算写成功（改配置先备份→修改→校验）。
- **key 威胁模型**: 面板代码不读、不存、不传输任何 key；只处理 yaml 中的 `apiKeyEnv` 环境变量名。重启复用现有 `start-gateway-hidden.bat`（key 注入点不变，真值不落 git/文档）。
- **重启自动化**: `netstat` 找 8420 监听 PID → PowerShell `Stop-Process`（Git Bash taskkill 不可靠）→ 拉起 `start-gateway-hidden.bat` → 轮询 `/health` 直到恢复或超时（超时给红徽章）。
- **Gateway 数据面调用**: `/v2/*` 请求必带双头 `Authorization: Bearer <任意值>` + `x-tdai-service-id: default`；本机 curl/请求须绕过系统代理（`--noproxy '*'` / Node 侧禁用代理 env）。
- **验收自动化流程**: 记录 capture 前 L1 基线（checkpoint 游标或 /v2/atomic 计数）→ POST /capture → 轮询至 L1 extracted 增量 >0 或超时。**不依赖 v2 API 的 session 过滤字段**（已知静默失效，曾有误删事故）。
- **未蒸馏计算**: 读 checkpoint.json（`CheckpointManager` 的 PipelineSessionState，每 session 的 L0 游标为 epoch ms）+ 扫描数据目录 `conversations/`；游标后的 L0 = 未蒸馏（精确值）；结合 `memory.pipeline.everyNConversations`（当前 5）换算"还差 N 轮"。
- **数据视图读取策略**: L3 画像/scene_blocks、L0 conversations、checkpoint.json 磁盘直读；L1/L0 搜索走 Gateway `/v2/conversation/search`、`/v2/atomic/search`、`/v2/scenario/ls|read`。
- **面板自身配置**: 端口 8460、yaml 路径、数据目录、Gateway 地址、日志路径等收敛为单一常量/配置模块，默认值即本机实测值（handoff §2），允许环境变量覆盖（如 TDAI_GATEWAY_CONFIG 已存在则优先）。
- **参照 CC Switch 的移植边界**: 移植卡片列表/两步切换/删除保护/增改表单/深浅色/测连通；明确不移植本地代理、故障转移、熔断、热切、托盘秒切、多 app_type 同步、50+ 预设模板、SQLite 存储。

## Testing Decisions

- **唯一测试 seam: Node 门面 HTTP API**。vitest + supertest 打门面路由，通过依赖注入三个边界：yaml 文件路径、数据目录路径、Gateway 进程/健康操作句柄（可 stub）。前端保持薄 UI，不单独建前端测试 seam。
- **yaml 读写测试**: 用含中文注释的 yaml 样例副本断言——写入后注释保真、备份文件生成、回读 parse 成功、activeProvider 等目标字段正确变更。**测试绝不触碰真实 tdai-gateway.yaml**（只操作临时目录副本）。
- **未蒸馏计算测试**: 构造 fixture checkpoint.json + 假 L0 文件树，断言积压量与"还差 N 轮"换算正确。
- **验收流程测试**: 注入假 Gateway 客户端（capture / 计数 stub），断言绿/红判定与超时行为。
- **测试 prior art**: `repo/MemoryCore/src/gateway/config.llm.test.ts`（vitest，9/9）。MemoryCore 无 tsconfig、tsx 直跑，类型正确性靠运行时验收 + vitest；tdai-panel 有自己的 tsconfig，不受此限制。
- **批次验收（人工 + 自动混合）**: 真实切一次 opencode-go ↔ deepseek-official 全流程走通 + 截图留档（handoff §3.5 批次验收条款）。

## Out of Scope

- 批次 3 内容：开源发布（MIT 仓/README/动图/git 历史规范化/协议合规评审）、上游 PR、面试叙事包。
- Gateway 侧任何代码改动（面板之外一行代码不加）。
- CC Switch 明确不移植清单（本地代理/故障转移/熔断/热切/托盘/多 app_type/预设模板/SQLite）。
- embedding/向量搜索相关视图。
- 场景块健康巡检（handoff §6 观察期后再议）。

## Further Notes

- 关键坑位已固化进实现决策（代理绕过、PowerShell 停进程、session 过滤失效、日志文件名 gateway.out/.err 无 .log）。
- 蒸馏预算纪律：开思考必须同步 maxTokens≥16384；面板 layers 编辑（若做）须对此给提示。
- 所有提交/issue 一律中文（09-08 纪律，个人仓+公司仓双适用）。
