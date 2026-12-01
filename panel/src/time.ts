// 全项目统一时间显示：北京时间（本机时区）+ 精确到秒，格式 YYYY-MM-DD HH:mm:ss。
// 接受 epoch ms 或 ISO 字符串（含 Z/时区偏移），非法输入返回空串。
export function fmtBj(input?: string | number): string {
  if (input === undefined || input === null || input === "") return "";
  const d = typeof input === "number" ? new Date(input) : new Date(input);
  if (isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * 从时间输入（ISO 字符串或 epoch ms）取「本机时区」年份；非法/空输入返回 undefined。
 * 用途：场景块/记录正文里不带年份的 UTC 批次标记（`10-23 06:21Z`）转北京时需要
 * 一个年份锚点（`utcMarkersToBj(text, yearOf(updated))`），避免跨年时月日归属出错。
 */
export function yearOf(input?: string | number): number | undefined {
  if (input === undefined || input === null || input === "") return undefined;
  const d = new Date(input);
  return isNaN(d.getTime()) ? undefined : d.getFullYear();
}
