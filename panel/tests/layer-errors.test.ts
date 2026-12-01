// 分层错误报告解析测试（2026-10-21 用户需求：L2/L3 的错误也要显示，参考「蒸馏记录」形式）
// 背景：此前面板死信列表只解析 task_type==='L1'（distill.ts 的过滤），L2/L3 的失败与死信
// 在面板上完全不可见；而 /health 的 worker 计数是**跨层全局数**，无法定位到层。
// 本文件钉住新增的 layerErrors 口径：
//   ① 死信转储块按 task_type 归层（L1/L2/L3 都要能进）；
//   ② worker 的 "Task failed (retry N/M)" 行按消息里的层标记归层；
//   ③ "Dead letter: <层> ... after N retries" 行归入该层且标记为死信；
//   ④ 早于网关本次启动的条目标 residue（历史残留），与既有口径一致；
//   ⑤ 老字段 deadLetters 仍只含 L1（回兼容，既有测试依赖该契约）。
import { describe, it, expect } from "vitest";
import { parseRecentRounds } from "../server/distill.js";

const T = (h: string, m: string, s: string) => `2026-10-21T${h}:${m}:${s}.000+08:00`;

const TASK_FAILED = (h: string, m: string, s: string, retry: number, max: number, msg: string) =>
  `${T(h, m, s)} WARN  [tdai-gateway] [pipeline-worker] Task failed (retry ${retry}/${max}, delay=5000ms): ${msg}`;

const DEAD_LETTER_LINE = (h: string, m: string, s: string, layer: string, msg: string) =>
  `${T(h, m, s)} ERROR [tdai-gateway] [pipeline-worker] Dead letter: ${layer} [default/zcode-default] after 3 retries: ${msg}`;

const dumpBlock = (lines: string[]) => lines;

describe("parseRecentRounds · 分层错误（layerErrors）", () => {
  it("死信转储块按 task_type 归层：L2/L3 进各自层，deadLetters 仍只含 L1（回兼容）", () => {
    const err = [
      ...dumpBlock([
        "[observability][console][log][ERROR] core.task.dead_letter {",
        "  instance_id: 'default',",
        "  session_id: 'zcode-default',",
        "  task_type: 'L2',",
        "  task_id: 'L2-zcode-default-retry3-1',",
        "  error: '[memory-tdai] [L2] 场景抽取失败 1/2 组 — extract() LLM runner failed after 300288ms',",
        "  retry_count: 3",
        "}",
      ]),
      ...dumpBlock([
        "[observability][console][log][ERROR] core.task.dead_letter {",
        "  instance_id: 'default',",
        "  session_id: 'zcode-default',",
        "  task_type: 'L3',",
        "  task_id: 'L3-zcode-default-retry3-1',",
        "  error: '[memory-tdai] [L3] Persona generation failed (scope=team:default|agent:default)',",
        "  retry_count: 3",
        "}",
      ]),
      ...dumpBlock([
        "[observability][console][log][ERROR] core.task.dead_letter {",
        "  instance_id: 'default',",
        "  session_id: 'zcode-default',",
        "  task_type: 'L1',",
        "  task_id: 'L1-zcode-default-retry3-1',",
        "  error: 'L1 extraction failed: Internal Server Error',",
        "  retry_count: 3",
        "}",
      ]),
    ];
    const { deadLetters, layerErrors } = parseRecentRounds([], err);
    // 老字段：只含 L1
    expect(deadLetters).toHaveLength(1);
    expect(deadLetters[0]!.taskId).toBe("L1-zcode-default-retry3-1");
    // 新字段：三层都有
    const byLayer = Object.fromEntries(layerErrors.map((l) => [l.layer, l]));
    expect(byLayer.L2!.deadLettered).toBe(1);
    expect(byLayer.L3!.deadLettered).toBe(1);
    expect(byLayer.L1!.deadLettered).toBe(1);
    expect(byLayer.L2!.entries[0]!.message).toContain("场景抽取失败");
    expect(byLayer.L3!.entries[0]!.message).toContain("Persona generation failed");
    expect(byLayer.L2!.entries[0]!.deadLettered).toBe(true);
  });

  it("worker 失败行按消息里的层标记归层（L1 dedup / [L2] / [L3]）", () => {
    const err = [
      TASK_FAILED("12", "41", "09", 1, 3, "L1 dedup failed: The operation was aborted due to timeout (model=minimax-m3.1-flash-free, provider=opencode-go)"),
      TASK_FAILED("14", "38", "50", 1, 3, "[memory-tdai] [L2] 场景抽取失败 1/2 组 — extract() LLM runner failed after 300288ms: The operation was aborted due to timeout"),
      TASK_FAILED("15", "02", "11", 2, 3, "[memory-tdai] [L3] Persona generation failed (scope=team:default|agent:default)"),
    ];
    const { layerErrors } = parseRecentRounds([], err);
    const byLayer = Object.fromEntries(layerErrors.map((l) => [l.layer, l]));
    expect(byLayer.L1!.failed).toBe(1);
    expect(byLayer.L2!.failed).toBe(1);
    expect(byLayer.L3!.failed).toBe(1);
    expect(byLayer.L2!.entries[0]!.message).toContain("场景抽取失败");
    expect(byLayer.L2!.entries[0]!.retryCount).toBe(1);
    expect(byLayer.L3!.entries[0]!.retryCount).toBe(2);
    // 无层标记的消息不臆断归属（不计入任何层）
    const err2 = [TASK_FAILED("16", "00", "00", 1, 3, "something without a layer marker")];
    const r2 = parseRecentRounds([], err2);
    expect(r2.layerErrors.every((l) => l.failed === 0)).toBe(true);
  });

  it("「Dead letter: <层>」行归入该层并标记死信（与转储块互不吞）", () => {
    const err = [
      DEAD_LETTER_LINE("17", "00", "00", "L2", "[memory-tdai] [L2] 场景抽取失败 1/1 组 — aborted"),
    ];
    const { layerErrors } = parseRecentRounds([], err);
    const l2 = layerErrors.find((l) => l.layer === "L2")!;
    expect(l2.deadLettered).toBe(1);
    expect(l2.entries[0]!.deadLettered).toBe(true);
    expect(l2.entries[0]!.message).toContain("场景抽取失败");
  });

  it("每层 entries 最新在前（按 at 倒序）", () => {
    const err = [
      TASK_FAILED("10", "00", "00", 1, 3, "L1 dedup failed: a"),
      TASK_FAILED("12", "00", "00", 1, 3, "L1 dedup failed: b"),
      TASK_FAILED("11", "00", "00", 1, 3, "L1 dedup failed: c"),
    ];
    const { layerErrors } = parseRecentRounds([], err);
    const l1 = layerErrors.find((l) => l.layer === "L1")!;
    expect(l1.entries.map((e) => e.message.slice(-1))).toEqual(["b", "c", "a"]);
  });

  it("厂商:模型归属后缀从消息尾部提取（截断前）且从正文剥离——长消息不再丢归属", () => {
    // 2026-10-21 用户反馈「原有的显示厂商和模型的功能没了」：失败消息带长地址列表时，
    // 160 字符截断把尾部 "(model=…, provider=…)" 切掉 ⇒ 归属丢失。
    const long = "Cannot connect to API: Connect Timeout Error (attempted addresses: 172.65.90.23:443, timeout: 10000ms)";
    const err = [
      `${T("15", "28", "01")} WARN  [tdai-gateway] [pipeline-worker] Task failed (retry 1/3, delay=5000ms): L1 extraction failed: ${long} (model=minimax-m3.1-flash-free, provider=opencode-go)`,
    ];
    const { layerErrors } = parseRecentRounds([], err);
    const l1 = layerErrors.find((l) => l.layer === "L1")!;
    expect(l1.entries[0]!.model).toBe("minimax-m3.1-flash-free");
    expect(l1.entries[0]!.provider).toBe("opencode-go");
    // 正文里不再重复后缀（否则行首与正文重复显示）
    expect(l1.entries[0]!.message).not.toContain("model=");
    expect(l1.entries[0]!.message).toContain("Connect Timeout Error");
  });

  it("失败消息三段式后缀 (model, provider, session) → 会话被解析（两段式旧格式仍兼容）", () => {
    // 2026-10-21 用户需求「增加是哪个会话的记录出错」：网关在失败消息尾部补 session=，
    // 面板据此显示会话（标题可解析时用标题）。
    const err = [
      `${T("16", "31", "53")} WARN  [tdai-gateway] [pipeline-worker] Task failed (retry 1/3, delay=5000ms): L1 dedup failed: The operation was aborted due to timeout (model=minimax-m3.1-flash-free, provider=opencode-go, session=sess_abc123)`,
    ];
    const { layerErrors } = parseRecentRounds([], err);
    const l1 = layerErrors.find((l) => l.layer === "L1")!;
    expect(l1.entries[0]!.sid).toBe("sess_abc123");
    expect(l1.entries[0]!.model).toBe("minimax-m3.1-flash-free");
    expect(l1.entries[0]!.provider).toBe("opencode-go");
    expect(l1.entries[0]!.message).not.toContain("session=");
    // 旧两段式仍要能解析（历史残留消息没有 session=）
    const err2 = [
      `${T("16", "31", "53")} WARN  [tdai-gateway] [pipeline-worker] Task failed (retry 1/3, delay=5000ms): L1 dedup failed: old style (model=minimax-m3.1-flash-free, provider=opencode-go)`,
    ];
    const r2 = parseRecentRounds([], err2);
    const l1b = r2.layerErrors.find((l) => l.layer === "L1")!;
    expect(l1b.entries[0]!.model).toBe("minimax-m3.1-flash-free");
    expect(l1b.entries[0]!.sid).toBeUndefined();
  });

  it("core.l1.failed 观测块**不算死信**（2026-10-21 口径回归）", () => {
    // 真实日志里每次任务失败都会打 core.l1.failed 块（字段与死信块几乎一样：
    // session_id/task_type/task_id/error，唯独没有 retry_count）。面板此前只看字段
    // 不看事件名 ⇒ 把它当死信 ⇒ 「死信 3 条」与 worker 的 tasksDeadLettered=0 打架。
    const err = [
      `${T("15", "28", "01")} ERROR [tdai-gateway] [memory-tdai] [pipeline-factory] [l1] L1 failed: L1ExtractionFailure: L1 extraction failed: Cannot connect to API`,
      "[observability][console][log][ERROR] core.l1.failed {",
      "  instance_id: 'default',",
      "  session_id: 'zcode-default',",
      "  task_type: 'L1',",
      "  task_id: 'L1-zcode-default-1792567669176',",
      "  error: 'L1 extraction failed: Cannot connect to API',",
      "  'error.message': 'L1 extraction failed: Cannot connect to API',",
      "  'error.type': 'L1ExtractionFailure'",
      "}",
      `${T("15", "28", "01")} WARN  [tdai-gateway] [pipeline-worker] Task failed (retry 1/3, delay=5000ms): L1 extraction failed: Cannot connect to API`,
    ];
    const { deadLetters, layerErrors } = parseRecentRounds([], err);
    expect(deadLetters).toHaveLength(0); // 不是死信
    const l1 = layerErrors.find((l) => l.layer === "L1")!;
    expect(l1.deadLettered).toBe(0); // 不计入死信
    expect(l1.failed).toBe(1); // 但它是一次失败尝试（worker 行）
  });

  it("同一死信的两处痕迹（Dead letter 行 + 转储块）只算一次", () => {
    const err = [
      `${T("16", "00", "00")} ERROR [tdai-gateway] [pipeline-worker] Dead letter: L2 [default/zcode-default] after 3 retries: [memory-tdai] [L2] 场景抽取失败 1/1 组 — aborted`,
      "[observability][console][log][ERROR] core.task.dead_letter {",
      "  session_id: 'zcode-default',",
      "  task_type: 'L2',",
      "  task_id: 'L2-zcode-default-retry3-1',",
      "  error: '[memory-tdai] [L2] 场景抽取失败 1/1 组 — aborted',",
      "  retry_count: 3",
      "}",
    ];
    const { layerErrors } = parseRecentRounds([], err);
    const l2 = layerErrors.find((l) => l.layer === "L2")!;
    expect(l2.deadLettered).toBe(1);
    expect(l2.entries).toHaveLength(1);
    expect(l2.entries[0]!.taskId).toBe("L2-zcode-default-retry3-1");
  });

  it("早于网关本次启动的条目标 residue（历史残留），晚于的标本次启动", () => {
    // startedAtIso 是 UTC ISO（生产 = Date.now()-uptime 的 toISOString）；日志时间戳带 +08:00
    // 偏移，Date.parse 会各自归一到同一时基比较 ⇒ 这里换算成 12:00+08。
    const startedAtIso = "2026-10-21T04:00:00.000Z";
    const err = [
      ...dumpBlock([
        "[observability][console][log][ERROR] core.task.dead_letter {",
        "  session_id: 'zcode-default',",
        "  task_type: 'L2',",
        "  task_id: 'L2-old',",
        "  error: 'old failure',",
        "  retry_count: 3",
        "}",
      ]),
      ...dumpBlock([
        "[observability][console][log][ERROR] core.task.dead_letter {",
        "  session_id: 'zcode-default',",
        "  task_type: 'L2',",
        "  task_id: 'L2-new',",
        "  error: 'new failure',",
        "  retry_count: 3",
        "}",
      ]),
    ];
    // 旧块在 12:00 前（10:00）、新块在之后（13:00）；时间戳行必须排在块的
    // session_id 行之前（解析器用「最近一个时间戳行」给转储块定时间）
    const errWithTs = [
      T("10", "00", "00"),
      "[observability][console][log][ERROR] core.task.dead_letter {",
      "  session_id: 'zcode-default',",
      "  task_type: 'L2',",
      "  task_id: 'L2-old',",
      "  error: 'old failure',",
      "  retry_count: 3",
      "}",
      T("13", "00", "00"),
      "[observability][console][log][ERROR] core.task.dead_letter {",
      "  session_id: 'zcode-default',",
      "  task_type: 'L2',",
      "  task_id: 'L2-new',",
      "  error: 'new failure',",
      "  retry_count: 3",
      "}",
    ];
    const { layerErrors } = parseRecentRounds([], errWithTs, 50, startedAtIso);
    const l2 = layerErrors.find((l) => l.layer === "L2")!;
    const old = l2.entries.find((e) => e.taskId === "L2-old")!;
    const fresh = l2.entries.find((e) => e.taskId === "L2-new")!;
    expect(old.residue).toBe(true);
    expect(fresh.residue).toBe(false);
    // 计数口径：只算本次启动以来的条目（与 worker「自网关启动」计数同语义），
    // 历史残留只进折叠区、不混进计数（否则重演 10-12「KPI 卡 0 vs 列表 20」）
    expect(l2.deadLettered).toBe(1);
  });

  it("历史残留不计入该层计数（本次启动=0 时不得把上一进程的失败算进来）", () => {
    const startedAtIso = "2026-10-21T04:00:00.000Z"; // = 12:00+08
    const err = [
      T("10", "00", "00"),
      "[observability][console][log][ERROR] core.task.dead_letter {",
      "  session_id: 'zcode-default',",
      "  task_type: 'L2',",
      "  task_id: 'L2-old',",
      "  error: 'old failure',",
      "  retry_count: 3",
      "}",
    ];
    const { layerErrors } = parseRecentRounds([], err, 50, startedAtIso);
    const l2 = layerErrors.find((l) => l.layer === "L2")!;
    expect(l2.deadLettered).toBe(0);
    expect(l2.failed).toBe(0);
    expect(l2.entries).toHaveLength(1); // 条目仍在（折叠区展示）
    expect(l2.entries[0]!.residue).toBe(true);
  });
});
