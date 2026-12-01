// @vitest-environment jsdom
// 组件测试（P6 2026-10-30）回归钉 2：navigate 滚动行为——离开页存档 scrollY、切回恢复、首访回顶。
// 背景：同日 11df9ba「切页回顶」被用户翻案 → 58707fe「逐页保留」。jsdom 不实现真实滚动，
// 故以 scrollY 可写桩 + scrollTo 间谍验证逻辑（这正是 58707fe 的实现面）。
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, act, within } from "@testing-library/react";
import App from "../src/App.js";
import { installApiMock } from "./api-mock.js";

/** 切到指定页（点侧栏导航按钮——范围收在 nav 内，避免命中页面里的同名跳转卡片），
 *  返回该次 act 内 window.scrollTo 的调用记录 */
async function switchPage(pageLabel: string): Promise<number[][]> {
  const calls: number[][] = [];
  const spy = vi.spyOn(window, "scrollTo").mockImplementation((x?: number, y?: number) => {
    calls.push([Number(x ?? 0), Number(y ?? 0)]);
  });
  const nav = document.querySelector("nav");
  if (!nav) throw new Error("侧栏 nav 未渲染");
  await act(async () => {
    within(nav as HTMLElement).getByRole("button", { name: new RegExp(pageLabel) }).click();
  });
  spy.mockRestore();
  return calls;
}

beforeEach(() => {
  localStorage.clear();
  installApiMock();
  // jsdom 的 window.scrollY 只读恒 0——用可写桩模拟「用户滚到某处」
  let fakeY = 0;
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    get: () => fakeY,
    set: (v: number) => {
      fakeY = v;
    },
  });
});

afterEach(() => {
  // 还原 scrollY 桩，避免污染后续用例
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => 0, set: () => {} });
});

describe("navigate 滚动行为（58707fe 回归钉：逐页保留）", () => {
  it("离开页存档 scrollY、切回原页恢复该位置", async () => {
    localStorage.setItem("console_page", "memory-ops");
    render(<App />);
    await screen.findByText(/记忆观测台/, {}, { timeout: 3000 });

    // 观测台滚到 538 → 切本地用量（首访回顶）→ 用量滚到 300 → 切回观测台（应恢复 538）
    window.scrollY = 538;
    const toLocal = await switchPage("本地用量");
    expect(toLocal).toEqual([[0, 0]]); // 首访回顶

    window.scrollY = 300;
    const back = await switchPage("记忆观测台");
    expect(back).toEqual([[0, 538]]); // 恢复离开时的位置
  });

  it("两页存档互不干扰（观测台 538 / 本地用量 300 各自保留）", async () => {
    localStorage.setItem("console_page", "memory-ops");
    render(<App />);
    await screen.findByText(/记忆观测台/, {}, { timeout: 3000 });

    window.scrollY = 538;
    await switchPage("本地用量");
    window.scrollY = 300;
    await switchPage("记忆观测台"); // 观测台恢复 538
    window.scrollY = 900; // 再滚到别处
    const again = await switchPage("本地用量");
    expect(again).toEqual([[0, 300]]); // 用量页仍保留自己的 300
  });

  it("首访页（无存档）回顶，不报错不NaN", async () => {
    localStorage.setItem("console_page", "overview");
    render(<App />);
    await screen.findByText(/TDAI Gateway · 记忆网关状态/, {}, { timeout: 3000 });
    const first = await switchPage("本地用量");
    expect(first).toEqual([[0, 0]]);
  });
});
