/**
 * T12 zcode hook 安装模块(issue #12):把用户自建 tdai-capture / tdai-recall-inject
 * 逻辑收编为去用户化的通用 hook 模板——env 驱动、无硬编码绝对路径/凭据字面量,
 * 落位到调用方注入的 HOME 并合并注册到 config.json 的 hooks.events。
 * mcp 检索载体统一为 T06 产物(自建 bridge 不落位,工具契约已在 T06 实现)。
 *
 * 安全红线:所有落位路径由调用方 home 派生;脚本内的暂存路径只从 env(HOME/USERPROFILE)
 * 动态推导,不内嵌用户绝对路径;测试必须在沙箱 HOME/临时目录下进行,严禁触碰真实
 * ~/.zcode/cli/config.json。
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { recordChange, rollback } from "../ledger/ledger.js";

const CAPTURE = "tdai-capture.mjs";
const RECALL = "tdai-recall-inject.mjs";
const TOOL = "T12-hooks";

export interface RenderHookScriptsOpts {
  gatewayUrl: string;
  sessionKey: string;
}

/** 去用户化脚本模板:唯一外部输入是 env,无硬编码 C:/Users 路径或 sk- 凭据字面量。 */
export function renderHookScripts(opts: RenderHookScriptsOpts): Record<string, string> {
  const gateway = JSON.stringify(opts.gatewayUrl || "http://127.0.0.1:8420");
  const session = JSON.stringify(opts.sessionKey || "zcode-default");
  const capture = `#!/usr/bin/env node
/** tdai-connect 通用 Stop hook:把一轮对话写入 Gateway /capture(env 驱动,无硬编码路径/凭据)。 */
import { stdin, stdout } from 'node:process';
const GATEWAY_URL = process.env.TDAI_GATEWAY_URL || ${gateway};
const API_KEY = process.env.TDAI_GATEWAY_API_KEY || '';
const SESSION_KEY = process.env.TDAI_SESSION_KEY || ${session};
const STORE_PATH = process.env.TDAI_PENDING_STORE || ((process.env.HOME || process.env.USERPROFILE || '.') + '/.zcode/hooks/tdai-pending-prompts.json');

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    stdin.on('data', (chunk) => { data += chunk; });
    stdin.on('end', () => resolve(data));
    setTimeout(() => resolve(data), 3000);
  });
}

async function capture(user_content, assistant_content, session_id) {
  if (!user_content || !user_content.trim()) return;
  const body = { session_key: SESSION_KEY };
  if (session_id) body.session_id = String(session_id);
  if (user_content) body.user_content = String(user_content).slice(0, 8000);
  if (assistant_content) body.assistant_content = String(assistant_content).slice(0, 8000);
  try {
    const res = await fetch(GATEWAY_URL + '/capture', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(API_KEY ? { Authorization: 'Bearer ' + API_KEY } : {}) },
      body: JSON.stringify(body),
    });
    if (!res.ok) process.stderr.write('[tdai-capture] HTTP ' + res.status + '\\n');
  } catch (e) {
    process.stderr.write('[tdai-capture] 失败(可能 Gateway 未运行): ' + (e?.message || e) + '\\n');
  }
}

const raw = await readStdin();
let input = {};
try { input = JSON.parse(raw); } catch { input = { raw }; }
const sid = input.session_id || input.sessionId || 'unknown';
let pendingPrompt = '';
try {
  const fs = await import('node:fs');
  let store = {};
  try { store = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')); } catch { /* 首次为空 */ }
  if (store[sid]) {
    pendingPrompt = store[sid].prompt || '';
    delete store[sid];
    fs.writeFileSync(STORE_PATH, JSON.stringify(store));
  }
} catch { /* 暂存读取失败则跳过用户侧内容 */ }
const assistant_content = input.responseText || input.response || input.last_assistant_message || input.assistant_message || input.output || '';
if (pendingPrompt) await capture(pendingPrompt, assistant_content, sid);
else process.stderr.write('[tdai-capture] 无暂存提问(子代理/工具循环 Stop),跳过\\n');
stdout.write(JSON.stringify({}));
process.exit(0);
`;
  const recall = `#!/usr/bin/env node
/** tdai-connect 通用 UserPromptSubmit hook:Gateway /recall → additionalContext 注入(env 驱动)。 */
import { stdin, stdout } from 'node:process';
const GATEWAY_URL = process.env.TDAI_GATEWAY_URL || ${gateway};
const API_KEY = process.env.TDAI_GATEWAY_API_KEY || '';
const SESSION_KEY = process.env.TDAI_SESSION_KEY || ${session};
const STORE_PATH = process.env.TDAI_PENDING_STORE || ((process.env.HOME || process.env.USERPROFILE || '.') + '/.zcode/hooks/tdai-pending-prompts.json');

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    stdin.on('data', (chunk) => { data += chunk; });
    stdin.on('end', () => resolve(data));
    setTimeout(() => resolve(data), 1000);
  });
}

async function recall(query) {
  try {
    const res = await fetch(GATEWAY_URL + '/recall', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(API_KEY ? { Authorization: 'Bearer ' + API_KEY } : {}) },
      body: JSON.stringify({ query, session_key: SESSION_KEY }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json.context && json.memory_count > 0 ? json : null;
  } catch {
    return null; // Gateway 未启动或超时,静默降级(不阻塞用户)
  }
}

const raw = await readStdin();
let input = {};
try { input = JSON.parse(raw); } catch { input = { prompt: raw }; }
const query = input.prompt || input.query || '';
if (!query) {
  stdout.write(JSON.stringify({}));
  process.exit(0);
}
try {
  const fs = await import('node:fs');
  let store = {};
  try { store = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')); } catch { /* 首次为空 */ }
  const sid = input.session_id || input.sessionId || 'unknown';
  store[sid] = { prompt: String(query).slice(0, 8000), ts: Date.now() };
  fs.writeFileSync(STORE_PATH, JSON.stringify(store));
} catch { /* 暂存失败不影响召回 */ }
const mem = await recall(query);
if (mem && mem.context) {
  const injected = '[相关记忆(来自 TencentDB Agent Memory,共 ' + mem.memory_count + ' 条)]\\n' + mem.context + '\\n[/相关记忆]\\n\\n';
  stdout.write(JSON.stringify({ additionalContext: injected }));
} else {
  stdout.write(JSON.stringify({}));
}
process.exit(0);
`;
  return { [CAPTURE]: capture, [RECALL]: recall };
}

export interface ZCodeHookEntry {
  type: "process";
  command: string;
  args: string[];
  enabled?: boolean;
  statusMessage?: string;
  timeoutMs?: number;
}

/** ZCode hook 事件组(组级 matcher 须保留,合并时不可压平丢失)。 */
export interface ZCodeHookGroup {
  matcher?: string;
  hooks: ZCodeHookEntry[];
  [k: string]: unknown;
}

export interface ZCodeHookConfig {
  enabled: boolean;
  events: Record<string, ZCodeHookGroup[]>;
}

/** 产出 ZCode hooks.events 注册片段(process 类型 command+args,无 shell,跨平台最佳)。 */
export function buildHookConfig(opts: {
  nodeBin: string;
  hooksDir: string;
}): ZCodeHookConfig {
  return {
    enabled: true,
    events: {
      UserPromptSubmit: [
        {
          hooks: [
            {
              type: "process",
              command: opts.nodeBin,
              args: [join(opts.hooksDir, RECALL)],
              statusMessage: "TDAI 记忆召回中...",
              timeoutMs: 8000,
            },
          ],
        },
      ],
      Stop: [
        {
          hooks: [
            {
              type: "process",
              command: opts.nodeBin,
              args: [join(opts.hooksDir, CAPTURE)],
              statusMessage: "TDAI 记忆存档中...",
              timeoutMs: 8000,
            },
          ],
        },
      ],
    },
  };
}

export interface InstallHooksResult {
  /** 落位事务 id(幂等重放时为 null);同 txId 聚合 config+两脚本,rollback 一次全还原。 */
  txId: string | null;
  scripts: string[];
  scanReused: boolean;
}

/**
 * 在调用方注入的 HOME 下落位两脚本并合并注册到 config.json 的 hooks.events。
 * 合并不覆盖用户自有 hook;二次调用幂等(已注册则不重复、scanReused=true)。
 * 三文件写操作共享一个账本 txId,rollback(txId) 聚合还原(脚本删除+配置恢复)。
 */
export async function installHooks(opts: {
  home: string;
  gatewayUrl: string;
  nodeBin: string;
  /** 账本路径(可选):缺省 home 下默认;引擎接线时传 opts.ledgerPath 统一账本,使 rollback(txId) 可还原 */
  ledgerPath?: string;
}): Promise<InstallHooksResult> {
  const hooksDir = join(opts.home, ".zcode", "hooks");
  const configPath = join(opts.home, ".zcode", "cli", "config.json");
  const ledgerPath = opts.ledgerPath ?? join(opts.home, ".tdai-connect-ledger.json");
  const scripts = renderHookScripts({
    gatewayUrl: opts.gatewayUrl,
    sessionKey: "zcode-default",
  });
  const paths = [join(hooksDir, CAPTURE), join(hooksDir, RECALL)];

  // P1:损坏 config 拒绝覆盖(对齐全仓「解析失败中文出口、不静默覆盖」契约)。
  let cfg: Record<string, unknown> = {};
  if (existsSync(configPath)) {
    const raw = readFileSync(configPath, "utf-8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      throw new Error(
        `配置文件解析失败(疑似损坏),已中止 hook 安装避免覆盖:${configPath};底层:${(e instanceof Error ? e.message : String(e)).slice(0, 120)};请先修复或手动处理后重试`,
      );
    }
    // 顶层形态闸(对齐 parseConfigFile 判据):null/数组/标量均拒绝,防英文裸抛与静默覆盖
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(
        `配置文件顶层不是映射(format=json),已中止 hook 安装避免覆盖:${configPath};请检查文件结构后重试`,
      );
    }
    cfg = parsed as Record<string, unknown>;
  }
  const hooks = (cfg.hooks ?? {}) as Record<string, unknown>;
  const groups = (hooks.events ?? {}) as Record<string, ZCodeHookGroup[]>;

  // P0:判定幂等须跨全部 hook 分组(原仅看 [0].hooks[0],分组顺序变化/注册在次组会漏判)
  const hasHook = (event: string, marker: string): boolean =>
    (groups[event] ?? []).some((g) => (g.hooks ?? []).some((h) => h.args?.[0]?.includes(marker)));
  const upRegistered = hasHook("UserPromptSubmit", RECALL);
  const stopRegistered = hasHook("Stop", CAPTURE);
  // 幂等还需脚本内容完整(被篡改/缺失则重装,重建走账本——P2:脱账本修复会在 gatewayUrl 变化时回滚漂移)
  const scriptsIntact =
    existsSync(paths[0]) &&
    existsSync(paths[1]) &&
    readFileSync(paths[0], "utf-8") === scripts[CAPTURE] &&
    readFileSync(paths[1], "utf-8") === scripts[RECALL];
  const scanReused = upRegistered && stopRegistered && scriptsIntact;
  if (scanReused) return { txId: null, scripts: paths, scanReused: true };

  // P0:合并保留全部分组与组级字段(matcher),不压平为单组、不覆盖用户自有 hook;
  //    仅把 TDAI 注册合并进已有分组,并在缺组时新建——保留 events 原对象结构。
  const hookCfg = buildHookConfig({ nodeBin: opts.nodeBin, hooksDir });
  const mergedGroups: Record<string, ZCodeHookGroup[]> = {};
  for (const [event, gs] of Object.entries(groups)) {
    mergedGroups[event] = gs.map((g) => ({ ...g, hooks: [...(g.hooks ?? [])] })); // 深拷一层保留 matcher
  }
  for (const [event, arr] of Object.entries(hookCfg.events)) {
    const target = mergedGroups[event] ?? [];
    const tdaiHooks = arr[0].hooks;
    // 在首个分组去重追加(保留组级 matcher);若该事件无分组则整组新建
    if (target.length === 0) {
      mergedGroups[event] = [{ ...arr[0], hooks: [...tdaiHooks] }];
      continue;
    }
    const first = target[0];
    for (const h of tdaiHooks) {
      const p = h.args[0];
      if (!first.hooks.some((x) => x.args?.[0] === p)) first.hooks.push(h);
    }
    mergedGroups[event] = target;
  }
  const newCfg = {
    ...cfg,
    // P0:enabled 不在缺省时强制覆盖用户显式 intent(用户可主动关闭全部 hook)
    hooks: { ...hooks, enabled: hooks.enabled === undefined ? true : hooks.enabled, events: mergedGroups },
  };
  const newText = `${JSON.stringify(newCfg, null, 2)}\n`;

  mkdirSync(hooksDir, { recursive: true });
  // 三文件同 txId 聚合事务;中途失败立即 rollback 首笔,避免半成品(P1)。
  // 回滚前先检查 config 当前内容与拟写入一致(漂移则不覆盖用户改动)。
  const first = recordChange(configPath, newText, {
    ledgerPath,
    tool: TOOL,
    keys: ["hooks"],
  });
  try {
    recordChange(paths[0], scripts[CAPTURE], { ledgerPath, tool: TOOL, txId: first.txId });
    recordChange(paths[1], scripts[RECALL], { ledgerPath, tool: TOOL, txId: first.txId });
  } catch (e) {
    try {
      rollback(first.txId, { ledgerPath });
    } catch {
      // 回滚失败不掩盖原始写入错误
    }
    throw e;
  }
  return { txId: first.txId, scripts: paths, scanReused: false };
}

export interface HookSmokeTestOpts {
  home: string;
  gatewayUrl: string;
  nodeBin: string;
  prompt: string;
}

/**
 * 在沙箱 HOME 渲染并真实执行 recall hook,向假 Gateway 发 /recall,
 * 验证 additionalContext 注入契约。TDAI_PENDING_STORE 指向沙箱路径,绝不写真实 HOME。
 */
export async function hookSmokeTest(opts: HookSmokeTestOpts): Promise<{
  ok: boolean;
  injected: string;
}> {
  const hooksDir = join(opts.home, ".zcode", "hooks");
  mkdirSync(hooksDir, { recursive: true });
  const scripts = renderHookScripts({
    gatewayUrl: opts.gatewayUrl,
    sessionKey: "test-session",
  });
  const recallPath = join(hooksDir, RECALL);
  writeFileSync(recallPath, scripts[RECALL], "utf-8");

  const env = {
    ...process.env,
    TDAI_GATEWAY_URL: opts.gatewayUrl,
    // 安全(P2):清空真实凭据,防测试环境残留的 key 被子进程发往假 Gateway(凭据零回显)
    TDAI_GATEWAY_API_KEY: "",
    TDAI_PENDING_STORE: join(opts.home, "tdai-pending-prompts.json"),
    TDAI_SESSION_KEY: "smoke-session",
  };
  const child = spawn(opts.nodeBin, [recallPath], { env, cwd: opts.home });
  let out = "";
  child.stdout.on("data", (d) => {
    out += String(d);
  });
  const exited = new Promise<number>((resolve) => {
    child.on("close", (code) => resolve(code ?? -1));
  });
  child.stdin.write(JSON.stringify({ prompt: opts.prompt, session_id: "smoke-session" }));
  child.stdin.end();
  const code = await exited;

  let injected = "";
  try {
    injected = String((JSON.parse(out) as { additionalContext?: string })?.additionalContext ?? "");
  } catch {
    // 非 JSON 输出 → injected 保持空,ok=false
  }
  return { ok: code === 0 && injected.includes("[相关记忆"), injected };
}
