import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { LayerEditModal } from "./LayerEditModal.js";
import { levelTag } from "./lib/thinking.js";
import type { PanelTab } from "./DataTabs.js";
import { fmtBj } from "./time.js";

interface LayerInfo {
  model: string;
  maxTokens: number;
  disableThinking: boolean;
  thinkingLevel?: string;
}

/** /api/overview 的 pipeline 实况统计（T20 后端契约） */
export interface PipelineStats {
  l0Count: number | null;
  l1Count: number | null;
  l2Count: number;
  /** 只读归档文件数（-archive.md），不计入 l2Count/sceneMax（2026-11-19 归档计数补丁） */
  l2ArchiveCount?: number;
  sceneMax: number;
  l3UpdatedAt: string | null;
}

// ── Signature：蒸馏管线活地图（L0→L1→L2→L3）──
// 每个节点吸收该层实况数字（条数/更新时间），点击节点直达对应数据 Tab；
// 右上 ✎ 为独立点击目标（不冒泡），仅 L1/L2/L3 可打开层级参数编辑。
// 实况数字缺失时优雅占位（…"），不显示 NaN/undefined。
// reduced-motion 下数据点静止（CSS 层已处理）。
export default function PipelineFlow({
  lastDistill,
  stats,
  onJump,
}: {
  lastDistill?: { extracted: number; at: string } | null;
  stats?: PipelineStats | null;
  onJump?: (tab: PanelTab) => void;
}) {
  const [layers, setLayers] = useState<{ l1: LayerInfo; l2: LayerInfo; l3: LayerInfo } | null>(null);
  const [editing, setEditing] = useState<"l1" | "l2" | "l3" | null>(null);

  function reload() {
    fetch("/api/config")
      .then((r) => r.json())
      .then((d) => d.layers && setLayers(d.layers))
      .catch(() => setLayers(null));
  }

  useEffect(() => {
    reload();
  }, []);

  const count = (v: number | null | undefined) => (v === null || v === undefined ? "…" : String(v));
  const l3Time = stats?.l3UpdatedAt ? fmtBj(stats.l3UpdatedAt).slice(11) : "…";
  // 参数两行拆分（模型 / 思考·maxTokens）：154px 节点内完整显示不截断
  const paramsModel = (l: LayerInfo | undefined) => l?.model ?? "";
  const paramsRest = (l: LayerInfo | undefined) => (l ? `思考${levelTag(l)} · ${l.maxTokens}` : "");

  const nodes = [
    { key: "L0", label: "原始对话", tab: "L0 对话" as PanelTab, stat: count(stats?.l0Count), unit: "条", model: "", rest: "", editable: false },
    { key: "L1", label: "原子记忆", tab: "L1 记录" as PanelTab, stat: count(stats?.l1Count), unit: "条", model: paramsModel(layers?.l1), rest: paramsRest(layers?.l1), editable: true },
    (() => {
      // 场景数逼近 maxScenes 预警（触及即强制 MERGE、新主题无法建档）
      const l2 = stats?.l2Count;
      const max = stats?.sceneMax ?? 15;
      const near = l2 != null && l2 >= max - 2;
      const atCap = l2 != null && l2 >= max;
      // 只读归档（-archive.md）不计入 maxScenes（2026-11-19 事故：曾按全部 .md 计数
      // → 36/24 假性「已满」）。有归档时在单位位标注「块·归档N」，避免被误读为总量。
      const arch = stats?.l2ArchiveCount ?? 0;
      return {
        key: "L2", label: "场景块", tab: "L2 场景块" as PanelTab,
        stat: l2 == null ? "…" : `${l2}/${max}`,
        // 状态/归档说明较长（如「临近上限·归档16」），与 22/24 同行会被 154px 节点挤断成两截——
        // 单独占一行显示（2026-11-20 用户要求），其余层 unit（条）仍跟在数字后保持原样。
        unitBelow: true,
        unit: (atCap ? "已满" : near ? "临近上限" : "块") + (arch > 0 ? `·归档${arch}` : ""),
        tone: atCap ? "alert" : near ? "warn" : undefined,
        model: paramsModel(layers?.l2), rest: paramsRest(layers?.l2), editable: true,
      };
    })(),
    { key: "L3", label: "画像", tab: "L3 画像" as PanelTab, stat: l3Time, unit: "", model: paramsModel(layers?.l3), rest: paramsRest(layers?.l3), editable: true },
  ];

  return (
    <div className="rounded-lg bg-panel ring-1 ring-line p-4">
      <div className="flex items-center justify-between mb-3">
        <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo">Distillation Pipeline</span>
        <span className="flex items-center gap-3">
          {lastDistill && <span className="font-mono text-[10px] text-phos">最近 +{lastDistill.extracted} 记忆</span>}
          <span className="font-mono text-[10px] text-ink-lo hidden sm:inline">点击节点直达明细 · ✎ 编辑该层参数</span>
        </span>
      </div>
      {/* 滚动容器：内层 w-max + mx-auto——超宽时 auto margin 退化为 0 左对齐（L0 不被
          居中裁掉且左侧可滚达），够宽时仍居中；曾用 justify-center，超宽时两端被裁、
          左侧溢出不可达导致 L0 节点消失（2026-10-30 用户截图复现于 700-1100px 视口） */}
      <div className="relative px-4 overflow-x-auto">
        <div className="flex items-stretch w-max mx-auto">
          {nodes.map((n, i) => (
          <div key={n.key} className="flex items-stretch">
            {/* 2026-11-05 精修：去掉零偏移彩色光晕（craft-floor 禁 zero-offset halo）——
                hover 反馈收进 ring 词汇（加深到 ring-phos），与全站卡片 hover 同语言 */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => onJump?.(n.tab)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onJump?.(n.tab);
                }
              }}
              title={`查看 ${n.tab}`}
              className={`relative w-[154px] rounded-lg ring-1 ring-phos/40 bg-panel-2 px-3 py-2 text-left cursor-pointer transition-shadow hover:ring-phos focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-phos ${
                n.editable ? "" : "ring-phos/30"
              }`}
            >
              {n.editable && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditing(n.key.toLowerCase() as "l1" | "l2" | "l3");
                  }}
                  className="absolute right-2 top-2 text-[11px] text-ink-lo hover:text-phos"
                  title={`编辑 ${n.key} 层参数（模型/思考/maxTokens）`}
                >
                  ✎
                </button>
              )}
              <div className="font-mono text-[11px] tracking-widest text-phos">{n.key}</div>
              <div className="mt-0.5 text-sm font-medium text-ink-hi truncate">{n.label}</div>
              <div className={`mt-1 font-mono text-lg font-semibold leading-none tabular-nums ${(n as { tone?: string }).tone === "alert" ? "text-alert" : (n as { tone?: string }).tone === "warn" ? "text-warn" : "text-ink-hi"}`} title={n.stat !== "…" ? n.stat : undefined}>
                {n.stat}
                {n.unit && !(n as { unitBelow?: boolean }).unitBelow && <span className="ml-1 text-[11px] font-normal text-ink-lo">{n.unit}</span>}
              </div>
              {/* L2 状态/归档说明单独一行（2026-11-20 用户要求：不跟着 24 被挤断） */}
              {n.unit && (n as { unitBelow?: boolean }).unitBelow && (
                <div className="mt-1 text-[11px] font-normal text-ink-lo leading-tight">{(n as { unit: string }).unit}</div>
              )}
              {n.model && (
                <div className="mt-1 font-mono text-[10px] text-ink-lo truncate" title={n.model}>
                  {n.model}
                </div>
              )}
              {n.rest && <div className="font-mono text-[10px] text-ink-lo">{n.rest}</div>}
            </div>
            {i < nodes.length - 1 && (
              <div className="relative w-16 shrink-0 self-center h-px bg-line overflow-visible" aria-hidden>
                <span className="flow-dot absolute top-1/2 -translate-y-1/2 w-1 h-1 rounded-full bg-phos" style={{ animationDelay: `${i * 0.45}s` }} />
              </div>
            )}
            </div>
          ))}
        </div>
      </div>
      {editing &&
        createPortal(
          <LayerEditModal
            layer={editing}
            current={layers?.[editing]}
            onClose={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              reload();
            }}
          />,
          document.body,
        )}
    </div>
  );
}
