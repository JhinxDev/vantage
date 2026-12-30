import { Component, lazy, type ReactNode, Suspense, useCallback, useEffect, useState } from "react";
import { CommandPalette } from "./app/CommandPalette";
import { Shell } from "./app/Shell";
import { TrackDialog } from "./app/TrackDialog";
import { useJobWatcher, useSettings } from "./lib/data";
import { setHomeCurrency } from "./lib/format";
import { Link, useRoute, type ViewName } from "./lib/router";
import { buttonClass } from "./ui/controls";
import { Empty, Notice, Panel, SkeletonRows } from "./ui/display";
import { Toaster } from "./ui/overlay";
import Overview from "./views/Overview";

const Items = lazy(() => import("./views/Items"));
const Compare = lazy(() => import("./views/Compare"));
const Find = lazy(() => import("./views/Find"));
const Alerts = lazy(() => import("./views/Alerts"));
const Settings = lazy(() => import("./views/Settings"));

const TITLES: Record<ViewName, string> = {
  overview: "Overview",
  items: "Your items",
  compare: "Amazon vs eBay",
  find: "Find deals",
  alerts: "Alerts",
  settings: "Settings",
  missing: "Page not found",
};

export function App() {
  const { view } = useRoute();
  const [searchOpen, setSearchOpen] = useState(false);
  const [track, setTrack] = useState<{ open: boolean; url: string }>({ open: false, url: "" });
  const settings = useSettings().data;
  if (settings) setHomeCurrency(settings.defaultCurrency);
  useJobWatcher();

  useEffect(() => {
    document.title = view === "overview" ? "Vantage" : `${TITLES[view]} · Vantage`;
  }, [view]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((value) => !value);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const openTrack = useCallback((url = "") => setTrack({ open: true, url }), []);

  return (
    <>
      <Shell onSearch={() => setSearchOpen(true)} onTrack={() => openTrack()}>
        <ViewBoundary key={view}>
          <Suspense
            fallback={
              <div className="panel mt-13 py-4">
                <SkeletonRows />
              </div>
            }
          >
            {view === "overview" ? <Overview onTrack={() => openTrack()} /> : null}
            {view === "items" ? <Items onTrack={() => openTrack()} /> : null}
            {view === "compare" ? <Compare /> : null}
            {view === "find" ? <Find /> : null}
            {view === "alerts" ? <Alerts /> : null}
            {view === "settings" ? <Settings /> : null}
            {view === "missing" ? (
              <Panel>
                <Empty
                  title="This page does not exist"
                  action={
                    <Link to="/" className={buttonClass("primary")}>
                      Go to overview
                    </Link>
                  }
                >
                  The address may be old or mistyped.
                </Empty>
              </Panel>
            ) : null}
          </Suspense>
        </ViewBoundary>
      </Shell>
      <CommandPalette open={searchOpen} onClose={() => setSearchOpen(false)} onTrack={openTrack} />
      <TrackDialog open={track.open} initialUrl={track.url} onClose={() => setTrack({ open: false, url: "" })} />
      <Toaster />
    </>
  );
}

/** A fault in one view leaves the menu working. After an update the old page may ask for files that are gone. */
class ViewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Notice
        tone="bad"
        title="This page stopped working"
        actions={
          <button type="button" className={buttonClass()} onClick={() => window.location.reload()}>
            Reload
          </button>
        }
      >
        Reload it. If Vantage was just updated, that is all it needs.
      </Notice>
    );
  }
}
