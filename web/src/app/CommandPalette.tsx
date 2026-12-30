import {
  Bell,
  LayoutList,
  LineChart,
  type LucideIcon,
  Plus,
  RefreshCw,
  Scale,
  Search,
  Settings,
  Telescope,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useCheckAllPrices, useItems } from "../lib/data";
import { money, shortTitle } from "../lib/format";
import { navigate } from "../lib/router";
import { cx } from "../ui/cx";
import { ProductImage } from "../ui/display";
import { Dialog } from "../ui/overlay";

interface Entry {
  key: string;
  label: string;
  detail?: string;
  icon?: LucideIcon;
  image?: string | null;
  search: string;
  run: () => void;
}

export function CommandPalette({ open, onClose, onTrack }: { open: boolean; onClose: () => void; onTrack: (url?: string) => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Search" bare width="max-w-xl">
      <PaletteBody onClose={onClose} onTrack={onTrack} />
    </Dialog>
  );
}

function PaletteBody({ onClose, onTrack }: { onClose: () => void; onTrack: (url?: string) => void }) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const items = useItems().data;
  const check = useCheckAllPrices();
  const list = useRef<HTMLDivElement>(null);

  const entries = useMemo<Entry[]>(() => {
    const go = (to: string) => () => navigate(to);
    const text = query.trim();
    if (/^https?:\/\//i.test(text)) {
      return [{ key: "track-url", label: "Track this link", detail: text, icon: Plus, search: "", run: () => onTrack(text) }];
    }
    const all: Entry[] = [
      ...(items ?? []).map((item) => ({
        key: `item-${item.id}`,
        label: shortTitle(item.title, 60),
        detail: money(item.effectivePrice, item.currency),
        image: item.imageUrl,
        search: `${item.title} ${item.externalId}`.toLowerCase(),
        run: go(`/items/${item.id}`),
      })),
      { key: "track", label: "Track an item", icon: Plus, search: "track add item link url", run: () => onTrack() },
      { key: "check", label: "Check all prices", icon: RefreshCw, search: "check refresh update prices", run: check.run },
      { key: "overview", label: "Overview", icon: LineChart, search: "overview home", run: go("/") },
      { key: "items", label: "Your items", icon: LayoutList, search: "items cart saved watchlist", run: go("/items") },
      { key: "compare", label: "Amazon vs eBay", icon: Scale, search: "amazon vs ebay compare", run: go("/compare") },
      { key: "find", label: "Find deals", icon: Telescope, search: "find deals hunts radar", run: go("/find") },
      { key: "alerts", label: "Alerts", icon: Bell, search: "alerts discord", run: go("/alerts") },
      { key: "settings", label: "Settings", icon: Settings, search: "settings taxes discord extension token theme", run: go("/settings") },
    ];
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = all.filter((entry) => words.every((word) => entry.search.includes(word)));
    return words.length === 0 ? [...matches.filter((entry) => entry.icon), ...matches.filter((entry) => !entry.icon)] : matches.slice(0, 12);
  }, [query, items, onTrack, check.run]);

  useEffect(() => setCursor(0), [query]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${cursor}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  function choose(entry: Entry | undefined) {
    if (!entry) return;
    onClose();
    entry.run();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setCursor((value) => (entries.length ? (value + step + entries.length) % entries.length : 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(entries[cursor]);
    }
  }

  return (
    <div onKeyDown={onKeyDown}>
      <div className="flex items-center gap-3 border-b border-stroke px-4">
        <Search size={18} aria-hidden className="shrink-0 text-ink-3" />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={entries[cursor] ? `palette-${entries[cursor].key}` : undefined}
          aria-label="Search items and pages, or paste a link"
          placeholder="Search items and pages, or paste a link"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-13 w-full bg-transparent text-lg text-ink outline-none placeholder:text-ink-3"
        />
      </div>
      <div ref={list} id="palette-list" role="listbox" aria-label="Results" className="max-h-[min(24rem,55vh)] overflow-y-auto p-2">
        {entries.length === 0 ? <p className="px-3 py-4 text-ink-2">Nothing found for “{query.trim()}”.</p> : null}
        {entries.map((entry, index) => (
          <button
            key={entry.key}
            id={`palette-${entry.key}`}
            data-index={index}
            type="button"
            role="option"
            aria-selected={index === cursor}
            tabIndex={-1}
            onMouseMove={() => setCursor(index)}
            onClick={() => choose(entry)}
            className={cx("flex min-h-11 w-full items-center gap-3 rounded-lg px-2.5 text-left", index === cursor && "bg-raised")}
          >
            {entry.icon ? (
              <span className="grid size-9 shrink-0 place-items-center text-ink-3">
                <entry.icon size={18} aria-hidden />
              </span>
            ) : (
              <ProductImage src={entry.image ?? null} size="sm" />
            )}
            <span className="min-w-0 flex-1 truncate">{entry.label}</span>
            {entry.detail ? <span className="max-w-60 shrink-0 truncate text-sm text-ink-3">{entry.detail}</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}
