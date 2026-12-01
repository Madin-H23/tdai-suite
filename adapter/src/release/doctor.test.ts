import { describe, it, expect } from "vitest";
import {
  runDoctor,
  doctorVerdict,
  sessionInitProbe,
  type DoctorInput,
  type DoctorReport,
} from "./doctor.js";

/**
 * T16 doctor 端到端体检(issue #16, M4 收口)。
 * 纪律:纯函数、输入注入、不碰真实配置;判断类(EOL/版本)给候选+提示不替用户拍板。
 * 复用 status.ts 的 nodeVersionStatus/harnessEolStatus/envCheck,doctor 做聚合+判定+session-init 探测。
 */

const baseInput = (overrides: Partial<DoctorInput> = {}): DoctorInput => ({
  nodeVersion: "22.16.0",
  harness: "claude-code",
  harnessVersion: undefined,
  env: { TDAI_PROXY_MAIN_MODEL_FILE: "/tmp/model.json", USERPROFILE: "C:\\Users\\test" },
  ...overrides,
});

describe("T16 doctor 体检聚合", () => {
  it("runDoctor:全部检查通过 → checks 齐全 + 每项 ok", () => {
    const r: DoctorReport = runDoctor(baseInput());
    expect(r.checks.length).toBeGreaterThanOrEqual(4);
    for (const c of r.checks) expect(c.ok, `${c.name}: ${c.detail ?? ""}`).toBe(true);
    expect(r.verdict).toBe("pass");
  });

  it("runDoctor:Node 版本过低 → 对应 check 失败 + verdict 降级(不假绿)", () => {
    const r = runDoctor(baseInput({ nodeVersion: "18.0.0" }));
    const nodeCheck = r.checks.find((c) => /node/i.test(c.name))!;
    expect(nodeCheck.ok).toBe(false);
    expect(nodeCheck.detail).toMatch(/EOL|升级/);
    expect(r.verdict).not.toBe("pass");
  });

  it("runDoctor:缺 TDAI_PROXY_MAIN_MODEL_FILE → info 提示不阻断(可选 env,缺失请求走原样)", () => {
    const r = runDoctor(baseInput({ env: {} }));
    const envCheckItem = r.checks.find((c) => /环境检测/.test(c.name))!;
    expect(envCheckItem.ok).toBe(true); // 可选项,缺失不是失败
    expect(envCheckItem.level).toBe("info");
    expect(envCheckItem.detail).toMatch(/可选|缺失时请求走原样/);
    expect(r.verdict).toBe("pass");
  });

  it("runDoctor:opencode 1.x → EOL 提示 check(判断类,warn 而非硬失败)", () => {
    const r = runDoctor(baseInput({ harness: "opencode", harnessVersion: "1.2.0" }));
    const eolCheck = r.checks.find((c) => /harness 版本\/EOL/.test(c.name))!;
    expect(eolCheck.ok).toBe(false);
    expect(eolCheck.level).toBe("warn"); // 判断类只提示不阻断
    expect(eolCheck.detail).toMatch(/EOL|2\.0|升级/);
  });

  it("doctorVerdict:聚合判定 pass/warn/fail(有 fail→fail,仅 warn→warn,全 ok→pass)", () => {
    const ok = [{ ok: true, level: "info" as const }];
    expect(doctorVerdict(ok)).toBe("pass");
    expect(doctorVerdict([...ok, { ok: false, level: "warn" as const }])).toBe("warn");
    expect(doctorVerdict([...ok, { ok: false, level: "fail" as const }])).toBe("fail");
  });
});

describe("T16 doctor session-init 探测", () => {
  it("sessionInitProbe:首帧含 ask-user tool → 能弹 form 候选(signal=true,needsConfirm)", () => {
    const r = sessionInitProbe({
      toolNames: ["ask_user_question"],
      hasAssistantRole: true,
      hasMetadataUserMessages: 2,
    });
    expect(r.canShowForm).toBe(true);
    expect(r.needsConfirm).toBe(true); // 判断类不替用户拍板
    expect(r.candidates.length).toBeGreaterThan(0);
  });

  it("sessionInitProbe:无 ask-user tool → 判 header-only/headless 候选,不误报能弹 form", () => {
    const r = sessionInitProbe({ toolNames: [], hasAssistantRole: false, hasMetadataUserMessages: 1 });
    expect(r.canShowForm).toBe(false);
    expect(r.candidates.some((c) => /header|headless/i.test(c))).toBe(true);
  });
});
