// 能力闸观测（2026-11-01）：P1 四闸锚点解析回归钉。
// 格式出处=v3-wt 合流代码（auto-capture.ts:191 / llm-runner.ts:454,462 / recall-ranking.ts:205）；
// 覆盖：out/err 双流计数、value 求和、畸形/他锚点行不误计、off（零锚点行）恒 0。
import { describe, expect, it } from "vitest";
import { parseOpsFromLogs } from "../server/opsMetrics.js";

const T = "2026-11-01T00:00:00.000+08:00";

describe("parseOpsFromLogs（能力闸锚点）", () => {
  it("四类锚点跨 out/err 双流计数，supersede 累计 value", () => {
    const out = [
      `${T} INFO [tdai-gateway] [memory-tdai] [auto-capture] metric=capture_dedup_shortcircuit value=1 matched=m_1793_abc12345 session=sess_x msgs=3`,
      `${T} INFO [tdai-gateway] [memory-tdai] [storage-tools] metric=l2_supersede value=3 path=PR战役3.0-分片作战.md`,
      `${T} INFO [tdai-gateway] [memory-tdai] [storage-tools] metric=l2_format_v2 value=1 path=职业发展-秋招与求职规划.md`,
    ].join("\n");
    const err = [
      `${T} INFO [tdai-gateway] [memory-tdai] [standalone-runner] metric=l2_supersede value=12 path=技术研究-后台服务架构学习.md`,
      `${T} INFO [tdai-gateway] [memory-tdai] [recall-rank] metric=l2_recall_rank value=1 scenes=14 signals=w1:0.35;w2:0.30;w3:0.25;w4:0.10;halfLifeDays:30`,
    ].join("\n");
    const ops = parseOpsFromLogs(out, err);
    expect(ops.gates?.captureShortcircuit.events).toBe(1);
    expect(ops.gates?.supersede.events).toBe(2);
    expect(ops.gates?.supersede.lines).toBe(15); // 3 + 12
    expect(ops.gates?.formatV2.events).toBe(1);
    expect(ops.gates?.recallRank.events).toBe(1);
  });

  it("既有锚点/畸形行/他 metric 行不误计", () => {
    const out = [
      `[observability][console][metric] SEND metric=l2_scenes_updated instance=default value=2`,
      `${T} DEBUG metric=capture_dedup_shortcircuit value=2（value≠1 形态）`,
      `random log line mentioning l2_supersede without metric prefix`,
      `${T} INFO metric=l2_recall_rank value=0 scenes=0 signals=`,
    ].join("\n");
    const ops = parseOpsFromLogs(out, "");
    // capture 短路行 value=2 不符合在役 value=1 形态 → 不计（防误计他形态）
    expect(ops.gates?.captureShortcircuit.events).toBe(0);
    expect(ops.gates?.supersede.events).toBe(0);
    expect(ops.gates?.formatV2.events).toBe(0);
    expect(ops.gates?.recallRank.events).toBe(1); // value=0 也算激活事件（on 打点）
  });

  it("off 状态（零锚点行）gates 恒 0 且字段齐备", () => {
    const ops = parseOpsFromLogs("no gate lines here", "");
    expect(ops.gates).toEqual({
      captureShortcircuit: { events: 0 },
      supersede: { events: 0, lines: 0 },
      formatV2: { events: 0 },
      recallRank: { events: 0 },
    });
  });

  it("既有关键解析不受影响（回归锚）", () => {
    const out = `[observability][console][metric] SEND metric=l2_scenes_updated instance=default value=2`;
    const ops = parseOpsFromLogs(out, "");
    expect(ops.l2Triples.runs).toBe(0); // 单个 updated 不足以凑三元组
    expect(ops.gates?.supersede.events).toBe(0);
  });
});
