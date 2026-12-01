---
类型: 能力台账
覆盖: tdai-panel（面板） + MemoryCore v3-wt（网关）
目的: 迁移/维护时不漏功能、可逐条核验
最近核验: 2026-10-20
---

# TDAI 能力台账（Capability Ledger）

> **这份文件解决什么问题**：上一次 v2→v3 迁移漏了功能（面板的 4 条路径仍指 v2、切厂商后各层模型残留、
> yaml 注释与现实漂移、厂商目录 override 被清空），根因不是"忘了"，而是**没有一份能逐条对账的清单**——
> 全凭记忆与"感觉"迁移，漏项在几周后才暴露。
>
> 本台账 = ①**能力清单**（系统到底有什么）＋ ②**迁移程序**（照着做就不漏）＋ ③**踩坑四段式**（错了怎么修）。
> 底部「机器清单」由脚本从代码反向盘点生成，**可被 `--check` 校验是否过期**——这是防"文档烂掉"的关键。

## 0. 怎么用

| 场景 | 动作 |
|---|---|
| 迁移 / 大改前 | ① 先做**反向盘点**（§3.1），把旧版能力逐条写进矩阵；② 逐条实现并核验（§3.2）；③ 收口（§3.3） |
| 日常改功能 | 同一批改动里更新矩阵对应行的「状态 / 证据」，并刷新机器清单；**漏了会被 `npm run gen:inventory:coverage` 点名** |
| 每月体检 | `node scripts/gen-capability-inventory.mjs --check`（清单过期则 exit 1）+ 人工过一遍矩阵里所有 🟡/🚫 |
| 交接给别人 | 本文件 + `docs/spec-*.md`（设计意图）+ `docs/ticket-*.md`（任务切片）一起给 |

**路径约定**（避免写真机绝对路径）：`<panel>` = 面板仓；`<MemoryCore>` = 网关 v3 工作副本；`<data>` = TDAI 数据根目录。

### 新增能力时，矩阵里写一行（照抄这个格式）

```
| 能力名（一句话） | `代码位置` 或 `/api/xxx` | ✅ | 可执行的核验动作（接口返回什么/页面显示什么） | `提交号` |
```

**三类检查配合**（都在 `scripts/gen-capability-inventory.mjs`）：

| 命令 | 回答什么问题 | 失败时 |
|---|---|---|
| `npm run gen:inventory` | 台账里的机器清单（路由/标签页/yaml 键）是什么 | 就地刷新 |
| `npm run gen:inventory:check` | 机器清单是否已过期 | exit 1，提示刷新 |
| `npm run gen:inventory:coverage` | **代码里新增的路由/标签页，矩阵里有没有登记** | 列出「未登记项」清单 |

> 第三条就是「改功能顺手更新矩阵」这条规矩的**执行版**：不再靠记性，改完跑一次，
> 没登记的会被点名；把那一行补进 §2 即可消音。

## 1. 状态词表（判定口径统一，不许自创词）

| 状态 | 含义 | 判定要求 |
|---|---|---|
| ✅ 已实现 | 当前版本具备该能力 | 必须能说出**怎么验**（接口/页面/命令 + 期望值） |
| 🟡 差异 | 有，但与旧版行为不同 | 必须写清差异点与是否可接受 |
| ❌ 缺失 | 旧版有、新版没有 | 必须写：何时补 / 为何不补 |
| 🚫 不适用 | 新架构下无此概念 | 必须写**理由**（如"v3 单厂商 yaml 无 providers[]"），不许留空 |
| ⏳ 待做 | 已立项未完成 | 必须写关联任务/提交 |

> 铁律：**矩阵里不允许出现没有「核验方式」的 ✅ 行**。写不出怎么验 = 其实没验过 = 按 ❌ 记。
>
> **证据列口径**：`面板:提交号` / `网关:提交号`（跨仓必须标仓库），且该提交号必须能在对应仓
> `git log` 里查到；查不到的一律视为**悬空证据**，按 ❌ 记。维护台账时用
> `git log --oneline | grep -i "<关键词>"` 现场核，不要凭印象写。

## 2. 能力矩阵

### 2.1 面板 · 运维总览

| 能力 | 位置 | 状态 | 核验方式 | 证据 |
|---|---|---|---|---|
| 总览四卡（网关健康/当前厂商·模型/最近蒸馏/未蒸馏积压） | `src/pages/OverviewPage.tsx`、`GET /api/overview`、`GET /api/config` | ✅ | 打开总览页，四个数字与 `/api/health`、yaml `llm` 块、checkpoint 对得上 | `672f444` 等 |
| 控制台口令登录与角色分级（admin/游客） | `/api/auth/login`、`/api/auth/logout`、`/api/auth/me`、`/api/auth/token` | ✅ | 未登录时只读白名单可用；登录后显示「退出/改口令」 | `672f444` |
| 厂商 key 写入启动件（面板不落 key 值） | `POST /api/keys` | ✅ | 厂商表单填 key → 启动件出现对应 `set "TDAI_KEY_*"` 行 → 重启后生效 | `672f444` |
| 蒸馏管线图 + 层参数入口 | `src/PipelineFlow.tsx` | ✅ | 改层参数 → yaml 变更 → 重启后启动锚点打印生效值 | `f554186` |
| 面板/网关版本号 | VENDORS 卡、`/api/version` | ✅ | 卡上能看到面板与网关版本 | `672f444` |
| 立即触发蒸馏 | `POST /api/distill/trigger`、`GET /api/distill/:id` | ✅ | 点「立即蒸馏」→ 轮询出 extracted 数，且**不切厂商** | `502bab6` |
| 手动排空 L1 积压 | `POST /api/data/drain-l1` | ✅ | 未蒸馏页点排空 → 游标推进、积压下降 | 面板:`1370e04`（入口）+ 网关:`d239d6b`（端点） |
| 网关重启（面板代拉起） | `POST /api/gateway/restart`、`GET /api/gateway/restart/:id` | ✅ | 点重启 → 端口 8420 重新监听、锚点重打 | `672f444` |
| 切换/重启任务进度轮询 | `/api/switches/:id` | ✅ | 切换后轮询该 id 拿到 ok/失败原因，不靠轮询端口猜 | `672f444` |
| yaml 备份列表/清理 | `GET /api/backups`、`DELETE /api/backups/:name` | ✅ | 备份卡列出 `.bak` 文件，可删（保留最近 3） | 面板:`502bab6` |
| 网关日志查看（out/err） | `/api/logs/:kind` | ✅ | 日志卡能翻 out/err 尾部 | `672f444` |
| 密钥零过面板 | 全链路 | ✅ | 代码与依赖里无明文 key；面板只存"环境变量名" | 全程纪律 |

### 2.2 面板 · 厂商与切换

| 能力 | 位置 | 状态 | 核验方式 | 证据 |
|---|---|---|---|---|
| 厂商目录（内置 5 家 + 自定义条目） | `/api/llm/catalog` | ✅ | 目录列出 opencode-go / zhipu-free / 智谱 coding plan / deepseek-official / OpenRouter | `6edf994` |
| 目录条目编辑（**非生效条目也能编**） | `PUT /api/llm/catalog/:name` | ✅ | 编一条非生效条目 → 目录回显新值；在役值不变 | `6edf994` |
| 在役参数编辑（模型/键/请求头/并发） | `PUT /api/llm/current` | ✅ | 改在役模型 → yaml `llm.model` 变更 → 重启锚点一致 | `672f444` |
| 一键切换厂商（写 llm 块 + 重启） | `POST /api/llm/switch` | ✅ | 切厂商 → yaml **六字段**变更（baseUrl/apiKey/model/providerLabel/headers/maxConcurrency）→ 锚点 `model=`/`provider=` 变 | 面板:`6d91dcc`（引入）+ `541ee41`（清层 model 修复） |
| 切换后**自动清空各层 model 覆盖** | 同上（`clearLayerModels`） | ✅ | 切换后 `llm.layers.lN.model` 键消失（旧厂商模型名必 400） | `541ee41` |
| 按厂商并发上限 | 目录条目 `maxConcurrency` → yaml `llm.maxConcurrency` | ✅ | 编辑条目并发=4 → 切换后 yaml 为 4 → 锚点 `maxConcurrency=4` | `b64519e` |
| 测连通 + 拉取模型清单 | `POST /api/providers/:name/test-connection`、`POST /api/llm/test`、`POST /api/models/fetch` | ✅ | 测连通返回"连通正常 · 模型 N 个"，清单落目录 | `672f444` |
| v2 形态 provider 启用 / 预览 | `POST /api/providers/:name/activate`、`GET /api/providers/:name/preview` | 🚫 | v3 单厂商 yaml 无 providers[] 数组；这两个接口在 v3 形态返回带操作指引的 404（非静默空响应） | 架构决定 |
| 层参数编辑（分层模型/超时/预算/思考等级） | `PUT /api/layers/:layer` | ✅ | 改 l2 超时 → yaml 变更；并发编辑互斥 409 | `3bc0a12`、`f554186` |
| 思考等级六档（默认/关闭/开/低/高/最高） | `src/lib/thinking.ts` + 网关 `thinkingLevel` | ✅ | 层编辑芯片选择器 → yaml `thinkingLevel` → 启动锚点打印 `thinkingLevel=` | 面板:`f554186` + 网关:`a5e70a3` |
| v2 形态 `providers[]` 管理 UI | — | 🚫 | v3 是**单厂商 yaml**，无 providers[] 数组；面板改为「目录 + 在役」双卡，切换即改写 llm 块 | 架构决定（方案 1） |

### 2.3 面板 · 记忆数据视图

| 能力 | 位置 | 状态 | 核验方式 | 证据 |
|---|---|---|---|---|
| L3 画像 / L2 场景块 / L1 记录 / L0 对话 四个视图 | `src/DataTabs.tsx`、`GET /api/data/persona`、`GET /api/data/scenes`、`POST /api/data/l0-list`、`POST /api/data/l1-list` | ✅ | 四个 tab 都能出真实数据（非 mock） | `672f444` |
| **时间口径统一（内容里的 UTC 标记按北京时间显示）** | `src/lib/scene.ts`（`utcMarkersToBj`）、`src/time.ts`（`yearOf`）、`src/DataTabs.tsx` | ✅ | 覆盖 **L2 场景块 / L3 画像 / L1 记录 / L0 对话** 四视图：三种形态（带年月日 `2026-09-20 06:19Z` 与 ISO T 形、不带年的 `10-23 06:21Z`、独立时分 `01:51Z`）都转北京；行头 title 标「原始 UTC：…」；**存储保持 UTC 不动**（只改显示层）；裸时间/无 Z、markdown 围栏与行内代码段、非法月日一律不动；单测 15 例（含跨年、非法值、幂等） | `d1e9973`、`8ed132d` |
| 最近蒸馏产出明细 | `/api/data/last-distill-items` | ✅ | 总览「最近蒸馏」卡点开 → 列出该轮产出条目 | `672f444` |
| 未蒸馏积压（逐会话 + 逐行 + 排空） | `/api/data/pending-detail` | ✅ | 页上能按会话看积压行与 sid | `49ec055` |
| 蒸馏记录（轮次 + 分层错误 + worker 计数） | `/api/data/distill-rounds` | ✅ | 轮次表 10 行；**层错误区 L1/L2/L3 三列**（失败尝试数 + 死信数 + 最近条目），死信分「本次启动/历史残留」；**层错误区＝整幅分层（L1/L2/L3 上下堆叠）＋单一有界滚动区（max-h 340px）**，每行占满整幅（归属不折行），残留收在底部独立折叠区并按层分组（展开不动页面下边界、不把别层挤出视野）；**错误卡沿用旧死信卡的红框**；**层错误三层的错误文案均中文化**（2026-10-22 用户报「L3 中的报错信息没有进行翻译」）：L1/L2 的失败消息本就带原因族（连接失败/超时/端点不可用…）⇒ 直接命中 `deadErrorLabel` 的中文族；**L3 此前整条是英文**（`[L3] Persona generation failed (scope=…)`，且网关侧不把原因带进任务消息 ⇒ 既无原因也无中文），现两侧同修：网关 `2cabd62` 让 L3 失败消息带真实原因（≤300 字、含 model=/provider= 归属后缀），面板 `DEAD_ERROR_CN` 增兜底条「L3 画像生成失败」（**置于族表末尾**：含已知原因族的消息优先按原因翻译，不被兜底遮住）。（bg-alert-soft/40 + ring-alert/30）——卡内确有错误内容（当前失败/死信，或残留里有死信）才红，全空时保持中性避免「假红」 | `efead0b`、`502bab6` |
| **分层错误报告（L2/L3 可见性）**：层错误区按 L1/L2/L3 分列 | `server/distill.ts`（`parseRecentRounds` → `layerErrors`）、`src/DataTabs.tsx`（`RoundsTab`） | ✅ | 此前死信只解析 `task_type==='L1'`，L2/L3 失败与死信面板完全不可见（worker 计数是跨层全局数）；现按层归集：失败尝试（worker `Task failed (retry N/M)` 行，消息头部带层标记）+ 死信（转储块 `task_type` + `Dead letter: <层>` 行）。**行形态（2026-10-21 用户反馈「超出的信息写到第二行」后）**＝首行：会话 · 来源 + 时间 · 重试 N（标题过长自然换行，**不再裁切**）；次行：**(厂商: 模型) 整段** + 错误正文（红）——旧实现把三者拼进一个 truncate 的 span，标题一长就整串被裁，被裁掉的正是 (厂商: 模型) 的尾巴（截图里 `minimax…`）；厂商:模型取失败消息尾部 `(model=…, provider=…)` 后缀，**必须在 160 字符截断前提取**；2026-10-21 后缀再带可选第三段 `session=<出错会话>`（L1 逐 sid 分组、L2 任务按 sid 排 ⇒ 能答「哪个会话的记录出错」；L3 按画像 profile 生成、无会话这层），面板 PM_SUFFIX_RE 同步扩展为三段式、两段式旧消息仍兼容（否则长消息如 Connect Timeout 带地址列表会截掉后缀、归属丢失——2026-10-21 用户报「显示厂商和模型的功能没了」） | `a1d2789`（层错误区）、`9110b10`（网关：L2/L3 归属后缀）、面板提交「修复层错误区的厂商:模型归属丢失」 |
| **来源标注（ZCode / DSH）**：蒸馏记录 / 最近蒸馏 / L0 / L1 | `server/sessionSource.ts` | ✅ | 四个视图均见来源徽标（**品红=ZCode**（10-22 `bee74fd` 起，原青色，取偏紫品红避免与错误 rose 撞色），蓝=DSH） | `44042c9`、`45bb271`、`daa4e31`、`bee74fd` |
| **判定审计页签（误合观测前端化，票13）**：合并/更新决策流水 + 拦截/异常事件 + 今日/累计 KPI | `server/decisionAudit.ts`（`parseDecisionAudit`/`readDecisionAudit`）、`src/DataTabs.tsx`（`DecisionAuditTab`）、`GET /api/data/decision-audit`、`POST /api/data/l1-by-ids`、`server/dataView.ts`（`readL1ByIds`） | ✅ | 「判定审计」页签在位：①决策流水行（北京时间 · action 徽标 merge=蓝/update=青 · 新记录 id → 被合并目标 ids · 来源徽标）点击展开**新旧原文并排对比**（新记录=record_id 查 records 记录流最新版本；目标查不到标「已合并删除·待快照回查」——快照回查待票12 审计快照接入，UI 占位已留）；②fallback 免检（WARN 锚点）>0 时 KPI 标红告警；指纹同文拦截流水可展开看被拦截/孪生记录；③KPI＝今日/累计 × merge/update/fallback/指纹拦截 四组（**今日按北京时区日历日归一**）；④口径注明「自日志轮转点起 N 条」（只读当前 gateway.out/.err 尾部窗口、不跨轮转拼接）；⑤审计结果字段 `audit` 结构预留不渲染（票12 落盘后接入）；⑥畸形锚点行（缺字段/action=store/非数字 contentLen）静默跳过不崩——解析/KPI/端点 14 例单测钉住 | 票13（2026-10-24 本批改动，commit 待主会话审查后落） |
| 会话名（ZCode 库 title + L0 首条用户消息兜底） | `server/sessionTitles.ts`、`sessionSource.ts`、`POST /api/data/l0-search`、`POST /api/data/l1-search` | ✅ | DSH 会话不再显示裸 session-id | `44042c9` |
| 本地用量（窗口切换 + 刷新按钮） | `/api/quota/local` | ✅ | 切 1/7/30/全期 → 数字变化；点 ↻ 重读；**供应商列显示名**：读 ZCode **两个**来源——①`provider_config.json` 的 `config.providerConfigRules.providerRules[]`（providerId→providerName，**显示名权威来源**：StepFun-1/2、OpenCode Zen Free 等只登记在此）②`config.json` 的 provider 字典；`account:bigmodel-*` 是账户 id（providerName 为 null）走静态兜底表（个人 Coding Plan / Coding Plan / 闲时计划 / 高速卡）。2026-10-22 修：此前只读 ② ⇒ 表里 provider 显示成裸 id（`new-provider-2`/`zen-free-relay` 等 5 行）；纯函数 `parseProviderNames`/`providerDisplayName` + 9 例单测；**「全期合计」口径**＝库内全量（`startMs=0` 不加时间过滤、只计 `status='completed'`），但 ZCode 用量记录自 2026-09-22 上线才落数据 ⇒ 覆盖区间＝自 2026-09-22 起（本表只记 ZCode 客户端自己的请求，网关/DSH 不在内）；**用户 2026-10-22 定：标签不改**——用时长起来后「全期」自然名副其实 | `0ba9abe`、面板提交「补 provider 名称映射」 |

### 2.4 面板 · 厂商额度

| 能力 | 位置 | 状态 | 核验方式 | 证据 |
|---|---|---|---|---|
| 23 家厂商额度适配器 | `server/quota/providers/`、`GET /api/quota/providers` | ✅ | 额度页逐家点「查询额度」 | 面板:`772e58f`（23 家适配器）· `dc1138c`（resetAt 口径归一） |
| 额度窗口快照（多端总览同源） | `/api/quota/snapshot` | ✅ | 查询成功后总览卡显示该厂商窗口 | `dc1138c` |
| 凭证双通道（本机 localStorage / 服务端 keyStore） | `server/quota/keyStore.ts`、`GET /api/quota/keys`、`PUT /api/quota/keys/:providerId`、`DELETE /api/quota/keys/:providerId` | ✅ | 「保存到本机」与「存服务端」分别落位 | `dc1138c` |
| **认证失败兜底**（本机副本失效 → 改用服务端已存凭证） | `server/quota/authFallback.ts`、`POST /api/quota/query` | ✅ | 往本机塞失效 key → 点查询 → 仍成功且本机副本被清 | `9a50886` |
| 工作区用量聚合 | `GET /api/quota/local/workspace` | ✅ | 取工作区维度用量汇总 | 面板:`dc1138c` |
| 脚本出口只读 token | `/api/quota/summary` | ✅ | 带只读 token 取汇总（不回显凭据） | 面板:`dc1138c` |

### 2.5 网关 · 蒸馏管线（`<MemoryCore>`）

| 能力 | 位置 | 状态 | 核验方式 | 证据 |
|---|---|---|---|---|
| L1 原子记忆抽取 | `src/core/conversation/` | ✅ | 轮次 `extracted/stored` 非零且入库中文正常 | 基线能力 |
| L2 场景块合成（含合并软删除 `[DELETED]`） | `src/core/scene/scene-extractor.ts` | ✅ | 场景块新增/合并后旧文件被清理 | 基线能力 |
| L3 人设合成（persona） | `src/core/persona/` | ✅ | persona.md 更新时间随轮次推进 | 基线能力 |
| 查重 fail-closed + 指纹兜底 + lexical 重排 | `memory.extraction` | ✅ | 同文不入库；指纹命中跳过有日志锚点 | 网关:`111c3b7`（fail-closed）· `0acac07`（指纹兜底）· `9a24f1c`（lexical 重排） |
| 并发闸门（按 baseUrl 分桶）+ 硬期限 + 限流退避 | `llm.maxConcurrency` / `callDeadlineMs` | ✅ | 锚点打印并发与期限；超限走退避不丢数据 | `1765221` |
| 分层模型与思考等级 | `llm.layers.lN` | ✅ | 锚点逐层打印 model/思考等级 | `5e23941`、`a5e70a3` |
| 上游 400 兜底（thinking 参数被拒 → 剥离重试） | `src/adapters/standalone/llm-runner.ts` | ✅ | MiniMax 400 消失且抽取照常 | `d07e0a6` |

### 2.6 网关 · 存储与召回

| 能力 | 位置 | 状态 | 核验方式 | 证据 |
|---|---|---|---|---|
| sqlite + FTS5 关键词召回 | `storeBackend: sqlite` | ✅ | `/recall` 命中且排序稳定 | 基线能力 |
| 向量库（embedding 可选） | `memory.embedding` | 🟡 | 当前 `embeddingService=UNAVAILABLE`（无 key），向量检索退化到关键词 | 已知边界 |
| 场景上限（当前 15 = 上游默认）+ 超限预警与强制合并 | `memory.persona.maxScenes` | ✅ | 场景数逼近上限时上游触发黄/红预警与拒绝新建 | 网关:`d470e63`（20→15 回落：调到 20 会绕过上游三级预警，场景块体积无阻膨胀）；代码缺省亦为 15 |

| 中转服务（relay）启停 | `GET /api/relays`、`POST /api/relays/:id/start`、`POST /api/relays/:id/stop` | ✅ | 面板「免费中转」页启停某个中转 → 端口监听变化 | 面板:`672f444` |

### 2.7 面板 · 维护与迁移机制

| 能力 | 位置 | 状态 | 核验方式 | 证据 |
|---|---|---|---|---|
| 能力台账（能力矩阵 + 迁移程序 + 踩坑四段式） | `docs/CAPABILITIES.md` | ✅ | 新人按 §3.1 反向盘点能复现一次迁移清单 | `90c64d4` |
| 机器清单反向盘点（路由/标签页/yaml 能力键） | `scripts/gen-capability-inventory.mjs` | ✅ | `npm run gen:inventory` 后台账底部清单随代码变 | `90c64d4` |
| 清单漂移检测（`--check` 过期即 exit 1） | 同上 | ✅ | 塞一条假路由 → check 报过期退出 1；还原 → 通过 | `90c64d4` |
| **矩阵登记覆盖率体检**（代码有、矩阵没登记 → 点名） | 同上 `--coverage` | ✅ | `npm run gen:inventory:coverage` 输出未登记项清单 | 见下条提交 |

## 3. 迁移程序（把漏项概率压到最低，而不是保证为零）

### 3.1 反向盘点（**不许靠记忆**）

迁移前先产出旧版的**四张清单**，逐条落进矩阵（这一步是防漏的全部关键）：

1. **UI 入口**：把旧版每个页面/卡片/按钮/开关列出来（截图 + 清单）——用户看得见的才算能力。
2. **HTTP 路由**：旧版所有对外接口。
3. **配置键**：旧版 yaml 的全部键（尤其"看起来没用但影响行为"的，如 `callDeadlineMs`、`dedupFailFast`）。
4. **副作用**：旧版做了但没有 UI 的事（启动脚本注入的 env、后台清理、日志轮转）。

> 经验：第 3、4 类最容易漏。v2→v3 漏的"关思考三态""排空端点""指纹兜底"全属此类。

### 3.2 逐条实现与核验

- 每条能力单独改、单独验，**不合并成一个大提交**（合并后无法定位哪条没验）。
- 每条落地后立刻在矩阵里更新：状态 + 证据（提交号 + 日期）+ 核验方式。
- 核验方式必须是**可执行动作**：接口返回什么、页面显示什么、命令输出什么、截图。
  不接受"看代码觉得对"。

### 3.3 基线对账（**唯一能发现「旧版有、新版没有」的检查**）

本节 3.1/3.2 全是**流程**，靠人执行就会漏；工具侧唯一能机器判定"旧版有、新版没有"的
是**基线对账**：

```bash
# 迁移前：把当前（旧版）清单存成基线
node scripts/gen-capability-inventory.mjs            # 刷新台账清单
cp docs/CAPABILITIES.md docs/inventory-baseline.md   # 或把清单段单独存成基线文件

# 迁移后：与基线逐条对账 —— 少一条就 exit 1
node scripts/gen-capability-inventory.mjs --baseline docs/inventory-baseline.md
```

> 诚实边界：**基线只覆盖"机器可盘点"的两类（HTTP 路由、UI 数据视图）**；
> 配置键、副作用（启动脚本注入、后台清理）、按钮级动作仍靠 3.1 的人工四清单。
> 所以本节标题不写"保证不漏"——机器能保证的只有路由与视图两类。

### 3.4 收口（迁移完成前必过）

1. `node scripts/gen-capability-inventory.mjs --check` —— 机器清单与代码一致（exit 0）。
2. 人工过一遍矩阵：所有 🟡/❌ 必须有结论；所有 🚫 必须有理由。
3. **在役态核验**：不是"代码在"，而是"**在役的进程/配置真的用上了**"——
   锚点行打印、重启后的实际值、页面真实读数。面板路径指错 v2 这类事故就是这么漏的。
4. 把差异写进 `docs/`（设计意图）并在矩阵里引用，别只留在聊天记录里。

## 4. 踩坑四段式（真实案例：症状/根因/解法/验证）

### 4.1 面板四条路径仍指 v2 → 点"重启"= 生产静默回滚

- **症状**：面板显示的版本/配置与在役网关对不上；点重启后生产跑回了 v2。
- **根因**：面板的 yaml 路径、key 路径、网关进程路径、启动脚本 env 注入**四条路径**各自硬编码，迁移时只改了其中一两条。
- **解法**：把四条路径收敛到单一模块（`server/config.ts`），值全部来自同一处；启动件与面板读同一份 yaml。
- **验证**：切换/重启后对比面板显示的版本与网关 `/health` 版本；核对 `TDAI_GATEWAY_CONFIG` 指向。

### 4.2 切厂商后各层模型残留 → 400「模型不存在」

- **症状**：切到新厂商后 L1 全挂，错误是"模型不存在"。
- **根因**：切厂商只写 `llm` 块，各层的 `model` 覆盖仍是旧厂商模型名。
- **解法**：切换流程里强制清空各层 model（`clearLayerModels`）；需要分层异模型时切换后手动指定。
- **验证**：切完看 yaml `llm.layers` 无 model 键；首轮抽取成功。

### 4.3 yaml 注释与现实漂移

- **症状**：注释写着"当前厂商 X"，实际在役是 Y——照注释操作会改错。
- **根因**：注释靠手写，配置变了没人回写。
- **解法**：改配置时同改注释；**注释必须写"为什么"与"死因"**（厂商切换史带死因），并在改配置后逐字段比对。
- **验证**：改完逐字段核对键值与改前一致（只允许注释变）。

### 4.4 厂商目录 override 被清空（数据丢失）

- **症状**：目录里测连通存下的模型清单整段消失。
- **根因**：override 文件解析失败时静默返回空数组，下一次写就把文件覆盖成空。
- **解法**：解析失败时把坏文件改名保留（`.corrupt-<ts>`）并报错；写入走 tmp + rename 原子替换。
- **验证**：写坏 JSON → 重启 → 文件被保留为 `.corrupt-*` 且报错可见；重跑测连通恢复清单。

### 4.5 浏览器本机凭证副本盖住服务端凭证 → 改了服务端仍报错

- **症状**：服务端凭证已修好，页面点查询仍报认证失败（401/403）。
- **根因**：凭证存两份（浏览器 localStorage + 服务端 keyStore），且**表单/本机提交的非空值优先**；key 轮换后本机那份失效副本一直盖住服务端那份好的。
- **解法**：服务端加认证失败兜底（改用服务端已存凭证重试一次并回报），前端据此清掉本机失效副本。
- **验证**：往本机塞失效 key → 点查询 → 成功且本机副本被清（Playwright 真实页面验收）。

## 5. 维护节奏

| 频率 | 动作 |
|---|---|
| 每次功能变更 | 同批更新矩阵对应行（状态/证据/核验方式）＋ 刷新机器清单；跑一次 `gen:inventory:coverage` 确认无未登记项 |
| 每月 | `--check` 一次 + 人工过一遍 🟡/🚫 行 + 对着矩阵走一遍主要页面 |
| 迁移前 | 先做 §3.1 反向盘点，矩阵补全后再动手 |
| 交接 | 本文件 + `docs/spec-*.md` + `docs/ticket-*.md` + `STATE.md`（事件流水） |

## 6. 机器清单（自动生成，勿手改）

刷新：`npm run gen:inventory`　校验：`npm run gen:inventory:check`　登记体检：`npm run gen:inventory:coverage`　基线对账：`node scripts/gen-capability-inventory.mjs --baseline docs/inventory-baseline.md`

<!-- inventory:start -->
<!-- 由 scripts/gen-capability-inventory.mjs 生成于 2026-10-24T06:45:07.529Z；请勿手改本区间 -->

- 面板 HTTP 路由：**58** 条（扫 server/** 全量，含 app.use 挂载的子路由）
- 面板 UI 数据视图：**8** 个（取自 DataTabs 的 TAB_INFO）
- 网关在役 yaml 能力键：llm 块 **9** / memory 块 **8**（第一层键）

### 面板 HTTP 路由（代码实际存在）

| 方法 | 路径 | 定义位置 |
|---|---|---|
| `DELETE` | `/api/backups` | `server/app.ts` |
| `DELETE` | `/api/backups/:name` | `server/app.ts` |
| `DELETE` | `/api/llm/catalog/:name` | `server/app.ts` |
| `DELETE` | `/api/providers/:name` | `server/app.ts` |
| `DELETE` | `/api/quota/keys/:providerId` | `server/quota/router.ts` |
| `GET` | `/api/auth/me` | `server/app.ts` |
| `GET` | `/api/backups` | `server/app.ts` |
| `GET` | `/api/config` | `server/app.ts` |
| `GET` | `/api/data/decision-audit` | `server/app.ts` |
| `GET` | `/api/data/distill-rounds` | `server/app.ts` |
| `GET` | `/api/data/last-distill-items` | `server/app.ts` |
| `GET` | `/api/data/pending-detail` | `server/app.ts` |
| `GET` | `/api/data/persona` | `server/app.ts` |
| `GET` | `/api/data/scenes` | `server/app.ts` |
| `GET` | `/api/distill/:id` | `server/app.ts` |
| `GET` | `/api/gateway/restart/:id` | `server/app.ts` |
| `GET` | `/api/health` | `server/app.ts` |
| `GET` | `/api/llm/catalog` | `server/app.ts` |
| `GET` | `/api/logs/:kind` | `server/app.ts` |
| `GET` | `/api/overview` | `server/app.ts` |
| `GET` | `/api/providers/:name/preview` | `server/app.ts` |
| `GET` | `/api/quota/keys` | `server/quota/router.ts` |
| `GET` | `/api/quota/local` | `server/quota/router.ts` |
| `GET` | `/api/quota/local/workspace` | `server/quota/router.ts` |
| `GET` | `/api/quota/providers` | `server/quota/router.ts` |
| `GET` | `/api/quota/snapshot` | `server/app.ts` |
| `GET` | `/api/quota/summary` | `server/quota/router.ts` |
| `GET` | `/api/relays` | `server/relays/router.ts` |
| `GET` | `/api/switches/:id` | `server/app.ts` |
| `GET` | `/api/version` | `server/app.ts` |
| `POST` | `/api/auth/login` | `server/app.ts` |
| `POST` | `/api/auth/logout` | `server/app.ts` |
| `POST` | `/api/data/drain-l1` | `server/app.ts` |
| `POST` | `/api/data/l0-list` | `server/app.ts` |
| `POST` | `/api/data/l0-search` | `server/app.ts` |
| `POST` | `/api/data/l1-by-ids` | `server/app.ts` |
| `POST` | `/api/data/l1-list` | `server/app.ts` |
| `POST` | `/api/data/l1-search` | `server/app.ts` |
| `POST` | `/api/distill/trigger` | `server/app.ts` |
| `POST` | `/api/gateway/restart` | `server/app.ts` |
| `POST` | `/api/keys` | `server/app.ts` |
| `POST` | `/api/llm/catalog` | `server/app.ts` |
| `POST` | `/api/llm/switch` | `server/app.ts` |
| `POST` | `/api/llm/test` | `server/app.ts` |
| `POST` | `/api/models/fetch` | `server/app.ts` |
| `POST` | `/api/providers` | `server/app.ts` |
| `POST` | `/api/providers/:name/activate` | `server/app.ts` |
| `POST` | `/api/providers/:name/test-connection` | `server/app.ts` |
| `POST` | `/api/quota/query` | `server/quota/router.ts` |
| `POST` | `/api/quota/snapshot` | `server/app.ts` |
| `POST` | `/api/relays/:id/start` | `server/relays/router.ts` |
| `POST` | `/api/relays/:id/stop` | `server/relays/router.ts` |
| `PUT` | `/api/auth/token` | `server/app.ts` |
| `PUT` | `/api/layers/:layer` | `server/app.ts` |
| `PUT` | `/api/llm/catalog/:name` | `server/app.ts` |
| `PUT` | `/api/llm/current` | `server/app.ts` |
| `PUT` | `/api/providers/:name` | `server/app.ts` |
| `PUT` | `/api/quota/keys/:providerId` | `server/quota/router.ts` |

### 面板 UI 数据视图（8）

- L0 对话
- L1 记录
- L2 场景块
- L3 画像
- 判定审计
- 最近蒸馏
- 未蒸馏
- 蒸馏记录

### 网关在役 yaml 能力键（第一层）

- llm：`baseUrl`、`apiKey`、`providerLabel`、`model`、`maxTokens`、`timeoutMs`、`maxConcurrency`、`callDeadlineMs`、`layers`
- memory：`capture`、`extraction`、`persona`、`pipeline`、`recall`、`storeBackend`、`embedding`、`bm25`

<!-- inventory:end -->
