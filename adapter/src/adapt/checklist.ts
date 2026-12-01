/**
 * T15 adapt checklist+verify golden(issue #15):e2e 20 步清单生成(按能力裁剪)。
 *
 * 取证锚点 b26cd24 官方文档 agents/adapter-agent-development.md(只读取证,PROGRESS 心跳 2026-11-19):
 * - 阶段 0 抓包摸底(5 处差异 + §0.3 aux 判据三类信号)、阶段 1 适配范围(11 能力)、
 *   阶段 2 代码改动(20 步 checklist,6 组)、阶段 3 常见坑(坑 A-H)、完成标准、参考实现 dsh。
 * - 能力编号 #1-#11;步号与能力号是不同概念(文档表格「#」双关),本模块物理分离(stepNo vs capabilities)。
 *
 * 纪律(继承 T13 recon / T14 scaffold):
 * - 判断类结论(aux 判据、能力裁剪)只给候选 + needsConfirm,不替用户拍板;假想客户端(auxKnown=false)
 *   无条件附 aux 判据提醒,与客户端名无关。
 * - golden 只从锚点源码实测提取,文档仅作 checklist 文案/阶段划分来源;漂移路径(config//service.yaml/handler.ts)
 *   不得进入 golden(变异守卫)。
 * - 纯函数:同输入逐字节同输出。
 */

/** 官方文档阶段划分(ALL_STAGES 六者全覆盖 = GWT①)。 */
export const ALL_STAGES = [
  "phase0",      // 阶段 0:抓包摸底(5 处差异 + aux 判据)
  "phase1",      // 阶段 1:适配范围一览(11 能力)
  "phase2",      // 阶段 2:代码改动(20 步)
  "phase3",      // 阶段 3:常见坑速查
  "done",        // 完成标准
  "dsh-reference", // 参考实现 dsh 能力→代码位置
] as const;

export type StageId = (typeof ALL_STAGES)[number];
export type GroupId = "2.1" | "2.2" | "2.3" | "2.4" | "2.5" | "2.6";
export type StepStatus = "todo" | "na";

export interface StepDef {
  stepNo: number;        // 步号 1..20(与能力号区分)
  group: GroupId;
  stage: StageId;
  title: string;
  capabilities: number[]; // 能力编号 1..11
  auxReminder?: boolean;  // 该步是否承载 aux 判据提醒
  goldenLoc?: string;     // dsh 参考实现能力→代码位置(真实落点,非漂移路径)
}

/** 能力裁剪输入:复用 T14 ScaffoldCapabilities 语义 + aux 已知标记。 */
export interface ChecklistCapabilities {
  sessionForm: "header-only" | "headless" | "form";
  hasSessionHeader: boolean;
  sessionHeaderName?: string;
  auxKnown?: boolean; // recon 是否已判定 aux 能力;false/缺省 → 附 aux 判据提醒(不替用户拍板)
}

export interface GeneratedStep extends StepDef {
  status: StepStatus;
}

export interface ChecklistResult {
  client: string;
  steps: GeneratedStep[];
  auxReminder?: string;
}

// ---------------------------------------------------------------------------
// 20 步映射表(逐字取自 b26cd24 官方文档阶段 2 六张表;stage 取该步主要归属阶段)
// ---------------------------------------------------------------------------
export const CHECKLIST_STEPS: readonly StepDef[] = [
  // 2.1 骨架 4 步(能力 #1#3#4)
  { stepNo: 1, group: "2.1", stage: "phase0", title: "新建 agent-adapters/<client>.ts:classifyRequest 三重信号 + extractUserText", capabilities: [3, 4] },
  { stepNo: 2, group: "2.1", stage: "phase1", title: "agent-adapters/types.ts:AgentKind 联合加 \"<client>\"", capabilities: [3] },
  { stepNo: 3, group: "2.1", stage: "phase2", title: "agent-adapters/index.ts:factory switch 加 case", capabilities: [3] },
  { stepNo: 4, group: "2.1", stage: "phase2", title: "server.ts:加 9 条路由(带/不带 v1 × 主端点/aux/cost-guard/analyse marker)", capabilities: [1] },
  // 2.2 白名单 & Session 识别 3 步(能力 #1#2#7)
  { stepNo: 5, group: "2.2", stage: "dsh-reference", title: "credit-reporter.ts:extractSpaceIdFromPath 正则加 |<client>(漏则 401 missing service_id)", capabilities: [1], goldenLoc: "MemoryProxy/src/credit-reporter.ts" },
  { stepNo: 6, group: "2.2", stage: "phase2", title: "session/session-key.ts:resolveConversationId header fallback 链加专属 session header", capabilities: [2], goldenLoc: "MemoryProxy/src/session/session-key.ts" },
  { stepNo: 7, group: "2.2", stage: "phase2", title: "injection/agents/<client>/* 独立 profile(无则跳过)", capabilities: [7] },
  // 2.3 Session Init Form 载体 4 步(能力 #5)
  { stepNo: 8, group: "2.3", stage: "phase2", title: "session/<client>/form.ts:新建,tool 名/参数 shape 按客户端 preset 定", capabilities: [5] },
  { stepNo: 9, group: "2.3", stage: "phase2", title: "session/index.ts:加 dispatch 分支", capabilities: [5] },
  { stepNo: 10, group: "2.3", stage: "phase2", title: "session/codebuddy/init.ts split-stage gate:5 处 gate 加 |agentSource===<client>", capabilities: [5] },
  { stepNo: 11, group: "2.3", stage: "phase2", title: "session/codebuddy/cleaner.ts tool_call_id 正则加 |<client>_ 前缀", capabilities: [5] },
  // 2.4 元数据过滤 & Wire 兼容 3 步(能力 #4#8)
  { stepNo: 12, group: "2.4", stage: "phase2", title: "session/codebuddy/init.ts::isFreshCBConversation 按首帧元数据签名跳过 user 计数", capabilities: [4] },
  { stepNo: 13, group: "2.4", stage: "phase2", title: "session/store.ts::tryHistoryScan 同款过滤逻辑", capabilities: [4] },
  { stepNo: 14, group: "2.4", stage: "phase2", title: "wire 特殊字段 round-trip(如 reasoning_content)用 metadata 保留,debug 双向 body dump 验证", capabilities: [8] },
  // 2.5 Handler 短路 2 步(能力 #3#5#9#10)
  { stepNo: 15, group: "2.5", stage: "phase3", title: "handler.ts 顶部:classifyRequest 分类,isAuxiliary=true 时 session-init/mem/injection/L0/skill 全跳过直接透传", capabilities: [3, 9, 10], auxReminder: true },
  { stepNo: 16, group: "2.5", stage: "phase2", title: "handler.ts 顶部:CLI headless 场景加类似 _headless 判据,同 aux 跳过 form,mem 降级到 header 预选(能力#6)", capabilities: [5, 6, 9] },
  // 2.6 测试 & 验证 4 步(能力 #5#9#10#11)
  { stepNo: 17, group: "2.6", stage: "done", title: "单测:adapter classifyRequest + form builder shape + real-capture fixture 端到端", capabilities: [3, 5] },
  { stepNo: 18, group: "2.6", stage: "done", title: "curl smoke:打 /<client>/default/* 触发 form,验 session-init 四态转移", capabilities: [5] },
  { stepNo: 19, group: "2.6", stage: "done", title: "web e2e(playwright):真跑客户端 web UI(session-init 4 步 + 1 轮真对话)", capabilities: [5, 7, 10, 11] },
  { stepNo: 20, group: "2.6", stage: "done", title: "mem/L0/skill 端到端:mem:help/sync/create-skill + 长对话触发 skill 提取 + grep log 验 L0", capabilities: [9, 10] },
];

/** dsh golden:11 能力 → 锚点 b26cd24 真实代码位置(从源码实测,不含漂移路径)。 */
export const DSH_GOLDEN: readonly { capability: number; name: string; loc: string; criterion: string }[] = [
  { capability: 1, name: "路由 & 白名单", loc: "MemoryProxy/src/server.ts", criterion: "POST /dsh/default/chat/completions 不 404/不 401 missing service_id" },
  { capability: 2, name: "sessionKey", loc: "MemoryProxy/src/session/session-key.ts", criterion: "同一 session_id 多次请求 sessionKey 一致" },
  { capability: 3, name: "请求分类", loc: "MemoryProxy/src/agent-adapters/dsh.ts", criterion: "aux 请求 [request-classify] → auxiliary 直接透传" },
  { capability: 4, name: "首帧元数据", loc: "MemoryProxy/src/session/codebuddy/init.ts", criterion: "首帧元数据签名过滤,不误判有历史" },
  { capability: 5, name: "Session Init", loc: "MemoryProxy/src/session/dsh/form.ts", criterion: "首帧返 form,playwright 走完四态转移" },
  { capability: 6, name: "Header 预选(跳过 form)", loc: "MemoryProxy/src/session/registrar.ts", criterion: "x-team-id/x-agent-id/x-task-id/x-conversation-id header 一步注册 session(已通用支持,多数客户端不用改)" },
  { capability: 7, name: "注入", loc: "MemoryProxy/src/injection/adapters/openai.ts", criterion: "上游 system message 含 <agent_skills>/<user_memory>(dsh 标准 OpenAI Chat,无独立 profile,复用 CB 注入模板)" },
  { capability: 8, name: "wire 兼容", loc: "MemoryProxy/src/injection/adapters/openai.ts", criterion: "主对话不返 400(reasoning_content/unknown tool)" },
  { capability: 9, name: "mem 命令", loc: "MemoryProxy/src/mem-command/index.ts", criterion: "mem:help/sync/create-skill 三命令拦截短路(通用段自动生效,dsh headless 时降级)" },
  { capability: 10, name: "L0 & Skill", loc: "MemoryProxy/src/pipeline/stages/archive.ts", criterion: "log 有 tdai-recorder:write-l0 + skill-conversation-add" },
  { capability: 11, name: "观测", loc: "MemoryProxy/src/pipeline/stages/observability.ts", criterion: "Langfuse trace 带 agent_source:dsh tag" },
];

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_CLIENT_LEN = 64;

/** 阶段 0 §0.3 aux 判据三类信号 + needsConfirm(判断类不替用户拍板,与客户端名无关)。 */
function auxReminderText(client: string): string {
  return [
    `[${client}] aux 判据提醒(判断类,须人工确认/needsConfirm):`,
    "① endpoint 路径:客户端是否有独立 aux 端点(如 /responses/compact)?",
    "② 独立 header:客户端是否发 compaction/title-gen 专属 header?",
    "③ body 特征:是否靠 tools 缺失 + thinking.disabled + max_tokens≤128 + system prompt 前缀判定?",
    "任一为真 → adapter.classifyRequest 必须能判 aux,否则 aux 请求误弹 form/误写 L0。recon 未定时仅给候选,不替用户拍板。",
  ].join("\n");
}

/** coverageReport:groups/stages/capabilities 三集合(机械断言 GWT① 覆盖)。 */
export function coverageReport(): {
  groups: GroupId[];
  stages: Set<StageId>;
  capabilities: Set<number>;
} {
  return {
    groups: ["2.1", "2.2", "2.3", "2.4", "2.5", "2.6"],
    stages: new Set(CHECKLIST_STEPS.map((s) => s.stage)),
    capabilities: new Set(CHECKLIST_STEPS.flatMap((s) => s.capabilities)),
  };
}

/** 生成 client 的 20 步清单(按能力裁剪);判断类 aux 提醒不替用户拍板。 */
export function generateChecklist(client: string, caps: ChecklistCapabilities): ChecklistResult {
  if (!client || !ID_PATTERN.test(client) || client.length > MAX_CLIENT_LEN) {
    throw new Error(`client 非法:${client}(仅字母数字开头,其后字母数字/点/下划线/连字符,≤${MAX_CLIENT_LEN} 字符)`);
  }
  // 数字开头 client(如 123agent)进生成代码/文件名会成非法标识符——对齐 T14 scaffold 的 camel 标识符闸
  const camel = client.replace(/[-_.]+([A-Za-z0-9])/g, (_, c: string) => c.toUpperCase());
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(camel)) {
    throw new Error(`client 非法:${client}(转为标识符后须以字母/下划线/$ 开头,数字开头不行)`);
  }
  const hasForm = caps.sessionForm === "form";
  const steps: GeneratedStep[] = CHECKLIST_STEPS.map((s) => ({
    ...s,
    // 能力裁剪:无 form 能力时 2.3 Form 载体组(step8-11)标 N/A,其余保留
    status: !hasForm && s.group === "2.3" ? "na" : "todo",
  }));
  const auxReminder = caps.auxKnown === true ? undefined : auxReminderText(client);
  return { client, steps, auxReminder };
}

/** 渲染清单为稳定文本(确定性)。 */
export function renderChecklist(r: ChecklistResult): string {
  const lines: string[] = [
    `adapt checklist(${r.client}):20 步 e2e 清单(按能力裁剪)`,
  ];
  if (r.auxReminder) lines.push("", r.auxReminder);
  const groups: GroupId[] = ["2.1", "2.2", "2.3", "2.4", "2.5", "2.6"];
  for (const g of groups) {
    lines.push("", `[${g}]`);
    for (const s of r.steps.filter((x) => x.group === g)) {
      const mark = s.status === "na" ? "N/A" : " ";
      lines.push(`  ${String(s.stepNo).padStart(2)}. [${mark}] ${s.title}  (能力 #${s.capabilities.join(",#")})`);
    }
  }
  return lines.join("\n") + "\n";
}
