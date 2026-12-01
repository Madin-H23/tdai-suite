/**
 * T15 adapt verify golden(issue #15):结构校验对照 dsh golden。
 *
 * 双覆盖(架构评估假设,写此声明不升级用户裁决):verify 同时校验两类——
 *  ①golden 锚点痕迹:快照须含 dsh 关键痕迹(对齐 T14 assertAnchorGolden fail-closed),缺则中文失败;
 *  ②清单结构:给定 checklist 须 20 步完整 + 假想客户端(auxKnown=false)须含 aux 判据提醒。
 * 两类结果都进 report,调用方不二选一(方案 L103「对 dsh 参考实现结构校验」与 issue「对照 dsh golden」双覆盖)。
 *
 * golden 只从锚点源码实测取证(文档路径 handler.ts/config//service.yaml 已漂移,不入 golden);
 * 纯函数:不修改入参,失败项稳定排序。
 */
import type { ScaffoldSnapshot } from "./scaffold.js";
import {
  CHECKLIST_STEPS,
  DSH_GOLDEN,
  ALL_STAGES,
  type ChecklistResult,
} from "./checklist.js";

export type VerifyCheckKind = "golden" | "structure";

export interface VerifyCheck {
  kind: VerifyCheckKind;
  name: string;
  ok: boolean;
  detail?: string;
}

export interface VerifyReport {
  ok: boolean;
  checks: VerifyCheck[];
  failures: string[];
}

/** golden 痕迹:每个落点须含的关键子串(逐字取自 b26cd24 锚点源码,缺则 fail-closed)。 */
const GOLDEN_MARKERS: [keyof ScaffoldSnapshot, string, string][] = [
  ["agentKinds", "dsh", "AgentKind 缺 dsh"],
  ["factoryIndex", "dshAdapter", "factory switch 缺 dsh"],
  ["strategyIndex", "dshStrategy", "strategy switch 缺 dsh"],
  ["creditReporter", "dsh", "credit 正则缺 dsh"],
  ["supportedAgents", "dsh", "supported-agents 缺 dsh"],
  ["gatewayYaml", "dsh", "gateway yaml 缺 dsh"],
  ["sessionKey", "x-deepseek-harness-session-id", "session-key 缺 dsh 私有 header 签名"],
];

/**
 * 校验 golden + 清单结构。
 * @param snapshot 锚点源码快照(逐字取自 git show <anchor>:<path>)
 * @param client 客户端名(dsh = golden 参考实现)
 * @param checklist 可选清单;未提供时只校验 golden 痕迹
 */
export function verifyGolden(
  snapshot: ScaffoldSnapshot,
  client: string,
  checklist?: ChecklistResult,
): VerifyReport {
  const checks: VerifyCheck[] = [];
  const failures: string[] = [];

  // ① golden 锚点痕迹(fail-closed):逐落点查 dsh marker
  for (const [key, marker, msg] of GOLDEN_MARKERS) {
    const val = snapshot[key];
    const ok = typeof val === "string" && val.includes(marker);
    checks.push({ kind: "golden", name: msg, ok });
    if (!ok) failures.push(`golden 校验失败:${msg}(落点 ${key} 缺 "${marker}")`);
  }
  // golden 能力表自洽:11 能力连续,落点无漂移路径
  const caps = DSH_GOLDEN.map((g) => g.capability).sort((a, b) => a - b);
  const goldenOk = caps.length === 11 && caps.every((c, i) => c === i + 1) &&
    DSH_GOLDEN.every((g) => !/handler\.ts|\/config\/|service\.yaml/.test(g.loc));
  checks.push({ kind: "golden", name: "dsh golden 能力表 11 项连续且无漂移路径", ok: goldenOk });
  if (!goldenOk) failures.push("golden 校验失败:dsh golden 能力表不连续或含漂移路径(handler.ts/config//service.yaml)");

  // ② 清单结构(提供 checklist 时)
  if (checklist) {
    const stepsOk = checklist.steps.length === CHECKLIST_STEPS.length;
    checks.push({ kind: "structure", name: `清单 20 步完整(实际 ${checklist.steps.length})`, ok: stepsOk });
    if (!stepsOk) failures.push(`结构校验失败:清单步数应为 20,实际 ${checklist.steps.length}`);

    const clientOk = checklist.client === client;
    checks.push({ kind: "structure", name: "清单客户端名匹配", ok: clientOk });
    if (!clientOk) failures.push(`结构校验失败:清单客户端名 ${checklist.client} ≠ ${client}`);

    // aux 判据提醒:generateChecklist 保证「auxKnown=false 才产提醒」,verify 不强制提醒存在
    // (auxKnown=true 时无提醒是正确的,强制会假阳 FAIL——四件套复核抓出的语义分叉)。
    // verify 只校验「若存在提醒则其内容完整」(三类判据 endpoint/header/body + needsConfirm)。
    if (checklist.auxReminder !== undefined) {
      const auxOk = ["endpoint", "header", "body", "needsConfirm"].every((kw) => checklist.auxReminder!.includes(kw));
      checks.push({ kind: "structure", name: "aux 判据提醒内容完整", ok: auxOk });
      if (!auxOk) failures.push("结构校验失败:aux 判据提醒内容不完整(须含 endpoint/header/body/needsConfirm 三类判据)");
    } else {
      checks.push({ kind: "structure", name: "aux 判据提醒内容完整", ok: true, detail: "auxKnown=true,无需提醒" });
    }

    // 阶段覆盖:清单步的 stage 须覆盖 ALL_STAGES
    const stageSet = new Set(checklist.steps.map((s) => s.stage));
    const coverOk = ALL_STAGES.every((st) => stageSet.has(st));
    checks.push({ kind: "structure", name: "清单阶段覆盖全部阶段", ok: coverOk });
    if (!coverOk) failures.push("结构校验失败:清单阶段覆盖不全(阶段 0/1/2/3/完成标准/参考 dsh 须全覆盖)");
  }

  return {
    ok: failures.length === 0,
    checks,
    failures: failures.slice().sort(), // 稳定排序(纯函数性)
  };
}
