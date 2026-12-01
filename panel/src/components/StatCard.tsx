import { toneRing } from "../lib/tone.js";

// 仪器读数卡片：mono 大数字 + 铭牌 eyebrow + 状态 ring；可点击直达明细
export function StatCard({
  eyebrow,
  value,
  unit,
  sub,
  tone = "neutral",
  hint,
  onClick,
  clickHint,
}: {
  eyebrow: string;
  value: string;
  unit?: string;
  sub?: string;
  tone?: "good" | "bad" | "neutral";
  hint?: string;
  onClick?: () => void;
  clickHint?: string;
}) {
  const clickable = !!onClick;
  const valueColor = tone === "good" ? "text-phos" : tone === "bad" ? "text-alert" : "text-ink-hi";
  return (
    <button
      onClick={onClick}
      disabled={!clickable}
      className={`text-left rounded-lg bg-panel ring-1 ${toneRing(tone)} p-4 fx-rise ${
        clickable ? "hover:ring-phos/40 cursor-pointer" : "cursor-default"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo truncate">{eyebrow}</div>
        {clickable && <div className="font-mono text-[10px] text-phos shrink-0">{clickHint ?? "→"}</div>}
      </div>
      <div className={`mt-3 font-mono text-[28px] leading-none font-semibold tabular-nums ${valueColor}`}>
        {value}
        {unit && <span className="ml-1.5 text-sm font-normal text-ink-lo">{unit}</span>}
      </div>
      {sub && <div className="mt-1.5 text-sm text-ink truncate">{sub}</div>}
      {hint && <div className="mt-1 font-mono text-[11px] text-ink-lo truncate">{hint}</div>}
    </button>
  );
}

