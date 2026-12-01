import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeRecon, initRecon, type ReconFixture } from "./recon.js";

/**
 * T13 adapt init+recon(issue #13):5 处差异表自动填 + init 目录结构对齐官方约定。
 * 取证锚点(2026-11-18 停摆轮落 PROGRESS 心跳):
 * - 官方 5 处差异定义 agents/adapter-agent-development.md §0.2
 * - dsh 源码 MemoryProxy/src/agent-adapters/dsh.ts:body messages[]/content 双形态、
 *   session header 仅 x-deepseek-harness-*、首帧 role=user 源码 4 条(文档 3 条=漂移)、
 *   ask-user tool=ask_user_question、options UI 无上限不分页。
 * 红线:判断类结论只给候选+人工确认(needsConfirm),不替用户拍板;init 落点须沙箱注入。
 */

/** dsh 已知 fixture(对齐真实源码锚点):4 条 role=user,真输入在 messages[1] */
const dshFixture: ReconFixture = {
  client: "dsh",
  requests: [
    {
      headers: {
        "user-agent": "deepseek-harness/0.2.1",
        "x-deepseek-harness-user-id": "anonymous-uuid-1234",
        "x-deepseek-harness-session-id": "session-abcd-1234",
        "content-type": "application/json",
      },
      body: {
        model: "deepseek-chat",
        messages: [
          { role: "system", content: "You are a coding assistant." },
          { role: "user", content: "帮我实现一个登录接口" },
          { role: "assistant", content: "好的" },
          { role: "user", content: "<system-reminder>current time...</system-reminder>" },
          { role: "user", content: "<runtime_context>workspace=/x</runtime_context>" },
          { role: "user", content: "available_skills: [a,b,c]" },
        ],
      },
    },
  ],
  toolDefs: [
    {
      name: "ask_user_question",
      schema: { required: ["question", "options"], case: "snake" },
    },
  ],
};

describe("T13 recon 分析器(5 处差异表)", () => {
  it("GWT: dsh fixture → 5 处差异表 ≡ 官方人工结论", () => {
    const table = analyzeRecon(dshFixture);
    // 1. body shape
    expect(table.bodyShape.field).toBe("messages");
    expect(table.bodyShape.userTextPath).toBe("messages[i].content");
    expect(table.bodyShape.contentType).toBe("string");
    // 2. session header(判断类→候选+人工确认)
    expect(table.sessionHeader.name).toBe("x-deepseek-harness-session-id");
    expect(table.sessionHeader.bodyFallback).toBe(false);
    expect(table.sessionHeader.needsConfirm).toBe(true);
    expect(table.sessionHeader.candidates).toContain("x-deepseek-harness-session-id");
    // 3. 首帧元数据 role=user(源码 4 条,非照抄文档 3 条)
    expect(table.firstFrameUser.count).toBe(4);
    expect(table.firstFrameUser.realInputIndex).toBe(1);
    expect(table.firstFrameUser.needsConfirm).toBe(true);
    // 4. ask-user tool
    expect(table.askUserTool.name).toBe("ask_user_question");
    expect(table.askUserTool.case).toBe("snake");
    // 5. options 上限(无截断)
    expect(table.optionsLimit.truncated).toBe(false);
  });

  it("非默认输入: input[]/Responses 形态 + 不同 session header 不被 dsh 结论污染", () => {
    const alt: ReconFixture = {
      client: "alt-harness",
      requests: [
        {
          headers: { "x-session": "abc", "content-type": "application/json" },
          body: {
            input: [
              {
                role: "user",
                content: [{ type: "input_text", text: "问题" }],
              },
            ],
          },
        },
      ],
      toolDefs: [{ name: "ask_question", schema: { required: ["q"], case: "camel" } }],
    };
    const table = analyzeRecon(alt);
    expect(table.bodyShape.field).toBe("input");
    expect(table.bodyShape.userTextPath).toBe("input[i].content[j].text");
    expect(table.bodyShape.contentType).toBe("blocks");
    expect(table.sessionHeader.name).toBe("x-session");
    expect(table.askUserTool.name).toBe("ask_question");
    expect(table.askUserTool.case).toBe("camel");
  });

  it("空 fixture → 各维度给 unknown + needsConfirm(不静默编造)", () => {
    const table = analyzeRecon({ client: "unknown", requests: [], toolDefs: [] });
    expect(table.bodyShape.field).toBe("unknown");
    expect(table.sessionHeader.name).toBe("unknown");
    expect(table.sessionHeader.needsConfirm).toBe(true);
    expect(table.firstFrameUser.count).toBe(0);
    expect(table.askUserTool.name).toBe("unknown");
  });

  it("content 双形态: dsh v0.2 blocks 也从 fixture 实测(不写死 string)", () => {
    const v2: ReconFixture = {
      client: "dsh-v2",
      requests: [
        {
          headers: { "x-deepseek-harness-session-id": "session-v2" },
          body: {
            messages: [
              { role: "user", content: [{ type: "text", text: "真输入" }] },
              { role: "user", content: "<system-reminder>meta</system-reminder>" },
            ],
          },
        },
      ],
      toolDefs: [],
    };
    const table = analyzeRecon(v2);
    expect(table.bodyShape.contentType).toBe("blocks");
    expect(table.firstFrameUser.count).toBe(2);
    expect(table.firstFrameUser.realInputIndex).toBe(0);
  });
});

describe("T13 init 子命令目录结构", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "tdai-t13-init-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("GWT: init <client> → 产物目录结构对齐官方约定(MemoryProxy/docs/<client>-recon/)", () => {
    const result = initRecon({ root, client: "dsh" });
    expect(result.dir).toBe(join(root, "MemoryProxy", "docs", "dsh-recon"));
    expect(existsSync(result.dir)).toBe(true);
    // 抓包指引 + fixture 模板 + 差异表模板三件齐
    for (const f of result.files) expect(existsSync(join(result.dir, f)), `文件 ${f}`).toBe(true);
    expect(result.files).toContain("README.md");
    expect(result.files.some((f) => f.includes("fixture"))).toBe(true);
    // 抓包指引含 5 处差异 + NODE_OPTIONS 提示(官方 §0.2/坑 G)
    const readme = readFileSync(join(result.dir, "README.md"), "utf-8");
    expect(readme).toMatch(/body shape/i);
    expect(readme).toMatch(/session/i);
    expect(readme).toMatch(/ask-user|ask_user/i);
    expect(readme).toContain("NODE_OPTIONS");
  });

  it("二次 init 同 client → 幂等不覆盖已有 fixture(不毁用户抓包数据)", () => {
    const first = initRecon({ root, client: "dsh" });
    const fixtureFile = first.files.find((f) => f.includes("fixture"))!;
    const fixturePath = join(first.dir, fixtureFile);
    const userData = '{"my":"captured-data"}';
    writeFileSync(fixturePath, userData, "utf-8"); // 覆盖写入用户自己的 fixture,验证不覆盖
    const second = initRecon({ root, client: "dsh" });
    expect(second.scanReused).toBe(true);
    expect(readFileSync(fixturePath, "utf-8")).toBe(userData);
  });

  it("不同 client → 各自独立目录,不互相覆盖", () => {
    const a = initRecon({ root, client: "dsh" });
    const b = initRecon({ root, client: "codebuddy" });
    expect(a.dir).not.toBe(b.dir);
    expect(b.dir).toBe(join(root, "MemoryProxy", "docs", "codebuddy-recon"));
    expect(existsSync(a.dir)).toBe(true);
    expect(existsSync(b.dir)).toBe(true);
  });

  // 审查 P1:client 路径穿越/注入须中文拒绝(对齐 runtime.ts ID_PATTERN 先例)
  it("审查 P1: 非法 client(../、绝对路径、引号、空串)→ 中文错且不越界写盘", () => {
    for (const bad of ["../../evil", "/abs/evil", 'a"b', "", "a/b"]) {
      expect(() => initRecon({ root, client: bad }), `client=${bad}`).toThrow(/client 非法/);
    }
  });

  // 审查 P1:半成品目录(三文件被删)二次 init 须补写,不再虚报 scanReused
  it("审查 P1: 目录存在但文件缺失 → 补写缺失文件,scanReused=false", () => {
    const first = initRecon({ root, client: "dsh" });
    const fixtureFile = first.files.find((f) => f.includes("fixture"))!;
    for (const f of first.files) rmSync(join(first.dir, f), { force: true });
    const second = initRecon({ root, client: "dsh" });
    expect(second.scanReused).toBe(false);
    for (const f of second.files) expect(existsSync(join(second.dir, f)), `补写 ${f}`).toBe(true);
    expect(existsSync(join(first.dir, fixtureFile))).toBe(true);
  });
});

describe("T13 审查边界回归(ask-tool/fixture guard/required)", () => {
  it("审查 P1: 无 ask 类工具 → unknown+needsConfirm+candidates,不把任意首工具当确定", () => {
    const table = analyzeRecon({
      client: "x",
      requests: [{ headers: {}, body: { messages: [] } }],
      toolDefs: [{ name: "bash", schema: { required: ["cmd"], case: "snake" } }],
    });
    expect(table.askUserTool.name).toBe("unknown");
    expect(table.askUserTool.needsConfirm).toBe(true);
    expect(table.askUserTool.candidates).toContain("bash");
  });

  it("审查 P2: tool 缺 schema → 不崩,case/required 给安全默认", () => {
    const table = analyzeRecon({
      client: "x",
      requests: [{ headers: {}, body: { messages: [] } }],
      toolDefs: [{ name: "ask_user_question" } as any],
    });
    expect(table.askUserTool.name).toBe("ask_user_question");
    expect(table.askUserTool.case).toBe("unknown");
    expect(table.askUserTool.required).toEqual([]);
  });

  it("审查 P2: ask tool 命中时输出 required 必填字段(官方 §0.2 三件套)", () => {
    expect(dshFixture && analyzeRecon(dshFixture).askUserTool.required).toEqual(["question", "options"]);
  });

  it("审查 P2: 畸形 fixture(null/非数组 requests/损坏 body)→ 中文错不吐英文栈", () => {
    expect(() => analyzeRecon(null as any)).toThrow(/fixture/);
    expect(() => analyzeRecon({ client: "x", requests: "bad", toolDefs: [] } as any)).toThrow(/requests 须为数组/);
    expect(() => analyzeRecon({ client: "x", requests: [{ headers: {}, body: null }], toolDefs: [] } as any)).toThrow(/body 须为对象/);
  });

  it("复核 P3: 字段缺失(headers/body)与 toolDefs 元素畸形 → 中文错不裸抛", () => {
    expect(() => analyzeRecon({ client: "x", requests: [{ body: {} }], toolDefs: [] } as any)).toThrow(/headers 须为对象/);
    expect(() => analyzeRecon({ client: "x", requests: [{ headers: {} }], toolDefs: [] } as any)).toThrow(/body 须为对象/);
    expect(() => analyzeRecon({ client: "x", requests: [{ headers: {}, body: {} }], toolDefs: [null] } as any)).toThrow(/toolDefs\[0\]/);
  });

  it("复核 P3: questionnaire_list 类工具不误命中 ask-user(收窄正则)", () => {
    const table = analyzeRecon({
      client: "x",
      requests: [{ headers: {}, body: { messages: [] } }],
      toolDefs: [{ name: "questionnaire_list", schema: { case: "snake", required: [] } }],
    });
    expect(table.askUserTool.name).toBe("unknown");
    expect(table.askUserTool.needsConfirm).toBe(true);
  });

  it("审查 P2: meta 在前+blocks 形态 → 真输入索引正确,contentType 取真输入", () => {
    const table = analyzeRecon({
      client: "x",
      requests: [{
        headers: {},
        body: { messages: [
          { role: "user", content: [{ type: "text", text: "<system-reminder>meta</system-reminder>" }] },
          { role: "user", content: "真输入" },
        ] },
      }],
      toolDefs: [],
    });
    expect(table.firstFrameUser.realInputIndex).toBe(1); // 非 meta 的真输入
    expect(table.bodyShape.contentType).toBe("string"); // 取真输入而非首条 meta 的 blocks
  });
});
