// 观测台批2（2026-11-04）：纯 SVG sparkline——零依赖（DESIGN §4：不引入图表库）。
// 数据模型=连续小时槽位数组：value=null 表示该槽无数据（不画点、连线在此断开）。
// 颜色走 currentColor（svg 挂 tailwind text-* 类），明暗主题自动跟随。

export interface SparkSlot {
  /** null=该小时无数据（缺桶）：不画点、不连线 */
  value: number | null;
  /** 悬浮说明（通常=小时键 "2026-11-03T16:00"） */
  label?: string;
}

/** 小时键步进："2026-11-03T22:00" → "2026-11-03T23:00"。
 *  用本地墙钟字段拼装、不用 toISOString——小时键是行时间戳的本地墙钟截断，
 *  走 UTC 序列化会把整条轴偏移时区。 */
export function nextHour(key: string): string {
  const d = new Date(`${key}:00`);
  if (Number.isNaN(d.getTime())) return key;
  d.setHours(d.getHours() + 1);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:00`;
}

/**
 * 稀疏小时键 → 连续小时槽位（批2「前端补零」）。
 * missing="zero"：计数型序列——该小时无行=0 次，如实画 0 点；
 * missing="gap"：比率型序列——该小时无分母=无数据，留空不画点（缺桶不画点）。
 * start>end（空窗）→ []。防御性上限 400 槽（.err 12 天尾窗 ≈288 小时）。
 */
export function expandHourly(
  start: string,
  end: string,
  valueOf: (hour: string) => number | null | undefined,
  missing: "zero" | "gap",
): SparkSlot[] {
  const slots: SparkSlot[] = [];
  if (!start || !end || start > end) return slots;
  for (let h = start; ; h = nextHour(h)) {
    const v = valueOf(h);
    slots.push({
      value: v === undefined || v === null ? (missing === "zero" ? 0 : null) : v,
      label: h,
    });
    if (h >= end || slots.length >= 400) break;
  }
  return slots;
}

/** 纯 SVG sparkline：非 null 槽画圆点、相邻非 null 槽连折线；null 槽留空档。 */
export function Sparkline({
  slots,
  height = 40,
  slot = 12,
  className = "text-phos",
  format = (v: number) => String(v),
  ariaLabel,
  testId,
}: {
  slots: SparkSlot[];
  /** 画布高（px） */
  height?: number;
  /** 每槽宽（px），总宽=槽数×slot */
  slot?: number;
  /** 颜色类（tailwind text-*，stroke/fill 走 currentColor） */
  className?: string;
  /** 圆点悬浮文案格式（如 "20%"、"2 轮"） */
  format?: (v: number) => string;
  ariaLabel?: string;
  testId?: string;
}) {
  const known = slots.filter((s): s is SparkSlot & { value: number } => s.value !== null);
  if (slots.length === 0 || known.length === 0) {
    return <div className="text-[11px] text-ink-lo">无数据</div>;
  }
  const max = Math.max(...known.map((s) => s.value));
  const top = max > 0 ? max : 1; // 全零序列也画（0 是有效读数）：scale 兜底 1
  const padY = 5;
  const w = slots.length * slot;
  const yOf = (v: number) => height - padY - (v / top) * (height - padY * 2);

  // 折线段：连续非 null 槽连成一段（≥2 点才有线）；null 槽断开；单点槽只画点
  const segs: string[] = [];
  const dots: Array<{ x: number; y: number; v: number; label?: string }> = [];
  let run: string[] = [];
  slots.forEach((s, i) => {
    const x = i * slot + slot / 2;
    if (s.value === null) {
      if (run.length > 1) segs.push(`M${run.join(" L")}`);
      run = [];
      return;
    }
    const y = yOf(s.value).toFixed(1);
    run.push(`${x} ${y}`);
    dots.push({ x, y: Number(y), v: s.value, label: s.label });
  });
  if (run.length > 1) segs.push(`M${run.join(" L")}`);

  return (
    <svg
      viewBox={`0 0 ${w} ${height}`}
      width={w}
      height={height}
      role="img"
      aria-label={ariaLabel}
      data-testid={testId}
      className={className}
    >
      <line x1={0} x2={w} y1={height - padY} y2={height - padY} className="stroke-line" strokeWidth={1} />
      {segs.length > 0 && <path d={segs.join(" ")} fill="none" stroke="currentColor" strokeWidth={1.5} />}
      {dots.map((d, i) => (
        <circle key={i} cx={d.x} cy={d.y} r={2.5} fill="currentColor">
          <title>{d.label ? `${d.label} · ${format(d.v)}` : format(d.v)}</title>
        </circle>
      ))}
    </svg>
  );
}
