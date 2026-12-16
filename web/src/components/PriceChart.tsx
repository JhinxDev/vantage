import { useState } from "react";
import { formatCurrency } from "../format";
import type { PriceSnapshot } from "../types";

interface PriceHistoryChartProps {
  snapshots: PriceSnapshot[];
  currency: string;
  median90d: number | null;
  atlPrice: number | null;
}

export function PriceHistoryChart({
  snapshots,
  currency,
  median90d,
  atlPrice,
}: PriceHistoryChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const valid = snapshots.filter((s) => s.effectivePrice !== null && s.effectivePrice > 0);

  if (valid.length === 0) {
    return (
      <div
        className="v-subcard flex h-52 items-center justify-center text-sm"
        style={{ color: "var(--text-muted)" }}
      >
        No historical price snapshots recorded yet.
      </div>
    );
  }

  const width = 680;
  const height = 220;
  const padLeft = 78;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 32;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const prices = valid.map((s) => s.effectivePrice as number);
  const allVals = [...prices];
  if (median90d !== null && median90d > 0) allVals.push(median90d);
  if (atlPrice !== null && atlPrice > 0) allVals.push(atlPrice);

  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals);
  const spread = Math.max(1, rawMax - rawMin);
  const yMin = Math.max(0, rawMin - spread * 0.12);
  const yMax = rawMax + spread * 0.12;
  const yRange = Math.max(1, yMax - yMin);

  const toX = (idx: number) =>
    valid.length === 1 ? padLeft + plotW / 2 : padLeft + (idx / (valid.length - 1)) * plotW;
  const toY = (val: number) => padTop + ((yMax - val) / yRange) * plotH;

  const points = valid.map((s, idx) => ({
    x: toX(idx),
    y: toY(s.effectivePrice as number),
    snapshot: s,
  }));

  const pathD = points
    .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(" ");

  const areaD =
    points.length > 1
      ? `${pathD} L ${points[points.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${points[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
      : "";

  const activePoint = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : points[points.length - 1];

  const yTicks = [yMax, yMin + yRange * 0.5, yMin];

  return (
    <div className="v-subcard p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-4" style={{ color: "var(--text-secondary)" }}>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-full" style={{ background: "var(--accent-primary)" }} />
            Effective Price
          </span>
          {median90d !== null && (
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <span className="inline-block h-0.5 w-3" style={{ background: "var(--amber)" }} />
              90d Median: {formatCurrency(median90d, currency)}
            </span>
          )}
          {atlPrice !== null && (
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <span className="inline-block h-0.5 w-3" style={{ background: "var(--emerald)" }} />
              All-Time Low: {formatCurrency(atlPrice, currency)}
            </span>
          )}
        </div>
        <div className="tabular-nums font-medium" style={{ color: "var(--text-primary)" }}>
          {formatCurrency(activePoint.snapshot.effectivePrice, currency)} ·{" "}
          <span style={{ color: "var(--text-secondary)" }}>
            {new Date(activePoint.snapshot.recordedAt).toLocaleDateString()}
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-52 w-full select-none"
        role="img"
        aria-label="Effective price history chart"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="priceAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#3B82F6" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#3B82F6" stopOpacity="0.0" />
          </linearGradient>
        </defs>

        {yTicks.map((tick, idx) => {
          const y = toY(tick);
          return (
            <g key={idx}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                stroke="var(--border-subtle)"
                strokeDasharray="3 4"
              />
              <text
                x={padLeft - 8}
                y={y + 4}
                textAnchor="end"
                fill="var(--text-muted)"
                fontSize="11"
                className="tabular-nums"
              >
                {formatCurrency(tick, currency)}
              </text>
            </g>
          );
        })}

        {median90d !== null && (
          <line
            x1={padLeft}
            x2={width - padRight}
            y1={toY(median90d)}
            y2={toY(median90d)}
            stroke="var(--amber)"
            strokeWidth="1.5"
            strokeDasharray="5 5"
          />
        )}

        {atlPrice !== null && (
          <line
            x1={padLeft}
            x2={width - padRight}
            y1={toY(atlPrice)}
            y2={toY(atlPrice)}
            stroke="var(--emerald)"
            strokeWidth="1.5"
            strokeDasharray="4 4"
          />
        )}

        {areaD && <path d={areaD} fill="url(#priceAreaGrad)" />}
        <path
          d={pathD}
          fill="none"
          stroke="var(--accent-primary)"
          strokeWidth="2.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {points.map((pt, idx) => (
          <g key={pt.snapshot.id}>
            <circle
              cx={pt.x}
              cy={pt.y}
              r={activePoint === pt ? 5 : 3}
              fill={activePoint === pt ? "#ffffff" : "var(--accent-primary)"}
              stroke="var(--accent-primary)"
              strokeWidth="2"
            />
            <rect
              x={Math.max(padLeft, pt.x - Math.max(12, plotW / Math.max(points.length * 2, 2)))}
              y={padTop}
              width={Math.max(24, plotW / Math.max(points.length, 1))}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(idx)}
            />
          </g>
        ))}

        <text
          x={padLeft}
          y={height - 8}
          fill="var(--text-muted)"
          fontSize="11"
          className="tabular-nums"
        >
          {new Date(valid[0].recordedAt).toLocaleDateString()}
        </text>
        <text
          x={width - padRight}
          y={height - 8}
          textAnchor="end"
          fill="var(--text-muted)"
          fontSize="11"
          className="tabular-nums"
        >
          {new Date(valid[valid.length - 1].recordedAt).toLocaleDateString()}
        </text>
      </svg>
    </div>
  );
}

interface CartValueChartProps {
  series: Array<{ date: string; total: number; itemCount: number }>;
  currency: string;
}

export function CartValueChart({ series, currency }: CartValueChartProps) {
  if (series.length === 0) {
    return (
      <div
        className="v-subcard flex h-56 items-center justify-center px-4 text-center text-sm"
        style={{ color: "var(--text-muted)" }}
      >
        Sync your Amazon Cart with the companion extension to track total cart value over time.
      </div>
    );
  }

  const width = 560;
  const height = 210;
  const padLeft = 78;
  const padRight = 16;
  const padTop = 16;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const totals = series.map((d) => d.total);
  const rawMin = Math.min(...totals);
  const rawMax = Math.max(...totals);
  const spread = Math.max(5, rawMax - rawMin);
  const yMin = Math.max(0, rawMin - spread * 0.15);
  const yMax = rawMax + spread * 0.15;
  const yRange = Math.max(1, yMax - yMin);

  const toX = (idx: number) =>
    series.length === 1 ? padLeft + plotW / 2 : padLeft + (idx / (series.length - 1)) * plotW;
  const toY = (val: number) => padTop + ((yMax - val) / yRange) * plotH;

  const pts = series.map((d, idx) => ({ x: toX(idx), y: toY(d.total), ...d }));
  const pathD = pts
    .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(" ");
  const areaD =
    pts.length > 1
      ? `${pathD} L ${pts[pts.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
      : "";

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-56 w-full select-none"
      role="img"
      aria-label="Cart value over time chart"
    >
      <defs>
        <linearGradient id="cartAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#10B981" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#10B981" stopOpacity="0.0" />
        </linearGradient>
      </defs>

      {[yMax, yMin + yRange * 0.5, yMin].map((tick, idx) => (
        <g key={idx}>
          <line
            x1={padLeft}
            x2={width - padRight}
            y1={toY(tick)}
            y2={toY(tick)}
            stroke="var(--border-subtle)"
            strokeDasharray="3 4"
          />
          <text
            x={padLeft - 8}
            y={toY(tick) + 4}
            textAnchor="end"
            fill="var(--text-muted)"
            fontSize="11"
            className="tabular-nums"
          >
            {formatCurrency(tick, currency)}
          </text>
        </g>
      ))}

      {areaD && <path d={areaD} fill="url(#cartAreaGrad)" />}
      <path
        d={pathD}
        fill="none"
        stroke="var(--emerald)"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {pts.map((pt) => (
        <circle
          key={pt.date}
          cx={pt.x}
          cy={pt.y}
          r="3.5"
          fill="#ffffff"
          stroke="var(--emerald)"
          strokeWidth="2"
        />
      ))}

      <text x={padLeft} y={height - 8} fill="var(--text-muted)" fontSize="11" className="tabular-nums">
        {series[0].date}
      </text>
      <text
        x={width - padRight}
        y={height - 8}
        textAnchor="end"
        fill="var(--text-muted)"
        fontSize="11"
        className="tabular-nums"
      >
        {series[series.length - 1].date}
      </text>
    </svg>
  );
}
