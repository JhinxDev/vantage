import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  Check,
  ExternalLink,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { TimeChart } from "../charts/TimeChart";
import { useAction, useItem, useItems, useSettings } from "../lib/data";
import {
  BUCKET_LABEL,
  dateTime,
  money,
  percent,
  plural,
  SENSITIVITY_LABEL,
  SHOP_LABEL,
  shortDate,
  shortTitle,
} from "../lib/format";
import { Link, navigate, useQueryParam, useRoute } from "../lib/router";
import type { ItemBucket, ItemDetail, ItemStatus, PriceSnapshot, SensitivityPreset, TrackedItem } from "../types";
import { Button, buttonClass, Field, IconButton, Input, OutLink, Segmented, Select } from "../ui/controls";
import { cx } from "../ui/cx";
import {
  Change,
  Empty,
  LoadError,
  Notice,
  PageHeader,
  Panel,
  PriceAge,
  ProductImage,
  Skeleton,
  SkeletonRows,
  Tag,
  TierTag,
  TimeAgo,
} from "../ui/display";
import { ConfirmDialog, Menu, toast } from "../ui/overlay";

type SortKey = "deal" | "change" | "price" | "name";
type BucketFilter = "all" | ItemBucket;

const SORTS: Record<SortKey, { label: string; compare: (a: TrackedItem, b: TrackedItem) => number }> = {
  deal: { label: "Best deal", compare: (a, b) => b.dealScore - a.dealScore },
  change: {
    label: "Latest change",
    compare: (a, b) => (b.priceChangedAt ?? "").localeCompare(a.priceChangedAt ?? ""),
  },
  price: { label: "Lowest price", compare: (a, b) => (a.effectivePrice ?? Infinity) - (b.effectivePrice ?? Infinity) },
  name: { label: "Name", compare: (a, b) => a.title.localeCompare(b.title) },
};

export default function Items({ onTrack }: { onTrack: () => void }) {
  const { id } = useRoute();
  const [status, setStatus] = useQueryParam<ItemStatus>("show", "active");
  const [bucket, setBucket] = useQueryParam<BucketFilter>("from", "all");
  const [sort, setSort] = useQueryParam<SortKey>("sort", "deal");
  const [query, setQuery] = useState("");
  const items = useItems(status);

  const counts = useMemo(() => {
    const result: Record<BucketFilter, number> = { all: 0, amazon_cart: 0, amazon_saved: 0, ebay_watchlist: 0, manual: 0 };
    for (const item of items.data ?? []) {
      result.all += 1;
      result[item.bucket] += 1;
    }
    return result;
  }, [items.data]);

  const rows = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (items.data ?? [])
      .filter((item) => bucket === "all" || item.bucket === bucket)
      .filter((item) => words.every((word) => `${item.title} ${item.externalId}`.toLowerCase().includes(word)))
      .sort((SORTS[sort] ?? SORTS.deal).compare);
  }, [items.data, bucket, query, sort]);

  // On wide screens something is always open; phones start with the list.
  const shown = id ?? rows[0]?.id ?? null;
  const search = window.location.search;

  return (
    <div className="flex flex-col gap-4">
      <div className={cx(id !== null && "max-lg:hidden")}>
        <PageHeader title="Your items">
          <Segmented
            label="Which items"
            value={status}
            onChange={(next) => {
              setStatus(next);
              navigate(`/items${window.location.search}`, { replace: true });
            }}
            options={[
              { value: "active", label: "Tracking" },
              { value: "purchased", label: "Bought" },
              { value: "archived", label: "Archived" },
            ]}
          />
          <Button tone="primary" icon={Plus} onClick={onTrack} className="max-md:hidden">
            Track an item
          </Button>
        </PageHeader>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)] xl:grid-cols-[24rem_minmax(0,1fr)]">
        <section
          aria-label="Item list"
          className={cx(
            "panel flex min-w-0 flex-col lg:sticky lg:top-5 lg:max-h-[calc(100dvh-2.5rem)]",
            id !== null && "max-lg:hidden",
          )}
        >
          <div className="flex flex-col gap-2 p-3">
            <div className="relative">
              <Search size={16} aria-hidden className="absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
              <Input
                type="search"
                aria-label="Search your items"
                placeholder="Search your items"
                className="pl-9"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div className="flex gap-2">
              <Select aria-label="From" value={bucket} onChange={(event) => setBucket(event.target.value as BucketFilter)}>
                <option value="all">All lists ({counts.all})</option>
                {(Object.keys(BUCKET_LABEL) as ItemBucket[]).map((key) => (
                  <option key={key} value={key}>
                    {BUCKET_LABEL[key]} ({counts[key]})
                  </option>
                ))}
              </Select>
              <Select aria-label="Order" value={sort} onChange={(event) => setSort(event.target.value as SortKey)}>
                {(Object.keys(SORTS) as SortKey[]).map((key) => (
                  <option key={key} value={key}>
                    {SORTS[key].label}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pb-2">
            {items.isPending ? <SkeletonRows rows={8} /> : null}
            {items.error && !items.data ? (
              <div className="px-3">
                <LoadError error={items.error} onRetry={() => void items.refetch()} />
              </div>
            ) : null}
            {items.data && rows.length === 0 ? (
              <div className="px-4 pb-2">
                {query || bucket !== "all" ? (
                  <Empty
                    title="No item matches"
                    action={
                      <Button
                        size="sm"
                        onClick={() => {
                          setQuery("");
                          setBucket("all");
                        }}
                      >
                        Show all
                      </Button>
                    }
                  />
                ) : (
                  <Empty title={status === "active" ? "Nothing is being tracked yet" : "Nothing here"}>
                    {status === "active"
                      ? "Track an item by its link, or sync your cart with the browser extension."
                      : status === "purchased"
                        ? "Items you mark as bought move here and stop sending alerts."
                        : "Items that leave your cart or that you archive move here. Their price history is kept."}
                  </Empty>
                )}
              </div>
            ) : null}
            <ul>
              {rows.map((item) => (
                <ListRow key={item.id} item={item} active={item.id === shown} search={search} />
              ))}
            </ul>
          </div>
        </section>

        <div className={cx("min-w-0", id === null && "max-lg:hidden")}>
          {shown !== null ? <Detail key={shown} id={shown} search={search} /> : null}
        </div>
      </div>
    </div>
  );
}

function ListRow({ item, active, search }: { item: TrackedItem; active: boolean; search: string }) {
  return (
    <li
      className={cx("row-link mx-1.5 flex items-center gap-3 rounded-lg px-2.5 py-2", active && "lg:bg-accent-soft lg:hover:bg-accent-soft")}
    >
      <ProductImage src={item.imageUrl} />
      <div className="min-w-0 flex-1">
        <Link
          to={`/items/${item.id}${search}`}
          title={item.title}
          aria-current={active ? "true" : undefined}
          className="row-target block truncate font-medium"
        >
          {shortTitle(item.title, 56)}
        </Link>
        <p className="mt-0.5 flex items-center gap-2 text-sm">
          <PriceAge iso={item.lastPriceAt} status={item.priceStatus} />
          {item.dealTier === "steal" || item.dealTier === "strong" ? <TierTag tier={item.dealTier} /> : null}
        </p>
      </div>
      <span className={cx("shrink-0", item.inStock ? "font-semibold" : "text-sm text-ink-3")}>
        {item.inStock ? money(item.effectivePrice, item.currency) : "Sold out"}
      </span>
    </li>
  );
}

function Detail({ id, search }: { id: number; search: string }) {
  const detail = useItem(id);

  if (detail.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-44 rounded-[14px]" />
        <Skeleton className="h-80 rounded-[14px]" />
      </div>
    );
  }
  if (!detail.data) {
    return <LoadError error={detail.error ?? new Error("This item does not exist.")} onRetry={() => void detail.refetch()} />;
  }

  const { item, snapshots, alerts, comparison } = detail.data;
  return (
    <div className="flex flex-col gap-4">
      <Link to={`/items${search}`} className={cx(buttonClass("quiet", "sm"), "self-start lg:hidden")}>
        <ArrowLeft size={16} aria-hidden />
        Your items
      </Link>
      <Summary item={item} />
      <History item={item} snapshots={snapshots} />
      <div className="grid items-start gap-4 @min-[58rem]:grid-cols-2">
        <AlertSettings item={item} />
        {item.marketplace === "amazon" ? <EbaySummary item={item} comparison={comparison} /> : null}
      </div>
      <ItemAlerts alerts={alerts} />
    </div>
  );
}

function Summary({ item }: { item: TrackedItem }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const refresh = useAction(
    () => api.refreshItem(item.id),
    (result) => {
      if (result.status === "ok") return "Price confirmed.";
      toast(result.detail || `${SHOP_LABEL[item.marketplace]} did not answer with a price. Vantage tries again later.`, {
        tone: "bad",
      });
      return null;
    },
  );
  const patch = useAction((payload: Parameters<typeof api.patchItem>[1]) => api.patchItem(item.id, payload));
  const remove = useAction(() => api.deleteItem(item.id), "Item and its price history deleted.");

  // The message comes from the action itself: this page may be gone by the time the answer is in.
  const moveTo = useAction(
    ({ status }: { status: ItemStatus; text: string; before: Pick<TrackedItem, "status" | "bucket"> }) =>
      api.patchItem(item.id, { status }),
    (_, { text, before }) => {
      toast(text, { action: { label: "Undo", run: () => patch.mutate(before) } });
      return null;
    },
  );
  const move = (status: ItemStatus, text: string) => 
    moveTo.mutate({ status, text, before: { status: item.status, bucket: item.bucket } });

  const moved = item.previousPrice !== null && item.effectivePrice !== null;
  const extras = [
    item.listedPrice !== null && item.couponDiscount > 0
      ? `${money(item.listedPrice, item.currency)} minus ${money(item.couponDiscount, item.currency)} coupon`
      : null,
    item.shippingCost > 0 ? `includes ${money(item.shippingCost, item.currency)} shipping` : null,
  ].filter(Boolean);

  return (
    <Panel>
      <div className="flex gap-4 max-sm:gap-3">
        <ProductImage src={item.imageUrl} size="lg" />
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold tracking-[-0.01em] text-pretty max-md:line-clamp-3">{item.title}</h2>
          <p className="mt-1 text-sm text-ink-3">
            {[SHOP_LABEL[item.marketplace], BUCKET_LABEL[item.bucket], item.sellerName, item.isPrime ? "Prime" : null]
              .filter(Boolean)
              .join(", ")}
          </p>
        </div>
        <div className="-mt-1 -mr-2 self-start">
          <Menu
            label="More actions"
            items={[
              item.status === "purchased"
                ? { label: "Track again", icon: ArchiveRestore, onSelect: () => move("active", "Tracking again.") }
                : { label: "I bought this", icon: Check, onSelect: () => move("purchased", "Marked as bought.") },
              item.status === "archived"
                ? { label: "Track again", icon: ArchiveRestore, onSelect: () => move("active", "Tracking again.") }
                : { label: "Archive", icon: Archive, onSelect: () => move("archived", "Archived.") },
              { label: "Delete with history", icon: Trash2, danger: true, onSelect: () => setConfirmDelete(true) },
            ]}
          />
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div>
          <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-2xl font-semibold tracking-[-0.02em]">{money(item.effectivePrice, item.currency)}</span>
            {moved ? (
              <span className="text-sm">
                <Change from={item.previousPrice as number} to={item.effectivePrice as number} currency={item.currency} />
                <span className="ml-1.5 text-ink-3">
                  <TimeAgo iso={item.priceChangedAt} />
                </span>
              </span>
            ) : null}
            {item.inStock ? null : <Tag tone="bad">Sold out</Tag>}
          </p>
          <p className="mt-1 text-sm text-ink-3">
            Price seen <PriceAge iso={item.lastPriceAt} status={item.priceStatus} />
            {extras.length ? `, ${extras.join(", ")}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <OutLink href={item.url} icon={ExternalLink} tone="primary">
            Open on {SHOP_LABEL[item.marketplace]}
          </OutLink>
          <Button icon={RefreshCw} busy={refresh.isPending} onClick={() => refresh.mutate()}>
            Check price
          </Button>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-stroke pt-4">
        <TierTag tier={item.dealTier} />
        <p className="min-w-0 flex-1 text-ink-2 max-sm:order-last max-sm:basis-full">
          {item.scoreReasons.join(", ") || "No price history yet"}
        </p>
        <span className="text-sm text-ink-3" title="80 and more counts as a steal">
          Score {item.dealScore} of 100
        </span>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete this item?"
        confirmLabel="Delete"
        busy={remove.isPending}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => remove.mutate(undefined, { onSuccess: () => navigate("/items", { replace: true }) })}
      >
        <p>
          This removes {shortTitle(item.title, 60)} and all of its recorded prices for good. To stop tracking and keep the
          history, archive it instead.
        </p>
      </ConfirmDialog>
    </Panel>
  );
}

type Range = "30" | "90" | "all" | "keepa";

function History({ item, snapshots }: { item: TrackedItem; snapshots: PriceSnapshot[] }) {
  const [range, setRange] = useState<Range>("90");
  const [showTable, setShowTable] = useState(false);

  const priced = useMemo(
    () => snapshots.filter((entry): entry is PriceSnapshot & { effectivePrice: number } => (entry.effectivePrice ?? 0) > 0),
    [snapshots],
  );

  const now = useMemo(() => Date.now(), [snapshots]);
  const points = useMemo(() => {
    const all = priced.map((entry) => ({ t: Date.parse(entry.recordedAt), v: entry.effectivePrice }));
    if (range === "all" || range === "keepa") return all;
    const from = now - Number(range) * 86_400_000;
    const inside = all.filter((point) => point.t >= from);
    const before = all.filter((point) => point.t < from).at(-1);
    return before ? [{ t: from, v: before.v }, ...inside] : inside;
  }, [priced, range, now]);

  const lowest = item.camelAtlPrice ?? item.lowestObserved;
  const usual = item.median90d ?? item.camelAvg90d;
  const varied = item.priceChangeCount > 0 || item.camelAtlPrice !== null;
  const references = useMemo(() => {
    if (!varied) return [];
    const lines = [];
    if (usual !== null) lines.push({ value: usual, label: `Usual ${money(usual, item.currency)}` });
    if (lowest !== null && (usual === null || Math.abs(lowest - usual) > 0.01)) {
      lines.push({ value: lowest, label: `Lowest ${money(lowest, item.currency)}` });
    }
    return lines;
  }, [varied, usual, lowest, item.currency]);

  const changes = useMemo(() => {
    const list: Array<{ at: string; price: number; from: number | null }> = [];
    for (const entry of priced) {
      const last = list.at(-1);
      if (!last || Math.abs(last.price - entry.effectivePrice) > 0.004) {
        list.push({ at: entry.recordedAt, price: entry.effectivePrice, from: last?.price ?? null });
      }
    }
    return list.reverse();
  }, [priced]);

  return (
    <Panel
      title="Price history"
      action={
        <Segmented<Range>
          label="Time range"
          value={range}
          onChange={setRange}
          options={[
            { value: "30", label: "30 days" },
            { value: "90", label: "90 days" },
            { value: "all", label: "All" },
            ...(item.marketplace === "amazon" ? [{ value: "keepa" as const, label: "Keepa" }] : []),
          ]}
        />
      }
    >
      {range === "keepa" ? (
        <KeepaChart id={item.id} title={item.title} />
      ) : points.length === 0 ? (
        <Empty title="No prices in this time range">The line starts with the first confirmed price.</Empty>
      ) : (
        <TimeChart
          points={points}
          references={references}
          step
          withTime
          until={now}
          currency={item.currency}
          height={248}
          label={`Price over time, now ${money(item.effectivePrice, item.currency)}`}
        />
      )}

      {range !== "keepa" ? (
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 border-t border-stroke pt-4 @min-[52rem]:grid-cols-4">
          <Stat label="Lowest" value={money(lowest, item.currency)} note={item.camelAtlPrice !== null ? "all time" : "since tracking"} />
          <Stat label="Highest" value={money(item.highestObserved, item.currency)} note="since tracking" />
          <Stat
            label="Usual price"
            value={money(usual, item.currency)}
            note={
              usual !== null && item.effectivePrice !== null && Math.abs(item.effectivePrice - usual) / usual >= 0.01
                ? `now ${percent(((item.effectivePrice - usual) / usual) * 100)} ${item.effectivePrice < usual ? "below" : "above"}`
                : "same as now"
            }
          />
          <Stat
            label="Tracked for"
            value={item.trackingDays < 1 ? "Less than a day" : plural(item.trackingDays, "day")}
            note={plural(item.priceChangeCount, "change")}
          />
        </dl>
      ) : null}

      {changes.length > 0 && range !== "keepa" ? (
        <div className="mt-3">
          <Button size="sm" tone="quiet" className="-ml-3" aria-expanded={showTable} onClick={() => setShowTable((value) => !value)}>
            {showTable ? "Hide price list" : "Show as a list"}
          </Button>
          {showTable ? (
            <div className="mt-2 max-h-72 overflow-y-auto">
              <table className="w-full text-left">
                <thead className="sticky top-0 bg-surface text-sm text-ink-3">
                  <tr>
                    <th scope="col" className="pb-1.5 font-normal">
                      Since
                    </th>
                    <th scope="col" className="pb-1.5 text-right font-normal">
                      Price
                    </th>
                    <th scope="col" className="pb-1.5 text-right font-normal">
                      Change
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {changes.map((entry) => (
                    <tr key={entry.at} className="h-8">
                      <td className="text-ink-2">{dateTime(entry.at)}</td>
                      <td className="text-right font-medium">{money(entry.price, item.currency)}</td>
                      <td className="text-right text-sm">
                        {entry.from === null ? (
                          <span className="text-ink-3">First price</span>
                        ) : (
                          <Change from={entry.from} to={entry.price} currency={item.currency} />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}
    </Panel>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div>
      <dt className="text-sm text-ink-3">{label}</dt>
      <dd className="mt-0.5 font-semibold">{value}</dd>
      {note ? <dd className="text-sm text-ink-3">{note}</dd> : null}
    </div>
  );
}

function KeepaChart({ id, title }: { id: number; title: string }) {
  const [span, setSpan] = useState<"90" | "365" | "all">("365");
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const src = `/api/items/${id}/history-chart?range=${span}&theme=light`;
  useEffect(() => setState("loading"), [src]);
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink-2">Years of prices, drawn by keepa.com.</p>
        <Segmented
          label="Keepa time range"
          value={span}
          onChange={setSpan}
          options={[
            { value: "90", label: "3 months" },
            { value: "365", label: "1 year" },
            { value: "all", label: "All" },
          ]}
        />
      </div>
      {state === "failed" ? (
        <Empty title="Keepa has no chart for this item right now">Your own price history above keeps working.</Empty>
      ) : (
        <div className="relative overflow-hidden rounded-lg bg-white p-2">
          {state === "loading" ? <Skeleton className="absolute inset-0 rounded-lg" /> : null}
          <img
            key={src}
            src={src}
            alt={`Keepa price history of ${title}`}
            className="mx-auto block min-h-52 w-full max-w-[1000px] object-contain"
            onLoad={() => setState("ready")}
            onError={() => setState("failed")}
          />
        </div>
      )}
    </div>
  );
}

function AlertSettings({ item }: { item: TrackedItem }) {
  const settings = useSettings().data;
  const [target, setTarget] = useState(item.targetPrice !== null ? String(item.targetPrice) : "");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setTarget(item.targetPrice !== null ? String(item.targetPrice) : ""), [item.targetPrice]);

  const save = useAction(
    (payload: Parameters<typeof api.patchItem>[1]) => api.patchItem(item.id, payload),
    (_, payload) => {
      if (payload.targetPrice !== undefined) {
        return payload.targetPrice === null ? "Target price removed." : `Alert set at ${money(payload.targetPrice, item.currency)}.`;
      }
      if (payload.snoozeDays !== undefined) return payload.snoozeDays ? `Quiet for ${plural(payload.snoozeDays, "day")}.` : "Alerts are on again.";
      return "Saved.";
    },
  );

  const text = target.trim().replace(",", ".");
  const value = text === "" ? null : Number(text);
  const changed = value !== item.targetPrice;
  const snoozed = item.snoozedUntil !== null && Date.parse(item.snoozedUntil) > Date.now();

  function submit(event: FormEvent) {
    event.preventDefault();
    if (value !== null && !(value > 0)) {
      setError("Enter a price above 0, or empty the field.");
      return;
    }
    setError(null);
    save.mutate({ targetPrice: value });
  }

  return (
    <Panel title="When to alert you">
      <form onSubmit={submit} noValidate className="flex items-start gap-2">
        <Field label="Target price" error={error} className="flex-1">
          {(props) => (
            <Input
              {...props}
              inputMode="decimal"
              autoComplete="off"
              placeholder="No target"
              value={target}
              onChange={(event) => setTarget(event.target.value)}
            />
          )}
        </Field>
        <Button type="submit" className="mt-6" disabled={!changed} busy={save.isPending && changed}>
          Save
        </Button>
      </form>
      <Field label="Also alert me about" className="mt-4">
        {(props) => (
          <Select
            {...props}
            value={item.sensitivity ?? ""}
            onChange={(event) => save.mutate({ sensitivity: (event.target.value || null) as SensitivityPreset | null })}
          >
            <option value="">
              As in Settings{settings ? `: ${SENSITIVITY_LABEL[settings.defaultSensitivity].replace(/ \(.*/, "").toLowerCase()}` : ""}
            </option>
            {(Object.keys(SENSITIVITY_LABEL) as SensitivityPreset[]).map((key) => (
              <option key={key} value={key}>
                {SENSITIVITY_LABEL[key]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {snoozed ? (
          <>
            <p className="text-sm text-ink-2">Quiet until {shortDate(item.snoozedUntil)}</p>
            <Button size="sm" onClick={() => save.mutate({ snoozeDays: null })}>
              Turn alerts back on
            </Button>
          </>
        ) : (
          <>
            <Moon size={16} aria-hidden className="text-ink-3" />
            <span className="text-sm text-ink-2">Stay quiet for</span>
            {[3, 7, 30].map((days) => (
              <Button key={days} size="sm" onClick={() => save.mutate({ snoozeDays: days })}>
                {days} days
              </Button>
            ))}
          </>
        )}
      </div>
      {settings && !settings.discordWebhookConfigured ? (
        <p className="mt-4 text-sm text-ink-2">
          Alerts need a Discord webhook.{" "}
          <Link to="/settings/alerts" className="text-accent-ink underline">
            Add one in Settings
          </Link>
        </p>
      ) : null}
    </Panel>
  );
}

function EbaySummary({ item, comparison }: { item: TrackedItem; comparison: ItemDetail["comparison"] }) {
  const link = comparison?.link;
  const ebay = link?.bestEbayAllInCad ?? null;
  const amazon = link?.amazonAllInCad ?? comparison?.amazonBreakdown.allInPrice ?? null;
  return (
    <Panel
      title="Compared with eBay"
      action={
        comparison ? (
          <Link to={`/compare/${item.id}`} className={buttonClass("quiet", "sm")}>
            Open
            <ArrowRight size={15} aria-hidden />
          </Link>
        ) : null
      }
    >
      {!comparison || !link?.lastComparedAt ? (
        <Empty
          title="Not compared yet"
          action={
            comparison ? (
              <Link to={`/compare/${item.id}`} className={buttonClass()}>
                Compare now
              </Link>
            ) : null
          }
        >
          Vantage can look for the same product on eBay, with tax, shipping and import fees counted in.
        </Empty>
      ) : (
        <>
          <dl className="flex flex-col gap-2">
            {[
              { label: "Amazon, everything included", value: amazon, wins: link.winner === "amazon" },
              { label: "Best on eBay, everything included", value: ebay, wins: link.winner === "ebay" },
            ].map((row) => (
              <div key={row.label} className="flex items-baseline justify-between gap-4">
                <dt className="text-ink-2">{row.label}</dt>
                <dd className={cx("font-semibold", row.wins && "text-good")}>
                  {row.value === null ? <span className="font-normal text-ink-3">No match</span> : money(row.value, "CAD")}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-sm text-ink-2">{link.verdict}</p>
          <p className="mt-1 text-sm text-ink-3">
            Compared <TimeAgo iso={link.lastComparedAt} />, {plural(link.matchCount, "match", "matches")}
          </p>
        </>
      )}
    </Panel>
  );
}

function ItemAlerts({ alerts }: { alerts: ItemDetail["alerts"] }) {
  const sent = alerts.filter((entry) => entry.status !== "suppressed").slice(0, 8);
  if (sent.length === 0) return null;
  return (
    <Panel title="Alerts for this item">
      <ul className="flex flex-col gap-2.5">
        {sent.map((entry) => (
          <li key={entry.id} className="flex items-baseline justify-between gap-4">
            <span className="min-w-0">
              {entry.triggerReason}
              {entry.status === "failed" ? <span className="ml-2 text-bad">not delivered</span> : null}
            </span>
            <span className="shrink-0 text-sm text-ink-3">
              {money(entry.effectivePrice, entry.currency)}, <TimeAgo iso={entry.createdAt} />
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
