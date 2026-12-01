// 全局体检（2026-11-04 观测台批1）：规则表 v2（DESIGN-observatory-ux §6 修订版 +
// REVIEW §2 修正项——capRejections/l2Failures/iterationCapWarn 全部带「近 24h」窗，
// 防 .err 2MB 尾窗 ≈12 天的旧事件误报；failopen 以 .err 事件行为唯一源）。
// 纯函数：输入=路由层（app.ts /api/ops/l2）一次解析的聚合产物，输出=级别 + 一句话结论
// + 带页签跳转的关注清单。所有阈值集中在此处一处，逐条 TODO 校准。

import { l2FailureCN } from "./opsMetrics.js";

export type HealthLevel = "ok" | "watch" | "alert";

/** 规则 id：前端据此把徽章钉到对应 KPI 卡（单指标口径同本规则表，单一事实源） */
export type HealthRuleId =
  | "capRejections"
  | "anchorsLost"
  | "l2Failures"
  | "sceneRatio"
  | "noop"
  | "failopen"
  | "overRun"
  | "iterationCap";

export interface HealthConcern {
  id: HealthRuleId;
  level: Exclude<HealthLevel, "ok">;
  /** 一句话问题（体检条 headline 由各条 text 拼接而成） */
  text: string;
  /** 跳转目标页签名——必须与 src/pages/MemoryOpsPage.tsx 的 TABS 逐字一致（前端跳转前再校验一次） */
  targetTab: string;
}

export interface HealthOps {
  /** 近 24h 写侧帽拒绝次数（.err over_scene_char_cap 行，按行时间戳过滤） */
  capRejections24h: number;
  /** 最近快照→现役 锚点流失数（anchors.latestLost；文件态无窗口） */
  anchorsLatestLost?: number | null;
  /** 近 24h L2 管线失败次数（.err 四形态，按分钟去重） */
  l2Failures24h: number;
  /** 近 24h L2 蒸馏失败细分类计数（issue #1 票2；可选，旧路径不传=原文案） */
  l2FailureKinds24h?: Record<string, number>;
  /** 场景帽余量行（chars=content.length 口径）；目录读不到=null */
  sceneFiles?: Array<{ name: string; chars: number; ratio: number }> | null;
  /** 近 24h no-op 轮数（.err l2-noop-processed 行数） */
  noop24h: number;
  /** 近 24h L2 轮代理：read-budget 行去重 scene-extract- task 数（l2_scenes 行无时间戳不可用） */
  l2Runs24h: number;
  /** 近 24h 语义闸 failopen 事件数（.err status=failopen 事件行唯一源；.out 汇总行不计） */
  failopen24h: number;
  /** 近 24h read-budget 行数 / over_run=true 行数 */
  readEvents24h: number;
  overRun24h: number;
  /** 近 24h 工具迭代撞顶次数 */
  iterationCapWarn24h: number;
}

export interface HealthReport {
  level: HealthLevel;
  headline: string;
  concerns: HealthConcern[];
}

/**
 * 体检规则表 v2。命中即判；「近 24h」窗口=各自行类型自己的时间戳 ∩ 当前时刻-24h
 * （由调用方 opsMetrics.parseOpsTrends 完成过滤，本函数只收聚合后的计数）。
 * 注意：targetTab 不在此处校验——页签名写错时关注项仍要上屏（前端对未知页签
 * 降级为不可点文本），静默丢弃红项比死链接危险。页签名一致性由 tests/health.test.ts
 * 的 TABS 断言守护。
 */
export function computeHealth(ops: HealthOps): HealthReport {
  const concerns: HealthConcern[] = [];
  const push = (c: HealthConcern) => {
    concerns.push(c);
  };

  // ── 🔴 异常 ──
  // TODO 校准: >0 即红=写冻结零容忍；若提帽后拒绝常态化，改按次数/持续窗口升级
  if (ops.capRejections24h > 0) {
    push({
      id: "capRejections",
      level: "alert",
      targetTab: "写侧帽拒绝",
      text: `近 24h 写侧帽拒绝 ${ops.capRejections24h} 次：有场景超过字符帽、写入被拒`,
    });
  }
  // TODO 校准: latestLost>0 即红；快照环 keep=10 只覆盖近期，历史流失不可回溯（另票）
  if ((ops.anchorsLatestLost ?? 0) > 0) {
    push({
      id: "anchorsLost",
      level: "alert",
      targetTab: "锚点流失",
      text: `最近一次快照对比流失 ${ops.anchorsLatestLost} 个记忆锚点（L1 引用线索丢失）`,
    });
  }
  // TODO 校准: ≥1 即红；出现频率稳定后可改按失败率（失败轮/总轮）判定
  if (ops.l2Failures24h >= 1) {
    // issue #1 票2：有分类数据时按主因给中文人话。主因=计数最多类；并列按固定顺序
    // （connect_timeout > l2_no_output > l2_response_parse > l2_dead_letter > l2_unclassified）。
    // N 固定取 l2Failures24h（与 kinds 和可能不等）；kinds 空/全 unknown → 原文案兜底。
    const kinds = ops.l2FailureKinds24h ?? {}; // 固化非空局部，避免 TS 跨三元丢失收窄
    const order = ["connect_timeout", "l2_no_output", "l2_response_parse", "l2_dead_letter"];
    const mainKind = Object.keys(kinds).length > 0
      ? [...order, ...Object.keys(kinds).filter((k) => !order.includes(k) && k !== "l2_unclassified")]
          .filter((k) => (kinds[k] ?? 0) > 0)
          .sort((a, b) => (kinds[b] ?? 0) - (kinds[a] ?? 0))[0]
      : undefined;
    const hasRealKind = mainKind && (kinds[mainKind] ?? 0) > 0;
    const text = hasRealKind
      ? `近 24h L2 失败 ${ops.l2Failures24h} 次（主因：${l2FailureCN(mainKind!).label}）；${l2FailureCN(mainKind!).impact}，${l2FailureCN(mainKind!).advice}`
      : `近 24h L2 失败 ${ops.l2Failures24h} 次：场景抽取轮次报错或零输出`;
    push({
      id: "l2Failures",
      level: "alert",
      targetTab: "快照与失败分类",
      text,
    });
  }

  // ── 🟡 观察 ──
  // TODO 校准: 0.7=观察线（DESIGN v2）；REVIEW 曾提 ≥0.95 升红，v2 定稿未采纳，校准时再议。
  // 批2「场景帽余量」页签上线后 targetTab 应改指新页签。
  const worst = (ops.sceneFiles ?? []).reduce<{ name: string; ratio: number } | null>(
    (acc, f) => (!acc || f.ratio > acc.ratio ? { name: f.name, ratio: f.ratio } : acc),
    null,
  );
  if (worst && worst.ratio >= 0.7) {
    push({
      id: "sceneRatio",
      level: "watch",
      targetTab: "写侧帽拒绝",
      text: `场景「${worst.name}」已达字符帽 ${(worst.ratio * 100).toFixed(0)}%（观察线 70%）`,
    });
  }
  // TODO 校准: noop/runs>0.5；分母=去重 scene-extract task 数（runs 代理），分子已由
  // parseOpsTrends 对齐到同一观测窗（防 err 24h vs out 8h 错位虚大，实测 75%→25%）。
  // runs=0 时不判：无分母时比例无意义，避免假观察（REVIEW §2③ 的 max(1,·) 在此退化成 noop/1 恒真）。
  if (ops.l2Runs24h > 0 && ops.noop24h / ops.l2Runs24h > 0.5) {
    push({
      id: "noop",
      level: "watch",
      targetTab: "no-op 门控",
      text: `no-op 空转占比 ${((ops.noop24h / ops.l2Runs24h) * 100).toFixed(0)}%：L2 在白烧调用`,
    });
  }
  // TODO 校准: failopen>0 即观察；judge 超时若高频出现需评估闸降级/回滚（④b 影子模式无实害）
  if (ops.failopen24h > 0) {
    push({
      id: "failopen",
      level: "watch",
      targetTab: "能力闸观测",
      text: `语义闸 failopen ${ops.failopen24h} 次（judge 失败放行，影子模式无实害）`,
    });
  }
  // TODO 校准: over_run>0.5；readEvents=0（窗口无读取行）不判
  if (ops.readEvents24h > 0 && ops.overRun24h / ops.readEvents24h > 0.5) {
    push({
      id: "overRun",
      level: "watch",
      targetTab: "读取预算",
      text: `读取 over_run 占比 ${((ops.overRun24h / ops.readEvents24h) * 100).toFixed(0)}%：单轮读取超帽成常态`,
    });
  }
  // TODO 校准: 撞顶≥1 即观察；撞顶轮被截断，结果可能残缺（10-31 票⑦同类信号）
  if (ops.iterationCapWarn24h > 0) {
    push({
      id: "iterationCap",
      level: "watch",
      targetTab: "快照与失败分类",
      text: `近 24h 工具迭代撞顶 ${ops.iterationCapWarn24h} 次：L2 轮被截断、结果可能残缺`,
    });
  }

  const level: HealthLevel = concerns.some((c) => c.level === "alert")
    ? "alert"
    : concerns.length > 0
      ? "watch"
      : "ok";
  const headline =
    level === "ok" ? "写入与 L2 管线读数在基线内" : concerns.map((c) => c.text).join("；");
  return { level, headline, concerns };
}
