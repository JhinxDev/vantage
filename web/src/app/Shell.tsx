import {
  Bell,
  LayoutList,
  LineChart,
  type LucideIcon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Scale,
  Search,
  Settings,
  Telescope,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useCheckAllPrices, useHealth, useOverview } from "../lib/data";
import { plural, timeUntil } from "../lib/format";
import { Link, useRoute, type ViewName } from "../lib/router";
import { Button, IconButton } from "../ui/controls";
import { cx } from "../ui/cx";
import { TimeAgo, useNow } from "../ui/display";

const NAV: ReadonlyArray<{ view: ViewName; to: string; label: string; short: string; icon: LucideIcon }> = [
  { view: "overview", to: "/", label: "Overview", short: "Overview", icon: LineChart },
  { view: "items", to: "/items", label: "Your items", short: "Items", icon: LayoutList },
  { view: "compare", to: "/compare", label: "Amazon vs eBay", short: "vs eBay", icon: Scale },
  { view: "find", to: "/find", label: "Find deals", short: "Find", icon: Telescope },
  { view: "alerts", to: "/alerts", label: "Alerts", short: "Alerts", icon: Bell },
  { view: "settings", to: "/settings", label: "Settings", short: "Settings", icon: Settings },
];

const RAIL_KEY = "vantage-rail";

export function Shell({ children, onSearch, onTrack }: { children: ReactNode; onSearch: () => void; onTrack: () => void }) {
  const { view } = useRoute();
  const [rail, setRail] = useState(() => localStorage.getItem(RAIL_KEY) === "1");
  const overview = useOverview().data;

  useEffect(() => localStorage.setItem(RAIL_KEY, rail ? "1" : "0"), [rail]);

  const counts: Partial<Record<ViewName, number>> = {
    items: overview?.counts.active,
    find: overview?.counts.radarNew,
  };

  return (
    <div className="flex min-h-dvh">
      <a
        href="#main"
        className="fixed top-2 left-2 z-50 -translate-y-16 rounded-lg bg-accent px-3 py-2 text-white focus:translate-y-0"
      >
        Skip to content
      </a>

      <aside
        className={cx(
          "sticky top-0 flex h-dvh shrink-0 flex-col gap-1 border-r border-stroke bg-surface py-3 max-md:hidden",
          rail ? "w-16 items-center px-2" : "w-56 px-3",
        )}
      >
        <div className={cx("mb-2 flex h-10 items-center", rail ? "justify-center" : "justify-between pl-1.5")}>
          <Link to="/" className="flex items-center gap-2.5 rounded-lg" aria-label="Vantage, go to overview">
            <img src="/vantage-icon.svg" alt="" width={28} height={28} />
            {rail ? null : <span className="wordmark text-lg">Vantage</span>}
          </Link>
          {rail ? null : <IconButton icon={PanelLeftClose} label="Shrink the menu" onClick={() => setRail(true)} />}
        </div>

        {rail ? (
          <>
            <IconButton icon={PanelLeftOpen} label="Widen the menu" onClick={() => setRail(false)} />
            <IconButton icon={Search} label="Search (Ctrl K)" onClick={onSearch} />
            <IconButton icon={Plus} label="Track an item" onClick={onTrack} />
          </>
        ) : (
          <button
            type="button"
            onClick={onSearch}
            className="mb-3 flex h-9 items-center gap-2 rounded-lg bg-raised px-3 text-left text-ink-3 transition-colors hover:bg-hover hover:text-ink-2"
          >
            <Search size={16} aria-hidden />
            <span className="flex-1">Search</span>
            <span className="text-xs">Ctrl K</span>
          </button>
        )}

        <nav aria-label="Main" className={cx("flex flex-col gap-0.5", rail && "mt-2 items-center")}>
          {NAV.map((entry) => {
            const active = entry.view === view;
            const count = counts[entry.view];
            return (
              <Link
                key={entry.view}
                to={entry.to}
                aria-current={active ? "page" : undefined}
                aria-label={rail ? entry.label : undefined}
                title={rail ? entry.label : undefined}
                className={cx(
                  "flex h-9 items-center gap-3 rounded-lg font-medium transition-colors duration-150",
                  rail ? "w-9 justify-center" : "px-2.5",
                  active ? "bg-accent-soft text-accent-ink" : "text-ink-2 hover:bg-raised hover:text-ink",
                )}
              >
                <entry.icon size={18} aria-hidden />
                {rail ? null : <span className="flex-1">{entry.label}</span>}
                {!rail && count ? <span className={cx("text-sm", active ? "" : "text-ink-3")}>{count}</span> : null}
              </Link>
            );
          })}
        </nav>

        <div className="flex-1" />
        <PriceStatusBlock rail={rail} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-stroke bg-canvas pr-1.5 pl-4 md:hidden">
          <Link to="/" className="flex items-center gap-2.5" aria-label="Vantage, go to overview">
            <img src="/vantage-icon.svg" alt="" width={26} height={26} />
            <span className="wordmark text-lg">Vantage</span>
          </Link>
          <div className="flex">
            <IconButton icon={Search} label="Search" onClick={onSearch} />
            <IconButton icon={Plus} label="Track an item" onClick={onTrack} />
          </div>
        </header>

        <main
          id="main"
          tabIndex={-1}
          className="@container min-w-0 flex-1 px-4 pt-4 pb-10 outline-none max-md:pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:px-6 md:pt-5"
        >
          {children}
        </main>
      </div>

      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-30 flex border-t border-stroke bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {NAV.map((entry) => {
          const active = entry.view === view;
          return (
            <Link
              key={entry.view}
              to={entry.to}
              aria-current={active ? "page" : undefined}
              className={cx(
                "flex h-15 min-w-0 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium",
                active ? "text-accent-ink" : "text-ink-3",
              )}
            >
              <entry.icon size={20} aria-hidden />
              {entry.short}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

/** Answers "can I trust these prices?" from every page, and offers the check. */
function PriceStatusBlock({ rail }: { rail: boolean }) {
  const now = useNow();
  const overview = useOverview().data;
  const health = useHealth().data;
  const check = useCheckAllPrices();
  if (!overview) return null;
  const { freshness, counts } = overview;
  const old = freshness.stale + freshness.none;
  const running = check.job?.status === "running" ? check.job : null;

  if (rail) {
    return (
      <span className="relative">
        <IconButton
          icon={RefreshCw}
          busy={check.busy}
          label={old > 0 ? `Check prices, ${old} are out of date` : "Check prices"}
          onClick={check.run}
        />
        {old > 0 ? <span aria-hidden className="absolute top-1 right-1 size-2 rounded-full bg-warn" /> : null}
      </span>
    );
  }

  return (
    <div className="px-1.5 text-sm">
      <p className={cx("font-medium", old > 0 ? "text-warn" : "text-ink")}>
        {running
          ? `Checking ${Math.min(running.done + 1, running.total)} of ${running.total}`
          : counts.active === 0
            ? "Nothing tracked yet"
            : old > 0
              ? `${plural(old, "price")} out of date`
              : "All prices are current"}
      </p>
      <p className="mt-0.5 text-ink-3">
        {running ? (
          "This can take a minute"
        ) : (
          <>
            Newest <TimeAgo iso={freshness.newestPriceAt} />
          </>
        )}
      </p>
      <Button size="sm" icon={RefreshCw} busy={check.busy} onClick={check.run} className="mt-2.5 w-full">
        Check prices
      </Button>
      <p className="mt-2.5 text-xs text-ink-3">
        Next check {timeUntil(freshness.nextCheckAt, now)}
        {health ? `, version ${health.version}` : ""}
      </p>
    </div>
  );
}
