import { useCallback, useEffect, useState } from "react";
import {
  Bell,
  Compass,
  LayoutDashboard,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Puzzle,
  Radar,
  RefreshCw,
  Scale,
  Search,
  ShoppingCart,
  Sun,
  X,
} from "lucide-react";
import { api } from "./api";
import { AddUrlModal } from "./components/AddUrlModal";
import { AlertsView } from "./components/AlertsView";
import { CommandModal } from "./components/CommandModal";
import { CompareView } from "./components/CompareView";
import { EbayHuntsView } from "./components/EbayHuntsView";
import { ExtensionView } from "./components/ExtensionView";
import { ItemsView } from "./components/ItemsView";
import { OverviewView } from "./components/OverviewView";
import { RadarView } from "./components/RadarView";
import type {
  AlertLog,
  AppSettings,
  OverviewData,
  RadarDeal,
  RadarRule,
  SyncEvent,
  TrackedItem,
} from "./types";

type NavTab = "overview" | "items" | "compare" | "ebay_hunts" | "radar" | "alerts" | "extension";

export function App() {
  const [tab, setTab] = useState<NavTab>("overview");
  const [compareItemId, setCompareItemId] = useState<number | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    try {
      const saved = localStorage.getItem("vantage-theme");
      if (saved === "light" || saved === "dark") return saved;
    } catch {
      // Ignore
    }
    return "dark";
  });

  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [items, setItems] = useState<TrackedItem[]>([]);
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [rules, setRules] = useState<RadarRule[]>([]);
  const [deals, setDeals] = useState<RadarDeal[]>([]);
  const [alerts, setAlerts] = useState<AlertLog[]>([]);
  const [events, setEvents] = useState<SyncEvent[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [version, setVersion] = useState("0.1.0");
  const [loading, setLoading] = useState(true);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [h, ov, it, rl, dl, al, ev, st] = await Promise.all([
        api.health(),
        api.overview(),
        api.listItems({ status: "active" }),
        api.listRadarRules(),
        api.listRadarDeals("new"),
        api.listAlerts("all"),
        api.listSyncEvents(),
        api.getSettings(),
      ]);
      setVersion(h.version);
      setOverview(ov);
      setItems(it.items);
      setRules(rl.rules);
      setDeals(dl.deals);
      setAlerts(al.alerts);
      setEvents(ev.events);
      setSettings(st.settings);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("vantage-theme", theme);
    } catch {
      // Ignore
    }
  }, [theme]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setCmdOpen(false);
        setAddModalOpen(false);
        setMobileMenuOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function openItemInspector(itemId: number) {
    setSelectedItemId(itemId);
    setTab("items");
  }

  function openCompareInspector(amazonItemId: number) {
    setCompareItemId(amazonItemId);
    setTab("compare");
  }

  async function handleSnoozeSteal(itemId: number) {
    await api.patchItem(itemId, { snoozeDays: 7 });
    await loadAll();
  }

  async function handleDismissSteal(itemId: number) {
    await api.patchItem(itemId, { dismissDeal: true });
    await loadAll();
  }

  const navGroups: Array<{
    heading: string;
    links: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard; badge?: number }>;
  }> = [
    {
      heading: "MONITOR",
      links: [
        { id: "overview", label: "Overview", icon: LayoutDashboard },
        {
          id: "items",
          label: "Cart & Watchlist",
          icon: ShoppingCart,
          badge: overview?.counts.active || undefined,
        },
        {
          id: "compare",
          label: "Amazon vs eBay",
          icon: Scale,
          badge: overview?.counts.crossMarketEbayDeals || undefined,
        },
        {
          id: "ebay_hunts",
          label: "eBay Canada Hunts",
          icon: Compass,
        },
        {
          id: "radar",
          label: "Deal Radar",
          icon: Radar,
          badge: overview?.counts.radarNew || undefined,
        },
      ],
    },
    {
      heading: "AUTOMATION",
      links: [
        { id: "alerts", label: "Alerts & Discord", icon: Bell },
        { id: "extension", label: "Extension & Sync", icon: Puzzle },
      ],
    },
  ];

  const tabTitles: Record<NavTab, string> = {
    overview: "Overview",
    items: "Cart & Watchlist",
    compare: "Amazon vs eBay",
    ebay_hunts: "eBay Canada Hunts",
    radar: "Deal Radar",
    alerts: "Alerts & Discord",
    extension: "Extension & Sync",
  };

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between p-3">
      <div className="flex flex-col gap-5">
        {/* Brand */}
        <div
          className={`flex gap-2 px-1.5 pt-1 ${
            sidebarCollapsed ? "flex-col items-center" : "items-center justify-between"
          }`}
        >
          <button
            type="button"
            onClick={() => {
              setTab("overview");
              setMobileMenuOpen(false);
            }}
            className="flex items-center gap-2.5 text-left"
          >
            <img src="/vantage-icon.svg" alt="Vantage" className="h-8 w-8 shrink-0 rounded-lg" />
            {!sidebarCollapsed && (
              <span className="brand-wordmark text-base font-semibold leading-tight">Vantage</span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="hidden rounded-lg p-1.5 md:inline-flex"
            style={{ color: "var(--text-secondary)" }}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        </div>

        {/* Navigation Groups */}
        <nav className="flex flex-col gap-4" aria-label="Main Navigation">
          {navGroups.map((group) => (
            <div key={group.heading} className="flex flex-col gap-1">
              {!sidebarCollapsed && (
                <div
                  className="px-2.5 pb-1 text-xs font-semibold tracking-wider"
                  style={{ color: "var(--text-muted)" }}
                >
                  {group.heading}
                </div>
              )}
              {group.links.map((link) => {
                const Icon = link.icon;
                const active = tab === link.id;
                return (
                  <button
                    key={link.id}
                    type="button"
                    onClick={() => {
                      setTab(link.id);
                      setMobileMenuOpen(false);
                    }}
                    title={sidebarCollapsed ? link.label : undefined}
                    className="v-btn flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-sm font-medium"
                    style={{
                      background: active ? "var(--accent-soft)" : "transparent",
                      color: active ? "var(--accent-hover)" : "var(--text-secondary)",
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon className="h-4 w-4 shrink-0" />
                      {!sidebarCollapsed && <span className="truncate">{link.label}</span>}
                    </span>
                    {!sidebarCollapsed && link.badge !== undefined && link.badge > 0 && (
                      <span
                        className="rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums"
                        style={{
                          background: "var(--bg-elevated)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {link.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
      </div>

      {!sidebarCollapsed && (
        <div className="flex flex-col gap-2.5">
          <div className="v-subcard p-3 text-xs" style={{ color: "var(--text-secondary)" }}>
            <div className="font-semibold" style={{ color: "var(--text-primary)" }}>
              {settings?.defaultSensitivity === "strict" ? "Strict Steals Only" : "Alert Filter Active"}
            </div>
            <p className="mt-1 leading-relaxed" style={{ color: "var(--text-muted)" }}>
              Fake MSRP discounts are ignored automatically.
            </p>
          </div>
          <div
            className="flex items-center justify-between px-1.5 text-xs tabular-nums"
            style={{ color: "var(--text-muted)" }}
          >
            <span>Vantage</span>
            <span>v{version} · {settings?.defaultRegion ?? "CA"}</span>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="flex min-h-screen w-full" style={{ background: "var(--bg-canvas)" }}>
      {/* Desktop Sidebar */}
      <aside
        className="hidden shrink-0 border-r transition-[width] duration-150 md:block"
        style={{
          width: sidebarCollapsed ? 68 : 232,
          background: "var(--bg-sidebar)",
          borderColor: "var(--border-subtle)",
        }}
      >
        {sidebarContent}
      </aside>

      {/* Mobile Slide-In Sidebar */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 flex bg-black/60 md:hidden"
          onClick={() => setMobileMenuOpen(false)}
        >
          <aside
            className="h-full w-64 border-r"
            style={{ background: "var(--bg-sidebar)", borderColor: "var(--border-subtle)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-end p-2">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="rounded-lg p-1.5"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Fluid Workspace */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header
          className="sticky top-0 z-30 flex h-14 w-full items-center justify-between gap-3 border-b px-4 sm:px-6"
          style={{ background: "var(--bg-sidebar)", borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-lg p-1.5 md:hidden"
              style={{ color: "var(--text-secondary)" }}
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="text-base font-semibold tracking-tight">{tabTitles[tab]}</h1>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              className="v-btn hidden items-center gap-2 rounded-lg border px-3 py-1.5 text-xs sm:inline-flex"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <Search className="h-3.5 w-3.5" />
              <span>Quick jump</span>
              <span className="rounded px-1.5 py-0.5 text-xs" style={{ background: "var(--bg-surface)" }}>
                Ctrl K
              </span>
            </button>

            <button
              type="button"
              onClick={() => setAddModalOpen(true)}
              className="v-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
              style={{ background: "var(--accent-primary)" }}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Track URL</span>
            </button>

            <button
              type="button"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              aria-label="Toggle color theme"
              className="v-btn rounded-lg border p-2"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={() => void loadAll()}
              aria-label="Reload dashboard data"
              className="v-btn rounded-lg border p-2"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <RefreshCw className="h-4 w-4" />
            </button>
          </div>
        </header>

        <main className="w-full flex-1 p-4 sm:p-6">
          {tab === "overview" && (
            <OverviewView
              overview={overview}
              loading={loading}
              onInspectItem={openItemInspector}
              onInspectCompare={openCompareInspector}
              onSnoozeItem={(id) => void handleSnoozeSteal(id)}
              onDismissSteal={(id) => void handleDismissSteal(id)}
              onOpenExtensionSetup={() => setTab("extension")}
              onOpenAddModal={() => setAddModalOpen(true)}
            />
          )}

          {tab === "items" && (
            <ItemsView
              items={items}
              theme={theme}
              selectedItemId={selectedItemId}
              onSelectItem={setSelectedItemId}
              onInspectCompare={openCompareInspector}
              onItemsChanged={() => void loadAll()}
              onOpenAddModal={() => setAddModalOpen(true)}
            />
          )}

          {tab === "compare" && (
            <CompareView
              selectedAmazonItemId={compareItemId}
              onSelectAmazonItem={setCompareItemId}
              onChanged={() => void loadAll()}
              onTrackPromoted={openItemInspector}
            />
          )}

          {tab === "ebay_hunts" && (
            <EbayHuntsView
              onChanged={() => void loadAll()}
              onTrackPromoted={openItemInspector}
            />
          )}

          {tab === "radar" && (
            <RadarView
              rules={rules}
              deals={deals}
              currency={settings?.defaultCurrency ?? "CAD"}
              onChanged={() => void loadAll()}
            />
          )}

          {tab === "alerts" && (
            <AlertsView
              settings={settings}
              alerts={alerts}
              onUpdated={() => void loadAll()}
            />
          )}

          {tab === "extension" && (
            <ExtensionView
              settings={settings}
              events={events}
              onUpdated={() => void loadAll()}
            />
          )}
        </main>
      </div>

      <AddUrlModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onAdded={(itemId) => {
          void loadAll();
          openItemInspector(itemId);
        }}
      />

      <CommandModal
        open={cmdOpen}
        items={items}
        onClose={() => setCmdOpen(false)}
        onSelectItem={openItemInspector}
        onNavigate={(nextTab) => setTab(nextTab)}
      />
    </div>
  );
}
