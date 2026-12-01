// 额度燃尽历史 + 耗速预测 + 阈值提醒：纯函数直测。
// 本地 localStorage 桩 + now 注入（无时钟依赖）；覆盖 0/1 帧、跨窗口重置、
// 时钟回拨、pct=0/100、resetAt 缺失/过去、localStorage 抛异常（隐私模式）等边界。
import { describe, it, expect, beforeEach } from "vitest";
import {
  HISTORY_PREFIX, HISTORY_CAP, ALERT_THRESHOLD,
  appendSample, readFrames, clearSamples, windowSeries,
  predictWindow, resetToMs, collectAlerts, collectStaleCaches, mergeVendorViews, pendingAlerts, markNotified, readNotified,
  type QuotaHistoryFrame,
} from "../src/lib/quota.js";

const memStore = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => memStore.get(k) ?? null,
  setItem: (k: string, v: string) => void memStore.set(k, v),
  removeItem: (k: string) => void memStore.delete(k),
  get length() { return memStore.size; },
  key: (i: number) => [...memStore.keys()][i] ?? null,
};

const mkResult = (windows: Array<{ label: string; percentage: number | null; resetAt?: string | null }>) =>
  ({
    ok: true as const,
    updatedAt: "2026-10-09T00:00:00Z",
    details: [],
    windows: windows.map((w) => ({
      label: w.label, total: 100, used: w.percentage, remaining: w.percentage === null ? null : 100 - w.percentage,
      percentage: w.percentage, resetAt: w.resetAt ?? null, unit: "%",
    })),
  });

const seedFrames = (id: string, frames: QuotaHistoryFrame[]) =>
  memStore.set(HISTORY_PREFIX + id, JSON.stringify(frames));

describe("appendSample / readFrames（燃尽历史采样）", () => {
  beforeEach(() => memStore.clear());

  it("按 instanceId 追加 {t, windows:{label:pct}}，读回一致", () => {
    appendSample("zhipu", mkResult([{ label: "5h Rolling", percentage: 12.5 }, { label: "Weekly", percentage: 3 }]), 1000);
    const frames = readFrames("zhipu");
    expect(frames).toEqual([{ t: 1000, windows: { "5h Rolling": 12.5, Weekly: 3 } }]);
    appendSample("zhipu", mkResult([{ label: "5h Rolling", percentage: 13 }]), 2000);
    expect(readFrames("zhipu")).toHaveLength(2);
    expect(readFrames("zhipu")[1]!).toEqual({ t: 2000, windows: { "5h Rolling": 13 } });
  });

  it("多实例互不窜数据", () => {
    appendSample("zhipu", mkResult([{ label: "5h", percentage: 1 }]), 1000);
    appendSample("volcano", mkResult([{ label: "5h", percentage: 2 }]), 1000);
    expect(readFrames("zhipu")[0]!.windows["5h"]).toBe(1);
    expect(readFrames("volcano")[0]!.windows["5h"]).toBe(2);
  });

  it("空 windows / percentage 全 null：不写帧，历史保持不动", () => {
    appendSample("zhipu", mkResult([{ label: "5h", percentage: null }]), 1000);
    expect(readFrames("zhipu")).toEqual([]);
    expect(memStore.has(HISTORY_PREFIX + "zhipu")).toBe(false);
    appendSample("zhipu", mkResult([]), 1000);
    expect(readFrames("zhipu")).toEqual([]);
  });

  it("封顶 500 帧丢最旧（边界：第 501 帧进入、第 1 帧被弃）", () => {
    for (let i = 1; i <= HISTORY_CAP; i++) {
      appendSample("z", mkResult([{ label: "5h", percentage: i % 100 }]), i * 1000);
    }
    expect(readFrames("z")).toHaveLength(HISTORY_CAP);
    expect(readFrames("z")[0]!.t).toBe(1000);
    appendSample("z", mkResult([{ label: "5h", percentage: 50 }]), (HISTORY_CAP + 1) * 1000);
    const frames = readFrames("z");
    expect(frames).toHaveLength(HISTORY_CAP);
    expect(frames[0]!.t).toBe(2000); // 最旧被丢
    expect(frames[frames.length - 1]!.t).toBe((HISTORY_CAP + 1) * 1000);
  });

  it("损坏 JSON / 结构异常的帧：读回空或缺字段剔除，不抛", () => {
    memStore.set(HISTORY_PREFIX + "z", "{broken");
    expect(readFrames("z")).toEqual([]);
    seedFrames("z", [{ t: 1, windows: { "5h": 5 } }, { t: "x" } as never, null as never, { t: 2, windows: null } as never]);
    expect(readFrames("z")).toEqual([{ t: 1, windows: { "5h": 5 } }]);
  });

  it("localStorage 写入抛异常（隐私模式）：静默丢帧不阻塞", () => {
    const orig = (globalThis as { localStorage: { setItem: (k: string, v: string) => void } }).localStorage.setItem;
    (globalThis as { localStorage: { setItem: (k: string, v: string) => void } }).localStorage.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    expect(() => appendSample("z", mkResult([{ label: "5h", percentage: 7 }]), 1)).not.toThrow();
    (globalThis as { localStorage: { setItem: (k: string, v: string) => void } }).localStorage.setItem = orig;
  });

  it("localStorage 读抛异常（损坏存取）：readFrames 回退空数组", () => {
    const orig = (globalThis as { localStorage: { getItem: (k: string) => string | null } }).localStorage.getItem;
    (globalThis as { localStorage: { getItem: (k: string) => string | null } }).localStorage.getItem = () => {
      throw new Error("SecurityError");
    };
    expect(readFrames("z")).toEqual([]);
    (globalThis as { localStorage: { getItem: (k: string) => string | null } }).localStorage.getItem = orig;
  });

  it("clearSamples 删除该实例历史，其他实例不受影响", () => {
    appendSample("a", mkResult([{ label: "5h", percentage: 1 }]), 1);
    appendSample("b", mkResult([{ label: "5h", percentage: 1 }]), 1);
    clearSamples("a");
    expect(readFrames("a")).toEqual([]);
    expect(readFrames("b")).toHaveLength(1);
  });
});

describe("windowSeries（按窗口 label 抽序列）", () => {
  it("只取该 label 的有限数值帧，缺 label 的帧跳过", () => {
    seedFrames("z", [
      { t: 1, windows: { "5h Rolling": 10, Weekly: 1 } },
      { t: 2, windows: { "5h Rolling": 20 } },
      { t: 3, windows: { Weekly: 2 } },
    ]);
    expect(windowSeries(readFrames("z"), "5h Rolling")).toEqual([{ t: 1, pct: 10 }, { t: 2, pct: 20 }]);
    expect(windowSeries(readFrames("z"), "不存在")).toEqual([]);
  });
});

describe("predictWindow（耗速预测）", () => {
  const H = 3600e3;

  it("0/1 帧样本：无速率无投影", () => {
    const p0 = predictWindow("5h", [], "2026-10-09T12:00:00Z", 0);
    expect(p0).toMatchObject({ frames: 0, ratePerHour: null, etaHours: null, exhaustsBeforeReset: null });
    const p1 = predictWindow("5h", [{ t: 0, pct: 10 }], "2026-10-09T12:00:00Z", 1 * H);
    expect(p1).toMatchObject({ frames: 1, ratePerHour: null, exhaustsBeforeReset: null });
  });

  it("≥2 帧：速率与 ETA 正确（10%/h，30% 起撞 100% 需 7h）", () => {
    const series = [{ t: 0, pct: 20 }, { t: H, pct: 30 }];
    const p = predictWindow("5h", series, new Date(10 * H).toISOString(), 2 * H);
    expect(p.frames).toBe(2);
    expect(p.ratePerHour).toBeCloseTo(10, 6);
    expect(p.etaHours).toBeCloseTo(7, 6);
    expect(p.exhaustsBeforeReset).toBe(true); // ETA 7h < 距重置 8h → 会在重置前撞线
  });

  it("重置前撞线 → true；重置足够近 → false（边界两侧）", () => {
    const series = [{ t: 0, pct: 20 }, { t: H, pct: 30 }]; // 10%/h，ETA 7h
    // 距重置 10h（>7h）→ 会撞线
    expect(predictWindow("5h", series, new Date(11 * H).toISOString(), 1 * H).exhaustsBeforeReset).toBe(true);
    // 距重置 4h（<7h，窗口先重置）→ 不撞线
    expect(predictWindow("5h", series, new Date(5 * H).toISOString(), 1 * H).exhaustsBeforeReset).toBe(false);
    // 边界：距重置恰等于 ETA（7h）→ 撞线（<= 语义）
    expect(predictWindow("5h", series, new Date(8 * H).toISOString(), 1 * H).exhaustsBeforeReset).toBe(true);
  });

  it("pct 骤降 = 窗口重置：epoch 切片只取重置后帧，旧高速率不被带入", () => {
    const series = [
      { t: 0, pct: 5 }, { t: H, pct: 50 }, { t: 2 * H, pct: 95 }, // 旧 epoch 狂烧
      { t: 3 * H, pct: 2 }, // 重置
      { t: 4 * H, pct: 3 }, // 新 epoch 缓慢
    ];
    const p = predictWindow("5h", series, new Date(10 * H).toISOString(), 4 * H);
    expect(p.frames).toBe(2); // 只用重置后两帧
    expect(p.ratePerHour).toBeCloseTo(1, 6);
    expect(p.exhaustsBeforeReset).toBe(false); // 1%/h 撞不到
  });

  it("pct=100 已耗尽：无论速率直接判撞线", () => {
    const flat = [{ t: 0, pct: 100 }, { t: H, pct: 100 }];
    expect(predictWindow("5h", flat, new Date(9 * H).toISOString(), H).exhaustsBeforeReset).toBe(true);
  });

  it("pct=0 平窗：速率 0，不撞线", () => {
    const flat = [{ t: 0, pct: 0 }, { t: H, pct: 0 }];
    const p = predictWindow("5h", flat, new Date(9 * H).toISOString(), H);
    expect(p.ratePerHour).toBe(0);
    expect(p.etaHours).toBeNull();
    expect(p.exhaustsBeforeReset).toBe(false);
  });

  it("resetAt 缺失：算速率但不给投影结论", () => {
    const series = [{ t: 0, pct: 20 }, { t: H, pct: 30 }];
    const p = predictWindow("5h", series, null, 2 * H);
    expect(p.ratePerHour).toBeCloseTo(10, 6);
    expect(p.etaHours).toBeNull();
    expect(p.exhaustsBeforeReset).toBeNull();
  });

  it("resetAt 非法字符串 / 已过去（数据过期）：不给结论不误报", () => {
    const series = [{ t: 0, pct: 20 }, { t: H, pct: 30 }];
    expect(predictWindow("5h", series, "not-a-date", 2 * H).exhaustsBeforeReset).toBeNull();
    expect(predictWindow("5h", series, new Date(H).toISOString(), 5 * H).exhaustsBeforeReset).toBeNull();
  });

  it("时钟回拨（最新帧在未来）：速率置空，pct<100 时不给结论", () => {
    const series = [{ t: 0, pct: 20 }, { t: 10 * H, pct: 30 }];
    const p = predictWindow("5h", series, new Date(20 * H).toISOString(), 2 * H); // now < last.t
    expect(p.ratePerHour).toBeNull();
    expect(p.exhaustsBeforeReset).toBeNull();
  });

  it("dt=0（同一时刻两帧）：不给结论", () => {
    const series = [{ t: 5, pct: 20 }, { t: 5, pct: 30 }];
    expect(predictWindow("5h", series, new Date(9).toISOString(), 5).exhaustsBeforeReset).toBeNull();
  });

  it("epoch 内速率负值（rounding 噪声）：不投影为耗尽", () => {
    const series = [{ t: 0, pct: 50 }, { t: H, pct: 49.9 }]; // 0.1 < 0.5 eps，未判重置
    const p = predictWindow("5h", series, new Date(9 * H).toISOString(), H);
    expect(p.ratePerHour).toBeLessThan(0);
    expect(p.exhaustsBeforeReset).toBe(false);
  });

  it("返回 label 透传", () => {
    expect(predictWindow("Weekly", [{ t: 0, pct: 1 }, { t: 1, pct: 2 }], null, 2).label).toBe("Weekly");
  });

  it("数字 resetAt（zhipu 透传 epoch ms，非契约字符串）：投影照常判定", () => {
    const series = [{ t: 0, pct: 20 }, { t: H, pct: 30 }]; // 10%/h，ETA 7h
    // ms 数字：距重置 8h > ETA 7h → 撞线（修复前 Date.parse(数字)=NaN → 静默无结论）
    expect(predictWindow("5h", series, 9 * H, 2 * H).exhaustsBeforeReset).toBe(true);
    // 秒级数字（claude 口径）：距重置 4h < ETA 7h → 不撞线
    expect(predictWindow("5h", series, (5 * H) / 1000, 1 * H).exhaustsBeforeReset).toBe(false);
    // 非法数字：0 / 负数 / NaN → 无结论
    expect(predictWindow("5h", series, 0, 2 * H).exhaustsBeforeReset).toBeNull();
    expect(predictWindow("5h", series, -1, 2 * H).exhaustsBeforeReset).toBeNull();
    expect(predictWindow("5h", series, NaN, 2 * H).exhaustsBeforeReset).toBeNull();
  });

  it("数字字符串 resetAt（'1791533386898'）：也按 epoch 解析", () => {
    const series = [{ t: 0, pct: 20 }, { t: H, pct: 30 }];
    expect(predictWindow("5h", series, String(9 * H), 2 * H).exhaustsBeforeReset).toBe(true);
  });
});

describe("resetToMs（resetAt 多口径归一）", () => {
  it("ISO 串 / epoch ms / epoch 秒 / 非法值", () => {
    expect(resetToMs("2026-10-09T12:00:00Z")).toBe(Date.parse("2026-10-09T12:00:00Z"));
    expect(resetToMs(1791533386898)).toBe(1791533386898);
    expect(resetToMs(1791533386)).toBe(1791533386 * 1000); // 秒 → ms
    expect(resetToMs("1791533386898")).toBe(1791533386898); // 数字字符串
    expect(resetToMs(null)).toBeNaN();
    expect(resetToMs(undefined)).toBeNaN();
    expect(resetToMs("")).toBeNaN();
    expect(resetToMs("  ")).toBeNaN();
    expect(resetToMs("not-a-date")).toBeNaN();
    expect(resetToMs(0)).toBeNaN();
    expect(resetToMs(-5)).toBeNaN();
    expect(resetToMs(NaN)).toBeNaN();
    expect(resetToMs(Infinity)).toBeNaN();
  });
});

describe("阈值提醒（collectAlerts / 去重键 / 持久化）", () => {
  const H = 3600e3;
  beforeEach(() => memStore.clear());

  it("≥90% 触发 threshold 提醒，键含 instanceId+label+resetAt", () => {
    const alerts = collectAlerts([{
      instanceId: "zhipu", name: "智谱",
      windows: [{ label: "5h Rolling", total: 1, used: 91, remaining: 0, percentage: 91, resetAt: "2026-10-09T12:00:00Z", unit: "%" }],
      frames: [{ t: 0, windows: { "5h Rolling": 91 } }],
      updatedAt: new Date(H - 60e3).toISOString(),
    }], H);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.reason).toBe("threshold");
    expect(alerts[0]!.key).toBe("zhipu::5h Rolling::2026-10-09T12:00:00Z");
  });

  it("预测撞线触发 burnout 提醒（低于阈值也报）", () => {
    const alerts = collectAlerts([{
      instanceId: "volcano", name: "火山方舟",
      windows: [{ label: "5h Rolling", total: 1, used: 20, remaining: 80, percentage: 20, resetAt: new Date(10 * H).toISOString(), unit: "%" }],
      frames: [{ t: 0, windows: { "5h Rolling": 20 } }, { t: H, windows: { "5h Rolling": 30 } }], // 10%/h，ETA 7h < 距重置 8h → 撞线
      updatedAt: new Date(2 * H - 60e3).toISOString(),
    }], 2 * H);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.reason).toBe("burnout");
    expect(alerts[0]!.message).toContain("重置前耗尽");
  });

  it("百分比 null / 无历史帧：不误报", () => {
    const alerts = collectAlerts([{
      instanceId: "zhipu", name: "智谱",
      windows: [{ label: "5h Rolling", total: null, used: null, remaining: null, percentage: null, resetAt: null, unit: "%" }],
      frames: [],
    }], H);
    expect(alerts).toEqual([]);
  });

  it("同一窗口 90% + 预测撞线：只出一条合并消息", () => {
    const alerts = collectAlerts([{
      instanceId: "zhipu", name: "智谱",
      windows: [{ label: "5h Rolling", total: 1, used: 95, remaining: 5, percentage: 95, resetAt: new Date(2 * H).toISOString(), unit: "%" }],
      frames: [{ t: 0, windows: { "5h Rolling": 80 } }, { t: H, windows: { "5h Rolling": 95 } }],
      updatedAt: new Date(1.5 * H - 60e3).toISOString(),
    }], 1.5 * H); // 15%/h，ETA 0.33h < 距重置 0.5h → 撞线；pct 95 ≥ 90 → 合并
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.reason).toBe("threshold");
    expect(alerts[0]!.message).toContain("重置前耗尽");
  });

  it("resetAt 缺失时键尾为 na（同窗口跨天不换键但也不重复轰炸）", () => {
    const w = { label: "M", total: 1, used: 1, remaining: 0, percentage: 99, resetAt: null, unit: "%" };
    const a1 = collectAlerts([{ instanceId: "zhipu", name: "智谱", windows: [w], frames: [], updatedAt: new Date(H - 60e3).toISOString() }], H);
    const a2 = collectAlerts([{ instanceId: "zhipu", name: "智谱", windows: [w], frames: [], updatedAt: new Date(H - 60e3).toISOString() }], 2 * H);
    expect(a1[0]!.key).toBe("zhipu::M::na");
    expect(a1[0]!.key).toBe(a2[0]!.key);
  });

  it("resetAt 变化 → 新键 → 新窗口期可再提醒", () => {
    const base = { instanceId: "zhipu", name: "智谱", frames: [], updatedAt: new Date(H - 60e3).toISOString() };
    const w1 = { label: "5h", total: 1, used: 95, remaining: 5, percentage: 95, resetAt: "2026-10-09T12:00:00Z", unit: "%" };
    const w2 = { ...w1, resetAt: "2026-10-09T17:00:00Z" };
    const k1 = collectAlerts([{ ...base, windows: [w1] }], H)[0]!.key;
    const k2 = collectAlerts([{ ...base, windows: [w2] }], 2 * H)[0]!.key;
    expect(k1).not.toBe(k2);
  });

  it("多来源叠加：多厂商多窗口各自成键，pending 与 notified 集合运算正确", () => {
    const mk = (id: string, pct: number) => ({
      instanceId: id, name: id,
      windows: [{ label: "5h", total: 1, used: pct, remaining: 100 - pct, percentage: pct, resetAt: "2026-10-09T12:00:00Z", unit: "%" }],
      frames: [],
      updatedAt: new Date(H - 60e3).toISOString(),
    });
    const alerts = collectAlerts([mk("zhipu", 95), mk("volcano", 80), mk("deepseek", 99)], H);
    expect(alerts.map((a) => a.instanceId).sort()).toEqual(["deepseek", "zhipu"]);
    expect(pendingAlerts(alerts, [])).toHaveLength(2);
    markNotified(alerts.map((a) => a.key));
    expect(pendingAlerts(alerts, readNotified())).toHaveLength(0);
    // 新键进 pending：同厂商换窗口期
    const nextWin = { label: "5h", total: 1, used: 96, remaining: 4, percentage: 96, resetAt: "2026-10-09T18:00:00Z", unit: "%" };
    const next = collectAlerts([{ ...mk("zhipu", 96), windows: [nextWin] }], 2 * H);
    expect(pendingAlerts(next, readNotified())).toHaveLength(1);
  });

  it("notified 集合封顶 200 丢最旧，写入损坏值不抛", () => {
    for (let i = 0; i < 250; i++) markNotified([`k${i}`]);
    expect(readNotified()).toHaveLength(200);
    expect(readNotified()[0]!).toBe("k50"); // 最旧 50 个被丢
    memStore.set("q_alert_notified", "{broken");
    expect(readNotified()).toEqual([]);
    expect(() => markNotified(["x"])).not.toThrow();
  });

  it("markNotified 幂等：同键不重复入集合", () => {
    markNotified(["a", "b"]);
    markNotified(["b", "c"]);
    expect(readNotified()).toEqual(["a", "b", "c"]);
  });

  it("ALERT_THRESHOLD 常量为 90", () => {
    expect(ALERT_THRESHOLD).toBe(90);
  });
});

describe("告警时效闸 + 过期缓存灰条（2026-10-12 补二期闭环）", () => {
  const H = 3600e3;
  beforeEach(() => memStore.clear());

  const input = (over: Record<string, unknown> = {}) => ({
    instanceId: "zhipu", name: "智谱",
    windows: [{ label: "5h", total: 1, used: 95, remaining: 5, percentage: 95, resetAt: new Date(12 * H).toISOString(), unit: "%" }],
    frames: [],
    updatedAt: new Date(H - 60e3).toISOString(),
    ...over,
  });

  it("resetAt 已过（数据属上一窗口期）→ 不告警", () => {
    const alerts = collectAlerts([input({ windows: [{ label: "5h", total: 1, used: 95, remaining: 5, percentage: 95, resetAt: new Date(H / 2).toISOString(), unit: "%" }] })], H);
    expect(alerts).toEqual([]);
  });

  it("updatedAt 超龄（>24h）→ 不告警", () => {
    const alerts = collectAlerts([input({ updatedAt: new Date(H - 25 * H).toISOString() })], H);
    expect(alerts).toEqual([]);
  });

  it("updatedAt 缺失（无法证明新鲜）→ 保守不告警", () => {
    const i = input() as Record<string, unknown>;
    delete i.updatedAt;
    expect(collectAlerts([i as never], H)).toEqual([]);
  });

  it("新鲜缓存照常告警（时效闸不误伤）", () => {
    expect(collectAlerts([input()], H)).toHaveLength(1);
  });

  it("collectStaleCaches：超龄/缺时间戳入灰条，新鲜/空窗口不入", () => {
    const stale = collectStaleCaches([
      input({ updatedAt: new Date(H - 25 * H).toISOString() }),
      input({ instanceId: "volcano", name: "火山", updatedAt: new Date(H - 60e3).toISOString() }),
      input({ instanceId: "noTs", name: "无时间戳", updatedAt: undefined }),
      input({ instanceId: "empty", name: "空窗口", windows: [] }),
    ] as never, H);
    expect(stale.map((x) => x.instanceId)).toEqual(["zhipu", "noTs"]);
    expect(stale[0]!.ageMs).toBeGreaterThan(24 * H);
  });
});

describe("mergeVendorViews（本地缓存 ∪ 服务端快照，按 updatedAt 取新）", () => {
  const localWin = [{ label: "5h", total: 100, used: 10, remaining: 90, percentage: 10, resetAt: "2026-10-12T12:00:00Z", unit: "%" }];
  const snapWin = [{ label: "5h", percentage: 22 }];

  it("快照较新 → 用快照窗口（resetAt 置 null，阈值通道仍可用）", () => {
    const merged = mergeVendorViews(
      [{ instanceId: "zhipu", name: "智谱", windows: localWin, updatedAt: new Date(1000).toISOString() }],
      { updatedAt: new Date(2000).toISOString(), vendors: [{ instanceId: "zhipu", name: "智谱", windows: snapWin }] },
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]!.windows[0]!.percentage).toBe(22);
    expect(merged[0]!.windows[0]!.resetAt).toBeNull();
    expect(merged[0]!.updatedAt).toBe(new Date(2000).toISOString());
  });

  it("本地较新 → 保留本地（含 resetAt，燃尽预测不受损）", () => {
    const merged = mergeVendorViews(
      [{ instanceId: "zhipu", name: "智谱", windows: localWin, updatedAt: new Date(3000).toISOString() }],
      { updatedAt: new Date(2000).toISOString(), vendors: [{ instanceId: "zhipu", name: "智谱", windows: snapWin }] },
    );
    expect(merged[0]!.windows[0]!.resetAt).toBe("2026-10-12T12:00:00Z");
  });

  it("并集：快照独有补入、本地独有保留、顺序先本地后快照新增", () => {
    const merged = mergeVendorViews(
      [
        { instanceId: "zhipu", name: "智谱", windows: localWin, updatedAt: new Date(1000).toISOString() },
        { instanceId: "opencode", name: "OpenCode Go", windows: localWin, updatedAt: new Date(1000).toISOString() },
      ],
      { updatedAt: new Date(2000).toISOString(), vendors: [{ instanceId: "deepseek", name: "DeepSeek 官方", windows: snapWin }] },
    );
    expect(merged.map((v) => v.instanceId)).toEqual(["zhipu", "opencode", "deepseek"]);
  });

  it("快照独有厂商同样受额度页隐藏设置约束（2026-10-13：隐藏厂商借快照回流总览+预警）", () => {
    const merged = mergeVendorViews(
      [],
      {
        updatedAt: new Date(2000).toISOString(),
        vendors: [
          { instanceId: "volcano", name: "火山方舟 Coding Plan", windows: snapWin },
          { instanceId: "deepseek", name: "DeepSeek 官方", windows: snapWin },
        ],
      },
      ["volcano"], // q_quota_hidden
    );
    expect(merged.map((v) => v.instanceId)).toEqual(["deepseek"]);
  });

  it("快照独有厂商套用幽灵过滤：退场内置厂商不得借快照回流（volcano2 前科）", () => {
    const merged = mergeVendorViews(
      [],
      {
        updatedAt: new Date(2000).toISOString(),
        vendors: [
          { instanceId: "volcano2", name: "幽灵厂商", windows: snapWin },
          { instanceId: "custom-abc", name: "自定义实例", windows: snapWin },
          { instanceId: "zhipu", name: "智谱", windows: snapWin },
        ],
      },
    );
    expect(merged.map((v) => v.instanceId)).toEqual(["custom-abc", "zhipu"]);
  });

  it("空快照 → 原样返回本地", () => {
    const local = [{ instanceId: "a", name: "A", windows: localWin }];
    expect(mergeVendorViews(local, { updatedAt: new Date().toISOString(), vendors: [] })).toEqual(local);
  });
});
