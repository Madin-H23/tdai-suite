// 全局体检规则表 v2 回归（2026-11-04 观测台批1）：每条规则一例触发/不触发 +
// 今日真实数据回归 + 级别优先级 + 页签名防漂移。
// 规则出处=DESIGN-observatory-ux §6 修订版 + REVIEW §2（修正项全落实）。
import { describe, expect, it } from "vitest";
import { computeHealth, type HealthOps } from "../server/health.js";

const base: HealthOps = {
  capRejections24h: 0,
  anchorsLatestLost: 0,
  l2Failures24h: 0,
  sceneFiles: null,
  noop24h: 0,
  l2Runs24h: 0,
  failopen24h: 0,
  readEvents24h: 0,
  overRun24h: 0,
  iterationCapWarn24h: 0,
};

// 与 src/pages/MemoryOpsPage.tsx TABS 同步维护（防规则表 targetTab 写错页签名）
const TABS = [
  "蒸馏记录",
  "判定审计",
  "读取预算",
  "写侧帽拒绝",
  "no-op 门控",
  "影子缓存",
  "锚点流失",
  "能力闸观测",
  "快照与失败分类",
];

describe("computeHealth（规则表 v2）", () => {
  it("全零输入 → ok、基线 headline、无关注项", () => {
    const h = computeHealth(base);
    expect(h.level).toBe("ok");
    expect(h.concerns).toEqual([]);
    expect(h.headline).toContain("基线");
  });

  it("🔴 capRejections24h>0 → alert，指向写侧帽拒绝；=0 不触发", () => {
    const h = computeHealth({ ...base, capRejections24h: 2 });
    expect(h.level).toBe("alert");
    const c = h.concerns.find((x) => x.id === "capRejections")!;
    expect(c.level).toBe("alert");
    expect(c.targetTab).toBe("写侧帽拒绝");
    expect(computeHealth({ ...base, capRejections24h: 0 }).concerns).toEqual([]);
  });

  it("🔴 anchorsLatestLost>0 → alert，指向锚点流失；=0 不触发", () => {
    const h = computeHealth({ ...base, anchorsLatestLost: 3 });
    expect(h.level).toBe("alert");
    const c = h.concerns.find((x) => x.id === "anchorsLost")!;
    expect(c.targetTab).toBe("锚点流失");
    expect(c.text).toContain("3");
    expect(computeHealth({ ...base, anchorsLatestLost: 0 }).concerns).toEqual([]);
  });

  it("🔴 l2Failures24h≥1 → alert，指向快照与失败分类；=0 不触发", () => {
    const h = computeHealth({ ...base, l2Failures24h: 1 });
    expect(h.level).toBe("alert");
    const c = h.concerns.find((x) => x.id === "l2Failures")!;
    expect(c.targetTab).toBe("快照与失败分类");
    expect(computeHealth({ ...base, l2Failures24h: 0 }).concerns).toEqual([]);
  });

  it("🟡 sceneFile ratio≥0.7 → watch；全部 <0.7 / sceneFiles=null 不触发", () => {
    const files = [
      { name: "小.md", chars: 10, ratio: 0.5 },
      { name: "大.md", chars: 88, ratio: 0.884 },
    ];
    const h = computeHealth({ ...base, sceneFiles: files });
    expect(h.level).toBe("watch");
    const c = h.concerns.find((x) => x.id === "sceneRatio")!;
    expect(c.level).toBe("watch");
    expect(c.targetTab).toBe("写侧帽拒绝");
    expect(c.text).toContain("大.md"); // 取占比最大者
    expect(c.text).toContain("88%");
    expect(computeHealth({ ...base, sceneFiles: [{ name: "a", chars: 1, ratio: 0.69 }] }).concerns).toEqual([]);
    expect(computeHealth({ ...base, sceneFiles: null }).concerns).toEqual([]);
  });

  it("🟡 noop/runs>0.5 → watch；=0.5 边界不触发；runs=0（分母缺失）不判", () => {
    const h = computeHealth({ ...base, noop24h: 6, l2Runs24h: 10 });
    expect(h.level).toBe("watch");
    const c = h.concerns.find((x) => x.id === "noop")!;
    expect(c.targetTab).toBe("no-op 门控");
    expect(c.text).toContain("60%");
    expect(computeHealth({ ...base, noop24h: 5, l2Runs24h: 10 }).concerns).toEqual([]);
    // runs=0 时 noop/runs 无意义（err 12 天窗 vs out 8h 窗错位），不判避免假观察
    expect(computeHealth({ ...base, noop24h: 5, l2Runs24h: 0 }).concerns).toEqual([]);
  });

  it("🟡 failopen24h>0 → watch，指向能力闸观测；=0 不触发", () => {
    const h = computeHealth({ ...base, failopen24h: 1 });
    expect(h.level).toBe("watch");
    const c = h.concerns.find((x) => x.id === "failopen")!;
    expect(c.targetTab).toBe("能力闸观测");
    expect(computeHealth({ ...base, failopen24h: 0 }).concerns).toEqual([]);
  });

  it("🟡 over_run>0.5 → watch；events=0 不判；=0.5 边界不触发", () => {
    const h = computeHealth({ ...base, readEvents24h: 10, overRun24h: 6 });
    expect(h.level).toBe("watch");
    const c = h.concerns.find((x) => x.id === "overRun")!;
    expect(c.targetTab).toBe("读取预算");
    expect(computeHealth({ ...base, readEvents24h: 0, overRun24h: 0 }).concerns).toEqual([]);
    expect(computeHealth({ ...base, readEvents24h: 10, overRun24h: 5 }).concerns).toEqual([]);
  });

  it("🟡 iterationCapWarn24h>0 → watch；=0 不触发", () => {
    const h = computeHealth({ ...base, iterationCapWarn24h: 2 });
    expect(h.level).toBe("watch");
    const c = h.concerns.find((x) => x.id === "iterationCap")!;
    expect(c.targetTab).toBe("快照与失败分类");
    expect(computeHealth({ ...base, iterationCapWarn24h: 0 }).concerns).toEqual([]);
  });

  it("红黄并存 → level=alert（红优先），headline 含全部关注项文本", () => {
    const h = computeHealth({
      ...base,
      capRejections24h: 1,
      failopen24h: 1,
      sceneFiles: [{ name: "大.md", chars: 88, ratio: 0.9 }],
    });
    expect(h.level).toBe("alert");
    expect(h.concerns).toHaveLength(3);
    expect(h.headline).toContain("写侧帽拒绝 1 次");
    expect(h.headline).toContain("failopen 1 次");
    expect(h.headline).toContain("大.md");
  });

  it("今日真实数据回归：capRejections=0 / lost=0 / l2Failures=2 → L2 失败为红级规则 → alert、headline 含「L2 失败」", () => {
    // 注：任务测试行写「level=watch」，与规则表 v2（🔴 近 24h l2Failures≥1，DESIGN §6/REVIEW §2
    // 同口径）自相矛盾；按规则表实现为 alert——capRejections=0/lost=0 证明的是
    // 「12 天旧拒绝不再误报红」，L2 失败命中红级是预期行为。
    const h = computeHealth({ ...base, l2Failures24h: 2 });
    expect(h.level).toBe("alert");
    expect(h.headline).toContain("L2 失败");
    expect(h.concerns).toHaveLength(1);
  });

  it("所有 concern 的 targetTab ∈ TABS（防页签名漂移导致跳转失效）", () => {
    const h = computeHealth({
      ...base,
      capRejections24h: 1,
      anchorsLatestLost: 1,
      l2Failures24h: 1,
      failopen24h: 1,
      iterationCapWarn24h: 1,
      noop24h: 2,
      l2Runs24h: 2,
      readEvents24h: 2,
      overRun24h: 2,
      sceneFiles: [{ name: "大.md", chars: 88, ratio: 0.8 }],
    });
    expect(h.concerns).toHaveLength(8);
    for (const c of h.concerns) expect(TABS).toContain(c.targetTab);
  });
});
