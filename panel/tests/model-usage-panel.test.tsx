// @vitest-environment jsdom
// 组件测试（2026-11-05 新增功能回归钉）：厂商额度页「按模型用量」卡。
// 覆盖：默认窗口渲染 / 切窗口重新取数 / 空态 / 错误态 / 口径脚注。
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import ModelUsagePanel from "../src/components/ModelUsagePanel.js";
import { installApiMock } from "./api-mock.js";

const MODELS = [
  {
    provider: "f17eaa98-b4f1-4048-957e-3725c7d15474",
    providerName: "OpenCode Go",
    model: "deepseek-v4.1-flash",
    requests: 8912,
    input: 80_100_000,
    cacheRead: 2_523_000_000,
    cacheWrite: 0,
    output: 8_800_000,
    total: 88_900_000,
  },
  {
    provider: "account:bigmodel-individual-coding-plan",
    providerName: "BigModel 个人 Coding Plan",
    model: "GLM-5.3-Flash",
    requests: 16407,
    input: 107_700,
    cacheRead: 22,
    cacheWrite: 0,
    output: 24,
    total: 107_724,
  },
];

beforeEach(() => {
  localStorage.clear();
});

describe("ModelUsagePanel 按模型用量卡", () => {
  it("默认近 7 天窗口：渲染模型行与全部 token 列", async () => {
    const fetchMock = installApiMock({
      "/api/quota/local": { ok: true, rangeDays: 7, models: MODELS },
    });
    render(<ModelUsagePanel />);

    // 两行模型都在（按 total 降序的第一行是 deepseek）
    await waitFor(() => {
      expect(screen.getByText("deepseek-v4.1-flash")).toBeTruthy();
      expect(screen.getByText("GLM-5.3-Flash")).toBeTruthy();
    });
    // 供应商显示名
    expect(screen.getByText("OpenCode Go")).toBeTruthy();
    // 请求数列：千分位格式
    expect(screen.getByText("8,912")).toBeTruthy();
    // 默认 range=7 出现在取数 URL 里
    const urls = fetchMock.mock.calls.map((c) => String((c as unknown[])[0]));
    expect(urls.some((u) => u.includes("/api/quota/local") && u.includes("range=7"))).toBe(true);
    // 口径脚注在役
    expect(screen.getByText(/含网关 L1\/L2\/L3 蒸馏调用/)).toBeTruthy();
  });

  it("切「近 30 天」：以 range=30 重新取数", async () => {
    const fetchMock = installApiMock({
      "/api/quota/local": { ok: true, rangeDays: 30, models: MODELS },
    });
    render(<ModelUsagePanel />);
    await waitFor(() => expect(screen.getByText("deepseek-v4.1-flash")).toBeTruthy());

    await act(async () => {
      screen.getByText("近 30 天").click();
    });
    await waitFor(() => {
      const urls = fetchMock.mock.calls.map((c) => String((c as unknown[])[0]));
      expect(urls.some((u) => u.includes("range=30"))).toBe(true);
    });
    // 选择态持久化
    expect(localStorage.getItem("qu_mu_range")).toBe("30");
  });

  it("空窗口：一行空态文案，不崩", async () => {
    installApiMock({ "/api/quota/local": { ok: true, rangeDays: 1, models: [] } });
    render(<ModelUsagePanel />);
    await waitFor(() => expect(screen.getByText("该窗口内暂无已完成请求")).toBeTruthy());
  });

  it("接口错误态：显示读取失败与错误信息", async () => {
    installApiMock({ "/api/quota/local": { ok: false, error: "用量库不可读" } });
    render(<ModelUsagePanel />);
    await waitFor(() => expect(screen.getByText("读取失败：用量库不可读")).toBeTruthy());
  });
});
