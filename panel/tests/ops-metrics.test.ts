// 记忆观测台（2026-10-30）：L2 治理指标解析的回归钉。
// 数据源= gateway.out/.err 尾部窗口（与判定审计同模式），解析函数纯函数化便于测试。
// 已知 P0 清单覆盖：读取预算 task_id 归属、写侧帽拒绝、no-op 门控、撞顶可见、失败分类。
import { describe, expect, it } from "vitest";
import {
  parseOpsFromLogs,
  classifyFailure,
} from "../server/opsMetrics.js";

const T = "2026-10-30T01:00:00.000+08:00";

const OUT = [
  `${T} DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-budget path="a.md" chars=50000 run_chars=50000 over_file=true over_run=true crossed_run=true task_id=scene-extract-111`,
  `${T} DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-budget path="b.md" chars=20000 run_chars=70000 over_file=false over_run=false crossed_run=false task_id=scene-extract-111`,
  `${T} DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-cache-metrics would_hit=true path="a.md" chars=50000 hash=abc123def456 entries=10 task_id=scene-extract-111`,
  `${T} DEBUG [tdai-gateway] [memory-tdai] [storage-tools] read-cache-metrics would_hit=false path="c.md" chars=1000 hash=def456abc123 entries=11 task_id=scene-extract-111`,
  `[observability][console][metric] SEND metric=l2_scenes_created instance=default value=0`,
  `[observability][console][metric] SEND metric=l2_scenes_updated instance=default value=2`,
  `[observability][console][metric] SEND metric=l2_scenes_deleted instance=default value=0`,
  `[observability][console][metric] SEND metric=l2_scenes_created instance=default value=0`,
  `[observability][console][metric] SEND metric=l2_scenes_updated instance=default value=0`,
  `[observability][console][metric] SEND metric=l2_scenes_deleted instance=default value=0`,
].join("\n");

const ERR = [
  `${T} WARN  [tdai-gateway] [memory-tdai] [storage-tools] write rejected (over_scene_char_cap): "a.md" 40000/32000 chars`,
  `${T} WARN  [tdai-gateway] [memory-tdai] [standalone-runner] run() hit tool-iteration cap: steps=20 >= maxIterations=20, last step finishReason=tool-calls still has tool calls — 工具循环被截断，结果可能残缺`,
  `${T} WARN  [tdai-gateway] [memory-tdai][l1-extractor] l2-noop-processed instance=default created=0 updated=0 deleted=0 — 全零 diff 轮（只观测，游标照常）`,
  `${T} ERROR [tdai-gateway] [memory-tdai] [standalone-runner] run() failed after 389ms: 已达到 5 小时的使用上限。您的限额将在 2026-10-26 16:19:04 重置。 (status=429, url=https://x)`,
  `${T} ERROR [tdai-gateway] [memory-tdai] [standalone-runner] run() failed after 600000ms: aborted during LLM call`,
].join("\n");

describe("parseOpsFromLogs（记忆观测台指标解析）", () => {
  const ops = parseOpsFromLogs(OUT, ERR);

  it("读取预算：事件/over 标记/task 分组", () => {
    expect(ops.readBudget.events).toBe(2);
    expect(ops.readBudget.overFile).toBe(1);
    expect(ops.readBudget.overRun).toBe(1);
    expect(ops.readBudget.byTask).toEqual([
      { taskId: "scene-extract-111", chars: 70000, reads: 2 },
    ]);
  });

  it("影子缓存：事件/命中/去重文件", () => {
    expect(ops.cache.events).toBe(2);
    expect(ops.cache.hits).toBe(1);
    expect(ops.cache.distinctPaths).toBe(2);
  });

  it("L2 三元组：4 轮中 1 轮全零 diff", () => {
    expect(ops.l2Triples.runs).toBe(2);
    expect(ops.l2Triples.noop).toBe(1);
  });

  it("写侧帽拒绝：计数与明细（kind/path/chars/cap）", () => {
    expect(ops.capRejections.count).toBe(1);
    expect(ops.capRejections.items[0]).toMatchObject({
      kind: "write",
      path: "a.md",
      chars: 40000,
      cap: 32000,
    });
  });

  it("no-op 门控与撞顶 warn：计数与样例", () => {
    expect(ops.noop.count).toBe(1);
    expect(ops.noop.items.length).toBe(1);
    expect(ops.iterationCapWarn.count).toBe(1);
  });

  it("失败分类：配额与超时各归各类", () => {
    expect(ops.failures.quota_5h).toBeGreaterThanOrEqual(1);
    expect(ops.failures.aborted).toBeGreaterThanOrEqual(1);
  });
});

describe("classifyFailure（失败分类纯函数）", () => {
  it("按主导形态分类", () => {
    expect(classifyFailure("Rate limit exceeded: free tier")).toBe("rate_limit");
    expect(classifyFailure("concurrency reached, current=1")).toBe("concurrency");
    expect(classifyFailure("已达到 5 小时的使用上限。您的限额将在 x 重置。 (status=429)")).toBe("quota_5h");
    expect(classifyFailure("Cannot connect to API: Connect Timeout Error")).toBe("connect_timeout");
    expect(classifyFailure("UND_ERR_HEADERS_TIMEOUT")).toBe("headers_timeout");
    expect(classifyFailure("LLM call exceeded overall deadline (600000ms)")).toBe("deadline_exceeded");
    expect(classifyFailure("aborted during LLM call")).toBe("aborted");
    expect(classifyFailure("Prompt exceeds max length")).toBe("context_length");
    expect(classifyFailure("something else entirely")).toBe("other_error");
  });

  it("未知输入归 other_error", () => {
    expect(classifyFailure("随机文本")).toBe("other_error");
  });
});
