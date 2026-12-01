# tdai-connect 需求与设计方案 v1(2026-11-13)

> 状态:**v1.6 定稿(2026-11-13)**——双审查「修改后通过」意见全部闭环 + ZCode 纳入一期已拍板。下一步:拆票(/to-tickets)。(版本轨迹:v1.3 通用适配器升为第一诉求;v1.4 产品审查闭环;v1.5 技术审查闭环;v1.6 Q10 拍板收口)
> 轨道:个人轨(独立仓库起步,接口按官方 adapter 规范设计,预留合入官方 agents/ 体系)
> 流程:AI 协作开发流程 v1.1 · 需求/设计阶段产物

---

## 1. 背景与问题

TencentDB Agent Memory(TDAI)通过 Memory Proxy 为 AI harness 提供「自动注入 + 自动沉淀」的团队级记忆。当前把一个新 harness 接入记忆系统存在两类重复手工劳动:

1. **客户端侧接入**(终端用户视角):读 `agents/<name>/` 文档 → 手动找该 harness 的配置文件 → 手改 baseURL/token → 起服务 → 验证。每家配置位置与格式全不同(`~/.claude/settings.json`、`~/.codex/config.toml`、`~/.dsh/settings.yaml` …),步骤多、易踩坑(Codex 需切 Plan 模式、模型 ID 必须与 `PROXY_UPSTREAM_MODEL` 一致、OpenCode 1.x/2.0 配置分叉)。
2. **Proxy 侧适配**(贡献者视角):给一个未支持的 harness 开接入,需人工走 `agents/adapter-agent-development.md` 的 20 步 checklist(抓包摸底 → 5 处差异填表 → 11 项能力清单 → 代码 → e2e),官方自评 **3-4 个工作日/家**,且知识只固化在一篇 md 里。

**官方已有资产的缺口**:
- `agents/setup-proxy.sh`(1190 行 bash 交互向导)是「一键接入」的雏形:扫描现有配置→选 Agent→填模型→健康探测→写配置(带 .bak 备份)。但它纯 bash(**Windows 原生不可用**)、覆盖仅 7 家、每加一家要手写扫描/写入分支、无单测、无回滚账本、不可 npm 分发。
- 适配方法论全靠人肉执行 checklist,无脚手架、无 fixture 分析工具、无骨架代码生成。

## 2. 调研结论(证据可溯源)

### 2.1 官方仓库现状(本地 v3-wt 实查)

| 资产 | 位置 | 对本方案的意义 |
|---|---|---|
| Memory Proxy 流水线 | `MemoryProxy/src/`(auth→sessionInit→injection→转发) | 接入的枢纽;按协议分 Anthropic Messages / OpenAI Chat / OpenAI Responses |
| 7 家接入文档 | `agents/{claude-code,codebuddy,codex,dsh,hermes,openclaw,workbuddy}/` | 每家的配置文件位置与改法(= adapter 的知识来源) |
| OpenCode 适配器 | `adapters/opencode/`(1.x + 2.0 双模板 + validate.js) | 已有「配置模板 + 校验」形态,可平移为 adapter |
| 交互向导 | `agents/setup-proxy.sh` | 行为对齐基准(bash,7 家,扫描复用/健康探测/备份) |
| 向导 Skill 形态 | `agents/skills/setup-proxy/`(SKILL.md + 脚本副本) | 官方已把向导做成 AI Agent 可执行的 skill 分发——本工具的 npm 分发差异化须与该形态对照 |
| 二开适配指南 | `agents/adapter-agent-development.md` | 11 项能力清单 + 5 处差异表 + 20 步 checklist(= adapt 子命令的需求来源) |
| Header 预选 | `x-team-id/x-agent-id/x-task-id/x-conversation-id`(通用,解析在 `session/preset.ts::parsePresetIdentity`,header 名经 `config.headerAutoSelect` 可配置) | headless/CI 场景的免 form 接入,adapter 应原生支持;hermes/openclaw/pi 为 header-only 硬约束集合 |
| 通用接入指南 | `agents/README.md`「其他平台」 | 未适配 harness 的兜底路径 |

### 2.2 外部 harness 生态(2026-11 联网调研)

- **CLI 型 harness 均支持自定义 baseURL 指向本地代理**:Claude Code(env/settings.json)、Codex(`~/.codex/config.toml` 的 `[model_providers.<id>]`,TOML)、Gemini CLI(`~/.gemini/settings.json` 的 `baseUrl`)、OpenCode(`opencode.json`,1.x/2.0 分叉)。
- **IDE/扩展型**也大多支持(Cursor Settings→Override OpenAI Base URL、Cline/Windsurf 的 OpenAI Compatible provider),但**配置存于 UI 状态库或扩展存储**,直接写文件不可靠 → 一期不做,二期以「guide 通道」覆盖。
- **MCP 支持**广泛:多数 harness 可注册外部 MCP server(记忆检索通道的技术前提)。
- **Gemini CLI 停服置换(2026-11-13 取证,产品审查 P1-2 复核确认)**:Google 已官方宣布 Gemini CLI 于 **2026-06-18 停服**,全面过渡到 **Antigravity CLI**(`agy`,官方迁移指南含 MCP settings 改写)。⇒ 一期「易增 2 家」中的 gemini-cli **置换为 antigravity-cli**:settings 在 `~/.gemini/antigravity-cli/settings.json`(支持 `modelProvider` 自定义端点,官方文档确认存在该字段;第三方端点可行性待实测)、MCP 在 `~/.gemini/config/mcp_config.json`(全局)+ 项目级。gemini-cli 本体降为「外挂描述文件」示例,不进内置。
- **Qwen Code(2026-11-13 取证)**:`~/.qwen/settings.json`,自定义 provider 走 `modelProviders`(baseUrl/apiKey/model),四层配置与 gemini-cli 同源;注意 ACP 场景忽略 settings 的已知 bug(LLM-27117),adapter 需 verify 实测兜底。**proxy 通道接入形态 = 伪装为既有 agent_source(官方背书,见 P0-1)**。
- **竞品缺口**:未发现「记忆系统跨 harness 一键接入器」形态的现成工具。mem0 的 OpenMemory MCP(一个本地 server 服务所有客户端)已废弃并入 mem0 self-hosted;smithery/mcp-installer 类工具只管 MCP 注册,不管记忆注入与沉淀;claude-mem 等是单 harness 插件。**TDAI 的 Proxy 全量通道(注入+沉淀+sessionInit)没有等价物。**

### 2.3 用户自有接入形态(第三条通道的实证)

用户在 ZCode 上自建了 hook 通道:`hooks/tdai-capture.mjs`(捕获)+ `tdai-recall-inject.mjs`(注入)+ `mcp-bridges/tdai-memory-bridge.mjs`(stdio MCP 桥)。证明「hook + MCP」通道在支持 hooks 的 harness 上可达到接近 Proxy 通道的效果。该实证由 harness 支持度决定(Claude Code/OpenCode/ZCode 等),纳入通道模型。

## 3. 方向判断:两个方向不是二选一,而是同一工具的两面

- **方向 1(一键接入)= 产品面**:面向最终用户,「一条命令接入任意 harness」。它回答「用户怎么最快用上记忆」。
- **方向 2(适配 harness)= 工程面**:面向贡献者/官方,「一条命令开启一个新 harness 的适配」。它回答「没接入的 harness 怎么补齐」。
- 二者共享同一内核(adapter 契约、协议分类、配置模板、健康探测、备份回滚),官方仓库里它们本就放在一起(`setup-proxy.sh` + `adapter-agent-development.md` 同在 `agents/`)。**融合为一个 CLI 的两条产品线,内核复用,互为增长引擎:adapt 扩大 harness 覆盖 → connect 把覆盖变成用户价值。**

**通用性是第一诉求(2026-11-13 用户补充)**:用户当前只在 ZCode 接入,未使用 Codex/Claude Code 等,但未来需求不确定——工具的成败标准不是「内置几家」,而是**接入任意新 harness 的边际成本有多低**。据此确立核心设计原则:**adapter = 声明式描述文件(数据),不是代码;内置家只是随包分发的描述文件**(见 §5.3)。

已确认的决策(2026-11-13,与用户对齐):

| 决策点 | 结论 |
|---|---|
| 交付形态 | 独立仓库起步,接口对齐官方规范,预留合流 |
| 接入通道 | **以使用效果为优先**,逐 harness 声明通道能力,自动选效果最高的可用通道并明示得失 |
| 通用适配器 | **第一诉求**:声明式描述文件 + 通用运行时引擎;新 harness 零代码接入为主路径(§5.3) |
| 一期 harness | 官方 7 家跨平台重写 + opencode 合入 + 新增 antigravity-cli(mcp 通道,gemini-cli 已停服的后继者)、qwen-code(proxy 通道,伪装为 codebuddy)+ **zcode(已确认纳入,2026-11-13 用户拍板:hook+mcp 通道唯一实证载体,手搓脚本收编为可复现能力)**;IDE 型二期 |
| 主轴 | connect 与 adapt 双子命令并重,同期开工 |

## 4. 方案定位

**tdai-connect**:跨平台 CLI,把 TencentDB Agent Memory 一键接入任意 AI harness;并为接入新 harness 提供适配脚手架。

- 分发:`npx tdai-connect ...`(npm 包,Node ≥22,TypeScript,与官方仓库同栈)。**分发信任策略**:scoped 包名(防抢注)、禁 postinstall 脚本、npm provenance 签名、CHANGELOG 明文声明「永不外发配置内容」;Node 版本门槛在 detect 阶段前置检查并友好报错。
- 工作代号 tdai-connect,最终命名待定(候选:memport / anymem-connect)。

## 5. 架构

```text
┌────────────────────────────────────────────────────────────┐
│ CLI 层   tdai-connect connect <harness> | adapt <harness>   │
│          status | doctor | rollback <txId> | list          │
├────────────────────────────────────────────────────────────┤
│ Harness Adapter 层(每家一个模块,统一契约)                  │
│   detect → scan → plan → apply → verify → rollback          │
│   通道声明: proxy | mcp | hook | guide(按效果排序)          │
├────────────────────────────────────────────────────────────┤
│ 共享内核                                                    │
│   · 配置写入器: JSON/TOML/YAML 解析与三方合并,          │
│     **非目标字段与注释逐字保持不变**(文本级锚点 patch 或    │
│     保注释序列化,M1 设计决策二选一并写明),写前备份          │
│     `.bak-<tool>-<timestamp>`,损坏配置不覆盖                │
│   · 协议分类器: anthropic-messages / openai-chat /          │
│     openai-responses(与 Proxy 路由约定一致)                 │
│   · 健康探针: proxy /health、实例连通、模型一致性            │
│     (PROXY_UPSTREAM_MODEL vs 配置模型 ID)校验               │
│   · 凭据保管: sk-mem- key 优先走 harness 的 env_key/环境变量 │
│     机制,不写进配置明文;已存在的明文不移动、不打印          │
│   · 状态账本: ~/.tdai-connect/state.json,每笔变更事务化,    │
│     可 rollback                                             │
├────────────────────────────────────────────────────────────┤
│ adapt 脚手架(方向 2)                                        │
│   recon:    读抓包 fixture → 自动填 5 处差异表               │
│   scaffold: 生成 agent-adapters/<client>.ts 骨架 +           │
│             server.ts 白名单 patch + 单测模板               │
│   checklist: 生成该客户端的 e2e 20 步清单(含 aux 判据提醒)   │
│   verify:   对 dsh 参考实现做结构校验(golden test)          │
└────────────────────────────────────────────────────────────┘
```

### 5.1 Adapter 契约(核心抽象)

```ts
interface HarnessAdapter {
  id: string;                          // 'claude-code' | 'antigravity-cli' | ...
  protocols: Protocol[];               // 该 harness 会说的 LLM 协议
  channels: ChannelSupport[];          // 各通道支持度,按效果排序
  sessionHeaderMap: SessionHeaderSpec; // 该家会话标识来源(header/body 字段映射,verify 校验用;
                                       // codex/workbuddy 用 session-id header + body.client_metadata.session_id,
                                       // 不在 session-key.ts 通用 fallback 链里)
  detect(): Promise<DetectResult>;     // 是否安装、版本、配置文件位置
  scan(ctx: Ctx): Promise<ScanResult>; // 读现有配置(复用,对齐 setup-proxy.sh)
  plan(ctx: Ctx): Promise<Plan>;       // 变更计划(给人审的 diff,不落盘)
  apply(plan: Plan): Promise<TxId>;    // 写配置(先备份,返回事务 id)
  verify(tx: TxId): Promise<VerifyReport>; // 回读校验 + 连通探测
  rollback(tx: TxId): Promise<void>;   // 按账本回滚
}
// 合流预留:本契约与官方两层接口各留映射注释——
// connect 侧通道声明 ≈ MemoryProxy/supported-agents.ts 的 SupportedAgent;
// adapt 侧生成物 ≈ agent-adapters/AgentAdapter(单文件)+ pipeline/strategies/agent/AgentStrategy(带门控)
```

adapter 是**声明式配置模板 + 少量检测代码**,新增一家 harness 的边际成本 = 一份模板 + 一组 fixture 测试,不再改内核。

### 5.2 通用适配器:声明式 harness 描述文件(核心机制)

「通用适配器」落到实现 = **把 adapter 从代码降为数据**。每个 harness 的接入知识收敛为一份描述文件,运行时由同一个引擎解释执行:

```yaml
# 内置示例:harnesss/qwen-code.yaml(示意,字段名待 M1 定稿)
id: qwen-code
detect:
  which: qwen                      # 可执行文件探测
  configGlob: "~/.qwen/settings.json"
scan:
  readPaths: ["~/.qwen/settings.json"]
channels:
  - type: proxy                    # 通道与写入动作声明
    protocol: openai-chat
    write:
      file: "~/.qwen/settings.json"
      format: json                 # json|toml|yaml|env
      anchor: modelProviders       # 合并锚点(存在则三方合并,不覆盖未知字段)
      template: providers/qwen-code-proxy.json
verify:
  - configFileContains: "modelProviders.<id>.baseUrl"
  - probe: "GET {proxy}/health"
rollback: "backup-restore"         # 统一按账本备份回滚
```

**三档接入路径**(新 harness 从易到难):
1. **内置家**:描述文件随 npm 包分发(一期 9+1 家),开箱即用;
2. **外挂描述文件**:`tdai-connect connect ./my-harness.yaml` —— 像装驱动一样读用户/社区提供的描述文件,新 harness **零代码**接入,可提 PR 收进内置;
3. **引导生成**:`tdai-connect connect --new` 交互式问答(配置文件在哪/什么格式/改哪里/怎么验证)→ 生成描述文件草稿 + fixture 测试骨架 → 用户实测后留用或贡献。

**表达力边界(诚实声明)**:纯声明覆盖的是「配置文件类接入」(baseURL/provider/headers/mcpServers 注册/env),即 connect 侧的大多数动作;**代码级扩展点仍保留**——sessionInit 交互表单、协议特殊字段、hook 注入脚本这类逻辑,由描述文件的 `hooks:` 字段挂接可选代码模块(内置家可用,外挂描述文件没有钩子时自动降级到该 harness 支持的下一档通道并明示)。Proxy 侧的新协议适配不在此范围(仍走 adapt 子命令)。

### 5.3 通道模型(使用效果优先)

| 通道 | 效果(含代价,须向用户明示) | 技术前提 | 典型 harness |
|---|---|---|---|
| **proxy** | 最全:每轮注入 L2/L3+skill+knowledge、自动沉淀 L0、sessionInit 表单/mem 命令。**代价:模型流量与模型选择权移交 proxy 上游(模型 ID 须与部署方 `PROXY_UPSTREAM_MODEL` 一致),用户原用模型/供应商组合被替换** | harness 可改 baseURL 且说受支持协议 | claude-code、codex、opencode、codebuddy、workbuddy、dsh、hermes、openclaw;**qwen-code 经伪装接入(见下)** |
| **hook+mcp** | 接近全量:hook 自动捕获+注入,MCP 主动检索;**不接管模型选择** | harness 支持 hooks + MCP | zcode(用户实证;claude-code/opencode 二期) |
| **mcp** | 主动检索记忆;**沉淀 = 模型在会话内主动调用 capture 工具,非自动**,效果依赖模型配合度 | harness 支持 MCP 注册 | antigravity-cli、多数 CLI 型 |
| **guide** | 打印逐步手动指引 + 自检命令 | 无 | IDE 型(二期:Cursor/Cline/Windsurf) |

> **qwen-code 伪装接入(P0-1,官方背书路径)**:Proxy 白名单(`MemoryProxy/src/supported-agents.ts`)不含 qwen-code,直接写 `/qwen-code/` 路径会 404。官方 `agents/README.md:186` 明确「其他平台可伪装成其中之一接入(如使用 codebuddy)」⇒ qwen-code 的 proxy 通道 = 配置模板伪装为 **codebuddy**(同为 openai-chat 协议),**不新增 Proxy 侧 adapter**。行为代价须明示:Langfuse trace 的 `agent_source` 标签失真、aux 分类与 mem 命令按 codebuddy 判据执行。
>
> **白名单第 9 家 `pi` 与协议冲突仲裁(技术审查实证)**:白名单实为 9 家,含 header-only 的 `pi`(无接入文档、无配置模板)——一期排除,`list` 输出注明原因。**hermes/openclaw 的协议标注冲突**:源码白名单与 strategies 层标 `anthropic`(`supported-agents.ts:58-59`、`pipeline/strategies/agent/hermes.ts:22`),而接入文档/setup 脚本全按 OpenAI Chat 写配置——connect 模板前须**实测仲裁**(以实际路由行为为准),并把结论写回 adapter 数据;官方文档自身亦漂移(`agents/README.md:186` 的合法值列表漏 dsh/opencode/pi),一律以 `supported-agents.ts` + `server.ts` 实际路由为准。
>
> connect 运行时:detect → 列出该 harness 可用通道与得失 → 用户选(或 `--best` 自动选最高)→ 走对应通道安装流程。**`--best` 的 plan 文案在检测到用户现有配置指向非 proxy 的自定义供应商时,必须显著提示模型接管代价。**
>
> **mcp 通道的实现载体**:官方 npm 生态当前**没有现成 MCP server 包**(npm `@tencentdb-agent-memory/memory-tencentdb` 实为 OpenClaw/Hermes 记忆插件 + Memory Gateway + REST SDK,非 MCP;用户 ZCode 的接入是自建 stdio 桥)。因此一期新增一个**薄 MCP server 组件**(Gateway HTTP → MCP stdio),工具面最小集 = **recall / search / capture(/health)**,随本工具分发,mcp 通道 = 注册该 server 到 harness 的 mcpServers 配置。接口对齐官方 SDK,成熟后随整仓 PR 捐上游。

## 6. 子命令设计

### 6.1 connect(方向 1:一键接入)

```bash
tdai-connect connect claude-code            # 交互:扫服务→选通道→出计划→确认→写→验
tdai-connect connect codex --best           # 自动选效果最高可用通道
tdai-connect connect gemini-cli --channel mcp
tdai-connect connect ./my-harness.yaml      # 外挂描述文件:任意未内置 harness 零代码接入
tdai-connect connect --new                  # 交互问答,为未内置 harness 生成描述文件草稿+测试骨架
tdai-connect connect --detect               # 列出本机发现的全部 harness 与可接入性
```

固定流程(不可跳过,失败即停并明示):**detect(含 Node 版本前置检查)→ scan(复用已有配置)→ 通道选择 → plan(展示 diff)→ 人工确认 → apply(备份先行)→ verify(回读 + 探针)→ 报告(成功/降级/回滚指引)**。非交互场景提供 `--yes`,**仅限 header 预选路径**可用(CI/CD),其余路径必须人工确认;所有写入均有账本备份兜底。

内建校验(吸收官方已知坑;模型校验为**新增行为,优于官方脚本**,非官方约束复刻):
- 模型 ID 与部署上游一致性校验,数据源 = `GET /v1/models`(pricing 表,需 user key),非读服务器端 `PROXY_UPSTREAM_MODEL`;注意 `TDAI_PROXY_MAIN_MODEL_FILE` 设置后会无条件改写 body.model,该校验在该场景失效——doctor 需检测此环境;
- OpenCode 1.x/2.0 按版本选模板;
- **/v1 后缀按家区分**(技术审查实证):dsh **不能带** `/v1`(其 client 硬编码拼接 `baseURL/chat/completions`,`setup-proxy.sh:949`);opencode 模板**要带** `/v1`;Codex 官方口径 base_url 不带 `/v1`(客户端自动追加 `/responses`);
- Codex Plan 模式前提:connect 可探测 Default mode gate 字符串(`request_user_input is unavailable in Default mode`)后降级提示;
- hermes/openclaw 两条文档级硬约束写进 plan 确认文案与 verify 提示:`x-task-id` 必填(无任务用 `no-task` 约定)、`x-conversation-id` 每次新对话须手动更换;
- qwen-code 走 codebuddy 伪装路径(§5.3),plan 文案展示伪装代价;
- 已配置过 → 幂等复扫,不重复写。

### 6.2 adapt(方向 2:适配脚手架)

```bash
tdai-connect adapt init <client>            # 建 recon 工作目录(对齐官方约定 MemoryProxy/docs/<agent>-recon/)+ 抓包指引
tdai-connect adapt recon <client> --fixtures ./caps/*.json   # 自动填 5 处差异表
tdai-connect adapt scaffold <client>        # 生成 Proxy 侧骨架 + 全部落点 patch + 单测
tdai-connect adapt checklist <client>       # 生成该客户端 e2e 20 步清单
tdai-connect adapt verify <client>          # 结构校验(对照 dsh golden)
```

- recon 把 `adapter-agent-development.md` 阶段 0 的「5 处差异填表」自动化:body shape / session header / 首帧元数据签名 / ask-user tool 名与 schema / options 上限;**判断类结论(如 aux 判据)只给候选,人工确认**,不越权代拍。
- **scaffold 锚定当前 develop 结构并锁 commit(技术审查实证:官方文档已漂移)**:适配指南反复引用的 `MemoryProxy/src/handler.ts` 已在 commit 99a1a2c(v2.0.2)删除、重构为 `pipeline/runners/` + `pipeline/strategies/agent/` 两层;指南引用的 dsh 39 个测试在全部分支历史中从未存在,MemoryProxy/src 当前 **0 个测试文件**。scaffold 落点以实查为准,严禁照抄文档路径。
- **scaffold 产物 = 真实改动面全清单**(单文件骨架不够,可编译的前提是同步 patch):`agent-adapters/types.ts`(AgentKind 封闭联合类型加值)、`agent-adapters/index.ts`(factory switch)、`pipeline/strategies/agent/<client>.ts`(第二层 AgentStrategy 接口,含 stageGates/supportsSessionForm/bypassOnPresetFail)、`credit-reporter.ts` agent 正则、`supported-agents.ts` **并同步 MemoryCore 的 tdai-gateway.standalone.yaml 与 service.yaml**(漏同步会导致 Core seed 引用不存在的 agent)、`session/session-key.ts` fallback、session form 相关(按客户端能力裁剪)。
- 出口判据改为可成立形态:**官方 `tsc --noEmit` 零错误 + scaffold 自生成的新测试文件在 vitest 下自过**(官方本身无存量测试可依赖)。
- 产出物默认生成在官方仓库工作树路径(参数指定),不自动修改官方源码——patch 以 diff 文件形式给人 review。

### 6.3 辅助命令

- `status`:本机所有 harness × 通道的接入状态矩阵;
- `doctor`:对已接入的 harness 做端到端体检(配置→连通→注入探针);
- `rollback <txId>`:按账本回滚某笔变更;`list`:列出支持的 harness。

## 7. 一期范围与里程碑

| 里程碑 | 内容 | 出口判据 |
|---|---|---|
| M1 内核 | CLI 框架、配置写入器(JSON/TOML/YAML)、账本、探针、adapter 契约、**声明式描述文件引擎**(§5.2)、**薄 MCP server 组件**(Gateway→MCP stdio,recall/search 工具) | 内核单测全过;TOML/YAML 合并边界测试通过;MCP server 可被标准客户端列出工具;用一份合成描述文件走通 detect→apply→verify→rollback |
| M2 connect×11 | 7 家重写(claude-code/codebuddy/workbuddy/codex/dsh/hermes/openclaw)+ opencode 合入(双模板)+ qwen-code(**伪装 codebuddy 的 proxy 通道**,纯客户端模板)+ antigravity-cli(**mcp 通道**)+ zcode(**hook+mcp 通道唯一实证载体**,收编现有三脚本为可复现 adapter)。hook 通道的 M2 范围写死:仅 zcode 承载(claude-code/opencode 的 hook 通道推二期),verify 判据 = hook 注册写入断言 + hook 脚本冒烟 | 每家 adapter:fixture 单测(未配置/已配置/损坏/版本分叉/含注释文件写入后 diff 仅限目标字段)全过;沙箱 e2e:connect→verify→rollback 三态断言;**通用性演示:用描述文件接入一家未内置的假想 harness(零代码)** |
| M3 adapt | recon 分析器 + scaffold 骨架 + checklist 生成 | dsh fixture 跑 recon,5 处差异表与官方指南人工结论一致;scaffold 产物在官方 develop 锚定 commit 下 `tsc --noEmit` 零错误 + 自生成测试在 vitest 下自过 |
| M4 收口 | status/doctor、文档、npm 发包准备(scoped 包名/禁 postinstall/provenance) | **脚本化 e2e(可重复执行,非一次性演示)**:一条命令接入 claude-code + codex + antigravity-cli 各一台沙箱 |

一期**不做**:IDE 型 adapter(Cursor/Cline/Windsurf/Trae,guide 通道除外)、hook 通道的全量产品化(先作为 claude-code/opencode 的可选通道)、GUI、多记忆系统抽象(接口预留 `memoryProvider` 字段但只实现 TDAI)。

## 8. 测试与验收指标

1. **每个 adapter 的 fixture 单测**:正常路径之外,必测——未配置/已配置过(幂等)/配置文件损坏(不覆盖、报错)/同字段冲突/版本分叉(OpenCode 1.x vs 2.0)/**含注释与非常规排版的配置写入后 diff 仅限目标字段**/非默认输入(自定模型 ID、自定实例 ID)/**凭据分档:有 env 机制的平台断言配置文件无明文;无机制的平台(如 Codex 只能明文 `experimental_bearer_token`)断言「明文写入 + 文件权限提示 + 得失明示」三件套存在**(逐家分档见 Q12)。
2. **沙箱 e2e**:HOME 指向临时目录跑全流程(Windows 下同时覆盖 `USERPROFILE`/`os.homedir()`),断言配置正确 + `.bak` 存在 + `verify` 通过 + `rollback` 后与原文件逐字节一致。
3. **golden 对齐**:与官方 `setup-proxy.sh` 在同一 bash 环境跑同一家 harness;**等价性判据 = 语义等价**(JSON 深比较 / TOML 键值等价,目标字段逐项相等、未知字段保序保留),并带**豁免清单**——损坏配置处理(官方覆盖重写 vs 本工具不覆盖报错,有意改进)、`.bak` 命名格式差异;codex 的 TOML 写入用真 TOML 库实现语义等价,不复刻官方 awk 文本手术。
4. **adapt golden**:dsh 已知 fixture → recon 差异表 ≡ 官方指南中的人工结论。
5. **通用性验收(核心)**:一家未内置的假想 harness,仅凭描述文件(含合成 fixture)完成 connect 全流程并 rollback;`connect --new` 对一个真实未内置 harness 产出可用的描述文件草稿。
6. **qwen-code 伪装断言**:配置落点为 `/codebuddy/<spaceId>` 路径,e2e 走 codebuddy 路由可达且注入生效。
7. **总闸**:全量单测 + tsc 零新增错误;内核模块(配置写入器/账本)语句覆盖率 ≥ 90%,adapter 按 fixture 场景清单计数验收;发版前 e2e 全绿。

## 9. 风险与待考证清单

| # | 事项 | 状态 | 取证/关闭方式 |
|---|---|---|---|
| Q1 | Codex「首次需切 Plan 模式」能否自动化 | **已关闭(2026-11-13 读官方文档)**:不能自动化——`agents/codex/README.md:38` 明确为用户键盘操作(`Shift+Tab`,Agent 模式会自动执行 tool call 跳过选择,session-init 永远完不成)。⇒ adapter 处理:plan 确认文案固化提醒 + doctor 对 session-init 状态做检测 |
| Q2 | Qwen Code 配置路径与字段 schema | **已关闭(2026-11-13 联网取证)**:`~/.qwen/settings.json`,自定义 provider 走 `modelProviders`(baseUrl/apiKey/model),四层配置与 gemini-cli 同源;注意有 ACP 场景忽略 settings 的已知 bug(LLM-27117),adapter 需 verify 实测兜底 |
| Q3 | ~~Gemini CLI 自定义端点 schema~~ | **已关闭并升级(2026-11-13 两次迭代)**:Gemini CLI 已于 2026-06-18 停服(官方过渡 Antigravity CLI)。一期内置改为 **antigravity-cli**:mcp 通道(`~/.gemini/config/mcp_config.json` + 项目级)确证可行;proxy 通道待实测且**协议是硬前提**——技术审查实证 gemini-cli 只说 Google generateContent 协议,Proxy 只挂 anthropic/openai-chat/openai-responses 三协议路由,protocol 不兼容则 baseUrl 写对也没用;antigravity-cli 的 `modelProvider` 第三方端点须实测协议形状 |
| Q11 | 各 harness 上游 breaking change 的监控与支持策略(新增,产品审查 P1-2;gemini-cli 停服即现实案例) | 待考证:登记各家 release notes 渠道;定义已支持版本矩阵(如 OpenCode 仅 1.x/2.x latest);doctor 纳入版本检测与 EOL 提示 |
| Q12 | 逐 harness 核实凭据 env 间接引用机制是否存在(新增,产品审查 P1-4;Codex 实证为明文) | 待考证:逐家实测;有机制 → 无明文断言,无机制 → 「明文+权限提示+得失明示」三件套(§8.1 分档) |
| Q4 | hermes/openclaw 的 Header 预选细节 | **已关闭(2026-11-13 读官方文档)**:两家均为「纯 Header 预选,无交互 Form」,协议 OpenAI Chat Completions;必填 header = `x-team-id`/`x-agent-id`/`x-task-id`(openclaw 另需 `x-conversation-id`)。⇒ adapter 接入 = 写 default_headers + 引导取 ID(体验增强:经面板 API 拉取列表供选择) |
| Q5 | 官方 MCP server 形态 | **已关闭(2026-11-13 改判,技术审查源码级证实)**:npm `@tencentdb-agent-memory/memory-tencentdb` 是 OpenClaw/Hermes 记忆插件 + Memory Gateway(8420)+ REST SDK,**非 MCP server**;仓库内实际包名为 `memory-tencentdb-v2` / `memory-sdk-ts-v2`,MemoryProxy 的 `/memory-bridge/*` 是 HTTP 桥非 MCP。⇒ 薄 MCP server 一期新写(Gateway→MCP stdio,recall/search/capture),实现时评估是否吸收用户自建桥(`tdai-memory-bridge.mjs`)的逻辑作为起点 |
| Q6 | adapt scaffold 与官方 MemoryProxy 源码结构的耦合度 | **已关闭(技术审查源码级实查)**:**耦合度高且官方文档已漂移**——`handler.ts` 已删(99a1a2c 重构为 pipeline/runners+strategies 两层)、指南引用的 dsh 测试从未存在、`agents/README.md:186` 合法值列表过时。⇒ scaffold 必须锚定 develop 当前结构 + 锁 commit,文档不可作落点依据(§6.2 已改) |
| Q7 | IDE 型配置写入可行性(Cursor/Cline 状态库) | 二期,已明确降级 guide | 不阻塞一期 |
| Q8 | 多 harness 并存时的端口/实例约定 | **已关闭(2026-11-13 读官方文档)**:实例 ID 编码在接入 URL 路径中(`/<client>/<instance>/...`,本地部署惯用 `default`),另可用 header `x-tdai-service-id`。⇒ adapter 让用户填 instance(默认 `default`),scan 阶段从既有 URL 反解 |
| Q9 | 描述文件表达力边界(哪些 adapter 能纯声明、哪些必须代码钩子) | 待考证,M1 以「合成描述文件走通全流程 + 9 家实际装配」实证定稿;预判:纯声明覆盖 proxy/mcp 通道的配置类动作,sessionInit 交互/hook 注入需代码钩子 |
| Q10 | ZCode 是否纳入一期内置清单 | **已关闭(2026-11-13 用户拍板:纳入)**。价值定案:①hook+mcp 通道唯一实证载体(四级模型完整性);②手搓三脚本(hooks/tdai-capture、tdai-recall-inject、mcp-bridges/tdai-memory-bridge)收编为带备份/校验/回滚的可复现能力,新机器一条命令重放接线;③二期 claude-code/opencode hook 通道的样板 |

## 10. 与官方资产的映射(合流预留)

- `connect` 的每家 adapter ≈ `setup-proxy.sh` 对应分支的跨平台重写,行为对齐不回退(§8.3 golden);
- `adapt` 是 `adapter-agent-development.md` 的工程化,checklist 文案直接引用其阶段划分;
- 产出接口(通道声明、协议分类)与 `MemoryProxy/src/agent-adapters/` 命名对齐,成熟后可整仓提 PR 进 `agents/` 体系,官方 README 的「欢迎提 PR 加原生支持」是现成的合流入口;
- Proxy 白名单实为 **9 个 agent_source**(`supported-agents.ts`,含 header-only 的 `pi`,无 agents/ 文档)——`list`/`--detect` 输出中注明 pi 不进一期的原因(header-only、无配置模板可写);
- 薄 MCP server 接口对齐官方 SDK,成熟后随整仓 PR 捐上游(避免与官方未来 MCP 形态重叠废弃)。
