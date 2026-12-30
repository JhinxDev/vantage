import { ArrowDown, ArrowUp, CircleAlert, ImageOff, Info, type LucideIcon, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { dateTime, money, percent, timeAgo } from "../lib/format";
import type { DealTier, PriceStatus } from "../types";
import { TIER_LABEL } from "../lib/format";
import { cx } from "./cx";

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <h1 className="text-xl font-semibold tracking-[-0.015em]">{title}</h1>
      {children ? <div className="flex flex-wrap items-center gap-2">{children}</div> : null}
    </header>
  );
}

/** A surface with an optional title row. Never put one inside another. */
export function Panel({
  title,
  action,
  children,
  className,
  flush,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Lets rows run to the edges of the surface. */
  flush?: boolean;
}) {
  return (
    <section className={cx("panel min-w-0", className)}>
      {title || action ? (
        <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 pt-3.5 pb-2 md:px-5">
          {title ? <h2 className="text-lg font-semibold tracking-[-0.01em]">{title}</h2> : <span />}
          {action}
        </div>
      ) : null}
      <div className={cx(flush ? "pb-2" : "px-4 pb-4 md:px-5 md:pb-5", !title && !action && !flush && "pt-4 md:pt-5")}>
        {children}
      </div>
    </section>
  );
}

type TagTone = "neutral" | "accent" | "good" | "warn" | "bad";

const TAG_TONES: Record<TagTone, string> = {
  neutral: "bg-raised text-ink-2",
  accent: "bg-accent-soft text-accent-ink",
  good: "bg-good-soft text-good",
  warn: "bg-warn-soft text-warn",
  bad: "bg-bad-soft text-bad",
};

export function Tag({ tone = "neutral", icon: Icon, children }: { tone?: TagTone; icon?: LucideIcon; children: ReactNode }) {
  return (
    <span
      className={cx(
        "inline-flex h-5.5 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium whitespace-nowrap",
        TAG_TONES[tone],
      )}
    >
      {Icon ? <Icon size={13} aria-hidden /> : null}
      {children}
    </span>
  );
}

const TIER_TONE: Record<DealTier, TagTone> = {
  steal: "good",
  strong: "accent",
  watch: "neutral",
  mediocre: "neutral",
  unknown: "neutral",
};

export function TierTag({ tier }: { tier: DealTier }) {
  return <Tag tone={TIER_TONE[tier]}>{TIER_LABEL[tier]}</Tag>;
}

/** One message above the content it concerns: what happened, then what to do. */
export function Notice({
  tone = "info",
  title,
  children,
  actions,
}: {
  tone?: "info" | "warn" | "bad";
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  const Icon = tone === "info" ? Info : tone === "warn" ? TriangleAlert : CircleAlert;
  return (
    <div
      role={tone === "bad" ? "alert" : "status"}
      className={cx(
        "flex flex-wrap items-center gap-x-6 gap-y-3 rounded-[14px] px-4 py-3.5 md:px-5",
        tone === "info" ? "bg-surface" : tone === "warn" ? "bg-warn-soft" : "bg-bad-soft",
      )}
    >
      <div className="flex min-w-0 flex-1 basis-80 gap-3">
        <Icon
          size={18}
          aria-hidden
          className={cx("mt-px shrink-0", tone === "info" ? "text-accent-ink" : tone === "warn" ? "text-warn" : "text-bad")}
        />
        <div className="min-w-0">
          <p className="font-medium text-ink">{title}</p>
          {children ? <div className="mt-0.5 max-w-[72ch] text-sm text-ink-2">{children}</div> : null}
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** Says what will appear here and offers the step that fills it. */
export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1 py-2">
      <p className="font-medium text-ink">{title}</p>
      {children ? <div className="max-w-[62ch] text-sm text-ink-2">{children}</div> : null}
      {action ? <div className="mt-3 flex flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx("skeleton", className)} />;
}

export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-3 px-4 py-2 md:px-5" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3">
          <Skeleton className="size-11 rounded-lg" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-3/5" />
            <Skeleton className="h-3 w-2/5" />
          </div>
          <Skeleton className="h-4 w-16" />
        </div>
      ))}
    </div>
  );
}

export function LoadError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  return (
    <Notice
      tone="bad"
      title="This could not be loaded"
      actions={
        <button
          type="button"
          onClick={onRetry}
          className="h-9 rounded-lg bg-raised px-3.5 font-medium text-ink transition-colors hover:bg-hover"
        >
          Try again
        </button>
      }
    >
      {error.message}
    </Notice>
  );
}

const IMAGE_SIZE = { sm: "size-9 rounded-md", md: "size-11 rounded-lg", lg: "size-24 rounded-xl max-sm:size-18" } as const;

/** Shop photos come on white, so they sit on a white tile in both themes. */
export function ProductImage({ src, size = "md" }: { src: string | null; size?: keyof typeof IMAGE_SIZE }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (!src || failed) {
    return (
      <span className={cx("grid shrink-0 place-items-center bg-raised text-ink-3", IMAGE_SIZE[size])}>
        <ImageOff size={size === "lg" ? 24 : 16} aria-hidden />
      </span>
    );
  }
  return (
    <span className={cx("shrink-0 overflow-hidden bg-white p-0.5", IMAGE_SIZE[size])}>
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="size-full object-contain"
      />
    </span>
  );
}

/** Difference in money and percent. Down is good news here, so it is green. */
export function Change({ from, to, currency, compact }: { from: number; to: number; currency: string; compact?: boolean }) {
  const diff = to - from;
  if (Math.abs(diff) < 0.005) return <span className="text-ink-3">No change</span>;
  const down = diff < 0;
  const Icon = down ? ArrowDown : ArrowUp;
  return (
    <span className={cx("inline-flex items-center gap-1 whitespace-nowrap", down ? "text-good" : "text-bad")}>
      <Icon size={14} aria-hidden />
      <span className="sr-only">{down ? "Down" : "Up"}</span>
      {money(Math.abs(diff), currency)}
      {compact ? null : <span>({percent((diff / from) * 100, Math.abs(diff / from) < 0.1 ? 1 : 0)})</span>}
    </span>
  );
}

export function TimeAgo({ iso, className }: { iso: string | null | undefined; className?: string }) {
  if (!iso) return <span className={className}>never</span>;
  return (
    <time dateTime={iso} title={dateTime(iso)} className={cx("whitespace-nowrap", className)}>
      {timeAgo(iso)}
    </time>
  );
}

/** When the price was last really seen. Old prices say so in words and color. */
export function PriceAge({ iso, status }: { iso: string | null; status: PriceStatus }) {
  if (status === "none" || !iso) return <span className="text-warn">Never confirmed</span>;
  return <TimeAgo iso={iso} className={status === "stale" ? "text-warn" : status === "aging" ? "text-ink-2" : "text-ink-3"} />;
}

export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}
