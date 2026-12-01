// @vitest-environment jsdom
// 组件测试（2026-10-30 用户报障修复）回归钉：厂商额度页三个查询触发面。
// 背景：keep-alive 页常驻——① 总览卡跳转同值厂商不重选不查询；② 侧栏复入不刷新只显旧缓存；
// ③ 自动刷新启用后要等满一周期才见第一次刷新。修复=focus nonce 补查 + 激活沿刷新 + 启用即刷。
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import QuotaVendorsPage from "../src/pages/QuotaVendorsPage.js";
import { installApiMock } from "./api-mock.js";

/** 服务端已存凭证：查询触发的前提（zhipu 带 🔒） */
const SERVER_KEYS = [{ providerId: "zhipu", fields: ["token"] }];

/** 统计 POST /api/quota/query 次数 */
function queryCount(fetchMock: ReturnType<typeof installApiMock>): number {
  return fetchMock.mock.calls.filter((c) => {
    const args = c as unknown[];
    const u = typeof args[0] === "string" ? args[0] : (args[0] as { url?: string })?.url ?? "";
    const init = args[1] as { method?: string } | undefined;
    return u.includes("/api/quota/query") && (init?.method ?? "GET").toUpperCase() === "POST";
  }).length;
}

beforeEach(() => {
  localStorage.clear();
});

describe("厂商页查询触发面（2026-10-30 报障修复回归钉）", () => {
  it("跳转同值厂商（nonce 变化）补查一次——修复「跳转后不更新查询」", async () => {
    const fetchMock = installApiMock({ "/api/quota/keys": SERVER_KEYS });
    const { rerender } = render(<QuotaVendorsPage focus={{ id: "zhipu", n: 1 }} active />);
    // 首查：providers 加载 → 选中 zhipu → 切厂商 effect 查询
    await waitFor(() => expect(queryCount(fetchMock)).toBeGreaterThanOrEqual(1));
    const afterFirst = queryCount(fetchMock);

    // 重复跳同一厂商（总览卡再点一次）：id 相同、n 自增 → focus effect 必须补查
    await act(async () => {
      rerender(<QuotaVendorsPage focus={{ id: "zhipu", n: 2 }} active />);
    });
    await waitFor(() => expect(queryCount(fetchMock)).toBeGreaterThan(afterFirst));
  });

  it("页面 隐藏→激活 沿刷新一次——修复「侧栏复入只显旧缓存」", async () => {
    const fetchMock = installApiMock({ "/api/quota/keys": SERVER_KEYS });
    const { rerender } = render(<QuotaVendorsPage active={false} />);
    await waitFor(() => expect(queryCount(fetchMock)).toBeGreaterThanOrEqual(1)); // 首选中查询
    const afterMount = queryCount(fetchMock);

    // 激活（从侧栏/总览进入该页）→ 应刷新当前选中实例
    await act(async () => {
      rerender(<QuotaVendorsPage active />);
    });
    await waitFor(() => expect(queryCount(fetchMock)).toBeGreaterThan(afterMount));
  });

  it("隐藏态持续不刷（激活沿只在 false→true 触发一次，不循环）", async () => {
    const fetchMock = installApiMock({ "/api/quota/keys": SERVER_KEYS });
    const { rerender } = render(<QuotaVendorsPage active={false} />);
    await waitFor(() => expect(queryCount(fetchMock)).toBeGreaterThanOrEqual(1));
    const n = queryCount(fetchMock);
    // 连续三次重渲染（隐藏态不变）→ 不应产生新查询
    for (let k = 0; k < 3; k++) {
      await act(async () => { rerender(<QuotaVendorsPage active={false} />); });
    }
    expect(queryCount(fetchMock)).toBe(n);
  });

  it("无凭证实例不查（本机与服务端均无 → 跳转/激活都不打厂商接口）", async () => {
    const fetchMock = installApiMock({ "/api/quota/keys": [] }); // 无服务端凭证
    render(<QuotaVendorsPage focus={{ id: "zhipu", n: 1 }} active />);
    await waitFor(() => expect(screen.getByText("智谱 / Z.ai")).toBeInTheDocument());
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(queryCount(fetchMock)).toBe(0);
  });
});
