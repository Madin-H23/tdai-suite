// L2 场景块 META 解析直测（排版优化）：多值键/值含冒号/无标记/未闭合/摘要拆条。
import { describe, it, expect } from "vitest";
import { parseSceneContent, splitSummaryEntries, sceneCardTone } from "../src/lib/scene.js";

const META_OK = `-----META-START-----
created: 2026-08-28T01:44:31.671Z
updated: 2026-10-10T03:36:52.657Z
summary-note: 【批次甲】第一条 ｜ 【批次乙】第二条
summary-note: 【批次丙】第三条
heat: 194
summary: 【批次甲】正文摘要
-----META-END-----

## 批次标题
- 记忆要点一
- 记忆要点二
`;

describe("parseSceneContent", () => {
  it("标准块：键值成对（重复键各保留一条），值含冒号只按第一个 ': ' 切，正文剥离标记", () => {
    const r = parseSceneContent(META_OK);
    expect(r.meta).toEqual([
      { key: "created", value: "2026-08-28T01:44:31.671Z" },
      { key: "updated", value: "2026-10-10T03:36:52.657Z" },
      { key: "summary-note", value: "【批次甲】第一条 ｜ 【批次乙】第二条" },
      { key: "summary-note", value: "【批次丙】第三条" },
      { key: "heat", value: "194" },
      { key: "summary", value: "【批次甲】正文摘要" },
    ]);
    expect(r.body).toBe("## 批次标题\n- 记忆要点一\n- 记忆要点二\n");
    expect(r.body).not.toContain("META-START");
  });

  it("无 META 标记：整体按正文（存量文件兼容）", () => {
    const r = parseSceneContent("## 纯正文\n- 要点");
    expect(r.meta).toEqual([]);
    expect(r.body).toBe("## 纯正文\n- 要点");
  });

  it("只有 START 没有 END（损坏）：整体按正文，绝不丢内容", () => {
    const broken = `-----META-START-----\ncreated: x\n## 正文`;
    const r = parseSceneContent(broken);
    expect(r.meta).toEqual([]);
    expect(r.body).toBe(broken);
  });

  it("META 内空行/无冒号行跳过；正文首行前空行收敛", () => {
    const text = `-----META-START-----\ncreated: 2026-01-01T00:00:00Z\n\n无冒号的行\n-----META-END-----\n\n\n## 正文\n`;
    const r = parseSceneContent(text);
    expect(r.meta).toEqual([{ key: "created", value: "2026-01-01T00:00:00Z" }]);
    expect(r.body).toBe("## 正文\n");
  });

  it("空串/undefined 容忍", () => {
    expect(parseSceneContent("")).toEqual({ meta: [], body: "" });
    expect(parseSceneContent(undefined as never)).toEqual({ meta: [], body: "" });
  });
});

describe("splitSummaryEntries（变更摘要按 ｜ 拆条）", () => {
  it("多批次拆条、去首尾空白、丢空段", () => {
    expect(splitSummaryEntries("【甲】一 ｜ 【乙】二 ｜ 【丙】三")).toEqual(["【甲】一", "【乙】二", "【丙】三"]);
    expect(splitSummaryEntries("【甲】一 ｜｜ 【乙】二")).toEqual(["【甲】一", "【乙】二"]);
  });

  it("无分隔符：整值单条；空串：空数组", () => {
    expect(splitSummaryEntries("【甲】唯一一条")).toEqual(["【甲】唯一一条"]);
    expect(splitSummaryEntries("")).toEqual([]);
    expect(splitSummaryEntries("   ｜   ")).toEqual([]);
  });
});

describe("sceneCardTone（归档只读 vs 活动可读写视觉对比）", () => {
  it("归档：整卡琥珀描边+底、文件名琥珀、徽标实心琥珀+锁图标，title 说明只读语义", () => {
    const t = sceneCardTone("archive");
    expect(t.card).toContain("ring-warn/50");
    expect(t.card).toContain("bg-warn-soft");
    expect(t.filename).toBe("text-warn");
    expect(t.badge).toContain("bg-warn-soft");
    expect(t.badge).toContain("text-warn");
    expect(t.label).toBe("🔒 归档 · 只读");
    expect(t.title).toContain("不参与 maxScenes");
  });

  it("活动：整卡中性、文件名无额外色、徽标磷绿正向标识，title 说明可读写", () => {
    const t = sceneCardTone("active");
    expect(t.card).toBe("rounded-lg bg-panel ring-1 ring-line");
    expect(t.filename).toBe("");
    expect(t.badge).toContain("bg-phos-soft");
    expect(t.badge).toContain("text-phos");
    expect(t.label).toBe("🔓 活动 · 可读写");
    expect(t.title).toContain("LLM 可读写");
  });

  it("两态类名互斥：归档不用 phos、活动不用 warn（冷暖对比不串色、不与 alert 撞色）", () => {
    const a = sceneCardTone("archive");
    const b = sceneCardTone("active");
    expect(a.card).not.toContain("phos");
    expect(a.badge).not.toContain("phos");
    expect(b.card).not.toContain("warn");
    expect(b.badge).not.toContain("warn");
    expect(a.badge).not.toContain("alert");
    expect(b.badge).not.toContain("alert");
  });

  it("未知 kind 走活动分支（防御式默认，非默认输入不崩）", () => {
    expect(sceneCardTone("unknown" as never)).toEqual(sceneCardTone("active"));
  });

  it("徽标文案格式对称：两态都是『图标 + 空格 + 类目 · 属性』（用户要求不出现格式差异）", () => {
    const a = sceneCardTone("archive").label;
    const b = sceneCardTone("active").label;
    expect(a).toMatch(/^\S+ .+ · .+$/); // 🔒 归档 · 只读
    expect(b).toMatch(/^\S+ .+ · .+$/); // 🔓 活动 · 可读写
    expect(a.startsWith("🔒")).toBe(true);
    expect(b.startsWith("🔓")).toBe(true);
  });
});
