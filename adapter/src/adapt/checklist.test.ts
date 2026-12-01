import { describe, it, expect } from "vitest";
import {
  CHECKLIST_STEPS,
  ALL_STAGES,
  DSH_GOLDEN,
  generateChecklist,
  renderChecklist,
  coverageReport,
  type ChecklistCapabilities,
} from "./checklist.js";

/**
 * T15 adapt checklist+verify golden(issue #15):e2e 20 步清单生成(按能力裁剪)+结构校验。
 * 取证锚点 b26cd24 官方文档 agents/adapter-agent-development.md(只读取证,PROGRESS 心跳 2026-11-19):
 * - 阶段 2 二十步清单 6 组:2.1 骨架4/2.2 白名单3/2.3 Form4/2.4 元数据3/2.5 Handler2/2.6 测试4。
 * - 能力编号 #1-#11;aux 判据(§0.3)三类信号 endpoint/独立 header/body 特征。
 * - 纪律:判断类只给候选+人工确认,不替用户拍板(复用 T13 recon needsConfirm 机制);
 *   golden 只从锚点源码实测提取,文档路径(config//service.yaml/handler.ts)漂移设变异守卫。
 */

const FULL_CAPS: ChecklistCapabilities = {
  sessionForm: "form",
  hasSessionHeader: true,
  sessionHeaderName: "x-alt-session",
  auxKnown: true,
};

describe("T15 checklist 20 步映射表(GWT① 覆盖全部阶段)", () => {
  it("CHECKLIST_STEPS = 20 条,stepNo 1..20 连续无缺", () => {
    expect(CHECKLIST_STEPS.length).toBe(20);
    expect(CHECKLIST_STEPS.map((s) => s.stepNo)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("6 组计数严格 [4,3,4,3,2,4],各组步号区间正确", () => {
    const groups = ["2.1", "2.2", "2.3", "2.4", "2.5", "2.6"] as const;
    const counts = groups.map((g) => CHECKLIST_STEPS.filter((s) => s.group === g).length);
    expect(counts).toEqual([4, 3, 4, 3, 2, 4]);
    const ranges: Record<string, [number, number]> = {
      "2.1": [1, 4], "2.2": [5, 7], "2.3": [8, 11],
      "2.4": [12, 14], "2.5": [15, 16], "2.6": [17, 20],
    };
    for (const g of groups) {
      const nos = CHECKLIST_STEPS.filter((s) => s.group === g).map((s) => s.stepNo);
      expect(Math.min(...nos), `${g} 起`).toBe(ranges[g][0]);
      expect(Math.max(...nos), `${g} 止`).toBe(ranges[g][1]);
    }
  });

  it("stage 集合全等 ALL_STAGES(阶段 0/1/2/3/完成标准/参考实现 dsh 全覆盖)", () => {
    const stageSet = new Set(CHECKLIST_STEPS.map((s) => s.stage));
    expect([...stageSet].sort()).toEqual([...ALL_STAGES].sort());
    // GWT①:覆盖全部阶段——官方文档的每个阶段至少被一步引用
    expect(ALL_STAGES.length).toBeGreaterThanOrEqual(6);
  });

  it("能力并集全等 #1..#11,无越界/无缺号", () => {
    const caps = new Set(CHECKLIST_STEPS.flatMap((s) => s.capabilities));
    expect([...caps].sort((a, b) => a - b)).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
  });

  it("精确映射抽查(step1→#3#4, step4→#1, step8-11→#5, step14→#8, step15→#3#9#10)", () => {
    const cap = (n: number) => CHECKLIST_STEPS.find((s) => s.stepNo === n)!.capabilities.slice().sort((a, b) => a - b);
    expect(cap(1)).toEqual([3, 4]);
    expect(cap(4)).toEqual([1]);
    for (const n of [8, 9, 10, 11]) expect(cap(n)).toEqual([5]);
    expect(cap(14)).toEqual([8]);
    expect(cap(15)).toEqual([3, 9, 10]);
  });

  it("coverageReport 返回 groups/stages/capabilities 三集合且完整", () => {
    const rep = coverageReport();
    expect(rep.groups.length).toBe(6);
    expect([...rep.stages].sort()).toEqual([...ALL_STAGES].sort());
    expect([...rep.capabilities].sort((a, b) => a - b)).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
  });
});

describe("T15 checklist 生成与能力裁剪(GWT③ aux 判据提醒)", () => {
  it("dsh + 全能力 → 20/20 步零裁剪", () => {
    const r = generateChecklist("dsh", FULL_CAPS);
    expect(r.steps.filter((s) => s.status !== "na").length).toBe(20);
    expect(r.auxReminder).toBeUndefined(); // aux 已知,不插提醒
  });

  it("无 form 能力(header-only/headless)→ form 组(step8-11)标 na,其余保留", () => {
    for (const form of ["header-only", "headless"] as const) {
      const r = generateChecklist("some-client", { ...FULL_CAPS, sessionForm: form });
      const formSteps = r.steps.filter((s) => s.group === "2.3");
      expect(formSteps.length, `${form} form 组仍列 4 步`).toBe(4);
      expect(formSteps.every((s) => s.status === "na"), `${form} form 组应 N/A`).toBe(true);
      expect(r.steps.find((s) => s.stepNo === 1)!.status, "骨架步不受 form 裁剪").not.toBe("na");
    }
  });

  it("★GWT③:假想客户端(auxKnown=false)清单含 aux 判据提醒,含三类信号+needsConfirm,不硬编码真实客户端名", () => {
    const a = generateChecklist("synthetic-a", { ...FULL_CAPS, auxKnown: false });
    const b = generateChecklist("synthetic-b", { ...FULL_CAPS, auxKnown: false });
    expect(a.auxReminder).toBeTruthy();
    // 提醒文案对两个合成名一致(除客户端名替换),不依赖具体客户端
    const norm = (s: string) => s.replace(/synthetic-[ab]/g, "<client>");
    expect(norm(a.auxReminder!)).toBe(norm(b.auxReminder!));
    for (const kw of ["endpoint", "header", "body", "needsConfirm"]) {
      expect(a.auxReminder, `aux 提醒应含 ${kw}`).toContain(kw);
    }
    expect(a.auxReminder).not.toMatch(/dsh|claude-code|codebuddy|codex/);
  });

  it("非法 client(路径穿越/数字开头/超长)→ 中文错", () => {
    for (const bad of ["../evil", "123agent", "a/b", "x".repeat(200)]) {
      expect(() => generateChecklist(bad, FULL_CAPS), `client=${bad}`).toThrow(/client 非法/);
    }
  });

  it("确定性 + 漂移守卫:renderChecklist 逐字节稳定,DSH_GOLDEN 不含漂移路径", () => {
    const a = generateChecklist("alt-harness", FULL_CAPS);
    const b = generateChecklist("alt-harness", FULL_CAPS);
    expect(renderChecklist(a)).toBe(renderChecklist(b));
    expect(renderChecklist(a)).toContain("20"); // 清单含步数
    const goldenText = JSON.stringify(DSH_GOLDEN);
    for (const drift of ["handler.ts", "/config/", "service.yaml"]) {
      expect(goldenText, `golden 不得含漂移路径 ${drift}`).not.toContain(drift);
    }
  });

  it("★P1 回归:DSH_GOLDEN 每条 loc 须在 b26cd24 真实存在(禁编造路径,injection/agents/dsh 不存在)", () => {
    // 白名单逐字来自本轮 git ls-tree/cat-file b26cd24 取证(四件套复核抓 cap7 曾写 injection/agents/dsh 不存在)
    const realLocs = new Set([
      "MemoryProxy/src/server.ts",
      "MemoryProxy/src/session/session-key.ts",
      "MemoryProxy/src/agent-adapters/dsh.ts",
      "MemoryProxy/src/session/codebuddy/init.ts",
      "MemoryProxy/src/session/dsh/form.ts",
      "MemoryProxy/src/session/registrar.ts",
      "MemoryProxy/src/injection/adapters/openai.ts", // 能力 #7 注入 + #8 wire 兼容共用
      "MemoryProxy/src/mem-command/index.ts",
      "MemoryProxy/src/pipeline/stages/archive.ts",
      "MemoryProxy/src/pipeline/stages/observability.ts",
    ]);
    for (const g of DSH_GOLDEN) {
      expect(realLocs.has(g.loc), `能力 #${g.capability} loc ${g.loc} 须在 b26cd24 真实存在`).toBe(true);
    }
    // 显式反例:编造的 injection/agents/dsh 不得出现
    expect(DSH_GOLDEN.some((g) => g.loc.includes("injection/agents/dsh"))).toBe(false);
  });
});
