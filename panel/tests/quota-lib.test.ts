// quota 前端共享工具纯函数直测（假阳性教训：非默认路径与边界值全覆盖）
import { describe, it, expect, beforeEach } from "vitest";
import {
  fmtTok, fmtNum, fmtDur, fmtShortIso, dirTail, truncName, saveStoredCreds,
  windowPriority, pctColor, barColor, applyProviderOrder, hasSavedCreds,
  readVendorCacheViews, VENDOR_CN, paginate,
} from "../src/lib/quota.js";

// node 环境无 localStorage：内存桩（hasSavedCreds 等函数依赖）
const memStore = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => memStore.get(k) ?? null,
  setItem: (k: string, v: string) => void memStore.set(k, v),
  removeItem: (k: string) => void memStore.delete(k),
  get length() { return memStore.size; },
  key: (i: number) => [...memStore.keys()][i] ?? null,
};

describe("fmtTok", () => {
  it("分档与边界", () => {
    expect(fmtTok(0)).toBe("0");
    expect(fmtTok(999)).toBe("999");
    expect(fmtTok(1000)).toBe("1.0k");
    expect(fmtTok(999_999)).toBe("1000.0k");
    expect(fmtTok(1e6)).toBe("1.00M");
    expect(fmtTok(2.5e9)).toBe("2.50B");
    expect(fmtTok(-1500)).toBe("-1.5k");
  });
  it("非数值回退 —", () => {
    expect(fmtTok(undefined)).toBe("—");
    expect(fmtTok(null)).toBe("—");
    expect(fmtTok(NaN)).toBe("—");
  });
});

describe("fmtNum", () => {
  it("千分位与空值", () => {
    expect(fmtNum(1234567)).toMatch(/1,234,567/);
    expect(fmtNum(0)).toBe("0");
    expect(fmtNum(undefined)).toBe("—");
  });
});

describe("fmtDur", () => {
  it("ms/s/分/时三档", () => {
    expect(fmtDur(0)).toBe("—");
    expect(fmtDur(-5)).toBe("—");
    expect(fmtDur(999)).toBe("1s");
    expect(fmtDur(60e3)).toBe("1.0m");
    expect(fmtDur(3600e3)).toBe("1.0h");
    expect(fmtDur(7260e3)).toBe("2.0h");
  });
});

describe("dirTail", () => {
  it("Windows/POSIX/空值", () => {
    expect(dirTail("D:\\proj\\A")).toBe("A");
    expect(dirTail("/home/user/proj")).toBe("proj");
    expect(dirTail("D:\\proj\\A\\")).toBe("A");
    expect(dirTail("")).toBe("—");
    expect(dirTail(undefined)).toBe("—");
  });
});

describe("truncName", () => {
  it("短名原样、长名截断带省略号", () => {
    expect(truncName("Bash", 28)).toBe("Bash");
    expect(truncName("a".repeat(30), 28)).toBe("a".repeat(27) + "…");
    expect(truncName(null, 28)).toBe("");
  });
});

describe("windowPriority", () => {
  it("5h > 周 > 月 > 其他", () => {
    expect(windowPriority("5h Rolling")).toBe(0);
    expect(windowPriority("Weekly")).toBe(1);
    expect(windowPriority("Monthly")).toBe(2);
    expect(windowPriority("月度")).toBe(2);
    expect(windowPriority("MCP 工具用量")).toBe(3); // 无月字，属其他
    expect(windowPriority("whatever")).toBe(3);
  });
});

describe("pctColor / barColor 阈值", () => {
  it("50/80 边界两侧分组不同", () => {
    expect(pctColor(49)).not.toBe(pctColor(50));
    expect(pctColor(79)).not.toBe(pctColor(80));
    expect(barColor(80)).toContain("alert");
    expect(barColor(50)).toContain("warn");
  });
});

describe("applyProviderOrder", () => {
  const providers = [{ id: "a" }, { id: "b" }, { id: "c" }].map((x, i) => ({ id: x.id, name: `n${i}` }));

  it("空 order/hidden = 原序全量", () => {
    expect(applyProviderOrder(providers, [], [])).toEqual(providers);
  });
  it("order 重排且未入序者按原序追加", () => {
    expect(applyProviderOrder(providers, ["c"], []).map((p) => p.id)).toEqual(["c", "a", "b"]);
  });
  it("order 里的未知 id 被忽略", () => {
    expect(applyProviderOrder(providers, ["zzz", "b"], []).map((p) => p.id)).toEqual(["b", "a", "c"]);
  });
  it("hidden 剔除（假阳性教训：隐藏项不得出现在任何位置）", () => {
    const out = applyProviderOrder(providers, [], ["b"]);
    expect(out.map((p) => p.id)).toEqual(["a", "c"]);
  });
  it("order + hidden 叠加", () => {
    expect(applyProviderOrder(providers, ["c", "b", "a"], ["b"]).map((p) => p.id)).toEqual(["c", "a"]);
  });
});

describe("hasSavedCreds", () => {
  it("无值=false，任一 required 字段有值=true", () => {
    expect(hasSavedCreds("x", [{ key: "token", required: true }])).toBe(false);
    saveStoredCreds("x", { token: "some-token" });
    expect(hasSavedCreds("x", [{ key: "token", required: true }])).toBe(true);
    expect(hasSavedCreds("x", [{ key: "other", required: true }])).toBe(false);
  });
});

describe("readVendorCacheViews（总览与额度页四类设置同步）", () => {
  beforeEach(() => memStore.clear());

  const seed = (id: string, pct: number) =>
    memStore.set(
      `q_result_${id}`,
      JSON.stringify({
        ok: true, updatedAt: "2026-09-19T00:00:00Z", details: [],
        windows: [{ label: "5h Rolling", total: 100, used: pct, remaining: 100 - pct, percentage: pct, resetAt: null, unit: "%" }],
      }),
    );

  it("隐藏同步：q_quota_hidden 里的厂商不出现在总览", () => {
    seed("volcano", 42);
    seed("zhipu", 0);
    memStore.set("q_quota_hidden", JSON.stringify(["volcano"]));
    expect(readVendorCacheViews().map((v) => v.instanceId)).toEqual(["zhipu"]);
  });

  it("改名同步：内置厂商显示名被 q_quota_labels 覆盖", () => {
    seed("zhipu", 0);
    memStore.set("q_quota_labels", JSON.stringify({ zhipu: "我的智谱备用名" }));
    expect(readVendorCacheViews()[0]?.name).toBe("我的智谱备用名");
  });

  it("自定义实例：显示 q_quota_custom 标签而非原始 id", () => {
    seed("custom-t1", 12);
    memStore.set(
      "q_quota_custom",
      JSON.stringify({ "custom-t1": { backendId: "volcano", label: "火山小号", createdAt: "x" } }),
    );
    const views = readVendorCacheViews();
    expect(views[0]?.name).toBe("火山小号");
    expect(views[0]?.instanceId).toBe("custom-t1");
  });

  it("排序同步：order 序列在前，未入序按首窗口百分比降序兜底", () => {
    seed("zhipu", 0);
    seed("volcano", 42);
    seed("deepseek", 10);
    memStore.set("q_quota_order", JSON.stringify(["zhipu"]));
    expect(readVendorCacheViews().map((v) => v.instanceId)).toEqual(["zhipu", "volcano", "deepseek"]);
  });

  it("幽灵过滤：退场内置厂商（volcano2）遗留缓存不渲染", () => {
    memStore.set(
      "q_result_volcano2",
      JSON.stringify({ ok: true, updatedAt: "x", details: [], windows: [{ label: "M", percentage: 1 }] }),
    );
    expect(readVendorCacheViews()).toEqual([]);
  });

  it("损坏 JSON 与空 windows 跳过；无设置键时回退中文名与百分比降序", () => {
    memStore.set("q_result_zhipu", "{broken");
    memStore.set("q_result_opencode", JSON.stringify({ ok: true, updatedAt: "x", details: [], windows: [] }));
    seed("deepseek", 5);
    seed("bailian", 30);
    const views = readVendorCacheViews();
    expect(views.map((v) => v.instanceId)).toEqual(["bailian", "deepseek"]);
    expect(views[1]?.name).toBe(VENDOR_CN.deepseek);
  });
});

describe("paginate（会话排行分页：边界钳制）", () => {
  const items = Array.from({ length: 23 }, (_, i) => i + 1); // 1..23，size=10 → 3 页

  it("常规翻页：slice/页码/偏移正确，最后一页为余数", () => {
    const p1 = paginate(items, 1, 10);
    expect(p1.slice).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(p1).toMatchObject({ page: 1, totalPages: 3, total: 23, offset: 0 });
    const p3 = paginate(items, 3, 10);
    expect(p3.slice).toEqual([21, 22, 23]);
    expect(p3).toMatchObject({ page: 3, offset: 20 });
  });

  it("页码越界一律钳到合法值（0/负数/超大）——防渲染空页或负偏移", () => {
    expect(paginate(items, 0, 10).page).toBe(1);
    expect(paginate(items, -5, 10).page).toBe(1);
    expect(paginate(items, 99, 10).page).toBe(3);
    expect(paginate(items, 99, 10).slice).toEqual([21, 22, 23]); // 钳到末页而非空
  });

  it("空列表：page 恒 1、slice 空、totalPages 兜底 1", () => {
    expect(paginate([], 4, 10)).toEqual({ slice: [], page: 1, totalPages: 1, total: 0, offset: 0 });
  });

  it("非整数/非法 size 与刚好整除边界", () => {
    expect(paginate(items, 1, 0).slice.length).toBe(10); // size=0 回退 10
    expect(paginate(items, 1, 10.7).slice.length).toBe(10); // 小数向下取整
    expect(paginate(Array.from({ length: 20 }, (_, i) => i), 2, 10)).toMatchObject({ page: 2, totalPages: 2, offset: 10 });
    expect(paginate(Array.from({ length: 20 }, (_, i) => i), 3, 10).page).toBe(2); // 整除时第 3 页不存在→钳末页
  });
});
