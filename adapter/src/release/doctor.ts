/**
 * T16 doctor 端到端体检(issue #16, M4 收口)。
 *
 * 纪律:纯函数、输入注入、不碰真实配置(生产不可触碰);
 * 判断类(EOL/版本/session form)给候选+needsConfirm,不替用户拍板。
 * 复用 status.ts 的 nodeVersionStatus/harnessEolStatus/envCheck,doctor 做聚合+判定+session-init 探测。
 */
import { nodeVersionStatus, harnessEolStatus, envCheck } from "./status.js";

export type CheckLevel = "info" | "warn" | "fail";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  level: CheckLevel;
  detail?: string;
}

export interface DoctorVerdict {
  pass: "pass" | "warn" | "fail";
}

export interface DoctorInput {
  nodeVersion: string;
  harness: string;
  harnessVersion?: string;
  env: Record<string, string | undefined>;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  verdict: "pass" | "warn" | "fail";
}

/** 聚合判定:任一 fail→fail(硬失败),仅 warn→warn(提示不阻断),全 ok→pass。 */
export function doctorVerdict(checks: Pick<DoctorCheck, "ok" | "level">[]): "pass" | "warn" | "fail" {
  if (checks.some((c) => !c.ok && c.level === "fail")) return "fail";
  if (checks.some((c) => !c.ok && c.level === "warn")) return "warn";
  return "pass";
}

/** Node 前置检查 → fail 级(不满足最低要求是硬阻断)。 */
function nodeCheck(version: string): DoctorCheck {
  const r = nodeVersionStatus(version);
  const ok = r.level === "ok";
  return {
    name: "Node 版本前置(>=22.16)",
    ok,
    level: "fail",
    detail: r.note,
  };
}

/** harness 版本/EOL → warn 级(判断类提示,不阻断)。 */
function versionCheck(harness: string, version: string | undefined): DoctorCheck {
  const r = harnessEolStatus(harness, version);
  return {
    name: "harness 版本/EOL",
    ok: !r.eol, // EOL 时 ok=false 但 level=warn(不阻断)
    level: r.eol ? "warn" : "info",
    detail: r.note,
  };
}

/**
 * 环境变量检测 → info 级(判断类,不阻断)。
 * 取证 b26cd24 mainModel.ts:missing file/empty model 时请求走原样(as sent),是正常状态而非错误——
 * 故缺 TDAI_PROXY_MAIN_MODEL_FILE 只提示,不做 fail 级硬阻断。
 */
function envCheckItem(env: Record<string, string | undefined>): DoctorCheck {
  const r = envCheck(env);
  return {
    name: "环境检测(TDAI_PROXY_MAIN_MODEL_FILE)",
    ok: true, // 可选项,缺失不是失败
    level: "info",
    detail: r.mainModelFileSet
      ? "TDAI_PROXY_MAIN_MODEL_FILE 已设置(主模型固定生效)"
      : "TDAI_PROXY_MAIN_MODEL_FILE 未设置(可选:缺失时请求走原样,请按需要确认)",
  };
}

/** 端到端体检聚合(4 项检查)。 */
export function runDoctor(input: DoctorInput): DoctorReport {
  const checks: DoctorCheck[] = [
    nodeCheck(input.nodeVersion),
    versionCheck(input.harness, input.harnessVersion),
    envCheckItem(input.env),
    {
      name: "harness 识别",
      ok: !!input.harness,
      level: "info",
      detail: `体检目标 harness: ${input.harness}`,
    },
  ];
  return { checks, verdict: doctorVerdict(checks) };
}

/** session-init 探测:基于抓包信号判能否弹 form(判断类,给候选+needsConfirm,不替用户拍板)。 */
export function sessionInitProbe(signals: {
  toolNames: string[];
  hasAssistantRole: boolean;
  hasMetadataUserMessages: number;
}): { canShowForm: boolean; needsConfirm: boolean; candidates: string[] } {
  const hasAskUser = signals.toolNames.some((t) => /ask[_-]?user|ask[_-]?followup/i.test(t));
  const candidates: string[] = [];
  if (hasAskUser && signals.hasAssistantRole) {
    candidates.push("form(检测到 ask-user tool + assistant 首帧,可弹 4 步表单)");
    return { canShowForm: true, needsConfirm: true, candidates };
  }
  candidates.push("header-only(无 ask-user tool,可走 x-team-id/x-agent-id/x-task-id header 预选)");
  candidates.push("headless(CLI 场景无 form UI,走 bypass)");
  return { canShowForm: false, needsConfirm: true, candidates };
}
