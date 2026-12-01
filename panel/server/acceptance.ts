// 验收自动化（UX 承诺 3）：capture → 等蒸馏 → 轮次完成即绿。
// 触发机制（MemoryCore 源码实证）：新 session 的 warmup_threshold 从 1 起——
// 一次性新 session capture 1 轮即触发 L1 蒸馏，无需等 everyNConversations。
// 判定读 checkpoint.json 的 runner_states[session].last_l1_cursor（蒸馏轮完成落账）；
// checkpoint 增量>0 作为"管道通且真抽出"的更强信号，extracted 仅为观测值
// （09-17 语义变更理由见 runAcceptance 内注释）。
import { readCheckpoint } from "./distill.js";
import { V2_HEADERS } from "./gatewayClient.js";

export interface AcceptanceResult {
  ok: boolean;
  extracted?: number;
  session?: string;
  elapsedMs?: number;
  error?: string;
}

export async function runAcceptance(
  gatewayBaseUrl: string,
  dataDir: string,
  opts: { timeoutMs?: number; pollMs?: number; session?: string; fetchImpl?: typeof fetch; captureTimeoutMs?: number } = {},
): Promise<AcceptanceResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 150_000;
  const pollMs = opts.pollMs ?? 3_000;
  // P1-2：capture 阶段独立有界超时。网关接受连接但挂起不响应时，fetch 原本会等到
  // OS TCP 超时（分钟级），而 timeoutMs 只约束后面的轮询循环——capture 卡住即永久
  // running。用 AbortSignal.timeout 给 capture 单独设短闸（默认 15s），超时转明确错误。
  const captureTimeoutMs = opts.captureTimeoutMs ?? 15_000;
  const baseline = readCheckpoint(dataDir).total_memories_extracted ?? 0;
  const started = Date.now();
  const session = opts.session ?? `l0-panel-acc-${started}`;

  // 探针内容（09-17 语义变更）：中性事实陈述，不含任何指令性句式（"请记住/须遵守"）。
  // 旧版刻意写成 instruction 口径以换取 extracted>0，代价是每次验收都蒸出一条
  // "用户要求 AI 记住长期约定"的假记忆（冒充用户意志，已实存 3 条孪生 L1）。
  // 新语义：验收目标=验证 capture→蒸馏管道连通（runner_states cursor 出现即绿），
  // extracted 仅作观测值——中性内容预期 extracted=0，属健康状态而非失败。
  const stamp = new Date(started).toISOString();
  const userContent = `自动验收探针：本会话（l0-panel-acc-${started}）由面板写入，时间 ${stamp}，仅用于验证 capture→蒸馏链路连通性，无长期保存价值。`;
  const assistantContent = `验收探针已写入（${stamp}）。`;

  try {
    // P1-2：双保险——AbortSignal 给真实 fetch 中断连接 + Promise.race 兜底任何
    // 无视 signal 的 fetch 实现（注入 stub / 异常运行态），确保 capture 阶段有界返回。
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const captureDeadline = new Promise<never>((_, reject) => {
      deadlineTimer = setTimeout(() => reject(new DOMException("capture timeout", "TimeoutError")), captureTimeoutMs);
    });
    let res: Response;
    try {
      res = await Promise.race([
        fetchImpl(`${gatewayBaseUrl}/capture`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...V2_HEADERS },
          body: JSON.stringify({
            session_key: session,
            user_content: userContent,
            assistant_content: assistantContent,
          }),
          signal: AbortSignal.timeout(captureTimeoutMs),
        }),
        captureDeadline,
      ]);
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
    }
    if (!res.ok) {
      return { ok: false, session, error: `capture HTTP ${res.status}` };
    }
  } catch (e) {
    // P1-2：AbortSignal 超时（网关挂起无响应）转明确错误，令 runSwitch 落红并释放 running。
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
      return { ok: false, session, error: `capture 超时（网关 ${captureTimeoutMs}ms 内无响应）` };
    }
    return { ok: false, session, error: `capture 失败: ${e instanceof Error ? e.message : String(e)}` };
  }

  // 轮询蒸馏：cursor（runner_states[session].last_l1_cursor）出现=蒸馏管道完整走完
  // 一轮=绿（09-17 起的验收语义）；checkpoint 增量>0 是更强信号（管道通且真抽出了
  // 内容），extracted 如实返回供观测。两者都不是硬门禁——中性探针预期 extracted=0。
  while (Date.now() - started < timeoutMs) {
    await sleep(pollMs);
    const cp = readCheckpoint(dataDir);
    const now = cp.total_memories_extracted ?? 0;
    if (now > baseline) {
      return { ok: true, extracted: now - baseline, session, elapsedMs: Date.now() - started };
    }
    const cursor = cp.runner_states?.[session]?.last_l1_cursor;
    if (typeof cursor === "number" && cursor > 0) {
      return { ok: true, extracted: 0, session, elapsedMs: Date.now() - started };
    }
  }
  return { ok: false, session, elapsedMs: Date.now() - started, error: "等待蒸馏超时，未见蒸馏轮次完成（cursor 未出现）" };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
