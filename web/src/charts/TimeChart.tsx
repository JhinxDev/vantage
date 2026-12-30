import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { dateTime, money, shortDate } from "../lib/format";
import { niceTicks, timeTicks, valueDomain } from "./scale";

export interface ChartPoint {
  /** Milliseconds since 1970. */
  t: number;
  v: number;
}

export interface ReferenceLine {
  value: number;
  label: string;
}

interface TimeChartProps {
  points: ChartPoint[];
  currency: string;
  /** Spoken summary of what the line shows. */
  label: string;
  references?: ReferenceLine[];
  /** Prices hold until they change, so they are drawn as steps. */
  step?: boolean;
  height?: number;
  /** Right edge of the time axis. Defaults to the last point. */
  until?: number;
  /** Shows the time of day in the tooltip. */
  withTime?: boolean;
}

const PAD = { top: 14, right: 12, bottom: 24, left: 58 };

export function TimeChart({
  points,
  currency,
  label,
  references = [],
  step,
  height = 220,
  until,
  withTime,
}: TimeChartProps) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => setActive(null), [points]);

  const geometry = useMemo(() => {
    if (width === 0 || points.length === 0) return null;
    const start = points[0].t;
    const end = Math.max(until ?? 0, points[points.length - 1].t, start + 3_600_000);
    const [low, high] = valueDomain([...points.map((point) => point.v), ...references.map((line) => line.value)]);
    const plotWidth = width - PAD.left - PAD.right;
    const plotHeight = height - PAD.top - PAD.bottom;
    const x = (t: number) => PAD.left + ((t - start) / (end - start)) * plotWidth;
    const y = (v: number) => PAD.top + ((high - v) / (high - low)) * plotHeight;

    let path = "";
    points.forEach((point, index) => {
      if (index === 0) path += `M${x(point.t).toFixed(1)} ${y(point.v).toFixed(1)}`;
      else if (step) path += `H${x(point.t).toFixed(1)}V${y(point.v).toFixed(1)}`;
      else path += `L${x(point.t).toFixed(1)} ${y(point.v).toFixed(1)}`;
    });
    if (step) path += `H${x(end).toFixed(1)}`;

    const yTicks = niceTicks(low, high);
    const digits = yTicks.every((tick) => Number.isInteger(tick)) ? 0 : 2;
    return { start, end, x, y, path, yTicks, digits, xTicks: timeTicks(start, end, Math.max(2, Math.floor(plotWidth / 90))) };
  }, [points, references, width, height, step, until]);

  function pick(event: PointerEvent<SVGSVGElement>) {
    if (!geometry) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const position = event.clientX - rect.left;
    let best = 0;
    points.forEach((point, index) => {
      if (step ? geometry.x(point.t) <= position + 2 : Math.abs(geometry.x(point.t) - position) < Math.abs(geometry.x(points[best].t) - position)) {
        best = index;
      }
    });
    setActive(best);
  }

  function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const from = active ?? points.length - 1;
    setActive(Math.max(0, Math.min(points.length - 1, from + (event.key === "ArrowLeft" ? -1 : 1))));
  }

  const current = active !== null ? points[active] : null;
  const last = points[points.length - 1];

  return (
    <div ref={box} className="relative w-full" style={{ height }}>
      {geometry && last ? (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={label}
          tabIndex={0}
          className="block touch-pan-y rounded-lg"
          onPointerMove={pick}
          onPointerDown={pick}
          onPointerLeave={() => setActive(null)}
          onBlur={() => setActive(null)}
          onKeyDown={onKeyDown}
        >
          {geometry.yTicks.map((tick) => (
            <g key={tick}>
              <line x1={PAD.left} x2={width - PAD.right} y1={geometry.y(tick)} y2={geometry.y(tick)} stroke="var(--stroke)" />
              <text x={PAD.left - 10} y={geometry.y(tick) + 4} textAnchor="end" fontSize={12} fill="var(--ink-3)">
                {money(tick, currency, geometry.digits)}
              </text>
            </g>
          ))}
          {geometry.xTicks.map((tick, index) => {
            const x = geometry.x(tick);
            const edge = x < PAD.left + 24 ? "start" : x > width - PAD.right - 24 ? "end" : "middle";
            return (
              <text key={`${tick}-${index}`} x={x} y={height - 6} textAnchor={edge} fontSize={12} fill="var(--ink-3)">
                {shortDate(tick)}
              </text>
            );
          })}
          {references.map((line, index) => (
            <line
              key={line.label}
              x1={PAD.left}
              x2={width - PAD.right}
              y1={geometry.y(line.value)}
              y2={geometry.y(line.value)}
              stroke="var(--ink-3)"
              strokeWidth={1}
              strokeDasharray={index === 0 ? "6 4" : "2 4"}
            />
          ))}
          <path d={geometry.path} fill="none" stroke="var(--line)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {references.map((line, index) => {
            const y = geometry.y(line.value);
            const crowded = references.some((other, at) => at < index && Math.abs(geometry.y(other.value) - y) < 18);
            return (
              <text
                key={line.label}
                x={width - PAD.right - 14}
                y={crowded ? y + 15 : y - 6}
                textAnchor="end"
                fontSize={12}
                fill="var(--ink-2)"
                stroke="var(--surface)"
                strokeWidth={5}
                paintOrder="stroke"
              >
                {line.label}
              </text>
            );
          })}
          {current ? (
            <g>
              <line
                x1={geometry.x(current.t)}
                x2={geometry.x(current.t)}
                y1={PAD.top}
                y2={height - PAD.bottom}
                stroke="var(--stroke-strong)"
              />
              <circle cx={geometry.x(current.t)} cy={geometry.y(current.v)} r={5} fill="var(--line)" stroke="var(--surface)" strokeWidth={2} />
            </g>
          ) : (
            <circle
              cx={step ? geometry.x(geometry.end) : geometry.x(last.t)}
              cy={geometry.y(last.v)}
              r={4.5}
              fill="var(--line)"
              stroke="var(--surface)"
              strokeWidth={2}
            />
          )}
        </svg>
      ) : null}
      {geometry && current ? (
        <div
          role="status"
          className="pointer-events-none absolute top-1 z-10 rounded-lg bg-raised px-2.5 py-1.5 text-sm whitespace-nowrap shadow-(--lift)"
          style={
            geometry.x(current.t) > width / 2
              ? { right: width - geometry.x(current.t) + 12 }
              : { left: geometry.x(current.t) + 12 }
          }
        >
          <span className="font-semibold text-ink">{money(current.v, currency)}</span>
          <span className="ml-2 text-ink-2">
            {withTime ? dateTime(new Date(current.t).toISOString()) : shortDate(current.t)}
          </span>
        </div>
      ) : null}
    </div>
  );
}
