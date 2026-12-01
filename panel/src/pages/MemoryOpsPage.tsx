// 记忆观测台（2026-10-30）：记忆运维分区新页。
// 内容 = 「蒸馏记录」「判定审计」两页签迁入（自记忆面板 DataTabs）+ 此前日志层不可见的
// L2 治理指标四组（读取预算/写侧帽拒绝/no-op 门控/影子缓存）+ 锚点流失 + 能力闸观测
// + 场景帽余量（2026-11-04 批2 新增，治理待办⑦）+ 快照与失败分类。
// 数据源：/api/ops/l2（gateway.out/.err 尾部窗口解析 + 场景快照目录文件态，admin）。
// 批2（2026-11-04）：作用框改三行式（问/态/做，技术散文口径收进悬浮「口径」chip）、
// over_run / no-op 两条纯 SVG sparkline（Sparkline 组件）、新增「场景帽余量」页签
// （十页签，TABS+条件渲染，不触 App.tsx keep-alive 注册面）、名词速查折叠块、
// 能力闸/④b shadow 空状态解释（EmptyWithWhy）。
import { useCallback, useEffect, useState } from "react";
import DataTabs, { DecisionAuditTab, RoundsTab } from "../DataTabs.js";
import { Sparkline, expandHourly } from "../components/Sparkline.js";

type OpsTab =
  | "蒸馏记录"
  | "判定审计"
  | "读取预算"
  | "写侧帽拒绝"
  | "no-op 门控"
  | "影子缓存"
  | "锚点流失"
  | "能力闸观测"
  | "场景帽余量"
  | "快照与失败分类";

const TABS: OpsTab[] = [
  "蒸馏记录",
  "判定审计",
  "读取预算",
  "写侧帽拒绝",
  "no-op 门控",
  "影子缓存",
  "锚点流失",
  "能力闸观测",
  "场景帽余量",
  "快照与失败分类",
];

interface OpsTaskRow {
  taskId: string;
  chars: number;
  reads: number;
}
interface OpsCapRejection {
  at: string;
  kind: "write" | "edit";
  path: string;
  chars: number;
  cap: number;
}
interface OpsNoopItem {
  at: string;
  instance: string;
}
interface OpsIterItem {
  at: string;
  steps: number;
  max: number;
}
interface OpsAnchorRow {
  name: string;
  anchors: number;
  lost: number;
  gained: number;
}
interface OpsAnchorWatch {
  current: number;
  scenes: number;
  latestLost: number;
  latestGained: number;
  track: OpsAnchorRow[];
  empty: boolean;
}
interface OpsGates {
  captureShortcircuit: { events: number };
  supersede: { events: number; lines: number };
  formatV2: { events: number };
  recallRank: { events: number };
}
// 全局体检（2026-11-04 批1）：形状与服务端 server/health.ts 对齐；规则实现只在服务端，
// 前端只消费 level/concerns（id 用于把徽章钉到对应 KPI 卡）。
type HealthLevel = "ok" | "watch" | "alert";
interface HealthConcern {
  id: string;
  level: "watch" | "alert";
  text: string;
  targetTab: string;
}
interface HealthReport {
  level: HealthLevel;
  headline: string;
  concerns: HealthConcern[];
}
interface SceneFileRow {
  name: string;
  chars: number;
  ratio: number;
}
// 趋势小时桶（批2 sparkline 消费；形状与 server/opsMetrics.ts OpsTrendBucket 对齐）
interface TrendBucket {
  hour: string;
  capRejections: number;
  readEvents: number;
  overRun: number;
  l2Runs: number;
  captureGate: number;
  l2Supersede: number;
  l2FormatV2: number;
  l2RecallRank: number;
}
interface OpsTrends {
  buckets: TrendBucket[];
  trendWindowHours: number;
  capRejections24h: number;
  failopen24h: number;
  noop24h: number;
  l2Runs24h: number;
  readEvents24h: number;
  overRun24h: number;
  iterationCapWarn24h: number;
  l2Failures24h: number;
}
interface OpsL2 {
  readBudget: {
    events: number;
    overFile: number;
    overRun: number;
    byTask: OpsTaskRow[];
  };
  cache: { events: number; hits: number; distinctPaths: number };
  l2Triples: { runs: number; noop: number };
  capRejections: { count: number; items: OpsCapRejection[] };
  noop: { count: number; items: OpsNoopItem[] };
  iterationCapWarn: { count: number; items: OpsIterItem[] };
  failures: Record<string, number>;
  /** issue #1 票3：L2 蒸馏失败分类计数 + 脱敏样本（旧 API 无此字段=undefined，子区不渲染） */
  l2FailureKinds24h?: Record<string, number>;
  l2FailureSamples?: Array<{ at: string; kind: string; cn: { label: string; impact: string; advice: string }; redacted: string }>;
  snapshots: { sceneCount: number; metaCount: number };
  /** 写侧硬帽生效值（yaml memory.persona.sceneCharCap；服务端解析，缺省 32000） */
  caps?: { sceneCharCap?: number } | null;
  anchors?: OpsAnchorWatch | null;
  gates?: OpsGates | null;
  // ── 批1 新增（旧 API 缺失时全部可选，页面降级不渲染体检条/徽章）──
  /** 趋势小时桶（批2 sparkline 消费） */
  trends?: OpsTrends | null;
  /** 场景帽余量（chars=content.length 口径）；目录读不到=null；旧 API 无此字段=undefined */
  sceneFiles?: SceneFileRow[] | null;
  /** 全局体检（规则表 v2） */
  health?: HealthReport | null;
  /** 近 24h L2 失败次数 */
  l2Failures24h?: number;
}

const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : "—");

// 状态徽章配色（Tremor KPI 解剖：小色点/色边标注指标健康态；口径同服务端 computeHealth）
const BADGE_DOT: Record<HealthLevel, string> = { ok: "bg-phos", watch: "bg-warn", alert: "bg-alert" };
const BADGE_RING: Record<HealthLevel, string> = {
  ok: "border-line",
  watch: "border-warn/60",
  alert: "border-alert/60",
};
const HEALTH_META: Record<HealthLevel, { label: string; dot: string; ring: string; text: string }> = {
  ok: { label: "正常", dot: "bg-phos", ring: "border-line", text: "text-phos" },
  watch: { label: "观察", dot: "bg-warn", ring: "border-warn/60", text: "text-warn" },
  alert: { label: "异常", dot: "bg-alert", ring: "border-alert/60", text: "text-alert" },
};

function Kpi({
  label,
  value,
  sub,
  status,
  title,
}: {
  label: string;
  value: string;
  sub?: string;
  status?: HealthLevel;
  /** 悬浮解释（批2 D：关键 KPI label 的低成本 tooltip） */
  title?: string;
}) {
  return (
    <div className={`rounded-lg border bg-panel-1 px-3 py-2 ${status ? BADGE_RING[status] : "border-line"}`}>
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.15em] text-ink-lo">
        {status && <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${BADGE_DOT[status]}`} aria-hidden />}
        <span title={title}>{label}</span>
      </div>
      <div className="font-mono text-lg text-ink-hi">{value}</div>
      {sub && <div className="text-[11px] text-ink-lo">{sub}</div>}
    </div>
  );
}

/** 全局体检条（2026-11-04 批1）：一行结论 + 需要关注的 N 件事，点击跳对应页签。
 *  Ceph 状态卡式：按严重度分组（总体结论在先，分项列表在后）。 */
function HealthStrip({ health, onJump }: { health: HealthReport; onJump: (tab: OpsTab) => void }) {
  const meta = HEALTH_META[health.level];
  return (
    <div className={`mb-4 rounded-lg border bg-panel-1 px-3 py-2 ${meta.ring}`} data-testid="health-strip">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex shrink-0 items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.15em] ${meta.text}`}>
          <span className={`inline-block h-2 w-2 rounded-full ${meta.dot}`} aria-hidden />
          系统状态 · {meta.label}
        </span>
        <span className="text-sm text-ink-hi">{health.headline}</span>
      </div>
      {health.concerns.length > 0 && (
        <div className="mt-2 flex flex-col gap-1">
          {health.concerns.map((c, i) => {
            // 页签名按 TABS 常量校验：规则表写错页签名时降级为纯文本，不渲染死跳转
            const target = TABS.find((t) => t === c.targetTab);
            return target ? (
              <button
                key={`${c.id}-${i}`}
                onClick={() => onJump(target)}
                className="flex items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs text-ink ring-1 ring-line transition hover:bg-panel-2"
              >
                <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${BADGE_DOT[c.level]}`} aria-hidden />
                <span>{c.text}</span>
                <span className="ml-auto shrink-0 pl-2 text-ink-lo">→ {c.targetTab}</span>
              </button>
            ) : (
              <div key={`${c.id}-${i}`} className="flex items-center gap-1.5 px-2 py-1 text-xs text-ink">
                <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${BADGE_DOT[c.level]}`} aria-hidden />
                <span>{c.text}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ============================
// 批2（2026-11-04）：作用框三行式 + 空态解释 + 趋势标注
// ============================

/** RoleBox 状态行：tone 同批1 徽章级别；"muted"=数据直接读数（无体检规则口径，中性色） */
type RoleStatus = { text: string; tone?: HealthLevel | "muted" };

/** 作用框三行式：问=这个指标回答什么问题 / 态=当前状态（口径同批1 徽章，单一事实源）
 *  / 做=异常时的具体动作。原技术散文的关键口径以「口径」chip 的 title 悬浮保留（信息不
 *  丢失，框内三行保持可扫读）。 */
function RoleBox({ q, status, action, tech }: { q: string; status?: RoleStatus; action: string; tech?: string }) {
  const toneClass =
    status?.tone === "alert"
      ? "text-alert"
      : status?.tone === "watch"
        ? "text-warn"
        : status?.tone === "ok"
          ? "text-phos"
          : "text-ink";
  return (
    <div className="space-y-0.5 rounded-lg border border-line px-3 py-2 text-xs leading-relaxed">
      <div className="flex gap-1.5">
        <span className="shrink-0 font-semibold text-ink-lo">问</span>
        <span className="text-ink-hi">{q}</span>
      </div>
      {status && (
        <div className="flex gap-1.5">
          <span className="shrink-0 font-semibold text-ink-lo">态</span>
          <span className={toneClass}>{status.text}</span>
        </div>
      )}
      <div className="flex gap-1.5">
        <span className="shrink-0 font-semibold text-ink-lo">做</span>
        <span className="text-ink">
          {action}
          {tech && (
            <span className="ml-1.5 cursor-help border-b border-dashed border-ink-lo/50 text-ink-lo" title={tech}>
              口径
            </span>
          )}
        </span>
      </div>
    </div>
  );
}

/** 空状态解释（批2 E，收窄在能力闸与 ④b shadow 两处）：为什么是 0 + 预计何时有值。 */
function EmptyWithWhy({ why, expect }: { why: string; expect: string }) {
  return (
    <div className="rounded-lg border border-line bg-panel-2 px-3 py-2 text-xs leading-relaxed text-ink-lo" data-testid="empty-why">
      <div className="text-ink">{why}</div>
      <div className="mt-0.5">{expect}</div>
    </div>
  );
}

/** sparkline 窗口标注（REVIEW §6.1：.out/.err 尾窗跨度差 ~35 倍，逐图标注防同期误读） */
function TrendCaption({ trends, note }: { trends: OpsTrends; note?: string }) {
  return (
    <span className="text-[11px] text-ink-lo">
      窗口 ≈{trends.trendWindowHours}h · .out 尾窗实测 ≈8h{note ? ` · ${note}` : ""}
    </span>
  );
}

/** 名词速查（批2 D）：高频术语一句话定义，不引入新术语。 */
const GLOSSARY: Array<[string, string]> = [
  ["L0", "原始对话流水——最底层存储，未经提炼"],
  ["L1", "从 L0 蒸馏出的事实条目，带唯一记忆锚点 id"],
  ["L2", "从 L1 归纳出的场景块（scene_blocks 下的 .md 文件，受字符帽约束）"],
  ["蒸馏", "LLM 把上一层压缩提炼进下一层的过程（L0→L1→L2）"],
  ["锚点", "L2 场景块引用 L1 事实行的 id（m_<时间戳>_<hash>），召回时回溯源的线索"],
  ["no-op", "一轮蒸馏跑完但 created/updated/deleted 全零——白烧一次 LLM 调用"],
  ["影子缓存", "只观测不真缓存：统计「若真做缓存能直接命中多少」（would_hit）"],
  ["帽", "单场景文件字符上限（content.length 口径，yaml sceneCharCap 可调），超帽写入被拒"],
  ["④⑤⑥⑦", "P1 能力闸编号：④捕获去重 ⑤v2格式落盘 ⑥失效标记 ⑦召回排序（默认 off）"],
];

/** 读取预算：per-run 读取量与 over 标记（task_id 归属，日志尾窗口） */
function ReadBudgetPanel({ ops, overRunStatus }: { ops: OpsL2; overRunStatus?: HealthLevel }) {
  const rb = ops.readBudget;
  const overPct = pct(rb.overRun, rb.events);
  const status: RoleStatus = overRunStatus
    ? overRunStatus === "watch"
      ? { text: "当前观察：近 24h over_run >50%，单轮超帽成常态", tone: "watch" }
      : { text: `当前正常：近 24h over_run 未过半（尾窗 ${overPct}）`, tone: "ok" }
    : { text: `尾窗 over_run ${overPct}（${rb.overRun}/${rb.events}）` };
  return (
    <div className="space-y-3 text-sm">
      <RoleBox
        q="L2 每轮要读多少、有没有超帽？"
        status={status}
        action="over_run 偏高 → 看下方任务表定位读放大来自哪条管线；结构性偏大（文件普遍偏大）＝选「压实 / 分段读」方案的依据。"
        tech="口径：read-budget 行的超帽标记——单文件 32K / 单轮 80K（over_file / over_run），当前只观测不拦截；卡值为尾窗全量，徽章与趋势为近 24h 口径"
      />
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Kpi label="读取事件" value={String(rb.events)} title="read-budget 行数（gateway.out 尾窗）" />
        <Kpi label="over_file" value={pct(rb.overFile, rb.events)} sub={`${rb.overFile}/${rb.events}`} title="单文件读取超帽标记占比" />
        {/* 徽章口径=computeHealth overRun 规则（近 24h 窗），卡值为尾窗全量——窗径不同、规则同源 */}
        <Kpi
          label="over_run"
          value={pct(rb.overRun, rb.events)}
          sub={`${rb.overRun}/${rb.events}`}
          status={overRunStatus}
          title="单轮读取超帽标记占比（徽章=近 24h 体检口径，卡值=尾窗全量）"
        />
        <Kpi label="任务数（task_id）" value={String(rb.byTask.length)} />
      </div>
      {ops.trends &&
        (() => {
          // 比率序列：小时桶里 readEvents>0 才有分母；轴=有读取的小时范围，
          // 中间缺桶（无读取行）=无数据不画点（expandHourly gap 模式）
          const readHours = ops.trends.buckets.filter((b) => b.readEvents > 0).map((b) => b.hour);
          if (readHours.length === 0) return null;
          const ratioOf = new Map(
            ops.trends.buckets.map((b) => [b.hour, b.readEvents > 0 ? b.overRun / b.readEvents : null]),
          );
          const slots = expandHourly(
            readHours[0]!,
            readHours[readHours.length - 1]!,
            (h) => ratioOf.get(h),
            "gap",
          );
          return (
            <div className="space-y-1">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-xs text-ink">over_run 每小时比例（缺桶=该小时无读取行，不画点）</span>
                <TrendCaption trends={ops.trends} />
              </div>
              <Sparkline
                slots={slots}
                className="text-warn"
                format={(v) => `${Math.round(v * 100)}%`}
                ariaLabel="over_run 每小时趋势"
                testId="spark-overrun"
              />
            </div>
          );
        })()}
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-left font-mono text-xs">
          <thead className="bg-panel-2 text-ink-lo">
            <tr>
              <th className="px-3 py-2">taskId</th>
              <th className="px-3 py-2 text-right">读取字符</th>
              <th className="px-3 py-2 text-right">次数</th>
            </tr>
          </thead>
          <tbody>
            {rb.byTask.map((t) => (
              <tr key={t.taskId} className="border-t border-line">
                <td className="break-all px-3 py-2">{t.taskId}</td>
                <td className="px-3 py-2 text-right tabular-nums">{t.chars.toLocaleString()}</td>
                <td className="px-3 py-2 text-right tabular-nums">{t.reads}</td>
              </tr>
            ))}
            {rb.byTask.length === 0 && (
              <tr>
                <td className="px-3 py-2 text-ink-lo" colSpan={3}>
                  当前窗口内无带 task_id 的读取行（旧格式行不计入分组）
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** 写侧帽拒绝：over_scene_char_cap 拒绝事件（C 方案硬帽） */
function CapRejectionPanel({ ops, capStatus }: { ops: OpsL2; capStatus?: HealthLevel }) {
  const cap = ops.capRejections;
  // 帽值消费 yaml 唯一事实源（服务端注入），不再把 32K 写死在文案里——
  // 否则「显示 32K、实际 300K」会误导帽值判断。
  const capChars = ops.caps?.sceneCharCap ?? 32_000;
  const capLabel = capChars >= 1000 ? `${Math.round(capChars / 1000)}K` : String(capChars);
  const rej24 = ops.trends?.capRejections24h;
  const status: RoleStatus = capStatus
    ? capStatus === "alert"
      ? { text: `当前异常：近 24h 拒绝 ${rej24 ?? cap.count} 次（写入被冻结）`, tone: "alert" }
      : { text: "当前正常：近 24h 无拒绝", tone: "ok" }
    : { text: `尾窗累计 ${cap.count} 次` };
  return (
    <div className="space-y-3 text-sm">
      <RoleBox
        q="有场景大到写不进去吗？"
        status={status}
        action="出现条目 → 下方流水定位文件，长期解法=拆分该场景或压实（各文件占比明细见「场景帽余量」页签）；长期为 0＝帽值宽松、无碍。"
        tech={`口径：写入/编辑后若超过 ${capLabel} 字符帽，直接拒绝落盘（数据不写、游标不动）——用于判断帽值定得合不合理`}
      />
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {/* 徽章口径=computeHealth capRejections 规则（近 24h 窗，防 12 天旧拒绝误报），卡值为尾窗全量 */}
        <Kpi
          label="拒绝次数"
          value={String(cap.count)}
          sub={`写入后像超 ${capLabel} 帽（不落盘）`}
          status={capStatus}
          title="写入/编辑后超帽直接拒绝落盘（数据不写、游标不动）"
        />
      </div>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-left font-mono text-xs">
          <thead className="bg-panel-2 text-ink-lo">
            <tr>
              <th className="px-3 py-2">时间</th>
              <th className="px-3 py-2">kind</th>
              <th className="px-3 py-2">path</th>
              <th className="px-3 py-2 text-right">chars/cap</th>
            </tr>
          </thead>
          <tbody>
            {cap.items.map((r) => (
              <tr key={`${r.at}-${r.kind}-${r.path}`} className="border-t border-line">
                <td className="px-3 py-2">{r.at.slice(5, 19)}</td>
                <td className="px-3 py-2">{r.kind}</td>
                <td className="break-all px-3 py-2">{r.path}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {r.chars.toLocaleString()} / {r.cap.toLocaleString()}
                </td>
              </tr>
            ))}
            {cap.items.length === 0 && (
              <tr>
                <td className="px-3 py-2 text-ink-lo" colSpan={4}>
                  当前日志窗口内无拒绝事件
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** no-op 门控：全零 diff 轮（只观测锚点 l2-noop-processed）+ L2 三元组 */
function NoopPanel({ ops, noopStatus }: { ops: OpsL2; noopStatus?: HealthLevel }) {
  const t = ops.trends;
  const status: RoleStatus = noopStatus
    ? noopStatus === "watch"
      ? { text: `当前观察：近 24h 空转占比 >50%（${t?.noop24h ?? "—"}/${t?.l2Runs24h ?? "—"} 轮）`, tone: "watch" }
      : t && t.l2Runs24h > 0
        ? { text: `当前正常：近 24h 空转占比 ${pct(t.noop24h, t.l2Runs24h)}（${t.noop24h}/${t.l2Runs24h} 轮）`, tone: "ok" }
        : { text: "当前正常：近 24h 空转占比未超观察线", tone: "ok" }
    : { text: `尾窗 no-op ${ops.noop.count} 次` };
  return (
    <div className="space-y-3 text-sm">
      <RoleBox
        q="L2 在空转白烧吗？"
        status={status}
        action="占比走高 → 检查场景数据是否重复喂入（同一对话反复触发抽取）；门控已在役（零 diff 且空输出 → 阻断游标），持续走高即回滚信号。"
        tech="口径：整轮跑完却无场景变更（created/updated/deleted 全零 diff）；runs=read-budget scene-extract 去重代理（三元组行无时间戳）；持续 >2.8% 基线即回滚信号"
      />
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Kpi label="L2 轮数（三元组）" value={String(ops.l2Triples.runs)} title="l2_scenes created/updated/deleted 三元组轮数（无时间戳，不做趋势）" />
        {/* 徽章口径=computeHealth noop 规则（近 24h err noop 行 ÷ read-budget 去重 task 数），卡值为三元组口径 */}
        <Kpi
          label="全零 diff（no-op）"
          value={String(ops.l2Triples.noop)}
          sub="门控锚点 WARN 同步落日志"
          status={noopStatus}
          title="整轮跑完无场景变更（created/updated/deleted 全 0）"
        />
        <Kpi label="no-op 锚点计数" value={String(ops.noop.count)} sub="l2-noop-processed WARN 行" title="l2-noop-processed WARN 行计数（.err 尾窗）" />
      </div>
      {t &&
        (() => {
          // 计数序列：noop 每小时轮数，缺桶补 0（该小时无 noop 行=0 次）。
          // 轴与 runs 分母同窗（批1 noopCutoff 对齐口径）：有 read 小时 → 轴从最早 read 小时起，
          // 更早的 noop 行不进图（无 runs 对照、计数会误导，REVIEW §6.1）；无 read 小时 → 退回 noop 自身范围。
          const readHours = t.buckets.filter((b) => b.readEvents > 0).map((b) => b.hour);
          const noopHours = new Map<string, number>();
          for (const it of ops.noop.items) {
            const h = `${it.at.slice(0, 13)}:00`;
            noopHours.set(h, (noopHours.get(h) ?? 0) + 1);
          }
          const noopKeys = [...noopHours.keys()].sort();
          const inWindow = readHours.length > 0 ? noopKeys.filter((k) => k >= readHours[0]!) : noopKeys;
          const start = readHours[0] ?? inWindow[0];
          if (!start) return null;
          const ends = [...(readHours.length > 0 ? [readHours[readHours.length - 1]!] : []), ...inWindow];
          const end = ends.reduce((a, b) => (b > a ? b : a));
          const countOf = new Map(inWindow.map((h) => [h, noopHours.get(h) ?? 0]));
          const slots = expandHourly(start, end, (h) => countOf.get(h), "zero");
          return (
            <div className="space-y-1">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-xs text-ink">no-op 轮每小时（轴与 runs 同窗对齐）</span>
                <TrendCaption trends={t} note="no-op 取最近 20 条锚点行 · runs=read-budget scene-extract 去重代理" />
              </div>
              <Sparkline
                slots={slots}
                className="text-warn"
                format={(v) => `${v} 轮`}
                ariaLabel="no-op 每小时趋势"
                testId="spark-noop"
              />
            </div>
          );
        })()}
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-left font-mono text-xs">
          <thead className="bg-panel-2 text-ink-lo">
            <tr>
              <th className="px-3 py-2">时间</th>
              <th className="px-3 py-2">instance</th>
            </tr>
          </thead>
          <tbody>
            {ops.noop.items.map((r) => (
              <tr key={r.at} className="border-t border-line">
                <td className="px-3 py-2">{r.at.slice(5, 19)}</td>
                <td className="px-3 py-2">{r.instance}</td>
              </tr>
            ))}
            {ops.noop.items.length === 0 && (
              <tr>
                <td className="px-3 py-2 text-ink-lo" colSpan={2}>
                  当前窗口内无全零 diff 轮（好现象）
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** 影子缓存：read-cache-metrics would-hit（决定真缓存是否值得做的上界） */
function ShadowCachePanel({ ops }: { ops: OpsL2 }) {
  const hitPct = pct(ops.cache.hits, ops.cache.events);
  const status: RoleStatus =
    ops.cache.events < 10
      ? { text: `无数据：事件 ${ops.cache.events} <10，命中率不可判（等更多读流量积累）` }
      : { text: `当前命中 ${hitPct}（${ops.cache.hits}/${ops.cache.events}）` };
  return (
    <div className="space-y-3 text-sm">
      <RoleBox
        q="做真缓存能省多少读？"
        status={status}
        action="命中率 <20% → 缓存收益有限，暂缓真缓存投入；高位稳定后再评估（本页只决定值不值得做，不做实现）。"
        tech="口径：影子读缓存只观测不真缓存——按 (归一化 key → 内容 sha1) 判 would-hit，同 key 内容变更即 miss（等价 edit/write 失效语义）；实际收益还需乘模型定向读命中率"
      />
      <div className="grid grid-cols-3 gap-2">
        <Kpi label="事件数" value={String(ops.cache.events)} title="read-cache-metrics 行数（.out 尾窗）" />
        <Kpi label="would_hit" value={hitPct} sub={`${ops.cache.hits}/${ops.cache.events}`} title="若真做缓存能直接命中的读请求占比（真缓存收益上界）" />
        <Kpi label="去重文件" value={String(ops.cache.distinctPaths)} />
      </div>
    </div>
  );
}

/** 锚点流失：现役 scene_blocks vs .backup 快照环的记忆锚点 id 集合 diff（2026-10-31 拍板④）。
 *  背景：10-30 实测在役自压把三大场景锚点行打掉 82~87% 且零 C 拒绝事件——帽只拦超帽写，
 *  拦不住帽下有损压缩；本面板让此类流失当日可见（lost>0 的行=该步发生过流失）。 */
function AnchorWatchPanel({ ops, lostStatus }: { ops: OpsL2; lostStatus?: HealthLevel }) {
  const aw = ops.anchors;
  const role = (
    <RoleBox
      q="记忆锚点有没有丢？"
      status={
        aw && !aw.empty && lostStatus
          ? lostStatus === "alert"
            ? { text: `当前异常：最近快照→现役丢失 ${aw.latestLost} 个锚点`, tone: "alert" }
            : { text: "当前正常：最近快照对比无流失", tone: "ok" }
          : undefined
      }
      action="lost>0 的行=该步发生过流失：回滚到丢失前快照或重跑蒸馏恢复，并检查该步是否发生帽下压缩。"
      tech="口径：L2 场景块引用 L1 的记忆锚点 id（m_<ts>_<hash>）唯一集合 diff（全 scope 聚合，多场景重复引用只计一次）；快照环 keep=10 封顶，更早的历史流失不可回溯；C 帽（over_scene_char_cap）只拦超帽写——帽下的有损压缩只能靠这里发现"
    />
  );
  if (!aw || aw.empty) {
    return (
      <div className="space-y-3 text-sm">
        {role}
        <div className="rounded-lg border border-line px-3 py-2 text-xs text-ink-lo">
          暂无数据：现役 scene_blocks 与快照目录均不存在（网关尚未产生 L2 数据）。
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-3 text-sm">
      {role}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Kpi label="现役唯一锚点" value={String(aw.current)} sub={`${aw.scenes} 个场景文件`} title="现役 scene_blocks 全 scope 聚合的唯一锚点 id 数（多场景重复引用只计一次）" />
        <Kpi
          label="最近快照→现役 丢失"
          value={String(aw.latestLost)}
          sub={aw.latestLost > 0 ? "⚠ 有流失" : "无流失"}
          status={lostStatus}
          title="最近一份快照与现役场景块的锚点 id 差集（lost>0=发生过流失）"
        />
        <Kpi label="最近快照→现役 新增" value={String(aw.latestGained)} />
        <Kpi label="快照轨迹份数" value={String(aw.track.length - 1)} sub="keep=10 封顶" />
      </div>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-left font-mono text-xs">
          <thead className="bg-panel-2 text-ink-lo">
            <tr>
              <th className="px-3 py-2">状态（旧→新）</th>
              <th className="px-3 py-2 text-right">唯一锚点</th>
              <th className="px-3 py-2 text-right">丢失</th>
              <th className="px-3 py-2 text-right">新增</th>
            </tr>
          </thead>
          <tbody>
            {aw.track.map((r) => (
              <tr key={r.name} className="border-t border-line">
                <td className="px-3 py-2">{r.name === "现役" ? <span className="text-phos">现役</span> : r.name}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.anchors.toLocaleString()}</td>
                <td className={`px-3 py-2 text-right tabular-nums ${r.lost > 0 ? "text-alert font-semibold" : "text-ink-lo"}`}>
                  {r.lost > 0 ? `−${r.lost}` : "0"}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-ink-lo">{r.gained > 0 ? `+${r.gained}` : "0"}</td>
              </tr>
            ))}
            {aw.track.length === 0 && (
              <tr>
                <td className="px-3 py-2 text-ink-lo" colSpan={4}>
                  无快照可比（快照环尚空）
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** 能力闸观测（2026-11-01）：P1 四闸（capture_dedup_shortcircuit / l2_supersede /
 *  l2_format_v2 / l2_recall_rank）锚点计数。四闸默认 off——off 时零日志行、此页读数恒 0，
 *  启用后才开始计数（读数=闸的实际效果面）。 */
function GatesPanel({ ops, failopenStatus }: { ops: OpsL2; failopenStatus?: HealthLevel }) {
  const g = ops.gates;
  const t = ops.trends;
  const gateBatches = t ? t.buckets.reduce((n, b) => n + b.captureGate, 0) : 0;
  const allZero =
    !g ||
    (g.captureShortcircuit.events === 0 && g.supersede.events === 0 && g.formatV2.events === 0 && g.recallRank.events === 0);
  const status: RoleStatus | undefined = failopenStatus
    ? failopenStatus === "watch"
      ? { text: `当前观察：④b judge 失败放行 ${t?.failopen24h ?? "—"} 次（影子模式无实害）`, tone: "watch" }
      : { text: "当前正常：近 24h 无 failopen", tone: "ok" }
    : undefined;
  return (
    <div className="space-y-3 text-sm">
      <RoleBox
        q="四个新能力闸真的生效了吗？"
        status={status}
        action="四闸默认 off——读数恒 0 是未启用、不是故障；启用后从下方读数看效果趋势，failopen 高频 → 评估 judge 降级或回滚。"
        tech="口径：gateway.out/.err 尾部窗口的 metric 锚点计数——④ 捕获去重：重复投递批次免蒸馏（matched=命中在案记忆）；⑤ 格式 v2：新写入按「要点/事实/活动」三层落盘；⑥ 显式失效：MERGE/替换打 [SUPERSEDED] 标记而非物理删除；⑦ 召回排序：按「热度×新近×相关×使用」多信号排序"
      />
      {allZero && (
        <EmptyWithWhy
          why="读数全 0 的原因：四闸（④⑤⑥⑦）默认 off——off 期间网关不产生任何闸日志行，此处恒 0 是「未启用」，不是故障。"
          expect="启用任一闸后，随首批命中流量开始出现数值；先启用、再回到本页看效果趋势。"
        />
      )}
      {g && (
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <Kpi
            label="④ 捕获去重短路"
            value={String(g.captureShortcircuit.events)}
            sub="批免蒸馏"
            title="重复投递的对话批次免蒸馏（matched=命中在案记忆）"
          />
          <Kpi
            label="⑥ 失效标记"
            value={String(g.supersede.events)}
            sub={`累计 ${g.supersede.lines} 行`}
            title="MERGE/替换打 [SUPERSEDED] 标记而非物理删除（锚点流失的机制性根治）"
          />
          <Kpi label="⑤ v2 格式写入" value={String(g.formatV2.events)} sub="次（三层落盘）" title="新写入按「要点/事实/活动」三层落盘" />
          <Kpi label="⑦ 多信号排序" value={String(g.recallRank.events)} sub="次导航渲染" title="导航按「热度×新近×相关×使用」多信号排序" />
        </div>
      )}
      {gateBatches === 0 && (
        <EmptyWithWhy
          why="④b 影子门控（mode=shadow）候选为 0 属正常：判定阈值 top≥0.78，上线首日随对话积累才会出现候选。"
          expect="候选出现后可在 gateway.out 的 capture_semantic_gate 行看到 top 值；failopen=judge 失败放行（影子模式无实害）。"
        />
      )}
    </div>
  );
}

/** 场景帽余量（批2 新页签，治理待办⑦）：scene_blocks 各文件离字符帽多远。
 *  数据=ops.sceneFiles（服务端 readSceneFiles，chars=content.length 与网关帽判定同源；
 *  目录读不到=null）。sceneCompaction（触发压实）尚未启用——「触发压实预警」是预警口径。 */
function SceneCapPanel({ ops, sceneRatioStatus }: { ops: OpsL2; sceneRatioStatus?: HealthLevel }) {
  const cap = ops.caps?.sceneCharCap ?? 32_000;
  const capLabel = cap >= 1000 ? `${Math.round(cap / 1000)}K` : String(cap);
  const rows = [...(ops.sceneFiles ?? [])].sort((a, b) => b.chars - a.chars);
  const worst = rows[0];
  const worstPct = worst ? `${(worst.ratio * 100).toFixed(1)}%` : "—";
  // 口径与体检观察线对齐（computeHealth sceneRatio：ratio>=0.7 → watch）
  const warnCount = rows.filter((r) => r.ratio >= 0.7).length;
  const interpret = !worst
    ? null
    : worst.ratio >= 0.9
      ? `最大文件 ${worst.name} 已达帽 ${worstPct}（≥90%）：建议优先压实或拆分该场景`
      : worst.ratio >= 0.7
        ? `最大文件 ${worst.name} ${worstPct}，已过观察线（70%），建议关注`
        : `最大文件 ${worst.name} ${worstPct}，帽余量充足`;
  const barClass = (ratio: number) => (ratio >= 0.9 ? "bg-alert" : ratio >= 0.7 ? "bg-warn" : "bg-phos/60");
  return (
    <div className="space-y-3 text-sm">
      <RoleBox
        q="各场景文件离字符帽还有多远？"
        status={
          sceneRatioStatus
            ? sceneRatioStatus === "watch"
              ? { text: "当前观察：最大文件已过帽的 70% 观察线", tone: "watch" }
              : { text: "当前正常：全部文件在观察线内", tone: "ok" }
            : undefined
        }
        action="过观察线（黄/红）→ 优先压实或拆分大场景；本页只预警——sceneCompaction（触发压实）尚未启用，不会自动压实。"
        tech={`口径：chars=content.length（UTF-16 码元，与网关帽判定同源）；帽=${capLabel}（yaml sceneCharCap）；占比=chars/帽；黄=≥70%、红=≥90%（同体检观察线）`}
      />
      {ops.sceneFiles === null && (
        <EmptyWithWhy
          why="目录不可读：scene_blocks 目录不存在或无权限（网关尚未产生 L2 场景数据）。"
          expect="网关跑过一轮 L2 蒸馏后，本页会列出各场景文件的帽占比。"
        />
      )}
      {ops.sceneFiles === undefined && (
        <EmptyWithWhy
          why="当前面板服务端未提供 sceneFiles 字段（旧版 /api/ops/l2）。"
          expect="升级面板服务端（观测台批 1 之后版本）后显示。"
        />
      )}
      {ops.sceneFiles && (
        <>
          <div className="grid grid-cols-3 gap-2">
            <Kpi label="场景文件数" value={String(rows.length)} title="现役 scene_blocks 下的 .md 文件数" />
            <Kpi
              label="最大文件占帽"
              value={worstPct}
              sub={worst?.name}
              status={sceneRatioStatus}
              title="占比最大文件的 chars/帽（黄=≥70%、红=≥90%，同体检观察线）"
            />
            <Kpi
              label="触发压实预警"
              value={String(warnCount)}
              sub="chars>帽×0.7（sceneCompaction 未启用，此为预警口径）"
              title="占帽已过 70% 观察线的文件数——压实能力未启用，仅预警不自动触发"
            />
          </div>
          <div className="space-y-1.5">
            {rows.map((r) => (
              <div key={r.name} className="text-xs" data-testid="scene-file-row">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="break-all text-ink">{r.name}</span>
                  <span className="shrink-0 font-mono text-ink-lo">
                    {r.chars.toLocaleString()} 字符 · {(Math.min(100, r.ratio * 100)).toFixed(1)}%
                  </span>
                </div>
                <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-panel-2">
                  <div
                    className={`h-full rounded-full ${barClass(r.ratio)}`}
                    style={{ width: `${Math.min(100, r.ratio * 100)}%` }}
                    data-testid="scene-bar"
                  />
                </div>
              </div>
            ))}
            {rows.length === 0 && (
              <div className="rounded-lg border border-line px-3 py-2 text-xs text-ink-lo">场景目录为空：尚无场景文件。</div>
            )}
          </div>
          {interpret && <div className="text-xs text-ink">{interpret}</div>}
        </>
      )}
    </div>
  );
}

/** issue #1 票3：L2 失败类别 → 中文标签（与后端 l2FailureCN 固定枚举同步，前端不 import 后端） */
const L2_KIND_LABEL: Record<string, string> = {
  connect_timeout: "厂商网络超时",
  l2_no_output: "LLM 返回空内容",
  l2_response_parse: "LLM 响应解析失败",
  l2_dead_letter: "锁冲突转死信",
  l2_unclassified: "未分类错误",
};

/** issue #1 票3：L2 蒸馏失败区——分类计数 + 最近样本中文说明（脱敏）。
 *  字段缺失时整体不渲染（守「既有 quota 分类区逐字不变」）；只渲染 redacted 与固定 cn 枚举，
 *  title/aria 不携带原文（防二次泄漏）。 */
export function L2DistillFailSection({ ops }: { ops: OpsL2 }) {
  const kinds = ops.l2FailureKinds24h;
  const samples = ops.l2FailureSamples;
  if (!kinds || !samples) return null; // 缺省不渲染（P2-1）
  const cats = Object.entries(kinds).sort((a, b) => b[1] - a[1]);
  return (
    <div data-testid="l2-distill-fail" className="space-y-2 rounded-lg border border-line p-3">
      <div className="font-semibold">L2 蒸馏失败（中文说明）</div>
      <div className="flex flex-wrap gap-2">
        {cats.map(([k, v]) => (
          <span key={k} data-testid={`l2-kind-${k}`} className="rounded bg-panel-2 px-2 py-1 text-xs">
            {L2_KIND_LABEL[k] ?? "未知类别"}: {v}
          </span>
        ))}
      </div>
      {samples.length > 0 && (
        <table className="w-full text-left font-mono text-xs">
          <thead className="bg-panel-2 text-ink-lo">
            <tr>
              <th className="px-2 py-1">时间</th>
              <th className="px-2 py-1">类别</th>
              <th className="px-2 py-1">影响</th>
              <th className="px-2 py-1">建议</th>
              <th className="px-2 py-1">原文片段（已脱敏）</th>
            </tr>
          </thead>
          <tbody>
            {samples.map((s, i) => (
              <tr key={i} className="border-t border-line">
                <td className="px-2 py-1">{s.at}</td>
                <td className="px-2 py-1">{s.cn.label}</td>
                <td className="px-2 py-1">{s.cn.impact}</td>
                <td className="px-2 py-1">{s.cn.advice}</td>
                <td className="px-2 py-1">{s.redacted}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** 快照与失败分类：L2 快照目录健康 + 供应商失败去重分类 */
function SnapshotFailPanel({
  ops,
  l2FailStatus,
  iterStatus,
}: {
  ops: OpsL2;
  l2FailStatus?: HealthLevel;
  iterStatus?: HealthLevel;
}) {
  const cats = Object.entries(ops.failures).sort((a, b) => b[1] - a[1]);
  const t = ops.trends;
  const levels = [l2FailStatus, iterStatus].filter(Boolean) as HealthLevel[];
  const worstLevel: HealthLevel | undefined =
    levels.length === 0 ? undefined : levels.includes("alert") ? "alert" : levels.includes("watch") ? "watch" : "ok";
  const status: RoleStatus | undefined =
    worstLevel === undefined
      ? undefined
      : worstLevel === "alert"
        ? { text: `当前异常：近 24h L2 失败 ${t?.l2Failures24h ?? "—"} 次（抽取轮报错或零输出）`, tone: "alert" }
        : worstLevel === "watch"
          ? { text: `当前观察：近 24h 撞顶 ${t?.iterationCapWarn24h ?? "—"} 次 / L2 失败 ${t?.l2Failures24h ?? "—"} 次`, tone: "watch" }
          : { text: "当前正常：近 24h 无 L2 失败、无迭代撞顶", tone: "ok" };
  return (
    <div className="space-y-3 text-sm">
      <RoleBox
        q="现在主要挂在哪类问题？"
        status={status}
        action="TOP 类别=配额/超时 → 查供应商配额与超时配置；撞顶多 → 该轮结果可能残缺；快照出问题时可人工回滚。"
        tech="口径：上半=L2 场景快照（每次写场景前自动备份到 .backup，keep=10 封顶）；下半=日志尾窗内失败按分钟+类别去重归类（配额/超时/上下文超长…）"
      />
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Kpi label="场景快照份数" value={String(ops.snapshots.sceneCount)} sub="keep=10 封顶" title="每次写场景前自动备份到 .backup 目录（keep=10 封顶）" />
        <Kpi label="profile_meta 份数" value={String(ops.snapshots.metaCount)} sub="persona/index/checkpoint" />
      </div>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-left font-mono text-xs">
          <thead className="bg-panel-2 text-ink-lo">
            <tr>
              <th className="px-3 py-2">失败类别</th>
              <th className="px-3 py-2 text-right">去重事件数</th>
            </tr>
          </thead>
          <tbody>
            {cats.map(([k, v]) => (
              <tr key={k} className="border-t border-line">
                <td className="px-3 py-2">{k}</td>
                <td className="px-3 py-2 text-right tabular-nums">{v}</td>
              </tr>
            ))}
            {cats.length === 0 && (
              <tr>
                <td className="px-3 py-2 text-ink-lo" colSpan={2}>
                  当前窗口内无失败事件
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <L2DistillFailSection ops={ops} />
    </div>
  );
}

export default function MemoryOpsPage({ active }: { active: boolean }) {
  const [tab, setTab] = useState<OpsTab>("蒸馏记录");
  const [ops, setOps] = useState<OpsL2 | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/ops/l2")
      .then((r) => r.json())
      .then((d) => {
        if (d.error) setErr(String(d.error));
        else {
          setOps(d as OpsL2);
          setErr(null);
        }
      })
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    if (active) load();
  }, [active, load]);

  // KPI 徽章状态：按 id 取体检关注项级别（单指标口径同 computeHealth，单一事实源）；
  // 服务端未下发 health（旧 API）→ undefined，徽章整体缺席、页面其余功能不受影响。
  const ruleStatus = (id: string): HealthLevel | undefined => {
    if (!ops?.health) return undefined;
    return ops.health.concerns.find((c) => c.id === id)?.level ?? "ok";
  };

  return (
    <div className="mx-auto max-w-6xl px-6 py-6">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <div className="text-lg font-semibold text-ink-hi">记忆观测台 · L2 治理指标</div>
          <div className="text-xs text-ink-lo">
            蒸馏记录与判定审计已迁入本页；治理指标=日志尾窗口解析（read-budget / 写侧帽 /
            no-op 门控 / 影子缓存）+ 场景快照态。数据源：gateway.out/.err + .backup 目录。
          </div>
        </div>
        <button
          onClick={load}
          className="rounded-md px-3 py-1 text-xs ring-1 ring-line text-ink hover:bg-panel-2"
        >
          ↻ 刷新
        </button>
      </div>

      {/* 名词速查（批2 D）：details/summary 折叠，默认收起 */}
      <details className="mb-4 rounded-lg border border-line bg-panel-1 px-3 py-2 text-xs text-ink-lo" data-testid="glossary">
        <summary className="cursor-pointer select-none text-ink hover:text-ink-hi">
          名词速查（L0/L1/L2 · 蒸馏 · 锚点 · no-op · 影子缓存 · 帽 · ④⑤⑥⑦）
        </summary>
        <dl className="mt-2 grid gap-x-6 gap-y-1.5 md:grid-cols-2">
          {GLOSSARY.map(([term, def]) => (
            <div key={term} className="flex gap-2">
              <dt className="shrink-0 font-semibold text-ink">{term}</dt>
              <dd>{def}</dd>
            </div>
          ))}
        </dl>
      </details>

      {err && (
        // 2026-11-05 精修：错误条统一全站配方 bg-alert-soft + ring-1 ring-alert/40（原 border-alert-soft
        // 是 10% alpha 描边、近乎不可见，属一次性实现漂移）
        <div className="mb-3 rounded-lg bg-alert-soft ring-1 ring-alert/40 px-3 py-2 text-sm text-alert">
          {err}
        </div>
      )}

      {ops?.health && <HealthStrip health={ops.health} onJump={setTab} />}

      {ops && (
        <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-4">
          <Kpi label="读取事件（窗口）" value={String(ops.readBudget.events)} title="gateway.out/.err 尾窗（各 2MB，跨度 ≈8h/12 天）内的 read-budget 行数" />
          <Kpi label="影子缓存命中" value={pct(ops.cache.hits, ops.cache.events)} title="would_hit 占比——若真做缓存能命中的读请求上界" />
          {/* 影子缓存/读取事件无 v2 规则口径 → 不加徽章（避免无口径的绿色噪音） */}
          <Kpi label="写侧帽拒绝" value={String(ops.capRejections.count)} status={ruleStatus("capRejections")} title="写入/编辑超帽被拒次数（不落盘；近 24h 口径见体检条）" />
          <Kpi
            label="L2 no-op 轮"
            value={String(ops.l2Triples.noop)}
            sub={`共 ${ops.l2Triples.runs} 轮`}
            status={ruleStatus("noop")}
            title="整轮无场景变更（全零 diff）的轮数"
          />
        </div>
      )}

      <div className="no-scrollbar flex items-center gap-1 border-b border-line overflow-x-auto">
        {TABS.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-2 text-sm font-medium -mb-px border-b-2 transition ${
              tab === t ? "border-phos text-phos" : "border-transparent text-ink-lo hover:text-ink-hi"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="mt-4">
        {tab === "蒸馏记录" && <RoundsTab />}
        {tab === "判定审计" && <DecisionAuditTab />}
        {tab === "读取预算" && ops && <ReadBudgetPanel ops={ops} overRunStatus={ruleStatus("overRun")} />}
        {tab === "写侧帽拒绝" && ops && <CapRejectionPanel ops={ops} capStatus={ruleStatus("capRejections")} />}
        {tab === "no-op 门控" && ops && <NoopPanel ops={ops} noopStatus={ruleStatus("noop")} />}
        {tab === "影子缓存" && ops && <ShadowCachePanel ops={ops} />}
        {tab === "锚点流失" && ops && <AnchorWatchPanel ops={ops} lostStatus={ruleStatus("anchorsLost")} />}
        {tab === "能力闸观测" && ops && <GatesPanel ops={ops} failopenStatus={ruleStatus("failopen")} />}
        {tab === "场景帽余量" && ops && <SceneCapPanel ops={ops} sceneRatioStatus={ruleStatus("sceneRatio")} />}
        {tab === "快照与失败分类" && ops && (
          <SnapshotFailPanel ops={ops} l2FailStatus={ruleStatus("l2Failures")} iterStatus={ruleStatus("iterationCap")} />
        )}
      </div>
    </div>
  );
}
