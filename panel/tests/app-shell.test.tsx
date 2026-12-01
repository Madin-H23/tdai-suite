// @vitest-environment jsdom
// 组件测试（P6 2026-10-30）回归钉 1：App keep-alive 壳——ALL_PAGES 每个页选中后都必须渲染出主内容。
// 背景：cbb578f「记忆观测台整页空白」——页注册进 ALL_PAGES 与导航项，但 keep-alive 渲染数组漏了
// "memory-ops"，服务端 492 测试全绿照样上线。本钉把「注册了却渲染不到」关进 npm test。
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import App from "../src/App.js";
import { installApiMock } from "./api-mock.js";

// 每页的独有特征文案（DOM textContent；CSS uppercase 不影响文本）
const PAGE_MARKERS: Array<{ page: string; marker: RegExp }> = [
  { page: "overview", marker: /TDAI Gateway · 记忆网关状态/ },
  { page: "memory", marker: /Distillation Pipeline/ },
  { page: "memory-ops", marker: /记忆观测台 · L2 治理指标/ },
  { page: "quota-vendors", marker: /凭证仅存本机/ },
  { page: "quota-local", marker: /Statistics Window · 会话排行/ },
  { page: "relays", marker: /Free-model Relays · 免费模型中转/ },
];

beforeEach(() => {
  localStorage.clear();
  installApiMock();
});

describe("App keep-alive 壳：注册页必须渲染（cbb578f 回归钉）", () => {
  for (const { page, marker } of PAGE_MARKERS) {
    it(`页 ${page}：选中后主区渲染出特征内容`, async () => {
      localStorage.setItem("console_page", page);
      render(<App />);
      expect(await screen.findByText(marker, {}, { timeout: 3000 })).toBeInTheDocument();
    });
  }

  it("六页特征锚点彼此不重复（防某页文案漂移后张冠李戴）", () => {
    const seen = new Set<string>();
    for (const { marker } of PAGE_MARKERS) {
      const key = marker.source;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
    expect(seen.size).toBe(PAGE_MARKERS.length);
  });
});
