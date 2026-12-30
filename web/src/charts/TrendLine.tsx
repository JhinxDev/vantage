import { money, plural } from "../lib/format";
import type { TrendPoint } from "../types";

/** Price line of one row. It carries no axis, so the numbers beside it have to say the rest. */
export function TrendLine({
  trend,
  currency,
  width = 96,
  height = 28,
}: {
  trend: TrendPoint[] | undefined;
  currency: string;
  width?: number;
  height?: number;
}) {
  if (!trend || trend.length < 2) return <span className="text-sm text-ink-3">First price only</span>;
  const prices = trend.map((point) => point.p);
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  const start = Date.parse(trend[0].t);
  const end = Math.max(Date.parse(trend[trend.length - 1].t), start + 1);
  const x = (iso: string) => 2 + ((Date.parse(iso) - start) / (end - start)) * (width - 8);
  const y = (price: number) => (high === low ? height / 2 : 4 + ((high - price) / (high - low)) * (height - 8));
  let path = `M${x(trend[0].t).toFixed(1)} ${y(trend[0].p).toFixed(1)}`;
  for (const point of trend.slice(1)) path += `H${x(point.t).toFixed(1)}V${y(point.p).toFixed(1)}`;
  const last = trend[trend.length - 1];
  const days = Math.max(1, Math.round((end - start) / 86_400_000));
  const text =
    high === low
      ? `Steady at ${money(low, currency)} for ${plural(days, "day")}`
      : `Between ${money(low, currency)} and ${money(high, currency)} in ${plural(days, "day")}`;
  return (
    <svg width={width} height={height} role="img" aria-label={text} className="block">
      <title>{text}</title>
      <path d={path} fill="none" stroke={high === low ? "var(--ink-3)" : "var(--line)"} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(last.t)} cy={y(last.p)} r={3} fill={high === low ? "var(--ink-3)" : "var(--line)"} />
    </svg>
  );
}
