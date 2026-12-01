// @vitest-environment jsdom
// 组件测试（2026-11-11 用户需求①）：额度监控设置弹窗厂商列表拖动调序。
// 覆盖：拖到目标行=移动插入语义、↑↓ 键盘兜底保留、隐藏行不可拖、
//       自拖/空 dragId 无害、拖放后顺序落 localStorage q_quota_order。
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, act, within } from "@testing-library/react";
import QuotaVendorsPage from "../src/pages/QuotaVendorsPage.js";
import { installApiMock } from "./api-mock.js";

/** jsdom 无 dataTransfer 实现，最小桩（只写 effectAllowed/dropEffect） */
function dtStub() {
  return { effectAllowed: "", dropEffect: "" } as unknown as DataTransfer;
}

function readOrder(): string[] {
  return JSON.parse(localStorage.getItem("q_quota_order") ?? "[]") as string[];
}

/** 打开设置弹窗，返回行 id 序列（按 DOM 序） */
async function openSettings(): Promise<string[]> {
  const gear = await screen.findByTitle("显示/排序设置", {}, { timeout: 3000 });
  act(() => { gear.click(); });
  const modal = await screen.findByText("额度监控设置", {}, { timeout: 3000 });
  expect(modal).toBeTruthy();
  const rows = [...document.querySelectorAll('[data-testid^="quota-settings-row-"]')];
  return rows.map((r) => (r.getAttribute("data-testid") ?? "").replace("quota-settings-row-", ""));
}

beforeEach(() => {
  localStorage.clear();
  // 覆盖 providers fixture：默认 mock 只有 zhipu 一家，拖动测试需多行
  installApiMock({
    "/api/quota/providers": [
      { id: "zhipu", name: "智谱 / Z.ai", fields: [{ key: "token", label: "API Token", type: "password", required: true }] },
      { id: "opencode", name: "OpenCode Go", fields: [{ key: "apiKey", label: "API Key", type: "password" }] },
      { id: "deepseek", name: "DeepSeek 官方", fields: [{ key: "token", label: "API Key", type: "password", required: true }] },
      { id: "volcano", name: "火山方舟 Coding Plan", fields: [{ key: "accessKeyId", label: "AccessKey ID", type: "text", required: true }] },
      { id: "bailian", name: "阿里云百炼 Token Plan", fields: [{ key: "token", label: "API Token", type: "password", required: true }] },
    ],
  });
});

describe("额度监控设置：拖动调序（2026-11-11 需求①）", () => {
  it("把首行拖到第三行：顺序按「移动插入」落库", async () => {
    render(<QuotaVendorsPage active />);
    const ids = await openSettings();
    expect(ids.length).toBeGreaterThanOrEqual(4);
    const first = ids[0]!;
    const third = ids[2]!;

    await act(async () => {
      fireEvent.dragStart(screen.getByTestId(`quota-settings-row-${first}`), { dataTransfer: dtStub() });
    });
    await act(async () => {
      fireEvent.dragOver(screen.getByTestId(`quota-settings-row-${third}`), { dataTransfer: dtStub() });
    });
    await act(async () => {
      fireEvent.drop(screen.getByTestId(`quota-settings-row-${third}`), { dataTransfer: dtStub() });
    });

    // first 移到 third 的位置：原 [a,b,c,d,...] → [b,c,a,d,...]
    const precise = [ids[1]!, third, first, ...ids.slice(3)];
    expect(readOrder()).toEqual(precise);
  });

  it("↑↓ 按钮仍可调序（键盘兜底不回归）", async () => {
    render(<QuotaVendorsPage active />);
    const ids = await openSettings();
    const row = screen.getByTestId(`quota-settings-row-${ids[0]!}`);
    const down = within(row).getByText("↓");
    await act(async () => { down.click(); });
    const after = readOrder();
    expect(after[0]).toBe(ids[1]);
    expect(after[1]).toBe(ids[0]);
  });

  it("隐藏行 draggable=false 且拖放被忽略", async () => {
    render(<QuotaVendorsPage active />);
    const ids = await openSettings();
    // 隐藏第三行
    const target = ids[2]!;
    await act(async () => {
      const row = screen.getByTestId(`quota-settings-row-${target}`);
      const cb = within(row).getByRole("checkbox");
      fireEvent.click(cb); // 取消显示 → 隐藏
    });
    const rowEl = screen.getByTestId(`quota-settings-row-${target}`);
    expect(rowEl.getAttribute("draggable")).toBe("false");
    // 拖它到别处：顺序不变
    const before = readOrder();
    await act(async () => {
      fireEvent.dragStart(rowEl, { dataTransfer: dtStub() });
      fireEvent.drop(screen.getByTestId(`quota-settings-row-${ids[0]!}`), { dataTransfer: dtStub() });
    });
    expect(readOrder()).toEqual(before);
  });

  it("自拖与空 dragId：onDrop 无害（顺序不变）", async () => {
    render(<QuotaVendorsPage active />);
    const ids = await openSettings();
    const before = readOrder();
    // 自拖自放
    await act(async () => {
      fireEvent.dragStart(screen.getByTestId(`quota-settings-row-${ids[1]!}`), { dataTransfer: dtStub() });
      fireEvent.drop(screen.getByTestId(`quota-settings-row-${ids[1]!}`), { dataTransfer: dtStub() });
    });
    expect(readOrder()).toEqual(before);
    // 无 dragId 直接 drop（非正常序列，模拟边界）
    await act(async () => {
      fireEvent.drop(screen.getByTestId(`quota-settings-row-${ids[0]!}`), { dataTransfer: dtStub() });
    });
    expect(readOrder()).toEqual(before);
  });
});
