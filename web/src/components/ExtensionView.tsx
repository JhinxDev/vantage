import { useState } from "react";
import { Check, Copy, Cpu, Download, KeyRound, Puzzle, RefreshCw } from "lucide-react";
import { api } from "../api";
import { formatRelativeTime } from "../format";
import type { AppSettings, SyncEvent } from "../types";

interface ExtensionViewProps {
  settings: AppSettings | null;
  events: SyncEvent[];
  onUpdated: () => void;
}

export function ExtensionView({ settings, events, onUpdated }: ExtensionViewProps) {
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const serverOrigin = typeof window !== "undefined" ? window.location.origin : "";

  async function handleGenerateToken() {
    setRotating(true);
    setFeedback(null);
    try {
      const res = await api.rotateApiToken();
      setRevealedToken(res.token);
      onUpdated();
      setFeedback("New API token generated. Copy it now—it will not be shown again.");
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to generate token");
    } finally {
      setRotating(false);
    }
  }

  async function handleCopy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failure in non-HTTPS contexts
    }
  }

  async function handleRefreshAll() {
    setRefreshingAll(true);
    setFeedback(null);
    try {
      const res = await api.refreshAll();
      onUpdated();
      setFeedback(
        `Checked ${res.checked} item(s) · ${res.throttled} throttled · ${res.alertsSent} Discord alert(s) sent.`,
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Refresh failed");
    } finally {
      setRefreshingAll(false);
    }
  }

  return (
    <div className="grid w-full grid-cols-1 gap-5 xl:grid-cols-12">
      {/* Left: Companion Extension Setup */}
      <section className="v-card flex flex-col gap-5 p-5 xl:col-span-6">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-tight">Companion Browser Extension</h2>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Syncs live Amazon Cart, Saved for Later, and eBay Watchlist without storing passwords on the server.
            </p>
          </div>
          <Puzzle className="h-5 w-5" style={{ color: "var(--accent-primary)" }} />
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div className="v-subcard flex items-center justify-between px-3.5 py-2.5 text-xs">
            <span style={{ color: "var(--text-secondary)" }}>API Token</span>
            <span
              className="font-semibold tabular-nums"
              style={{ color: settings?.apiTokenConfigured ? "var(--emerald)" : "var(--amber)" }}
            >
              {settings?.apiTokenConfigured ? `Active (${settings.apiTokenHint})` : "Not generated"}
            </span>
          </div>
          <div className="v-subcard flex items-center justify-between px-3.5 py-2.5 text-xs">
            <span style={{ color: "var(--text-secondary)" }}>Discord Webhook</span>
            <span
              className="font-semibold"
              style={{ color: settings?.discordWebhookConfigured ? "var(--emerald)" : "var(--text-muted)" }}
            >
              {settings?.discordWebhookConfigured ? "Connected" : "Not set"}
            </span>
          </div>
        </div>

        <div className="v-subcard flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold">1. Download &amp; Load Unpacked</span>
            <a
              href="/api/extension/download"
              className="v-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
              style={{ background: "var(--accent-primary)" }}
            >
              <Download className="h-3.5 w-3.5" /> Download Extension (.zip)
            </a>
          </div>
          <ol className="m-0 flex flex-col gap-1.5 pl-4 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            <li>Unzip the downloaded folder anywhere convenient on your computer.</li>
            <li>Open Chrome or Edge Extensions, enable Developer Mode, and click Load unpacked.</li>
            <li>Open the Vantage popup and enter your Server URL plus the API Token below.</li>
            <li>Visit your Amazon Cart or eBay Watchlist to sync automatically.</li>
          </ol>
        </div>

        <div className="v-subcard flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold">2. Server URL &amp; Bearer API Token</div>
              <div className="text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
                {settings?.apiTokenConfigured
                  ? `Active token ending in ${settings.apiTokenHint}`
                  : "No API token generated yet"}
              </div>
            </div>
            <button
              type="button"
              onClick={handleGenerateToken}
              disabled={rotating}
              className="v-btn inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold"
              style={{
                background: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <KeyRound className="h-3.5 w-3.5" />
              {settings?.apiTokenConfigured ? "Rotate Token" : "Generate Token"}
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs" style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}>
            <span className="truncate">{serverOrigin}</span>
            <button
              type="button"
              onClick={() => handleCopy(serverOrigin)}
              className="v-btn inline-flex shrink-0 items-center gap-1 text-xs font-medium"
              style={{ color: "var(--accent-hover)" }}
            >
              <Copy className="h-3.5 w-3.5" /> Copy URL
            </button>
          </div>

          {revealedToken && (
            <div className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs" style={{ background: "var(--emerald-soft)", borderColor: "var(--emerald)" }}>
              <span className="truncate font-semibold" style={{ color: "var(--text-primary)" }}>
                {revealedToken}
              </span>
              <button
                type="button"
                onClick={() => handleCopy(revealedToken)}
                className="v-btn inline-flex shrink-0 items-center gap-1 text-xs font-semibold"
                style={{ color: "var(--emerald)" }}
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? "Copied" : "Copy Token"}
              </button>
            </div>
          )}
        </div>

        <div className="v-subcard flex flex-col gap-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold">3. MCP Server (AI Agents)</div>
              <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Connect Claude, Codex, or Antigravity via Streamable HTTP or local stdio.
              </div>
            </div>
            <Cpu className="h-4 w-4 shrink-0" style={{ color: "var(--accent-primary)" }} />
          </div>
          <div
            className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
            style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
          >
            <span className="truncate">{`${serverOrigin}/mcp`}</span>
            <button
              type="button"
              onClick={() => handleCopy(`${serverOrigin}/mcp`)}
              className="v-btn inline-flex shrink-0 items-center gap-1 text-xs font-medium"
              style={{ color: "var(--accent-hover)" }}
            >
              <Copy className="h-3.5 w-3.5" /> Copy MCP URL
            </button>
          </div>
          <div className="text-xs" style={{ color: "var(--text-muted)" }}>
            Stdio CLI is also supported via node dist/server/cli.js mcp with VANTAGE_URL.
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          {feedback ? (
            <span className="text-xs font-medium" style={{ color: "var(--emerald)" }}>
              {feedback}
            </span>
          ) : (
            <span className="text-xs" style={{ color: "var(--text-muted)" }}>
              Manual background refresh checks tracked URLs politely.
            </span>
          )}
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={refreshingAll}
            className="v-btn inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold"
            style={{
              background: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshingAll ? "animate-spin" : ""}`} />
            {refreshingAll ? "Refreshing..." : "Refresh All Tracked Items"}
          </button>
        </div>
      </section>

      {/* Right: Sync Activity Log */}
      <section className="v-card flex flex-col gap-4 p-5 xl:col-span-6">
        <div>
          <h2 className="text-base font-semibold tracking-tight">Sync &amp; Scheduler Activity</h2>
          <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
            Recent snapshots received from the browser extension, background price checks, and Deal Radar scans.
          </p>
        </div>

        {events.length === 0 ? (
          <div className="v-subcard flex h-72 items-center justify-center p-6 text-center text-sm" style={{ color: "var(--text-muted)" }}>
            No sync events recorded yet.
          </div>
        ) : (
          <div className="flex max-h-[600px] flex-col gap-2 overflow-y-auto pr-1">
            {events.map((ev) => (
              <div key={ev.id} className="v-subcard flex flex-col gap-1 px-3.5 py-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className="rounded-full px-2 py-0.5 text-xs font-semibold capitalize"
                      style={{
                        background: ev.status === "ok" ? "var(--emerald-soft)" : "var(--amber-soft)",
                        color: ev.status === "ok" ? "var(--emerald)" : "var(--amber)",
                      }}
                    >
                      {ev.source}
                    </span>
                    <span className="text-sm font-medium">{ev.bucket}</span>
                  </div>
                  <span className="text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
                    {formatRelativeTime(ev.createdAt)}
                  </span>
                </div>
                <div className="flex flex-wrap gap-3 text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
                  <span>{ev.itemsSeen} seen</span>
                  <span>+{ev.itemsAdded} added</span>
                  <span>{ev.itemsUpdated} updated</span>
                  {ev.itemsArchived > 0 && <span>{ev.itemsArchived} archived</span>}
                  {ev.alertsSent > 0 && (
                    <span style={{ color: "var(--emerald)" }}>{ev.alertsSent} alerted</span>
                  )}
                </div>
                {ev.detail && (
                  <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                    {ev.detail}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
