import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { parse as parseToml } from "smol-toml";
import { mergeConfig } from "../config-writer/config-writer.js";
import { recordChange } from "../ledger/ledger.js";
import { probeProxy } from "../probe/probe.js";
import { installHooks } from "../hooks/zcode.js";
import type { ChannelSpec, HarnessDescriptor } from "./descriptor.js";

/**
 * T05 描述文件引擎(通用适配器核心,GWT issue #5):
 * 六步 detect→scan→plan→apply→verify(→rollback 归 T03 账本)。
 * - 通道选择:按声明顺序取首个「可执行」通道;proxy 通道无 write 且无钩子 =
 *   外挂描述文件不可执行 → 自动降级下一通道并明示(降级不静默)
 * - **全通道不可执行(T05 审查 P1-1)**:plan 结果带 unexecutable 显式标记;
 *   apply 直接抛错——不空转假成功
 * - format 契约(P1-2 立票,T08 兑现):json/yaml 两格式(校验在 descriptor 层);
 *   引擎侧按声明格式解析既有目标(parseConfigFile 分派),格式不符即抛错,
 *   不做静默格式转换;apply 直传原文给 mergeConfig(yaml 注释逐字保留)
 * - 幂等:配置已含目标值 → scanReused=true,changes=[],账本幂等重放留痕
 * - keys:本次写入叶子键(点分自根绝对路径)记入账本——T02 审查交接,供 guardKeys
 */
export interface EngineOptions {
  /** 预留接线字段(T05b CLI 层使用) */
  workDir: string;
  ledgerPath: string;
  /** 探针注入(测试 stub / 真探针),不真连网络 */
  probe?: (opts: { baseUrl: string }) => Promise<{ ok: boolean; detail: string }>;
  mode: "plan" | "apply";
  /**
   * hook+mcp 通道安装的 HOME 根(T12):缺省 HOME→USERPROFILE→homedir()(与 detect 同源)。
   * 测试必须注入沙箱临时目录——严禁让 hook 安装触碰真实 ~/.zcode/cli/config.json(生产态)。
   */
  home?: string;
}

export interface PlanChange {
  file: string;
  anchor?: string;
  patch: Record<string, unknown>;
}

export interface EngineResult {
  descriptorId: string;
  /** detect 步结果:声明的配置文件是否存在(T05 审查 P2-1,六步之首入结果) */
  configFileFound: boolean;
  selectedChannel: ChannelSpec;
  degradedFrom?: string;
  degradeNotice?: string;
  /** 全通道不可执行时的显式标记(此时 changes=[] 且 apply 会抛错) */
  unexecutable?: true;
  changes: PlanChange[];
  /** apply 模式:账本事务 id(scanReused 时为幂等重放事务;unexecutable 时缺省) */
  txId?: string | null;
  verify?: { ok: boolean; detail: string };
  scanReused: boolean;
}

/** 提取 patch 的叶子键(点分路径,加 anchor 前缀=自根绝对路径)。 */
function flattenKeys(obj: Record<string, unknown>, prefix: string): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      out.push(...flattenKeys(v as Record<string, unknown>, full));
    } else {
      out.push(full);
    }
  }
  return out;
}

function channelExecutable(ch: ChannelSpec): boolean {
  if (ch.type === "proxy") return !!ch.write;
  if (ch.type === "mcp") return !!ch.mcpServers;
  // hook+mcp(T12):代码钩子安装器(installHooks)——非声明式写入但可执行,不降级
  if (ch.type === "hook+mcp") return !!ch.hook;
  return false; // guide 仅输出指引,无写入,视为不可执行(降级)
}

function selectChannel(
  channels: ChannelSpec[],
): { selected: ChannelSpec; degradedFrom?: string; degradeNotice?: string } {
  const preferred = channels[0];
  const selected = channels.find((c) => channelExecutable(c)) ?? preferred;
  if (preferred && selected !== preferred) {
    return {
      selected,
      degradedFrom: preferred.type,
      degradeNotice: `${preferred.type} 通道缺声明式写入锚点(需代码钩子),已降级至 ${selected.type} 通道并明示`,
    };
  }
  return { selected };
}

/** 嵌套感知的值比较(T05 审查 P2-6:键序无关,替代 JSON.stringify 字符串比较)。 */
function valueEquals(a: unknown, b: unknown): boolean {
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    const ka = Object.keys(a as object).sort();
    const kb = Object.keys(b as object).sort();
    if (ka.join(",") !== kb.join(",")) return false;
    const bb = b as Record<string, unknown>;
    return ka.every((k) =>
      valueEquals((a as Record<string, unknown>)[k], bb[k]),
    );
  }
  return a === b;
}

/**
 * 幂等判定:patch 是否已是 current 的子结构(T07 审查 P1-1 修复)。
 * 写入路径 applyPatch 是容忍额外键的深合并,幂等判定须与合并语义对称——
 * patch 对象值逐层下钻比较(容忍 current 有额外键),标量叶子逐点相等;
 * 旧实现要求整棵子树键集全等,导致 claude-code(真实 env 必含其他键)永远谎报变更。
 */
function deepEqualTarget(
  current: Record<string, unknown>,
  anchor: string | undefined,
  patch: Record<string, unknown>,
): boolean {
  let cur = current;
  if (anchor) {
    for (const seg of anchor.split(".")) {
      const next = cur[seg];
      if (typeof next !== "object" || next === null) return false;
      cur = next as Record<string, unknown>;
    }
  }
  const patchIsSubset = (p: Record<string, unknown>, c: Record<string, unknown>): boolean => {
    for (const [k, v] of Object.entries(p)) {
      if (typeof v === "object" && v !== null && !Array.isArray(v)) {
        const cv = c[k];
        if (typeof cv !== "object" || cv === null || Array.isArray(cv)) return false;
        if (!patchIsSubset(v as Record<string, unknown>, cv as Record<string, unknown>)) return false;
      } else {
        if (!(k in c)) return false;
        if (!valueEquals(c[k], v)) return false;
      }
    }
    return true;
  };
  return patchIsSubset(patch, cur);
}

/**
 * 按声明格式解析配置文件(T08:format=yaml 兑现——T05 曾 json-only,hermes
 * config.yaml 实证需要 yaml;解析失败统一中文出口+底层定位,损坏不静默覆盖)。
 * 顶层形态设防(T08 审查 P2-4):空文件=新建语义返回 {};顶层标量/数组=结构损坏抛中文。
 */
function parseConfigFile(
  format: string,
  file: string,
  text: string,
  opts: { allowArray?: boolean } = {},
): Record<string, unknown> | unknown[] {
  let parsed: unknown;
  try {
    if (format === "yaml") parsed = text.trim() === "" ? {} : parseYaml(text);
    else if (format === "toml") parsed = text.trim() === "" ? {} : parseToml(text);
    else parsed = JSON.parse(text);
  } catch (e) {
    // 非 JSON 解析类错误(权限/目录)原样抛,不误报「损坏」(T07 审查 P2-4)
    if (format === "json" && !(e instanceof SyntaxError)) throw e;
    throw new Error(
      `配置文件解析失败(疑似损坏,format=${format}),已中止写入避免覆盖:${file};底层:${(e instanceof Error ? e.message : String(e)).slice(0, 120)};请先修复或手动处理后重试`,
    );
  }
  if (parsed === null || parsed === undefined) return {};
  if (Array.isArray(parsed)) {
    // 顶层数组仅钩子模式放行(T09 dsh cordis.patch.yml 为 patch 数组)
    if (opts.allowArray) return parsed;
    throw new Error(
      `配置文件顶层是数组(format=${format}),标准锚点合并不支持:${file};如为 patch 数组形态请使用 hooks 声明(如 dsh-patch-merge)`,
    );
  }
  if (typeof parsed !== "object") {
    throw new Error(
      `配置文件顶层不是映射(format=${format}),无法写入:${file};请检查文件结构后重试`,
    );
  }
  return parsed as Record<string, unknown>;
}

/**
 * 内置钩子:dsh-patch-merge(T09)——cordis.patch.yml 顶层数组的 patch 项级合并:
 * 按 template.id 查找既有项(命中=整项替换),未命中=追加;其他 patch 项原样保留。
 * 注意:重序列化会抹掉注释与手工排版(hardNotes 已披露);structuredClone 防模板引用泄漏。
 */
function dshPatchMerge(rawText: string, template: Record<string, unknown>, file: string): string {
  const parsed = parseConfigFile("yaml", file, rawText.trim() === "" ? "[]" : rawText, {
    allowArray: true,
  });
  if (!Array.isArray(parsed)) {
    throw new Error(
      `钩子 dsh-patch-merge 要求顶层为 patch 数组:${file};实际为 ${Array.isArray(parsed) ? "数组" : typeof parsed}——请检查文件结构后重试`,
    );
  }
  const arr = structuredClone(parsed) as Array<Record<string, unknown>>;
  const id = String(template.id ?? "");
  if (!id) throw new Error(`钩子 dsh-patch-merge 缺少 template.id:${file}`);
  const idx = arr.findIndex((p) => p && p.id === id);
  if (idx >= 0) arr[idx] = structuredClone(template);
  else arr.push(structuredClone(template));
  return stringifyYaml(arr);
}

/**
 * hook+mcp 通道(T12):代码钩子安装(脚本落位 + config hooks 注册),经 T03 账本聚合事务。
 * 独立于声明式 config merge 路径——三文件写入由 installHooks 一次性完成,故在 runEngine
 * 选通道后早返回,不进入通用 for 循环(否则会对同一文件二次写入、账本幂等失真)。
 * 安全:home 须由调用方显式注入(测试=沙箱 HOME);缺省取 HOME 环境变量,绝不触碰未知目录。
 */
async function runHookChannel(
  d: HarnessDescriptor,
  selected: ChannelSpec,
  opts: EngineOptions,
  configFileFound: boolean,
  degradedFrom: string | undefined,
  degradeNotice: string | undefined,
): Promise<EngineResult> {
  const h = selected.hook!;
  // P1:HOME 兜底链与 detect(joinHome=homedir())同源——Windows 原生无 HOME 用 USERPROFILE/homedir()
  const home = opts.home ?? process.env.HOME ?? process.env.USERPROFILE ?? homedir();
  const cfgPath = join(home, ".zcode", "cli", "config.json");
  const capturePath = join(home, ".zcode", "hooks", "tdai-capture.mjs");
  const recallPath = join(home, ".zcode", "hooks", "tdai-recall-inject.mjs");
  // P3:changes.patch 描述真实安装语义(非实际 config merge),避免 CLI plan 误当写入键值
  const changes: PlanChange[] = [
    { file: cfgPath, patch: { hooks: { events: "注册 UserPromptSubmit(recall)/Stop(capture) 两条 process hook(保留用户自有 hook)" } } },
    { file: capturePath, patch: { hook: "tdai-capture.mjs(env 驱动模板落位)" } },
    { file: recallPath, patch: { hook: "tdai-recall-inject.mjs(env 驱动模板落位)" } },
  ];

  // P1:apply/plan 共用损坏 config 闸(对齐全仓「解析失败中文出口、不静默覆盖」)。
  // config 存在但 JSON 损坏 → 抛中文错中止,不交给安装器当新建覆盖。
  if (existsSync(cfgPath)) {
    const raw = readFileSync(cfgPath, "utf-8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      throw new Error(
        `配置文件解析失败(疑似损坏),已中止 hook 安装避免覆盖:${cfgPath};底层:${(e instanceof Error ? e.message : String(e)).slice(0, 120)};请先修复或手动处理后重试`,
      );
    }
    // 顶层形态闸:null/数组/标量拒绝(对齐 parseConfigFile),防英文裸抛与幂等误判
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(
        `配置文件顶层不是映射(format=json),已中止 hook 安装避免覆盖:${cfgPath};请检查文件结构后重试`,
      );
    }
  }
  const base = {
    descriptorId: d.id,
    configFileFound,
    selectedChannel: selected,
    ...(degradedFrom ? { degradedFrom, degradeNotice } : {}),
  };

  // 幂等判定跨全部 hook 分组(与 installHooks 同判据),plan/apply 同源
  const registeredAcrossGroups = (): { up: boolean; stop: boolean } => {
    if (!existsSync(cfgPath)) return { up: false, stop: false };
    const cur = JSON.parse(readFileSync(cfgPath, "utf-8")) as {
      hooks?: { events?: Record<string, Array<{ hooks: Array<{ args?: string[] }> }>> };
    };
    const has = (event: string, marker: string): boolean =>
      (cur.hooks?.events?.[event] ?? []).some((g) =>
        (g.hooks ?? []).some((h) => h.args?.[0]?.includes(marker)),
      );
    return {
      up: has("UserPromptSubmit", "tdai-recall-inject.mjs"),
      stop: has("Stop", "tdai-capture.mjs"),
    };
  };

  // plan 预扫幂等(只读):config 已注册两 hook 即 scanReused,不写盘
  if (opts.mode === "plan") {
    // 损坏 config 已在上方闸抛错;此处解析不会再失败
    const reg = registeredAcrossGroups();
    const scriptsIntact = existsSync(capturePath) && existsSync(recallPath);
    const scanReused = reg.up && reg.stop && scriptsIntact;
    return { ...base, changes: scanReused ? [] : changes, scanReused };
  }

  // apply:installHooks 完成脚本落位+config 注册+聚合账本(一次事务)
  const installed = await installHooks({
    home,
    gatewayUrl: h.gatewayUrl,
    nodeBin: h.nodeBin ?? process.execPath,
    ledgerPath: opts.ledgerPath, // 统一账本:引擎 opts.ledgerPath 与 rollback(txId) 同源
  });
  // P3:verify 幂等路径也复核 config 注册仍在+脚本存在,不做无条件假绿
  const reg = registeredAcrossGroups();
  const scriptsOk = installed.scripts.every((p) => existsSync(p));
  const verify = {
    ok: reg.up && reg.stop && scriptsOk,
    detail: installed.scanReused
      ? `hook 幂等复核:config 注册${reg.up && reg.stop ? "在" : "缺失"}/脚本${scriptsOk ? "齐" : "缺"}`
      : `hook 脚本落位 ${installed.scripts.length} 个 + config hooks 注册(txId=${installed.txId})`,
  };
  return {
    ...base,
    changes: installed.scanReused ? [] : changes,
    txId: installed.txId,
    verify,
    scanReused: installed.scanReused,
  };
}

export async function runEngine(
  d: HarnessDescriptor,
  opts: EngineOptions,
): Promise<EngineResult> {
  const configFile = d.detect.configFile;
  const configFileFound = existsSync(configFile); // detect 步结果入返回(T05 审查 P2-1)

  // detect.veto(T09):legacy 旧配置存在即拒绝写入并明示(如 dsh v0.1 旧 shape 已作废)
  if (d.detect.veto && existsSync(d.detect.veto.file)) {
    throw new Error(
      `检测到旧配置已作废,拒绝写入:${d.detect.veto.file}——${d.detect.veto.message}`,
    );
  }

  const hookApply = d.hooks?.apply;

  const { selected, degradedFrom, degradeNotice } = selectChannel(d.channels);

  // hook+mcp 通道(T12):代码钩子安装走独立路径(三文件聚合事务),不进入声明式 merge 循环。
  // 条件含 channelExecutable——安装器声明缺失/被破坏时不早返回,落 unexecutable 抛错(不静默空产出)。
  if (selected.type === "hook+mcp" && selected.hook && channelExecutable(selected)) {
    return runHookChannel(d, selected, opts, configFileFound, degradedFrom, degradeNotice);
  }

  const changes: PlanChange[] = [];
  let keys: string[] = [];
  let unexecutable: true | undefined;

  if (!channelExecutable(selected)) {
    // 全通道不可执行(T05 审查 P1-1):显式标记,不静默空产出
    unexecutable = true;
  } else if (selected.type === "proxy" && selected.write) {
    const w = selected.write;
    const patch = { ...(selected.template ?? {}) };
    changes.push({ file: w.file, anchor: w.anchor, patch });
    keys = flattenKeys(patch, w.anchor ?? "");
  } else if (selected.type === "mcp" && selected.mcpServers) {
    const m = selected.mcpServers;
    // T11/#24:按 transport 声明写入对应键形态;缺省 url 保持 T05 向后兼容
    const server: Record<string, unknown> = {};
    switch (m.transport) {
      case "stdio":
        server.command = m.command ?? "npx";
        server.args = m.args ?? ["-y", "tdai-connect", "mcp"];
        break;
      case "httpUrl":
        server.httpUrl = m.url ?? "http://127.0.0.1:8420/mcp";
        break;
      case "sse":
      case "url-legacy":
      default:
        server.url = m.url ?? "http://127.0.0.1:8420/mcp";
        break;
    }
    const patch = { mcpServers: { [m.serverName]: server } };
    changes.push({ file: m.file, patch });
    keys = flattenKeys(patch, "");
  }

  // scan 幂等判定(仅单变更路径,changes 恒 ≤1——审查 P2-3 断言防线;T08 format 感知;
  // T09:hooks 模式跳过标准判定,幂等由钩子逻辑保证——dsh-patch-merge 替换不重复追加)
  let scanReused = false;
  if (!hookApply && changes.length === 1 && existsSync(changes[0].file)) {
    const fmt = selected.write?.format ?? "json";
    // 非 hooks 路径顶层必为映射(parseConfigFile 对数组在非 allowArray 下抛错)
    const cur = parseConfigFile(fmt, changes[0].file, readFileSync(changes[0].file, "utf-8")) as Record<string, unknown>;
    scanReused = deepEqualTarget(cur, changes[0].anchor, changes[0].patch);
  }

  if (opts.mode === "plan") {
    return {
      descriptorId: d.id,
      configFileFound,
      selectedChannel: selected,
      ...(degradedFrom ? { degradedFrom, degradeNotice } : {}),
      ...(unexecutable ? { unexecutable } : {}),
      // 幂等时无实际变更(T07 测试暴露的 T05 遗留:plan 分支漏清空,apply 分支已有)
      changes: scanReused ? [] : changes,
      scanReused,
    };
  }

  // apply:全通道不可执行 → 抛错,不空转假成功(P1-1)
  if (unexecutable) {
    throw new Error(
      `所有通道均不可执行(harness ${d.id}):各通道缺声明式写入锚点且无代码钩子,无法接入;请检查描述文件 channels 声明`,
    );
  }

  // apply:逐变更写入(经 T02 写入器+T03 账本),scanReused 时幂等重放(写相同内容留痕)
  let txId: string | null = null;
  let verify: EngineResult["verify"];
  for (const change of changes) {
    // 预解析既有目标(P1-3 显式策略):格式不符即抛错,不做静默格式转换(T08 format 感知)
    if (!existsSync(change.file)) {
      mkdirSync(dirname(change.file), { recursive: true });
    }
    const fmt = selected.write?.format ?? "json";
    // 哨兵按格式分派(T09 审查 P0-1/P0-2:"{}" 不是合法 TOML,yaml 空串走新建语义)
    const rawText = existsSync(change.file) ? readFileSync(change.file, "utf-8") : fmt === "json" ? "{}" : "";
    let merged: string;
    if (hookApply === "dsh-patch-merge") {
      // T09 钩子:cordis.patch.yml 顶层数组按 template.id 替换/追加(其他 patch 项保留)
      merged = dshPatchMerge(rawText, change.patch, change.file);
    } else {
      parseConfigFile(fmt, change.file, rawText); // 损坏/结构闸(先于写入,中文出口)
      merged = mergeConfig(fmt, rawText, change.patch, {
        anchor: change.anchor,
        // guardKeys(T08 审查 P1-1):模板管理的叶子键受保护——用户已填真实值后
        // 复跑 apply 直通深合并会把占位符打回去(含手工编辑的 x-conversation-id)
        guardKeys: keys,
      });
    }
    const tx = recordChange(change.file, merged, {
      ledgerPath: opts.ledgerPath,
      tool: "T05-engine",
      keys,
    });
    txId = tx.txId;
  }

  // verify:proxy 通道探 harness 实际使用的接入 URL(T07 审查 P2-1:按各家 patch 形态
  // 提取——claude-code=env.ANTHROPIC_BASE_URL/codebuddy·workbuddy=baseURL/旧草稿=baseUrl,
  // 兜底探代理根 /health,不再恒退化探根)
  const firstChange = changes[0];
  if (firstChange) {
    if (selected.type === "proxy") {
      const probe =
        opts.probe ??
        (async (o: { baseUrl: string }) =>
          probeProxy({ baseUrl: o.baseUrl, timeoutMs: 3000 }));
      const patch = firstChange.patch as {
        baseUrl?: string;
        baseURL?: string;
        base_url?: string;
        config?: { baseURL?: string };
        env?: { ANTHROPIC_BASE_URL?: string };
        options?: { baseURL?: string };
        settings?: { baseURL?: string };
      };
      // 提取顺序含 snake_case(T08 审查 P2-5)+嵌套 config.baseURL(T09 dsh patch 项)
      // + opencode 专有 options.baseURL(1.x)/settings.baseURL(2.0)(T10,否则退化探根假 PASS)
      const baseUrl = String(
        patch.env?.ANTHROPIC_BASE_URL ??
          patch.baseURL ??
          patch.base_url ??
          patch.baseUrl ??
          patch.config?.baseURL ??
          patch.options?.baseURL ??
          patch.settings?.baseURL ??
          "http://127.0.0.1:8096",
      );
      verify = await probe({ baseUrl });
    } else if (selected.mcpServers) {
      const registered = existsSync(firstChange.file)
        ? (JSON.parse(readFileSync(firstChange.file, "utf-8")) as Record<string, unknown>)
        : {};
      const server = (registered.mcpServers as Record<string, unknown> | undefined)?.[
        selected.mcpServers.serverName
      ] as Record<string, unknown> | undefined;
      // 审查 P2-2:按 transport 校验注册键形状(仅存在不等于可用)
      const transport = selected.mcpServers.transport ?? "url";
      const shapeOk =
        !!server &&
        (transport === "stdio"
          ? typeof server.command === "string" && Array.isArray(server.args)
          : transport === "httpUrl"
            ? typeof server.httpUrl === "string"
            : typeof server.url === "string");
      verify = {
        ok: shapeOk,
        detail: shapeOk
          ? `mcp 注册键存在且形状正确(transport=${transport})`
          : `mcp 注册键缺失或形状不符(transport=${transport})`,
      };
    }
  }

  return {
    descriptorId: d.id,
    configFileFound,
    selectedChannel: selected,
    ...(degradedFrom ? { degradedFrom, degradeNotice } : {}),
    changes: scanReused ? [] : changes,
    txId,
    verify,
    scanReused,
  };
}
