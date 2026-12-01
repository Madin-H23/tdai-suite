#!/usr/bin/env node
import { Command } from "commander";
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, realpathSync, rmSync, renameSync } from "node:fs";
import { dirname, isAbsolute, resolve, join, sep, basename } from "node:path";
import { pathToFileURL } from "node:url";
import {
  draftFromAnswers,
  draftPaths,
  detectCustomProvider,
  takeoverNotice,
  missingNewAnswers,
  yesGuard,
  PI_NOTE,
  validateDraft,
} from "./runtime/runtime.js";
import { loadDescriptor, validateDescriptor } from "./engine/descriptor.js";
import { runEngine } from "./engine/engine.js";
import { getBuiltIn, listBuiltIn, userHome, BUILT_IN_IDS } from "./descriptors/index.js";
import { rollback as ledgerRollback, readLedger, LedgerCorruptedError } from "./ledger/ledger.js";
import { initRecon, analyzeRecon, type ReconFixture, type ReconMeta } from "./adapt/recon.js";
import { generateScaffold, DEFAULT_ANCHOR, type ScaffoldSnapshot, type ScaffoldOptions } from "./adapt/scaffold.js";
import { generateChecklist, renderChecklist, type ChecklistCapabilities } from "./adapt/checklist.js";
import { verifyGolden } from "./adapt/verify.js";
import { buildStatusMatrix, renderStatusMatrix, type ScanRow } from "./release/status.js";
import { runDoctor, type DoctorInput } from "./release/doctor.js";

/**
 * T01 CLI 骨架 + T05b connect 运行时接线(issue #23)。
 * 出口约定:帮助/版本/plan 预览/list/--detect = 0;错误 = 1;错误一律中文、统一走 run() 出口。
 * 审查修复:子命令逐一挂 exitOverride(否则 connect --bogus 等会绕过 run() 直接 process.exit);
 * configureOutput 静默 commander 英文横幅,错误按 err.code 出纯中文文案,不复读英文消息。
 *
 * connect 行为(T05b):
 * - connect <描述文件路径> → 默认 plan 只读预览(通道降级/接管代价明示);--apply 才真写
 * - connect --new → 生成描述文件草稿+自包含测试骨架(非交互=flags 全给;交互=逐题问)
 * - connect --detect → 检测模式:list 清单+pi 注明+外挂用法
 * - connect --yes → 仅限 header 预选(T08),M1 恒报错
 * - connect <id>(非路径非 --new)→ 查内置描述注册表(T07 起逐家落地);未内置报中文含清单+路径提示
 * list 行为(T05b):输出内置清单状态+pi 不进一期注明+外挂用法。
 */
export const COMMANDS = ["connect", "adapt", "status", "doctor", "rollback", "list"] as const;

const placeholderError = (name: string): Error =>
  new Error(`[占位] ${name} 命令将在后续票实现(见对应 issue)`);

const NEED_HARNESS =
  "connect 需要指定 harness(内置 id 或描述文件路径),或使用 --new 生成草稿";

/** 问答收集(--new 交互模式;非 TTY 环境由 missingNewAnswers 拦截引导用 flags)。 */
async function askMissing(missing: string[]): Promise<Record<string, string>> {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answers: Record<string, string> = {};
  try {
    for (const q of missing) answers[q] = (await rl.question(`${q}: `)).trim();
  } finally {
    rl.close();
  }
  return answers;
}

/** 空串归一为 undefined(T05b 审查 P1-1:交互回车默认→"" 直穿 ?? 兜底)。 */
const cleanStr = (v: string | undefined): string | undefined =>
  v && v.trim() ? v.trim() : undefined;

/**
 * 审查 P2:displayName 直接进 TS 字符串字面量 `"..."` 与 YAML 裸标量 `display_name: ...`。
 * 拒绝会断出代码/注入 YAML 的字符:控制字符/换行/双引号/反斜杠(断 TS 字符串)及 YAML 结构指示符
 * (`: #[]{}&*!|>'"%@\`` 等,避免裸标量被解析为映射/锚点/标签/多行块)。保留中文等 Unicode 字母数字。
 */
function safeDisplayName(v: string): boolean {
  return !/[\x00-\x1F\x7F"\\:#\[\]{}&*!|>'%@`,]/.test(v);
}

/** 审查 P2:sessionHeaderName 进 c.req.header("..."),须是合法 HTTP header token(RFC 7230)。 */
const HTTP_TOKEN = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/**
 * 把路径归一为「真实路径 + 统一大小写」用于隔离闸比较(审查 P1:--out 大小写/符号链接绕过破 GWT③)。
 * - realpathSync 解析 junction/符号链接/8.3 短名,得真实落点;路径不存在时沿父目录回溯到最近的已存在祖先,
 *   先 realpath 祖先再拼回剩余段,兼容「--out 指向待新建目录但其父经符号链接」的情况。
 * - Windows/NTFS 大小写不敏感:小写归一,使 `C:\Repo\Anchor` 与 `c:\repo\anchor\inside` 比出同一前缀。
 */
function normalizedRealPath(p: string): string {
  const abs = resolve(p);
  const parts: string[] = [];
  let cur = abs;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break; // 已到根仍不存在,退出(不会无限循环)
    parts.unshift(basename(cur));
    cur = parent;
  }
  let real: string;
  try {
    real = realpathSync(cur);
  } catch {
    real = cur;
  }
  const joined = parts.length ? join(real, ...parts) : real;
  return process.platform === "win32" ? joined.toLowerCase() : joined;
}

async function runConnect(args: {
  harness?: string;
  opts: Record<string, string | boolean | undefined>;
}): Promise<void> {
  const { harness, opts } = args;
  // 审查 P3-4:--opencode-version 仅对内置 opencode 生效,其余分支显式报互斥(不静默吞 flag)
  const versionFlagGiven = opts.opencodeVersion !== undefined;
  if (versionFlagGiven && (opts.new === true || opts.detect === true)) {
    throw new Error("--opencode-version 与 --new/--detect 互斥:该 flag 仅对 connect <内置 opencode id> 生效");
  }

  if (opts.new === true) {
    // flag 互斥(T05b 审查 P2-5):--new 与 --detect/--best 同给时后者会被静默吞,明示报错
    if (opts.detect === true || opts.best === true) {
      throw new Error("--new 与 --detect/--best 互斥:--new 只生成草稿,检测请在草稿就位后对草稿路径使用");
    }
    const answers: Record<string, string> = {};
    for (const k of ["id", "configFile", "protocol", "channel", "proxyBase", "proxyClient", "instance", "serverName"] as const) {
      const v = cleanStr(opts[k] as string | undefined);
      if (v) answers[k] = v;
    }
    const normalized: Record<string, string | undefined> = {
      id: answers.id,
      configFile: answers.configFile,
      protocol: answers.protocol,
      channelType: answers.channel,
      proxyBase: answers.proxyBase,
      proxyClient: answers.proxyClient,
      instance: answers.instance,
      serverName: answers.serverName,
    };
    let missing = missingNewAnswers(normalized);
    if (missing) {
      // 缺答案:交互补问(TTY 可用才可行,否则明示缺项退出)
      if (!process.stdin.isTTY) {
        throw new Error(`--new 缺少必答项:${missing};非交互环境请用 flags 提供全部答案`);
      }
      const keys = [
        ["id", "harness 标识(字母/数字开头,含 . _ -)"],
        ["configFile", "配置文件绝对路径"],
        ["channelType", "通道类型 proxy|mcp(回车默认 proxy)"],
        ["protocol", "协议 openai-chat|anthropic-messages|openai-responses(回车默认 openai-chat)"],
        ["proxyBase", "记忆代理地址(如 http://127.0.0.1:8420)"],
        ["proxyClient", "伪装 client(官方白名单之一,如 codebuddy)"],
        ["instance", "代理实例名"],
        ["serverName", "mcp 注册名(回车默认 tdai-memory)"],
      ] as const;
      // 只问缺项;回填按 key 精确对应(T05b 审查 P2-1 重构:消恒真三元与重复 filter)
      const missingKeys = keys.filter(([k]) => !normalized[k]);
      const prompted = await askMissing(missingKeys.map(([, q]) => q));
      for (const [k, q] of missingKeys) normalized[k] = cleanStr(prompted[q]);
      missing = missingNewAnswers(normalized);
      if (missing) throw new Error(`--new 缺少必答项:${missing}`);
    }
    const draft = draftFromAnswers({
      id: normalized.id as string,
      configFile: normalized.configFile as string,
      protocol: (normalized.protocol as "openai-chat" | undefined) ?? "openai-chat",
      channelType: (normalized.channelType as "proxy" | "mcp" | undefined) ?? "proxy",
      proxyBase: normalized.proxyBase,
      proxyClient: normalized.proxyClient,
      instance: normalized.instance,
      serverName: normalized.serverName,
    });
    const bad = validateDraft(draft.descriptorYaml);
    if (bad.length > 0) throw new Error(`--new 生成的草稿未通过 schema 校验:${bad.join(";")}`);
    const outDir = (cleanStr(opts.out as string | undefined)) || "./tdai-connect-drafts";
    const paths = draftPaths(resolve(outDir), normalized.id as string);
    // 重跑防静默覆盖(T05b 审查 P2-3):已存在须明示,不无提示覆盖
    if (existsSync(paths.yaml) || existsSync(paths.test)) {
      throw new Error(`草稿已存在:${paths.yaml};请更换 --id 或删除旧草稿后重试(不做无提示覆盖)`);
    }
    mkdirSync(dirname(paths.yaml), { recursive: true });
    writeFileSync(paths.yaml, draft.descriptorYaml, "utf-8");
    writeFileSync(paths.test, draft.testSkeleton, "utf-8");
    console.log(`草稿已生成(经 schema 校验零错误):`);
    console.log(`  描述文件:${paths.yaml}`);
    console.log(`  测试骨架:${paths.test}`);
    console.log("  骨架运行前置:在草稿所在项目 npm i -D yaml@^2 后执行 npx vitest run descriptor.test.ts");
    console.log("请人工核对路径与伪装 client 后,再用 connect <草稿路径> 做 plan 预览。");
    return;
  }

  if (opts.detect === true) {
    console.log("connect --detect(M1 内核阶段):");
    console.log(`  内置 harness:${listBuiltIn().map((d) => d.id).join(" / ")}(T07 起逐家落地,后续票追加)`);
    console.log(`  ${PI_NOTE}`);
    console.log(`  外挂:connect <描述文件路径> 可接任意 harness;--new 可生成草稿`);
    return;
  }

  if (!harness) throw new Error(NEED_HARNESS);

  const looksLikePath = /\.(yaml|yml)$/i.test(harness);
  let descriptor: import("./engine/descriptor.js").HarnessDescriptor;
  // --yes 契约(T08 接线):仅 header 预选双家放行(其 --yes 语义=跳过交互确认;
  // 当前 plan 默认只读+apply 需显式 --apply,--yes 为 no-op 预留;guardKeys 冲突闸不因 --yes 关闭)
  const isHeaderPreset = !looksLikePath && (harness === "hermes" || harness === "openclaw");
  const guard = yesGuard({ yes: opts.yes === true, hasHeaderPreset: isHeaderPreset });
  if (!guard.ok) throw new Error(guard.message ?? "--yes 不生效");

  if (!looksLikePath) {
    // 内置 id(T07 起逐家落地;未知 id 报内置清单);opencode 传版本显式选择(T10)
    if (harness !== "opencode" && versionFlagGiven) {
      throw new Error(`--opencode-version 仅对内置 opencode 生效,当前 harness「${harness}」不支持该 flag`);
    }
    descriptor = getBuiltIn(harness, {
      opencodeVersion: cleanStr(opts.opencodeVersion as string | undefined),
    });
  } else {
    if (versionFlagGiven) {
      throw new Error("--opencode-version 仅对内置 opencode 生效,外挂描述文件请在 YAML 中自行声明版本形态");
    }
    const abs = resolve(harness);
    if (!existsSync(abs)) throw new Error(`描述文件不存在:${abs}`);
    descriptor = loadDescriptor(readFileSync(abs, "utf-8"));
    const errs = validateDescriptor(descriptor);
    if (errs.length > 0) throw new Error(`描述文件校验失败:${errs.join(";")}`);
  }

  // 凭据提示(Q12 分档,descriptor 元数据驱动——T07 审查 P2-2:消 CLI 硬编码 if 分支)
  if (descriptor.credentialNote) {
    console.log(`  ℹ ${descriptor.credentialNote}`);
  }
  // 硬约束文案(T08 票面:出现在 plan 确认提示)
  for (const note of descriptor.hardNotes ?? []) {
    console.log(`  ⚠ ${note}`);
  }

  // --best 检测:现有配置指向非官方默认供应商时,显著提示模型接管代价(plan 文案前置)
  if (opts.best === true && existsSync(descriptor.detect.configFile)) {
    try {
      const cfg = JSON.parse(readFileSync(descriptor.detect.configFile, "utf-8")) as Record<string, unknown>;
      const hit = detectCustomProvider(cfg);
      if (hit.found) console.log(takeoverNotice(hit.provider ?? ""));
    } catch {
      // 配置损坏不阻断 plan(检测是增强信息,非闸门);引擎侧写入前仍会预解析报错
    }
  }

  const result = await runEngine(descriptor, {
    workDir: process.cwd(),
    ledgerPath: resolve(".tdai-connect-ledger.json"),
    mode: opts.apply === true ? "apply" : "plan",
  });

  console.log(`plan(${descriptor.id},通道 ${result.selectedChannel.type}${result.degradedFrom ? `,由 ${result.degradedFrom} 降级` : ""}):`);
  if (result.degradeNotice) console.log(`  ⚠ ${result.degradeNotice}`);
  if (result.configFileFound === false) {
    console.log(`  ⚠ 检测:配置文件不存在(${descriptor.detect.configFile})——首次接入将新建`);
  }
  for (const c of result.changes) {
    console.log(`  变更:${c.file}${c.anchor ? `(锚点 ${c.anchor})` : ""}`);
    console.log(`  写入键:${JSON.stringify(c.patch)}`);
  }
  if (result.changes.length === 0 && result.scanReused) {
    console.log("  已配置过(幂等):无新变更,不重复写入。");
  }
  if (result.selectedChannel.type === "guide") {
    console.log("  guide 通道:仅输出接入指引,不做声明式写入。");
  }
  if (opts.apply === true) {
    console.log(`apply 完成,事务 id:${result.txId ?? "(无变更,未记新事务)"};回滚:rollback <txId>`);
    // verify 提示(T08 审查 P1-3:票面要求硬约束出现在 plan 确认与 verify 提示)
    if (result.verify) {
      console.log(`verify:${result.verify.ok ? "PASS" : "FAIL"}——${result.verify.detail}`);
    }
    for (const note of descriptor.hardNotes ?? []) {
      console.log(`  ⚠ ${note}`);
    }
    console.log("  提醒:复跑 apply 时,若配置中模板管理键已被手工修改(如 x-conversation-id),将按冲突保护要求人工确认,不会静默覆盖。");
  } else {
    console.log("plan 只读预览,未写盘;确认后加 --apply 执行写入。");
  }
}

/** T26 CLI rollback 接线(补票 #26):账本回滚的用户可感知出口。 */
function runRollback(args: { txId?: string; ledger?: string }): void {
  const ledgerPath = args.ledger ? resolve(args.ledger) : resolve(".tdai-connect-ledger.json");
  const state = readLedger({ ledgerPath });
  if (state.corrupted) {
    throw new LedgerCorruptedError("读取到损坏账本");
  }

  if (!args.txId) {
    // 无参数:列出账本事务清单(txId/时间/tool/keys),标注已回滚(票面 GWT)
    const entries = state.entries;
    if (entries.length === 0) {
      console.log("账本暂无事务记录。");
      return;
    }
    console.log(`账本事务(${ledgerPath})——共 ${entries.length} 笔:`);
    for (const e of entries.slice().reverse()) {
      const mark = e.rolledBack ? " [已回滚]" : "";
      const keys = e.keys?.length ? ` keys=${e.keys.join(",")}` : "";
      console.log(
        `  ${e.txId} | ${e.timestamp} | ${e.tool}${keys} | ${e.file}${mark}`,
      );
    }
    return;
  }

  // 有 txId:直接交给 T03 账本回滚(未知/已回滚/损坏/漂移的中文文案由底层统一给出)。
  // 不在此处用 find 预判 rolledBack——T03 rollback 按 txId 聚合(filter pending 条目),
  // 首条已回滚但同事务其余条目 pending 时,预判会误拒合法回滚(审查 P1)。
  const files = state.entries
    .filter((e) => e.txId === args.txId)
    .map((e) => e.file);
  ledgerRollback(args.txId, { ledgerPath });
  const shown = [...new Set(files)].join(", ");
  console.log(`已回滚 ${shown || "(未知文件)"} (txId ${args.txId})`);
}

/**
 * T13 adapt init/recon CLI 接线(issue #13,用户裁决选项①):把已审内核接到用户可感知出口。
 * 沙箱纪律:root/fixtures 全部由 flag 注入,默认落 cwd 下的上游仓库结构,测试/生产都可隔离。
 * 判断类维度(session header/首帧真输入/options)按内核 needsConfirm 原样标注候选,不替用户拍板。
 */
const ADAPT_USAGE = "adapt 用法: adapt init <client> [--root <dir>] | adapt recon <client> --fixtures <file> [--root <dir>] | adapt scaffold <client> --out <dir> [--root <dir>] [--anchor-commit <sha>] | adapt checklist <client> [--session-form <f>] [--session-header <name>] [--aux-known] | adapt verify <client> [--root <dir>]";

/**
 * 生成标准 unified diff(最小 hunk + 3 行上下文),供 git apply 在锚点工作树上复核(GWT②)。
 *
 * EOF 换行态处理(P1③,四件套复核抓出的语义缺陷):git 用 `\ No newline at end of file` 标记表达
 * "该行无末尾换行"。三种情形必须区分:
 *  a) before 末行无换行、after 对应行也无换行且仍是末行(纯追加在它之前) → context 行后补单个标记。
 *  b) 删除段末行(before 末行无换行) → 该 `-` 行后补标记。
 *  c) 新增段末行(after 末行无换行) → 该 `+` 行后补标记。
 *  ★关键陷阱:无换行的 before 末行若在 after 中变成"非末行"(其后追加了新行,换行态从无→有),
 *    不能把它当 context 行补标记——那等于谎称新文件该行也无换行,git apply 会把后续 `+` 行拼到它上面
 *    (实测 `display_name: DeepSeek    - agent_source: alt-harness` 粘行,YAML 损坏)。正确做法是把它
 *    拆成 `-旧行`(+no-newline 标记) + `+旧行`(正常换行)两行表达换行态变化。
 */
function minimalUnifiedDiff(before: string, after: string, path: string): string {
  const beforeNoNewline = before.length > 0 && !before.endsWith("\n");
  const afterNoNewline = after.length > 0 && !after.endsWith("\n");
  const b = before.split("\n");
  const a = after.split("\n");
  if (b.length > 0 && b[b.length - 1] === "") b.pop(); // 末尾换行的产物,不是真实文件行
  if (a.length > 0 && a[a.length - 1] === "") a.pop();
  let pre = 0;
  while (pre < b.length && pre < a.length && b[pre] === a[pre]) pre++;
  let suf = 0;
  while (
    suf < b.length - pre && suf < a.length - pre &&
    b[b.length - 1 - suf] === a[a.length - 1 - suf]
  ) suf++;
  const ctx = 3;
  const hbStart = Math.max(0, pre - ctx);
  const hbEnd = Math.min(b.length, b.length - suf + ctx);
  const haStart = Math.max(0, pre - ctx);
  const haEnd = Math.min(a.length, a.length - suf + ctx);
  const bLast = b.length - 1;
  const aLast = a.length - 1;
  const NL = "\\ No newline at end of file";
  const out: string[] = [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${hbStart + 1},${hbEnd - hbStart} +${haStart + 1},${haEnd - haStart} @@`,
  ];
  // 输出一个 context 行:处理换行态变化(单侧末行无换行 → 拆 -/+ 对)。
  const pushContext = (bi: number, ai: number): void => {
    const bNoNL = beforeNoNewline && bi === bLast;
    const aNoNL = afterNoNewline && ai === aLast;
    if (bNoNL && aNoNL) {
      out.push(" " + b[bi], NL); // 两侧都无换行且都是末行:单个标记
    } else if (bNoNL || aNoNL) {
      // 仅一侧无换行(换行态变化):拆成 -/+ 对,各自带正确标记,避免 git 把后续行粘连
      out.push("-" + b[bi]);
      if (bNoNL) out.push(NL);
      out.push("+" + a[ai]);
      if (aNoNL) out.push(NL);
    } else {
      out.push(" " + b[bi]);
    }
  };
  for (let i = hbStart; i < pre; i++) pushContext(i, i); // 公共前缀(before/after 索引相同)
  for (let i = pre; i < b.length - suf; i++) {
    out.push("-" + b[i]);
    if (beforeNoNewline && i === bLast) out.push(NL); // 删除段末行
  }
  for (let i = pre; i < a.length - suf; i++) {
    out.push("+" + a[i]);
    if (afterNoNewline && i === aLast) out.push(NL); // 新增段末行
  }
  // 公共后缀:before 索引 i 对应 after 索引 i - b.length + a.length
  for (let i = b.length - suf; i < hbEnd; i++) pushContext(i, i - b.length + a.length);
  out.push("");
  return out.join("\n");
}

/** scaffold 锚点 7(+2 可选 session form)落点相对路径(实测 b26cd24,与内核 snapshot 字段一一对应)。 */
const SCAFFOLD_SOURCES: Record<keyof ScaffoldSnapshot, string> = {
  agentKinds: "MemoryProxy/src/agent-adapters/types.ts",
  factoryIndex: "MemoryProxy/src/agent-adapters/index.ts",
  strategyIndex: "MemoryProxy/src/pipeline/strategies/agent/index.ts",
  creditReporter: "MemoryProxy/src/credit-reporter.ts",
  supportedAgents: "MemoryProxy/src/supported-agents.ts",
  gatewayYaml: "MemoryCore/tdai-gateway.standalone.yaml",
  sessionKey: "MemoryProxy/src/session/session-key.ts",
  headerOnlyPreset: "MemoryProxy/src/session/preset.ts",
  headlessRunner: "MemoryProxy/src/pipeline/runners/openai-chat.ts",
};
/** 必读的 7 落点(缺则报错);L7 两落点按 sessionForm 需要才读。 */
const SCAFFOLD_REQUIRED: (keyof ScaffoldSnapshot)[] = [
  "agentKinds", "factoryIndex", "strategyIndex", "creditReporter", "supportedAgents", "gatewayYaml", "sessionKey",
];

function runAdapt(args: {
  subcommand?: string;
  client?: string;
  root?: string;
  fixtures?: string;
  out?: string;
  anchorCommit?: string;
  protocol?: string;
  displayName?: string;
  sessionForm?: string;
  sessionHeader?: string;
  auxKnown?: boolean;
}): void {
  const { subcommand, client } = args;
  const root = resolve(args.root ?? ".");

  if (!subcommand) throw new Error(`adapt 缺少子命令(init/recon/scaffold/checklist/verify)。${ADAPT_USAGE}`);
  if (!["init", "recon", "scaffold", "checklist", "verify"].includes(subcommand)) {
    throw new Error(`未知 adapt 子命令「${subcommand}」(当前支持 init/recon/scaffold/checklist/verify)。${ADAPT_USAGE}`);
  }
  if (!client) throw new Error(`adapt ${subcommand} 缺少客户端名。${ADAPT_USAGE}`);

  // checklist:按客户端能力生成 20 步 e2e 清单(判断类 aux 提醒不替用户拍板)
  if (subcommand === "checklist") {
    if (!args.sessionForm || !["header-only", "headless", "form"].includes(args.sessionForm)) {
      throw new Error(`--session-form 非法或缺失:${args.sessionForm ?? "(空)"}(须 header-only|headless|form)${ADAPT_USAGE}`);
    }
    if (args.sessionHeader !== undefined && !/^[A-Za-z0-9-]+$/.test(args.sessionHeader)) {
      throw new Error(`--session-header 非法:${args.sessionHeader}(须合法 HTTP header token)`);
    }
    const caps: ChecklistCapabilities = {
      sessionForm: args.sessionForm as ChecklistCapabilities["sessionForm"],
      hasSessionHeader: !!args.sessionHeader,
      sessionHeaderName: args.sessionHeader || undefined,
      auxKnown: args.auxKnown === true,
    };
    const result = generateChecklist(client as string, caps);
    console.log(renderChecklist(result).trimEnd());
    return;
  }

  // verify:对照 dsh golden 校验锚点快照 + 清单结构(双覆盖,fail-closed)
  if (subcommand === "verify") {
    if (existsSync(root) && !statSync(root).isDirectory()) {
      throw new Error(`锚点源码根目录被非目录占用:${root}(--root 须指向目录)`);
    }
    // 只读锚点 7 落点快照(复用 scaffold 的真实路径清单),缺必读落点报错
    const snapshot = {} as ScaffoldSnapshot;
    for (const [key, rel] of Object.entries(SCAFFOLD_SOURCES) as [keyof ScaffoldSnapshot, string][]) {
      const abs = join(root, rel);
      if (!existsSync(abs)) {
        if (SCAFFOLD_REQUIRED.includes(key)) throw new Error(`锚点源码缺失:${abs}(--root 须指向含上游 7 落点的源码树)`);
        continue;
      }
      snapshot[key] = readFileSync(abs, "utf-8");
    }
    // 可选:按当前 flag 生成清单一起做结构校验;未给 session-form 则只校验 golden 痕迹
    let checklist;
    if (args.sessionForm && ["header-only", "headless", "form"].includes(args.sessionForm)) {
      checklist = generateChecklist(client as string, {
        sessionForm: args.sessionForm as ChecklistCapabilities["sessionForm"],
        hasSessionHeader: !!args.sessionHeader,
        sessionHeaderName: args.sessionHeader || undefined,
        auxKnown: args.auxKnown === true,
      });
    }
    const report = verifyGolden(snapshot, client as string, checklist);
    console.log(`adapt verify(${client}) golden 校验:${report.ok ? "PASS" : "FAIL"}`);
    for (const c of report.checks) {
      console.log(`  [${c.ok ? "✓" : "✗"}] ${c.kind}: ${c.name}${c.ok ? "" : ` — ${c.detail ?? ""}`}`);
    }
    if (!report.ok) {
      // run() 统一出口靠异常决定返回码(不读 process.exitCode)——FAIL 抛中文错让 exit=1(不假绿)
      throw new Error(`adapt verify(${client}) golden 校验未通过:\n${report.failures.map((f) => `  - ${f}`).join("\n")}`);
    }
    return;
  }

  if (subcommand === "init") {
    // 审查 P2(OCR):root 是普通文件时内核 mkdirSync 撞 ENOTDIR 吐英文栈——前置中文闸守住
    if (existsSync(root) && !statSync(root).isDirectory()) {
      throw new Error(`产物根目录被非目录占用:${root}(--root 须指向目录)`);
    }
    const result = initRecon({ root, client });
    console.log(`adapt init(${client}) 产物目录:${result.dir}`);
    console.log(`  状态:${result.scanReused ? "目录已存在,复用(未覆盖已有抓包数据)" : "初建"}`);
    console.log(`  文件:${result.files.join(" / ")}`);
    console.log("  下一步:按 README.md 抓包→样本填入 fixture→跑 adapt recon --fixtures <样本.json>→把输出人工填入 diff-table.md(判断类须人工确认,不自动写盘)");
    console.log("  ⚠ 抓包前删掉 Authorization/Cookie/token 等凭据值,仅留 header 名与结构(凭据脱敏)。");
    return;
  }

  // scaffold:从锚点源码树实提取 7 落点快照 → 内核生成 patch → 产物写 --out(锚点树零改动)
  if (subcommand === "scaffold") {
    if (existsSync(root) && !statSync(root).isDirectory()) {
      throw new Error(`锚点源码根目录被非目录占用:${root}(--root 须指向目录)`);
    }
    if (!args.out) throw new Error(`adapt scaffold 缺少 --out <产物目录>。${ADAPT_USAGE}`);
    const outDir = resolve(root, args.out);
    // 审查 P1:--out 落在 root 内会把产物写进锚点源码树,破坏「官方工作树零改动」(GWT③)——显式拒绝。
    // 归一为真实路径+统一大小写后比较:挡住大小写变体(NTFS 不敏感)、junction/符号链接指向 root 内的绕过。
    const rootReal = normalizedRealPath(root);
    const outReal = normalizedRealPath(outDir);
    if (outReal === rootReal || outReal.startsWith(rootReal.endsWith(sep) ? rootReal : rootReal + sep)) {
      throw new Error(`产物目录 --out 不得位于锚点源码根 --root 之内:${outDir}(须分离,保证锚点树零改动)`);
    }
    if (existsSync(outDir) && !statSync(outDir).isDirectory()) {
      throw new Error(`产物目录被非目录占用:${outDir}(--out 须指向目录)`);
    }
    // 审查 P2:anchorCommit 格式校验(防止任意字符串冒用为溯源锚点)
    const anchorCommit = args.anchorCommit ?? DEFAULT_ANCHOR;
    if (!/^[0-9a-f]{7,40}$/i.test(anchorCommit)) {
      throw new Error(`--anchor-commit 非法:${anchorCommit}(须 7-40 位十六进制 commit sha)`);
    }
    // 必填能力 flag(判断类不替用户拍板,须显式给出)
    if (!args.protocol || !["openai-chat", "openai-responses", "anthropic"].includes(args.protocol)) {
      throw new Error(`--protocol 非法或缺失:${args.protocol ?? "(空)"}(须 openai-chat|openai-responses|anthropic)`);
    }
    const displayName = cleanStr(args.displayName);
    if (!displayName) throw new Error("adapt scaffold 缺少或空白 --display-name(客户端显示名)");
    // 审查 P2:displayName 直接插值进 TS 字符串字面量与 YAML 裸标量——拒绝引号/换行/YAML 结构符,防注入生成代码
    if (!safeDisplayName(displayName)) {
      throw new Error(`--display-name 非法:${displayName}(不得含引号/反斜杠/换行/控制字符或 YAML 结构符 :#[]{}&*!|>'%@\`)`);
    }
    if (!args.sessionForm || !["header-only", "headless", "form"].includes(args.sessionForm)) {
      throw new Error(`--session-form 非法或缺失:${args.sessionForm ?? "(空)"}(须 header-only|headless|form)`);
    }
    // --session-header 的值即专属头名(如 x-alt-session);空/未给 = 无专属头(判断类不自行拍板)
    const sessionHeaderName = cleanStr(args.sessionHeader);
    // 审查 P2:header 名进 c.req.header("...")——须合法 HTTP token,拒绝引号等注入字符
    if (sessionHeaderName !== undefined && !HTTP_TOKEN.test(sessionHeaderName)) {
      throw new Error(`--session-header 非法:${sessionHeaderName}(须合法 HTTP header token:字母数字开头,其后字母数字或连字符)`);
    }
    const hasHeader = sessionHeaderName !== undefined;

    // 从锚点源码树逐字读落点(只读取证,不写锚点树——GWT③)。7 必读缺失报错;L7 两落点(按能力需要)缺失跳过,内核按需报错。
    const snapshot = {} as ScaffoldSnapshot;
    for (const [key, rel] of Object.entries(SCAFFOLD_SOURCES) as [keyof ScaffoldSnapshot, string][]) {
      const abs = join(root, rel);
      const required = SCAFFOLD_REQUIRED.includes(key);
      if (!existsSync(abs)) {
        if (required) throw new Error(`锚点源码缺失:${abs}(--root 须指向含上游 7 落点的源码树)`);
        continue; // L7 可选落点缺失 → undefined,内核 L7 需要时会明确报错
      }
      try {
        snapshot[key] = readFileSync(abs, "utf-8");
      } catch (err) {
        throw new Error(`锚点源码读取失败:${abs}——${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const options: ScaffoldOptions = {
      client: client as string,
      protocol: args.protocol as ScaffoldOptions["protocol"],
      displayName,
      capabilities: { sessionForm: args.sessionForm as ScaffoldOptions["capabilities"]["sessionForm"], hasSessionHeader: hasHeader, sessionHeaderName },
      anchorCommit,
    };
    const result = generateScaffold(snapshot, options);

    // 产物落 --out(不碰锚点树):manifest.json + patches/*.patch + new-files/*。审查 P2:写入异常统一中文包裹
    try {
      // 审查 P2:换 session-form 重生成时旧 patch/骨架会残留(如上次 header-only 的 preset.patch),
      // 审阅者 apply 全部会误用陈旧补丁——写入前先清空本工具的两个产物子目录(只清 patches/new-files,
      // 不动 --out 根下其它用户文件)。
      for (const sub of ["patches", "new-files"]) {
        const subAbs = join(outDir, sub);
        if (existsSync(subAbs)) rmSync(subAbs, { recursive: true, force: true });
      }
      mkdirSync(join(outDir, "patches"), { recursive: true });
      mkdirSync(join(outDir, "new-files"), { recursive: true });
      // 审查 P2(安全复核二轮):out 根 manifest.json 不在 rmSync 清理范围。直接 writeFileSync 会被两类链接绕过破 GWT③:
      //  ①悬空符号链接——existsSync 跟随返回 false,lstat 闸被跳过,write 跟随链接在 root 内新建文件;
      //  ②硬链接——isSymbolicLink=false,write 以 'w' 截断同一 inode,直接覆写 root 源码。
      // 根治:写唯一临时文件后 renameSync 原子替换——rename 替换「目录项」而非跟随链接/写原 inode,
      // 一次封死符号链接+硬链接+TOCTOU。(patches/new-files 写入前已 rmSync+重建,符号链接目录已被删,内部安全)
      const manifestPath = join(outDir, "manifest.json");
      const manifestTmp = join(outDir, `.manifest.json.tmp-${process.pid}-${Date.now()}`);
      try {
        writeFileSync(manifestTmp, JSON.stringify(result.manifest, null, 2) + "\n", "utf-8");
        renameSync(manifestTmp, manifestPath);
      } finally {
        if (existsSync(manifestTmp)) rmSync(manifestTmp, { force: true });
      }
      for (const p of result.patches) {
        const patchFile = join(outDir, "patches", p.path.replace(/[\\/]/g, "__") + ".patch");
        // 生成标准 unified diff:找 before/after 公共前后缀,仅替换中间差异段 + 3 行上下文。
        // 审查发现:全文件替换的 `@@ -1,N +1,M @@` + 全 -/全 + 形态 git apply 拒收(GWT② 失效)——须最小 hunk。
        writeFileSync(patchFile, minimalUnifiedDiff(p.before, p.after, p.path), "utf-8");
      }
      for (const f of result.newFiles) {
        const abs = join(outDir, "new-files", f.path.replace(/[\\/]/g, "__"));
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, f.content, "utf-8");
      }
      writeFileSync(join(outDir, "new-files", result.testFile.path.replace(/[\\/]/g, "__")), result.testFile.content, "utf-8");
    } catch (err) {
      throw new Error(`产物写入失败:${outDir}——${err instanceof Error ? err.message : String(err)}(检查 --out 路径权限与磁盘空间)`);
    }

    console.log(`adapt scaffold(${client}) 锚点 ${result.manifest.anchorCommit}:`);
    console.log(`  生成参数:protocol=${args.protocol},session-form=${args.sessionForm},session-header=${sessionHeaderName ?? "(无)"},display-name=${displayName},anchor=${anchorCommit}`);
    console.log(`  落点 patch:${result.patches.length} 处 → ${join(outDir, "patches")}`);
    for (const p of result.patches) console.log(`    - ${p.path}`);
    console.log(`  manifest:${join(outDir, "manifest.json")}(锚点+每文件 sha256,供复核)`);
    console.log(`  新建骨架:${result.newFiles.length} 文件 + 1 自测 → ${join(outDir, "new-files")}`);
    console.log("  ⚠ 产物为 diff/骨架,须人工 review 后手工应用;CLI 绝不自动改官方源码(官方工作树零改动)。");
    return;
  }

  // recon:--fixtures 指向抓包样本 JSON(单文件;多文件由调用方合并或分别跑)
  // 审查 P2(code-review/OCR):--root 须生效——fixtures 相对 root 解析(绝对路径自动忽略 root),
  // 否则 usage 承诺的 [--root] 是死参数,相对路径静默按 cwd 解析误导用户。
  if (!args.fixtures) throw new Error(`adapt recon 缺少 --fixtures <样本.json>。${ADAPT_USAGE}`);
  const abs = resolve(root, args.fixtures);
  if (!existsSync(abs)) throw new Error(`fixture 文件不存在:${abs}(请检查 --fixtures 路径与 --root)`);
  // 审查 P2(p3c/OCR):目录/权限错误与 JSON 解析错误分开报,避免误诊「不是合法 JSON」
  if (statSync(abs).isDirectory()) throw new Error(`fixture 路径是目录不是文件:${abs}(请指向具体 .json)`);
  let raw: string;
  try {
    raw = readFileSync(abs, "utf-8");
  } catch (err) {
    throw new Error(`fixture 文件读取失败:${abs}——${err instanceof Error ? err.message : String(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`fixture 文件不是合法 JSON:${abs}`);
  }
  const table = analyzeRecon(parsed as ReconFixture);

  // 判断类维度用 needsConfirm + candidates 标注,确定类给实值——与内核 ReconTable 语义一致
  const flag = (m: ReconMeta): string =>
    m.needsConfirm ? ` [需人工确认${m.candidates.length ? `;候选:${m.candidates.join(" | ")}` : ""}]` : "";

  console.log(`adapt recon(${client}) 5 处差异表(来源 ${abs}):`);
  console.log(
    `  1. body shape:字段=${table.bodyShape.field},text 路径=${table.bodyShape.userTextPath},content=${table.bodyShape.contentType}${flag(table.bodyShape)}`,
  );
  console.log(
    `  2. session header:name=${table.sessionHeader.name},body 备份=${table.sessionHeader.bodyFallback ? "有" : "无"}${flag(table.sessionHeader)}`,
  );
  console.log(
    `  3. 首帧 role=user:条数=${table.firstFrameUser.count},真输入索引=${table.firstFrameUser.realInputIndex}${flag(table.firstFrameUser)}`,
  );
  console.log(
    `  4. ask-user tool:name=${table.askUserTool.name},case=${table.askUserTool.case},required=[${table.askUserTool.required.join(",")}]${flag(table.askUserTool)}`,
  );
  console.log(
    `  5. options 上限:truncated=${table.optionsLimit.truncated}${flag(table.optionsLimit)}`,
  );
  console.log("  说明:标注[需人工确认]的判断类结论只给候选,请人工核对抓包后确认;未确认前不接入。");
}

export function buildProgram(): Command {
  const program = new Command();
  program
    .name("tdai-connect")
    .description("记忆系统 × AI harness 一键接入 CLI")
    .version("0.0.1")
    // 静默 commander 自带的英文错误横幅(writeErr),中文报错由 run() 统一负责
    .configureOutput({ writeErr: () => {} });

  program
    .command("connect")
    .description("一键接入指定 harness(detect→scan→plan→apply→verify,可回滚)")
    .argument("[harness]", "harness id 或描述文件路径")
    .option("--new", "问答生成新 harness 描述文件草稿+测试骨架")
    .option("--detect", "仅检测:输出清单/pi 注明/外挂用法")
    .option("--best", "自动选最高可用通道(检测到自定义供应商时显著提示接管代价)")
    .option("--apply", "执行写入(默认 plan 只读预览)")
    .option("--yes", "跳过确认(仅限 header 预选通道,T08 落地后生效)")
    .option("--opencode-version <v>", "opencode 版本(1.x|2.0;不指定则读现有配置自动判定,无法判定明示两种选择)")
    .option("--id <id>", "--new: harness 标识")
    .option("--config-file <path>", "--new: 配置文件绝对路径")
    .option("--protocol <p>", "--new: 协议(openai-chat|anthropic-messages|openai-responses)")
    .option("--channel <t>", "--new: 通道类型(proxy|mcp)")
    .option("--proxy-base <url>", "--new: 记忆代理地址")
    .option("--proxy-client <c>", "--new: 伪装 client(官方白名单之一)")
    .option("--instance <i>", "--new: 代理实例名")
    .option("--server-name <n>", "--new: mcp 注册名")
    .option("--out <dir>", "--new: 产出目录(默认 ./tdai-connect-drafts)")
    .action(async (harness: string | undefined, opts: Record<string, string | boolean | undefined>) => {
      await runConnect({ harness, opts });
    });

  program
    .command("adapt")
    .description("为未支持的 harness 生成 Proxy 侧适配骨架(init/recon/scaffold/checklist/verify 已实装)")
    .argument("[subcommand]", "adapt 子命令(init|recon|scaffold|checklist|verify)")
    .argument("[client]", "客户端名")
    .option("--root <dir>", "锚点源码根目录(默认 cwd;测试/沙箱注入)")
    .option("--fixtures <file>", "recon 抓包样本 JSON 路径")
    .option("--out <dir>", "scaffold 产物目录(patch/manifest/骨架落此;相对 root 解析)")
    .option("--anchor-commit <sha>", "scaffold 锁定的锚点 commit(写入 manifest;默认 b26cd24)")
    .option("--protocol <p>", "scaffold: 协议(openai-chat|openai-responses|anthropic)")
    .option("--display-name <name>", "scaffold: 客户端显示名")
    .option("--session-form <f>", "scaffold: 会话形态(header-only|headless|form,判断类须人工确认)")
    .option("--session-header <name>", "scaffold/checklist: 客户端专属 session header 名(空=无)")
    .option("--aux-known", "checklist/verify: aux 能力已由 recon 判定(缺省=false→附 aux 判据提醒)")
    .action((subcommand: string | undefined, client: string | undefined, opts: {
      root?: string; fixtures?: string; out?: string; anchorCommit?: string;
      protocol?: string; displayName?: string; sessionForm?: string; sessionHeader?: string;
      auxKnown?: boolean;
    }) => {
      runAdapt({
        subcommand, client, root: opts.root, fixtures: opts.fixtures, out: opts.out,
        anchorCommit: opts.anchorCommit, protocol: opts.protocol, displayName: opts.displayName,
        sessionForm: opts.sessionForm, sessionHeader: opts.sessionHeader, auxKnown: opts.auxKnown,
      });
    });

  program
    .command("status")
    .description("查看本机所有 harness × 通道的接入状态矩阵")
    .option("--home <dir>", "配置根 home 目录(缺省 homedir();测试/沙箱注入,只读存在性不读内容)")
    .action((opts: { home?: string }) => {
      // 只读 existsSync 配置路径存在性(不读内容、不修改真实配置——生产不可触碰)
      const home = opts.home ? resolve(opts.home) : userHome();
      const realHome = userHome();
      // descriptor 的 configFile 由 joinHome()=join(homedir(),...) 生成绝对路径(不以 ~ 开头),
      // 旧版 replace(/^~.../,home) 恒 no-op → 探测真实 home(死参数+假绿)。把真实 home 前缀替换为注入 home。
      const inHome = (p: string): string => {
        if (p.startsWith(realHome)) return join(home, p.slice(realHome.length));
        if (p.startsWith("~")) return join(home, p.slice(1).replace(/^[/\\]/, ""));
        return p;
      };
      const rows: ScanRow[] = listBuiltIn().map((d) => ({
        name: d.id,
        connected: existsSync(inHome(d.detect.configFile)),
      }));
      console.log(renderStatusMatrix(buildStatusMatrix(rows, [...BUILT_IN_IDS])).trimEnd());
    });

  program
    .command("doctor")
    .description("对已接入 harness 做端到端体检(配置/连通/注入/版本/EOL)")
    .argument("[harness]", "体检的 harness id(缺省 claude-code)")
    .option("--harness-version <v>", "harness 版本(用于 EOL 判定,判断类只提示)")
    .action((harness: string | undefined, opts: { harnessVersion?: string }) => {
      const input: DoctorInput = {
        nodeVersion: process.version,
        harness: harness ?? "claude-code",
        harnessVersion: opts.harnessVersion,
        env: {
          TDAI_PROXY_MAIN_MODEL_FILE: process.env.TDAI_PROXY_MAIN_MODEL_FILE,
          USERPROFILE: process.env.USERPROFILE,
          HOME: process.env.HOME,
        },
      };
      const report = runDoctor(input);
      console.log(`doctor(${input.harness}) 体检:${report.verdict.toUpperCase()}`);
      for (const c of report.checks) {
        const mark = c.ok ? "✓" : c.level === "warn" ? "⚠" : "✗";
        console.log(`  ${mark} [${c.level}] ${c.name}: ${c.detail ?? ""}`);
      }
      if (report.verdict === "fail") throw new Error(`doctor 体检未通过(${report.checks.filter((c) => !c.ok).length} 项失败)`);
    });

  program
    .command("rollback")
    .description("按事务账本回滚某笔配置变更(无参数则列出事务清单)")
    .argument("[txId]", "事务 id")
    .option("--ledger <path>", "账本文件路径(默认 <cwd>/.tdai-connect-ledger.json)")
    .action((txId: string | undefined, opts: { ledger?: string }) => {
      runRollback({ txId, ledger: opts.ledger });
    });

  program
    .command("list")
    .description("列出受支持的 harness 与通道能力")
    .action(() => {
      console.log("受支持 harness(M1 内核阶段):");
      console.log(`  内置清单:${listBuiltIn().map((d) => d.id).join(" / ")}(后续票追加)`);
      console.log(`  ${PI_NOTE}`);
      console.log("  外挂:connect <描述文件路径> 可接任意 harness(示例见 examples/gemini-cli.yaml);--new 可生成草稿");
    });

  // commander 的 _exit 不向父级冒泡:子命令级错误/help/version 必须各自挂 exitOverride
  for (const cmd of program.commands) cmd.exitOverride();

  return program;
}

/** 与 commander 的退出码约定对齐:这些"正常退出"返回 0。 */
const OK_EXIT_CODES = new Set([
  "commander.help",
  "commander.helpDisplayed",
  "commander.version",
]);

/** commander 错误码 → 纯中文文案(机器可读 code 判定,不依赖英文措辞正则)。 */
const ERROR_TEXT: Record<string, string> = {
  "commander.unknownCommand": "未知命令,使用 --help 查看可用命令",
  "commander.unknownOption": "未知选项,使用 --help 查看用法",
  "commander.excessArguments": "参数过多,使用 --help 查看用法",
  "commander.invalidArgument": "参数不合法,使用 --help 查看用法",
};

export async function run(argv: string[]): Promise<number> {
  const program = buildProgram();
  program.exitOverride(); // 阻止 commander 内部 process.exit,统一走本函数出口
  try {
    await program.parseAsync(argv, { from: "user" });
    return 0;
  } catch (err) {
    const code = (err as { code?: string }).code ?? "";
    if (OK_EXIT_CODES.has(code)) return 0;
    const known = ERROR_TEXT[code];
    if (known) {
      console.error(`[tdai-connect 错误] ${known}`);
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[tdai-connect 错误] ${msg}`);
    }
    return 1;
  }
}

// 直接执行入口(经 tsx/dist 运行)
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = await run(process.argv.slice(2));
}
