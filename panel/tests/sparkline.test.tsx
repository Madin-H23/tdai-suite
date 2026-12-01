// @vitest-environment jsdom
// 观测台批2（2026-11-04）：Sparkline 纯 SVG 组件 + expandHourly 稀疏桶补零纯函数。
// 覆盖：补零（计数序列缺桶=0）/ gap（比率序列缺桶=不画点）/ 空态 / 断线 / 单点 / title 格式。
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { Sparkline, expandHourly, nextHour } from "../src/components/Sparkline.js";

describe("nextHour / expandHourly（稀疏小时桶 → 连续槽位）", () => {
  it("nextHour 逐时进位，跨日/跨月按本地墙钟字段拼装", () => {
    expect(nextHour("2026-11-03T22:00")).toBe("2026-11-03T23:00");
    expect(nextHour("2026-11-03T23:00")).toBe("2026-11-04T00:00");
    expect(nextHour("2026-11-30T23:00")).toBe("2026-12-01T00:00");
  });

  it("expandHourly 补零模式：缺失小时=0（计数序列：无行=0 次，如实画 0 点）", () => {
    const slots = expandHourly(
      "2026-11-03T22:00",
      "2026-11-04T00:00",
      (h) => (h === "2026-11-03T23:00" ? 5 : undefined),
      "zero",
    );
    expect(slots.map((s) => s.value)).toEqual([0, 5, 0]);
    expect(slots.map((s) => s.label)).toEqual(["2026-11-03T22:00", "2026-11-03T23:00", "2026-11-04T00:00"]);
  });

  it("expandHourly gap 模式：缺失小时=null（比率序列无分母=无数据不画点）", () => {
    const slots = expandHourly(
      "2026-11-03T22:00",
      "2026-11-03T23:00",
      (h) => (h === "2026-11-03T23:00" ? 0.5 : null),
      "gap",
    );
    expect(slots.map((s) => s.value)).toEqual([null, 0.5]);
  });

  it("expandHourly：start>end（空窗）→ 空数组；start==end → 单槽", () => {
    expect(expandHourly("2026-11-04T02:00", "2026-11-04T00:00", () => 1, "zero")).toEqual([]);
    expect(expandHourly("2026-11-04T00:00", "2026-11-04T00:00", () => 3, "zero").map((s) => s.value)).toEqual([3]);
  });
});

describe("Sparkline（纯 SVG 渲染）", () => {
  it("非 null 槽画圆点+相邻连线；全连时单段折线", () => {
    render(
      <Sparkline
        slots={[{ value: 0 }, { value: 0.5 }, { value: 1 }]}
        ariaLabel="over_run 每小时趋势"
        testId="s"
      />,
    );
    const svg = screen.getByTestId("s");
    expect(svg.getAttribute("role")).toBe("img");
    expect(svg.getAttribute("aria-label")).toBe("over_run 每小时趋势");
    expect(svg.querySelectorAll("circle")).toHaveLength(3);
    const d = svg.querySelector("path")!.getAttribute("d")!;
    expect(d).toMatch(/^M6 /); // 首点居中于 0 号槽（x=slot/2）
    expect(d).toContain(" L"); // 两段连线
  });

  it("null 槽断线：两侧各只剩单点 → 无折线段、只有圆点（缺桶不画点）", () => {
    render(<Sparkline slots={[{ value: 0.5 }, { value: null }, { value: 0.5 }]} testId="s" />);
    const svg = screen.getByTestId("s");
    expect(svg.querySelectorAll("circle")).toHaveLength(2);
    expect(svg.querySelector("path")).toBeNull();
  });

  it("null 槽断线：一侧 ≥2 点仍有线段", () => {
    render(<Sparkline slots={[{ value: 0 }, { value: 0.5 }, { value: null }, { value: 1 }]} testId="s" />);
    const svg = screen.getByTestId("s");
    expect(svg.querySelectorAll("circle")).toHaveLength(3);
    const d = svg.querySelector("path")!.getAttribute("d")!;
    expect(d).toMatch(/^M6 /);
    expect(d).toContain("L18"); // 前两槽连线
  });

  it("空数组 / 全 null → 「无数据」占位，不渲染 svg", () => {
    render(<Sparkline slots={[]} testId="s1" />);
    expect(screen.getByText("无数据")).toBeInTheDocument();
    render(<Sparkline slots={[{ value: null }, { value: null }]} testId="s2" />);
    expect(screen.getAllByText("无数据")).toHaveLength(2);
    expect(screen.queryByTestId("s1")).toBeNull();
    expect(screen.queryByTestId("s2")).toBeNull();
  });

  it("全零序列照画（0 是有效读数）：scale 兜底、点落在基线", () => {
    render(<Sparkline slots={[{ value: 0 }, { value: 0 }, { value: 0 }]} testId="s" />);
    const svg = screen.getByTestId("s");
    expect(svg.querySelectorAll("circle")).toHaveLength(3);
    // height=40、padY=5 → y=35（基线）
    expect(svg.querySelectorAll("circle")[0]!.getAttribute("cy")).toBe("35");
  });

  it("format 进圆点 title（悬浮=小时 · 值）", () => {
    render(
      <Sparkline
        slots={[{ value: 0.5, label: "2026-11-03T16:00" }]}
        format={(v) => `${Math.round(v * 100)}%`}
        testId="s"
      />,
    );
    expect(screen.getByTestId("s").querySelector("circle title")!.textContent).toBe("2026-11-03T16:00 · 50%");
  });
});
