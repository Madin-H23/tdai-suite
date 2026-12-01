/**
 * T13 adapt init+recon(issue #13):5 处差异表自动填 + recon 工作目录脚手架。
 *
 * 设计要点(取证落 PROGRESS 心跳 2026-11-18):
 * - 5 处差异官方定义=agents/adapter-agent-development.md §0.2:
 *   body shape / session_id header / 首帧元数据 role=user / ask-user tool / options 上限。
 * - **从 fixture 实测提取,不照抄官方人工结论**——官方文档已漂移(handler.ts 已删、
 *   首帧 role=user 条数源码 4 vs 文档 3),照抄会复现文档与源码的不一致。
 * - 判断类维度(session header / 首帧真输入 / options 上限)只给候选 + needsConfirm=true,
 *   不替用户拍板(票面红线:「判断类结论只给候选,人工确认」)。
 * - init 落点对齐官方约定 <root>/MemoryProxy/docs/<client>-recon/,二次幂等不覆盖用户 fixture。
 */
import { mkdirSync, existsSync, writeFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

export interface ReconRequest {
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

export interface ReconToolDef {
  name: string;
  schema: { required?: string[]; case?: string; [k: string]: unknown };
}

export interface ReconFixture {
  client: string;
  requests: ReconRequest[];
  toolDefs: ReconToolDef[];
}

/** 判断类结论的元数据:候选集(供人工确认)+是否需确认+来源说明。确定类候选为空。 */
export interface ReconMeta {
  candidates: string[];
  needsConfirm: boolean;
  evidence: string;
}

const UNKNOWN = "unknown";
const meta = (evidence: string, candidates: string[] = [], needsConfirm = false): ReconMeta => ({
  candidates,
  needsConfirm,
  evidence,
});

/** client 白名单(对齐 runtime.ts ID_PATTERN 先例):防路径穿越与模板注入(审查 P1)。 */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** fixture 入口形态闸:非法输入抛中文错,不吐英文栈(审查 P2 failure 明示)。 */
function assertFixtureShape(fixture: ReconFixture): void {
  if (!fixture || typeof fixture !== "object") throw new Error("fixture 不是对象(须含 requests/toolDefs)");
  if (!Array.isArray(fixture.requests)) throw new Error("fixture.requests 须为数组");
  if (fixture.toolDefs !== undefined && !Array.isArray(fixture.toolDefs)) {
    throw new Error("fixture.toolDefs 须为数组");
  }
  for (const [i, t] of (fixture.toolDefs ?? []).entries()) {
    if (!t || typeof t !== "object" || typeof t.name !== "string") {
      throw new Error(`fixture.toolDefs[${i}] 须为含 name 的对象`);
    }
  }
  for (const [i, r] of fixture.requests.entries()) {
    if (!r || typeof r !== "object") throw new Error(`fixture.requests[${i}] 不是对象`);
    // 必填校验(审查复核 P2):缺失或畸形都中文错,不放行到 Object.keys/extractMessages 裸抛
    if (typeof r.headers !== "object" || r.headers === null || Array.isArray(r.headers)) {
      throw new Error(`fixture.requests[${i}].headers 须为对象(缺失或类型不符)`);
    }
    if (typeof r.body !== "object" || r.body === null || Array.isArray(r.body)) {
      throw new Error(`fixture.requests[${i}].body 须为对象(缺失或类型不符)`);
    }
  }
}

export interface ReconTable {
  /** 1. body shape(确定类) */
  bodyShape: { field: string; userTextPath: string; contentType: string } & ReconMeta;
  /** 2. session_id header(判断类) */
  sessionHeader: { name: string; bodyFallback: boolean } & ReconMeta;
  /** 3. 首帧元数据 role=user(条数确定,真输入索引判断类) */
  firstFrameUser: { count: number; realInputIndex: number } & ReconMeta;
  /** 4. ask-user tool(name/case 未命中时转判断类) */
  askUserTool: { name: string; case: string; required: string[] } & ReconMeta;
  /** 5. options 上限(判断类) */
  optionsLimit: { truncated: boolean } & ReconMeta;
}

/** 从 body 取消息数组(messages[] 或 input[]),返回字段名与数组。 */
function extractMessages(body: Record<string, unknown>): { field: string; items: unknown[] } {
  for (const field of ["messages", "input"]) {
    if (Array.isArray(body[field])) return { field, items: body[field] as unknown[] };
  }
  return { field: UNKNOWN, items: [] };
}

/** 判定 content 形态:str / blocks(数组且含 text 字段)/ unknown。 */
function contentTypeOf(content: unknown): string {
  if (typeof content === "string") return "string";
  if (Array.isArray(content) && content.some((b) => b && typeof b === "object" && "text" in b)) {
    return "blocks";
  }
  return UNKNOWN;
}

/** 取 content 的可比较文本:str 直接返回,blocks 拼各 block.text(审查 P2:blocks 形态 meta 也须识别)。 */
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : ""))
      .join(" ");
  }
  return "";
}

/** 元数据消息签名:对齐官方 dsh 真输入过滤(审查 P2:原 META_PREFIXES 与官方不符)。 */
const META_SIGNATURES = [
  "<system-reminder",
  "<runtime_context",
  "<environment_context",
  "<context",
  "available_skills",
  "Current runtime context.", // 官方 user-query-extractor.ts 纯文本签名
];
const isMetaMessage = (m: Record<string, unknown>): boolean => {
  const text = contentText(m.content).trimStart();
  return META_SIGNATURES.some((p) => text.startsWith(p));
};

/** 从若干请求里筛 session header 候选(排除 content-type 等通用头)。 */
function sessionHeaderCandidates(requests: ReconRequest[]): string[] {
  const seen = new Set<string>();
  for (const r of requests) {
    for (const k of Object.keys(r.headers)) {
      const lower = k.toLowerCase();
      if (lower.includes("session") || (lower.includes("conversation") && lower.includes("id"))) {
        seen.add(k);
      }
    }
  }
  return [...seen].sort(); // 稳定排序,保证候选可复现
}

/**
 * 从 fixture 实测生成 5 处差异表。
 * 确定类(body shape/content/tool 名)直接取值;判断类(header/真输入/options)给候选+needsConfirm。
 */
export function analyzeRecon(fixture: ReconFixture): ReconTable {
  assertFixtureShape(fixture);
  const first = fixture.requests[0];

  // 1. body shape + content 形态 + 用户文本路径(从真输入 user 消息实测,非首条 meta)
  const { field, items } = first ? extractMessages(first.body) : { field: UNKNOWN, items: [] };
  const userMsgs = items
    .map((m, i) => ({ m: m as Record<string, unknown>, i }))
    .filter(({ m }) => m?.role === "user");
  const realInput = userMsgs.find(({ m }) => !isMetaMessage(m)); // 与首帧真输入同判据
  const contentType = realInput ? contentTypeOf(realInput.m.content) : UNKNOWN;
  const userTextPath =
    contentType === "string"
      ? `${field}[i].content`
      : contentType === "blocks"
        ? `${field}[i].content[j].text`
        : UNKNOWN;
  const bodyShape: ReconTable["bodyShape"] = {
    field,
    userTextPath,
    contentType,
    // 审查 P2:field/content/path 任一未识别即需人工确认,不把"未知"标成确定
    ...meta(
      `从 body 字段实测(有 messages→messages,有 input→input);content 取真输入消息`,
      [],
      field === UNKNOWN || contentType === UNKNOWN || userTextPath === UNKNOWN,
    ),
  };

  // 2. session header(判断类:给候选+人工确认)
  const candidates = sessionHeaderCandidates(fixture.requests);
  const sessionHeader: ReconTable["sessionHeader"] = {
    name: candidates[0] ?? UNKNOWN,
    // 审查:body 备份字段未在 fixture 中稳定体现,恒 false 仅作占位,判断类须人工核
    bodyFallback: false,
    ...meta(
      "从请求 headers 筛 *session*/*conversation-id* 候选;body 备份字段须人工核查(如 codex client_metadata.session_id)",
      candidates,
      true,
    ),
  };

  // 3. 首帧 role=user(条数=实测;真输入索引用共用签名判据,blocks 形态也识别;判断类)
  const realIdxEntry = userMsgs.find(({ m }) => !isMetaMessage(m));
  const firstFrameUser: ReconTable["firstFrameUser"] = {
    count: userMsgs.length,
    realInputIndex: realIdxEntry?.i ?? -1,
    ...meta(
      `实测 role=user 条数=${userMsgs.length}(不照抄文档)${realIdxEntry ? "" : ";未能定位真输入,须人工确认"}`,
      realIdxEntry ? [`${field}[${realIdxEntry.i}]`] : [],
      true,
    ),
  };

  // 4. ask-user tool:仅明确命中 ask/question 类才当确定类;无命中=unknown+候选+needsConfirm(审查 P1 不得把猜测标确定)
  const toolDefs = fixture.toolDefs ?? [];
  // 收窄正则(复核 P3):question 须独立词或 ask 前缀,避免 questionnaire_list/get_question_history 误命中
  const askTool = toolDefs.find((t) =>
    /ask[_-]?(user|question)|askuser|^(question|ask_question)$/i.test(t.name),
  );
  const schemaIncomplete = !!askTool && (askTool.schema?.case === undefined || askTool.schema?.required === undefined);
  const askUserTool: ReconTable["askUserTool"] = {
    name: askTool?.name ?? UNKNOWN,
    case: askTool?.schema?.case ?? UNKNOWN,
    required: askTool?.schema?.required ?? [],
    ...meta(
      askTool
        ? schemaIncomplete
          ? "命中 ask 工具但 schema 字段不全(case/required),须人工确认"
          : "从 toolDefs 命中 ask/question 类工具名"
        : "未识别到 ask-user 类工具,须人工从 toolDefs 选择",
      askTool && !schemaIncomplete ? [] : toolDefs.map((t) => t.name),
      !askTool || schemaIncomplete,
    ),
  };

  // 5. options 上限(fixture 无 UI 源码→无法判定,默认不截断+needsConfirm)
  const optionsLimit: ReconTable["optionsLimit"] = {
    truncated: false,
    ...meta(
      "fixture 未含 UI 源码,无法判定 options 上限;默认不截断(判断类,人工核 UI slice/maxOptions)",
      ["truncated=false", "truncated=true"],
      true,
    ),
  };

  return { bodyShape, sessionHeader, firstFrameUser, askUserTool, optionsLimit };
}

export interface InitReconOpts {
  /** 根目录(测试注入沙箱;生产由 CLI 传上游仓库根) */
  root: string;
  client: string;
}

export interface InitReconResult {
  dir: string;
  files: string[];
  scanReused: boolean;
}

const README_TEMPLATE = (client: string): string => `# ${client} recon —— 5 处差异抓包与分析

> 本目录由 \`tdai-connect adapt init ${client}\` 生成。产物对齐官方约定 MemoryProxy/docs/<agent>-recon/。

## 抓包前置
Node ≥18 客户端需加 \`NODE_OPTIONS='--use-env-proxy'\` 才认 HTTPS_PROXY(undici 默认不认)。

## 5 处差异(官方 agents/adapter-agent-development.md §0.2)
1. **body shape**:主字段 messages[] 还是 input[]?用户文本在 content(str) 还是 content[j].text(blocks)?
2. **session_id header**:哪个 header 是 sid?body 有无备份字段?
3. **首帧元数据 role=user**:几条?每条稳定签名?哪条是真用户输入?(注意:官方文档与源码可能漂移,以抓包为准)
4. **ask-user tool 名 + shape**:tool 名 + 参数 schema(必填字段/snake vs camel)。
5. **options 数量上限**:UI 源码 options.length/maxOptions/slice;无截断=不分页。

## 文件说明
- \`fixture-<client>.json\`:放抓到的请求样本(body+headers)+toolDefs,供 \`adapt recon\` 分析。
- \`diff-table.md\`:运行 \`adapt recon --fixtures\` 后把终端输出的 5 处差异表人工填入本文件(判断类维度须人工确认候选;CLI 不自动写盘,保留人工核对闸)。

## 纪律
判断类结论只给候选 + needsConfirm,不替用户拍板;严禁照抄漂移的官方文档路径。
**凭据脱敏**:抓包 headers 含 Authorization/Cookie/token 值时,落盘 fixture 前须删除其值、仅保留 header 名与结构,避免活凭据落盘或被误提交。
`;

const FIXTURE_TEMPLATE = (client: string): string =>
  `${JSON.stringify(
    {
      client,
      requests: [{ headers: { "content-type": "application/json" }, body: { messages: [] } }],
      toolDefs: [],
    },
    null,
    2,
  )}\n`;

const DIFF_TEMPLATE = (client: string): string => `# ${client} 5 处差异表(运行 adapt recon 后人工填入 + 确认)

| 维度 | 结论 | 候选 | 需人工确认 |
|---|---|---|---|
| body shape | (待填) | - | 否 |
| session header | (待填) | (待填) | 是 |
| 首帧 role=user | (待填) | (待填) | 是 |
| ask-user tool | (待填) | - | 否 |
| options 上限 | (待填) | (待填) | 是 |
`;

/**
 * 建 recon 工作目录脚手架:<root>/MemoryProxy/docs/<client>-recon/。
 * 二次调用幂等:目录已存在则不覆盖用户已抓的 fixture(scanReused=true)。
 */
export function initRecon(opts: InitReconOpts): InitReconResult {
  // 审查 P1:client 白名单校验(对齐 runtime.ts ID_PATTERN 先例),防路径穿越/模板注入
  if (!ID_PATTERN.test(opts.client)) {
    throw new Error(`client 非法: ${opts.client}(仅允许字母数字开头,其后字母数字/点/下划线/连字符)`);
  }
  const dir = join(opts.root, "MemoryProxy", "docs", `${opts.client}-recon`);
  // 归属断言兜底:resolve 后仍须位于 resolve(root) 之下(防 join 归一化逃逸)
  const rootAbs = resolve(opts.root);
  const dirAbs = resolve(dir);
  if (dirAbs !== rootAbs && !dirAbs.startsWith(rootAbs + sep)) {
    throw new Error(`client 落点越界: ${dirAbs}(不在 root ${rootAbs} 之下)`);
  }
  // 路径被普通文件占用 → 明确报错(审查:existsSync 真但非目录时静默返回成功)
  if (existsSync(dir) && !statSync(dir).isDirectory()) {
    throw new Error(`recon 路径被非目录占用:${dir}`);
  }
  mkdirSync(dir, { recursive: true });

  const fixtureName = `fixture-${opts.client}.json`;
  const files = ["README.md", fixtureName, "diff-table.md"];
  // 逐文件幂等:缺哪个补哪个;fixture 绝不覆盖用户抓包数据(审查 P1 虚报修复)
  const templates: Record<string, () => string> = {
    "README.md": () => README_TEMPLATE(opts.client),
    [fixtureName]: () => FIXTURE_TEMPLATE(opts.client),
    "diff-table.md": () => DIFF_TEMPLATE(opts.client),
  };
  let created = 0;
  for (const f of files) {
    const p = join(dir, f);
    if (!existsSync(p)) {
      // README/diff-table 可补;fixture 若不存在也补(存在则不碰,保用户数据)
      writeFileSync(p, templates[f](), { encoding: "utf-8", flag: "wx" });
      created++;
    }
  }
  return { dir, files, scanReused: created === 0 };
}
