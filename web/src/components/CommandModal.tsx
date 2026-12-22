import { useState } from "react";
import { Search } from "lucide-react";
import { bucketLabel, formatCurrency } from "../format";
import type { TrackedItem } from "../types";

interface CommandModalProps {
  open: boolean;
  items: TrackedItem[];
  onClose: () => void;
  onSelectItem: (itemId: number) => void;
  onNavigate: (tab: "overview" | "items" | "compare" | "ebay_hunts" | "radar" | "alerts" | "extension") => void;
}

export function CommandModal({
  open,
  items,
  onClose,
  onSelectItem,
  onNavigate,
}: CommandModalProps) {
  const [query, setQuery] = useState("");
  if (!open) return null;

  const q = query.trim().toLowerCase();
  const matchedItems = items
    .filter((i) => !q || i.title.toLowerCase().includes(q) || i.externalId.toLowerCase().includes(q))
    .slice(0, 8);

  const navActions: Array<{ id: "overview" | "items" | "compare" | "ebay_hunts" | "radar" | "alerts" | "extension"; label: string }> = [
    { id: "overview", label: "Go to Overview" },
    { id: "items", label: "Go to Cart & Watchlist" },
    { id: "compare", label: "Go to Amazon vs eBay" },
    { id: "ebay_hunts", label: "Go to eBay Canada Hunts" },
    { id: "radar", label: "Go to Deal Radar" },
    { id: "alerts", label: "Go to Alerts & Discord" },
    { id: "extension", label: "Go to Extension & Sync" },
  ];

  const matchedNav = navActions.filter((a) => !q || a.label.toLowerCase().includes(q));

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-4 pt-20"
      role="dialog"
      aria-modal="true"
      aria-label="Quick search"
      onClick={onClose}
    >
      <div
        className="v-card w-full max-w-xl overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-2.5 border-b px-4 py-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <Search className="h-4 w-4" style={{ color: "var(--text-muted)" }} />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to tracked item, ASIN, or section..."
            className="w-full bg-transparent text-sm focus:outline-none"
          />
          <span className="text-xs" style={{ color: "var(--text-muted)" }}>
            Esc
          </span>
        </div>

        <div className="max-h-80 overflow-y-auto p-2">
          {matchedItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectItem(item.id);
                setQuery("");
                onClose();
              }}
              className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:opacity-90"
              style={{ background: "transparent" }}
            >
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{item.title}</div>
                <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  {bucketLabel(item.bucket)} · Score {item.dealScore}
                </div>
              </div>
              <span className="shrink-0 text-sm font-semibold tabular-nums">
                {formatCurrency(item.effectivePrice, item.currency)}
              </span>
            </button>
          ))}

          {matchedNav.map((nav) => (
            <button
              key={nav.id}
              type="button"
              onClick={() => {
                onNavigate(nav.id);
                setQuery("");
                onClose();
              }}
              className="flex w-full items-center rounded-lg px-3 py-2 text-left text-sm"
              style={{ color: "var(--text-secondary)" }}
            >
              {nav.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
