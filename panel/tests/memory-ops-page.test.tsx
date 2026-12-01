// @vitest-environment jsdom
// 组件测试（P6 2026-10-30）冒烟钉 3：MemoryOpsPage 端到端——fetch 注入 fixture 后
// KPI 卡、七页签、蒸馏记录表格均渲染。证明组件测试基建可用，同时钉住观测台数据面契约
// （/api/ops/l2 指标 + /api/data/distill-rounds 轮次表的字段形状）。
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import MemoryOpsPage from "../src/pages/MemoryOpsPage.js";
import { installApiMock } from "./api-mock.js";

beforeEach(() => {
  installApiMock();
});

describe("MemoryOpsPage 冒烟（组件测试基建端到端）", () => {
  it("头部 + 4 张 KPI 卡渲染真实 fixture 数值", async () => {
    render(<MemoryOpsPage active />);
    expect(await screen.findByText(/记忆观测台 · L2 治理指标/)).toBeInTheDocument();
    // KPI：读取事件 2 / 影子缓存命中 50.0% / 写侧帽拒绝 0 / L2 no-op 1（共 2 轮）
    await waitFor(() => {
      expect(screen.getByText("2", { selector: ".font-mono" })).toBeInTheDocument();
    });
    expect(screen.getByText("50.0%")).toBeInTheDocument();
    expect(screen.getByText("1", { selector: ".font-mono" })).toBeInTheDocument();
    expect(screen.getByText(/共 2 轮/)).toBeInTheDocument();
  });

  it("七页签齐全（迁入两页签 + 治理五组）", async () => {
    render(<MemoryOpsPage active />);
    for (const tab of ["蒸馏记录", "判定审计", "读取预算", "写侧帽拒绝", "no-op 门控", "影子缓存", "快照与失败分类"]) {
      expect(await screen.findByRole("button", { name: tab })).toBeInTheDocument();
    }
  });

  it("写侧帽拒绝页签：帽值消费服务端 caps（300K），不把 32K 写死", async () => {
    render(<MemoryOpsPage active />);
    fireEvent.click(await screen.findByRole("button", { name: "写侧帽拒绝" }));
    // 批2 作用框三行式：帽值口径移入「口径」chip 的 title 悬浮，仍消费服务端 caps
    expect(await screen.findByTitle(/若超过 300K 字符帽/)).toBeInTheDocument();
    expect(screen.getByText(/写入后像超 300K 帽/)).toBeInTheDocument();
    expect(screen.queryByText(/32K 字符帽/)).toBeNull();
  });

  it("蒸馏记录页签：轮次表渲染 fixture 行（会话名/状态/提取入库）", async () => {
    render(<MemoryOpsPage active />);
    expect(await screen.findByText("组件测试会话")).toBeInTheDocument();
    expect(screen.getByText("成功入库")).toBeInTheDocument();
    expect(screen.getByText("3/2")).toBeInTheDocument();
  });

  it("ops 接口失败时错误上屏（不白屏）", async () => {
    installApiMock({ "/api/ops/l2": { error: "需要管理员权限" } });
    render(<MemoryOpsPage active />);
    expect(await screen.findByText("需要管理员权限")).toBeInTheDocument();
    // 页签仍可用（迁入组件不依赖 ops 数据）
    expect(screen.getByRole("button", { name: "蒸馏记录" })).toBeInTheDocument();
  });
});

describe("MemoryOpsPage 批1：全局体检条 + KPI 状态徽章", () => {
  it("体检条：level 徽标 + headline 渲染，点击关注项跳对应页签", async () => {
    render(<MemoryOpsPage active />);
    expect(await screen.findByTestId("health-strip")).toBeInTheDocument();
    expect(screen.getByText(/系统状态 · 异常/)).toBeInTheDocument();
    // headline=关注项文本「；」拼接（与单条文本部分重复）→ 用全串精确断言
    expect(
      screen.getByText(
        "近 24h L2 失败 2 次：场景抽取轮次报错或零输出；读取 over_run 占比 50%：单轮读取超帽成常态",
      ),
    ).toBeInTheDocument();
    // 点击 over_run 关注项 → 跳「读取预算」页签（TABS 校验通过才渲染成按钮；
    // 批2 三行式改版后作用框动作行含「结构性偏大」口径）
    fireEvent.click(screen.getByRole("button", { name: /读取 over_run 占比/ }));
    expect(await screen.findByText(/结构性偏大/)).toBeInTheDocument();
  });

  it("KPI 状态徽章：规则命中的卡带色点与色边，规则未命中=绿点", async () => {
    render(<MemoryOpsPage active />);
    await screen.findByTestId("health-strip");
    // 顶部「写侧帽拒绝」卡：capRejections 规则未命中 → ok 绿点
    const capLabel = screen.getByText("写侧帽拒绝", { selector: "span" });
    expect(capLabel.closest("div")?.querySelector(".rounded-full")).toHaveClass("bg-phos");
    // 读取预算页签 over_run 卡：overRun watch → 琥珀点 + 色边
    fireEvent.click(screen.getByRole("button", { name: "读取预算" }));
    const overLabel = await screen.findByText("over_run", { selector: "span" });
    const card = overLabel.closest(".rounded-lg");
    expect(card?.querySelector(".rounded-full")).toHaveClass("bg-warn");
    expect(card).toHaveClass("border-warn/60");
  });

  it("旧 API（响应无 health 字段）降级：不渲染体检条与徽章，页面不白屏", async () => {
    installApiMock({
      "/api/ops/l2": {
        readBudget: { events: 2, overFile: 1, overRun: 1, byTask: [] },
        cache: { events: 2, hits: 1, distinctPaths: 2 },
        l2Triples: { runs: 2, noop: 1 },
        capRejections: { count: 0, items: [] },
        noop: { count: 1, items: [] },
        iterationCapWarn: { count: 0, items: [] },
        failures: {},
        snapshots: { sceneCount: 0, metaCount: 0 },
        caps: { sceneCharCap: 300000 },
      },
    });
    render(<MemoryOpsPage active />);
    expect(await screen.findByText("50.0%")).toBeInTheDocument();
    expect(screen.queryByTestId("health-strip")).toBeNull();
    // 无 health → ruleStatus 返回 undefined → 无徽章点
    expect(screen.getByText("写侧帽拒绝", { selector: "span" }).closest("div")?.querySelector(".rounded-full")).toBeNull();
  });
});

// ============================
// 批2（2026-11-04）：作用框三行式 + sparkline + 场景帽余量页签（十页签）
// + 名词速查 + 能力闸/④b 空状态解释
// ============================

/** 批2 用完整 ops fixture：api-mock 默认体 + anchors（锚点流失页签数据面） */
const OPS_FIXTURE = {
  readBudget: { events: 2, overFile: 1, overRun: 1, byTask: [{ taskId: "scene-extract-1", chars: 70000, reads: 2 }] },
  cache: { events: 2, hits: 1, distinctPaths: 2 },
  l2Triples: { runs: 2, noop: 1 },
  capRejections: { count: 0, items: [] },
  noop: { count: 1, items: [{ at: "2026-10-30T01:00:00.000+08:00", instance: "default" }] },
  iterationCapWarn: { count: 0, items: [] },
  failures: { quota_5h: 1 },
  snapshots: { sceneCount: 10, metaCount: 10 },
  caps: { sceneCharCap: 300000 },
  anchors: {
    current: 120,
    scenes: 14,
    latestLost: 0,
    latestGained: 1,
    track: [{ name: "现役", anchors: 120, lost: 0, gained: 1 }],
    empty: false,
  },
  trends: {
    buckets: [
      { hour: "2026-11-03T16:00", capRejections: 0, readEvents: 2, overRun: 1, l2Runs: 1, captureGate: 0, l2Supersede: 0, l2FormatV2: 0, l2RecallRank: 0 },
    ],
    trendWindowHours: 8.1,
    capRejections24h: 0,
    failopen24h: 0,
    noop24h: 0,
    l2Runs24h: 2,
    readEvents24h: 2,
    overRun24h: 1,
    iterationCapWarn24h: 0,
    l2Failures24h: 2,
  },
  sceneFiles: [{ name: "AI-Agent开发与团队知识库.md", chars: 265190, ratio: 0.884 }],
  health: {
    level: "alert",
    headline: "近 24h L2 失败 2 次：场景抽取轮次报错或零输出；读取 over_run 占比 50%：单轮读取超帽成常态",
    concerns: [
      { id: "l2Failures", level: "alert", text: "近 24h L2 失败 2 次：场景抽取轮次报错或零输出", targetTab: "快照与失败分类" },
      { id: "overRun", level: "watch", text: "读取 over_run 占比 50%：单轮读取超帽成常态", targetTab: "读取预算" },
    ],
  },
  l2Failures24h: 2,
};
const opsFixture = (extra: Record<string, unknown>) => ({ ...OPS_FIXTURE, ...extra });
const bucket = (hour: string, readEvents: number, overRun: number, captureGate = 0) => ({
  hour,
  capRejections: 0,
  readEvents,
  overRun,
  l2Runs: readEvents > 0 ? 1 : 0,
  captureGate,
  l2Supersede: 0,
  l2FormatV2: 0,
  l2RecallRank: 0,
});

describe("MemoryOpsPage 批2：十页签 + 场景帽余量", () => {
  it("十页签齐全，「场景帽余量」插在「快照与失败分类」之前", async () => {
    render(<MemoryOpsPage active />);
    const ten = ["蒸馏记录", "判定审计", "读取预算", "写侧帽拒绝", "no-op 门控", "影子缓存", "锚点流失", "能力闸观测", "场景帽余量", "快照与失败分类"];
    for (const tab of ten) {
      expect(await screen.findByRole("button", { name: tab })).toBeInTheDocument();
    }
    // DOM 顺序 = TABS 顺序（含体检条跳转按钮在内过滤后仍应保序）
    const rendered = screen
      .getAllByRole("button")
      .map((b) => b.textContent)
      .filter((t): t is string => !!t && (ten as string[]).includes(t));
    expect(rendered).toEqual(ten);
  });

  it("场景帽余量：KPI 三卡 + 按 chars 降序横条 + 色阶（≥90 红 / ≥70 黄 / 其余绿）", async () => {
    installApiMock({
      "/api/ops/l2": opsFixture({
        sceneFiles: [
          { name: "小场景.md", chars: 90000, ratio: 0.3 },
          { name: "超大.md", chars: 280000, ratio: 0.9333 },
          { name: "AI-Agent开发与团队知识库.md", chars: 265190, ratio: 0.884 },
          { name: "压线.md", chars: 210000, ratio: 0.7 },
        ],
      }),
    });
    render(<MemoryOpsPage active />);
    fireEvent.click(await screen.findByRole("button", { name: "场景帽余量" }));
    const rows = await screen.findAllByTestId("scene-file-row");
    expect(rows).toHaveLength(4);
    // 降序：服务端乱序输入，前端按 chars 排序
    expect(rows.map((r) => r.querySelector("span")!.textContent)).toEqual([
      "超大.md",
      "AI-Agent开发与团队知识库.md",
      "压线.md",
      "小场景.md",
    ]);
    const bars = rows.map((r) => r.querySelector("[data-testid=scene-bar]"));
    expect(bars[0]).toHaveClass("bg-alert"); // 93.3% ≥90 → 红
    expect(bars[1]).toHaveClass("bg-warn"); // 88.4% ≥70 → 黄
    expect(bars[2]).toHaveClass("bg-warn"); // 70.0% 压线 → 黄（>=0.7 与体检观察线同口径）
    expect(bars[3]).toHaveClass("bg-phos/60"); // 30% → 绿
    expect(bars[0]).toHaveStyle({ width: "93.33%" }); // 条宽=全精度占比，展示文本才取 1 位小数
    // KPI：文件数 4 / 最大占帽 93.3% / 触发压实预警 3
    expect(screen.getByText("场景文件数")).toBeInTheDocument();
    expect(screen.getByText("93.3%", { selector: ".font-mono" })).toBeInTheDocument();
    expect(screen.getByText("3", { selector: ".font-mono" })).toBeInTheDocument();
    expect(screen.getByText("触发压实预警")).toBeInTheDocument();
    // 一句话解读（≥90 → 优先压实）
    expect(screen.getByText(/已达帽 93\.3%（≥90%）：建议优先压实或拆分该场景/)).toBeInTheDocument();
    // 技术口径以 title 保留：content.length 口径 + 帽值
    expect(screen.getByTitle(/content.length（UTF-16 码元/)).toBeInTheDocument();
  });

  it("场景帽余量：sceneFiles=null → 「目录不可读」空态，解释何时有值", async () => {
    installApiMock({ "/api/ops/l2": opsFixture({ sceneFiles: null }) });
    render(<MemoryOpsPage active />);
    fireEvent.click(await screen.findByRole("button", { name: "场景帽余量" }));
    expect(await screen.findByText(/目录不可读：scene_blocks 目录不存在或无权限/)).toBeInTheDocument();
    expect(screen.getByText(/网关跑过一轮 L2 蒸馏后/)).toBeInTheDocument();
  });

  it("旧 API（无 sceneFiles/trends 字段）：帽余量页签空态解释、sparkline 不渲染、页面不崩", async () => {
    installApiMock({
      "/api/ops/l2": {
        readBudget: { events: 2, overFile: 1, overRun: 1, byTask: [] },
        cache: { events: 2, hits: 1, distinctPaths: 2 },
        l2Triples: { runs: 2, noop: 1 },
        capRejections: { count: 0, items: [] },
        noop: { count: 1, items: [] },
        iterationCapWarn: { count: 0, items: [] },
        failures: {},
        snapshots: { sceneCount: 0, metaCount: 0 },
        caps: { sceneCharCap: 300000 },
      },
    });
    render(<MemoryOpsPage active />);
    fireEvent.click(await screen.findByRole("button", { name: "场景帽余量" }));
    expect(await screen.findByText(/未提供 sceneFiles 字段/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "读取预算" }));
    await screen.findByText("任务数（task_id）");
    expect(screen.queryByTestId("spark-overrun")).toBeNull();
  });
});

describe("MemoryOpsPage 批2：sparkline 接线", () => {
  it("读取预算：over_run 每小时 sparkline + 窗口标注（trendWindowHours + .out 尾窗 ≈8h）", async () => {
    render(<MemoryOpsPage active />);
    fireEvent.click(await screen.findByRole("button", { name: "读取预算" }));
    const svg = await screen.findByTestId("spark-overrun");
    // fixture 单个 read 小时（16:00，overRun 1/2）→ 1 圆点
    expect(svg.querySelectorAll("circle")).toHaveLength(1);
    expect(screen.getByText(/窗口 ≈8\.1h/)).toBeInTheDocument();
    expect(screen.getByText(/\.out 尾窗实测 ≈8h/)).toBeInTheDocument();
  });

  it("over_run 缺桶=无数据不画点：夹在中间、只有帽拒绝的小时无圆点", async () => {
    installApiMock({
      "/api/ops/l2": opsFixture({
        trends: {
          ...OPS_FIXTURE.trends,
          buckets: [bucket("2026-11-03T16:00", 2, 1), bucket("2026-11-03T17:00", 0, 0), bucket("2026-11-03T18:00", 4, 2)],
        },
      }),
    });
    render(<MemoryOpsPage active />);
    fireEvent.click(await screen.findByRole("button", { name: "读取预算" }));
    const svg = await screen.findByTestId("spark-overrun");
    // 16/18 有读取 → 2 点；17:00 readEvents=0（比率无分母）→ 空档不画点
    expect(svg.querySelectorAll("circle")).toHaveLength(2);
    expect(svg.querySelector("path")).toBeNull(); // 两点之间断线 → 各自单点无线段
  });

  it("no-op 门控：noop 每小时计数（缺桶补 0），轴与 runs 同窗对齐、窗外 noop 不进图", async () => {
    installApiMock({
      "/api/ops/l2": opsFixture({
        noop: {
          count: 3,
          items: [
            { at: "2026-11-03T16:30:00.000+08:00", instance: "default" },
            { at: "2026-11-03T18:10:00.000+08:00", instance: "default" },
            { at: "2026-10-30T01:00:00.000+08:00", instance: "old" }, // read 观测窗之前 → 不进图（批1 对齐口径）
          ],
        },
        trends: {
          ...OPS_FIXTURE.trends,
          buckets: [bucket("2026-11-03T16:00", 2, 1), bucket("2026-11-03T18:00", 4, 2)],
        },
      }),
    });
    render(<MemoryOpsPage active />);
    fireEvent.click(await screen.findByRole("button", { name: "no-op 门控" }));
    const svg = await screen.findByTestId("spark-noop");
    // 轴=16:00..18:00 共 3 槽（零填充）→ [1, 0, 1]；若旧 noop 进图轴会拉长到 10-30
    expect(svg.querySelectorAll("circle")).toHaveLength(3);
    expect(svg.getAttribute("width")).toBe("36"); // 3 槽 × 12px
    expect(svg.querySelector("circle title")!.textContent).toBe("2026-11-03T16:00 · 1 轮");
    expect(screen.getByText(/runs=read-budget scene-extract 去重代理/)).toBeInTheDocument();
  });
});

describe("MemoryOpsPage 批2：作用框三行式 + 口径保留 + 名词速查 + 空态解释", () => {
  const SEVEN = ["读取预算", "写侧帽拒绝", "no-op 门控", "影子缓存", "锚点流失", "能力闸观测", "快照与失败分类"];

  it("七个治理页签的作用框均为 问/态/做 三行", async () => {
    // opsFixture 带 anchors：锚点流失数据分支（空分支无当前状态行，属预期降级）
    installApiMock({ "/api/ops/l2": opsFixture({}) });
    render(<MemoryOpsPage active />);
    for (const tab of SEVEN) {
      fireEvent.click(await screen.findByRole("button", { name: tab }));
      expect(await screen.findByText("问", { exact: true })).toBeInTheDocument();
      expect(screen.getByText("态", { exact: true })).toBeInTheDocument();
      expect(screen.getByText("做", { exact: true })).toBeInTheDocument();
    }
  });

  it("原技术口径未丢失：收进「口径」chip 的 title 悬浮", async () => {
    render(<MemoryOpsPage active />);
    fireEvent.click(await screen.findByRole("button", { name: "读取预算" }));
    expect(await screen.findByTitle(/单文件 32K \/ 单轮 80K/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "写侧帽拒绝" }));
    // 游标口径同时在 KPI title 与「口径」chip 出现 → 多匹配容错断言
    expect((await screen.findAllByTitle(/游标不动/)).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "no-op 门控" }));
    expect(await screen.findByTitle(/created\/updated\/deleted 全零 diff/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "影子缓存" }));
    expect(await screen.findByTitle(/内容 sha1/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "锚点流失" }));
    expect(await screen.findByTitle(/keep=10 封顶/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "快照与失败分类" }));
    expect((await screen.findAllByTitle(/keep=10 封顶/)).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "能力闸观测" }));
    expect(await screen.findByTitle(/metric 锚点计数/)).toBeInTheDocument();
  });

  it("名词速查折叠块：九条术语（含 L0/L1/L2、锚点 id 形态、帽口径、④⑤⑥⑦）", async () => {
    render(<MemoryOpsPage active />);
    const det = await screen.findByTestId("glossary");
    expect(det.tagName).toBe("DETAILS");
    expect(det.textContent).toContain("原始对话流水");
    expect(det.textContent).toContain("m_<时间戳>_<hash>");
    expect(det.textContent).toContain("would_hit");
    expect(det.textContent).toContain("sceneCharCap");
    expect(screen.getByText("④⑤⑥⑦", { exact: true })).toBeInTheDocument();
  });

  it("能力闸观测：读数全 0 → 空态解释（四闸默认 off）+ ④b shadow 候选解释（阈值 0.78）", async () => {
    render(<MemoryOpsPage active />);
    fireEvent.click(await screen.findByRole("button", { name: "能力闸观测" }));
    expect(await screen.findByText(/四闸（④⑤⑥⑦）默认 off/)).toBeInTheDocument();
    expect(screen.getByText(/候选为 0 属正常：判定阈值 top≥0\.78/)).toBeInTheDocument();
    expect(screen.getAllByTestId("empty-why")).toHaveLength(2);
  });

  it("能力闸观测：④b 候选解释在 captureGate>0（已有影子批次）时不再显示", async () => {
    installApiMock({
      "/api/ops/l2": opsFixture({
        trends: { ...OPS_FIXTURE.trends, buckets: [bucket("2026-11-03T16:00", 2, 1, 1)] },
      }),
    });
    render(<MemoryOpsPage active />);
    fireEvent.click(await screen.findByRole("button", { name: "能力闸观测" }));
    // gates 缺失 → 「四闸默认 off」空态仍在；captureGate=1 → ④b 候选解释退场
    expect(await screen.findByText(/四闸（④⑤⑥⑦）默认 off/)).toBeInTheDocument();
    expect(screen.queryByText(/候选为 0 属正常/)).toBeNull();
    expect(screen.getAllByTestId("empty-why")).toHaveLength(1);
  });
});
