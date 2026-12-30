import { ArrowRight, EyeOff, Plus, Puzzle } from "lucide-react";
import { useMemo } from "react";
import { api } from "../api";
import { FreshnessNotice } from "../app/FreshnessNotice";
import { TimeChart } from "../charts/TimeChart";
import { TrendLine } from "../charts/TrendLine";
import { useAction, useComparisons, useItems, useOverview } from "../lib/data";
import { BUCKET_LABEL, money, plural, shortTitle } from "../lib/format";
import { Link } from "../lib/router";
import type { CrossMarketComparisonSummary, OverviewData, TrackedItem } from "../types";
import { Button, buttonClass, IconButton } from "../ui/controls";
import {
  Change,
  Empty,
  LoadError,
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

export default function Overview({ onTrack }: { onTrack: () => void }) {
  const overview = useOverview();
  const items = useItems();
  const comparisons = useComparisons();

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Overview">
        <Button tone="primary" icon={Plus} onClick={onTrack} className="max-md:hidden">
          Track an item
        </Button>
      </PageHeader>

      {overview.error && !overview.data ? <LoadError error={overview.error} onRetry={() => void overview.refetch()} /> : null}
      {overview.isPending ? (
        <>
          <Skeleton className="h-20 rounded-[14px]" />
          <div className="panel py-4">
            <SkeletonRows rows={8} />
          </div>
        </>
      ) : null}

      {overview.data ? (
        overview.data.counts.active === 0 ? (
          <Panel>
            <Empty
              title="Nothing is being tracked yet"
              action={
                <>
                  <Button tone="primary" icon={Plus} onClick={onTrack}>
                    Track an item
                  </Button>
                  <Link to="/settings/extension" className={buttonClass()}>
                    <Puzzle size={16} aria-hidden />
                    Set up the browser extension
                  </Link>
                </>
              }
            >
              Paste a link to a product, or let the browser extension bring in your Amazon cart, Saved for later and eBay
              watchlist.
            </Empty>
          </Panel>
        ) : (
          <>
            <FreshnessNotice overview={overview.data} />
            <Facts overview={overview.data} comparisons={comparisons.data?.comparisons ?? []} />
            <div className="grid items-start gap-4 @min-[78rem]:grid-cols-[minmax(0,1fr)_24rem]">
              <div className="flex min-w-0 flex-col gap-4">
                <WorthBuying overview={overview.data} />
                <ItemTable
                  items={items.data}
                  comparisons={comparisons.data?.comparisons ?? []}
                  className="@max-[78rem]:order-last"
                />
              </div>
              <div className="grid min-w-0 gap-4 @min-[44rem]:grid-cols-2 @min-[78rem]:grid-cols-1">
                <RecentChanges items={items.data ?? []} />
                <CartValue overview={overview.data} />
              </div>
            </div>
          </>
        )
      ) : null}
    </div>
  );
}

function Fact({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-ink-3">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold">
        {value}
        {note ? <span className="ml-2 text-sm font-normal text-ink-2 max-md:ml-0 max-md:block">{note}</span> : null}
      </dd>
    </div>
  );
}

function Facts({ overview, comparisons }: { overview: OverviewData; comparisons: CrossMarketComparisonSummary[] }) {
  const { counts, cartTotals } = overview;
  const ebayWins = comparisons.filter((entry) => entry.link.winner === "ebay" && (entry.link.savingsCad ?? 0) > 0);
  const best = ebayWins.reduce((top, entry) => Math.max(top, entry.link.savingsCad ?? 0), 0);
  const steals = overview.stealsRightNow.length + overview.crossMarketSteals.length;
  const worth = steals + overview.notableDrops.length;
  const parts = [
    counts.amazonCart ? `${counts.amazonCart} in cart` : null,
    counts.amazonSaved ? `${counts.amazonSaved} saved` : null,
    counts.ebayWatchlist ? `${counts.ebayWatchlist} on eBay` : null,
    counts.manual ? `${counts.manual} added` : null,
  ].filter(Boolean);
  return (
    <dl className="panel grid grid-cols-2 gap-x-6 gap-y-4 px-4 py-4 md:px-5 @min-[52rem]:grid-cols-[repeat(4,auto)] @min-[52rem]:justify-between">
      <Fact label="Tracked" value={plural(counts.active, "item")} note={parts.join(", ")} />
      <Fact
        label="Cart total"
        value={counts.amazonCart ? money(cartTotals.currentEffectiveTotal, cartTotals.currency) : "Empty"}
        note={cartTotals.potentialSavings > 0 ? `${money(cartTotals.potentialSavings, cartTotals.currency)} below usual` : undefined}
      />
      <Fact
        label="Worth buying now"
        value={worth ? plural(worth, "item") : "Nothing"}
        note={steals ? plural(steals, "steal") : undefined}
      />
      <Fact
        label="Cheaper on eBay"
        value={plural(ebayWins.length, "item")}
        note={best > 0 ? `up to ${money(best, "CAD")} less` : undefined}
      />
    </dl>
  );
}

function WorthBuying({ overview }: { overview: OverviewData }) {
  const hide = useAction(
    (item: TrackedItem) => api.patchItem(item.id, { dismissDeal: true }),
    "Hidden until the price drops further.",
  );
  const deals = [...overview.stealsRightNow, ...overview.notableDrops];
  const ebay = overview.crossMarketSteals;

  return (
    <Panel title="Worth buying now" flush>
      {deals.length + ebay.length === 0 ? (
        <p className="max-w-[70ch] px-4 pb-3 text-ink-2 md:px-5">
          Nothing is at a real low right now. Vantage compares each price with what the item usually costs and ignores
          crossed-out list prices.
        </p>
      ) : (
        <ul>
          {deals.map((item) => (
            <li key={item.id} className="row-link flex items-center gap-3 px-4 py-2.5 md:px-5">
              <ProductImage src={item.imageUrl} />
              <div className="min-w-0 flex-1">
                <Link to={`/items/${item.id}`} title={item.title} className="row-target line-clamp-1 font-medium max-sm:line-clamp-2">
                  {shortTitle(item.title)}
                </Link>
                <p className="mt-0.5 line-clamp-1 text-sm text-ink-2 max-sm:line-clamp-2">
                  {item.scoreReasons.slice(0, 2).join(", ")}
                  {item.priceStatus === "stale" ? (
                    <>
                      , price seen <PriceAge iso={item.lastPriceAt} status={item.priceStatus} />
                    </>
                  ) : null}
                </p>
              </div>
              <span className="max-sm:hidden">
                <TierTag tier={item.dealTier} />
              </span>
              <span className="w-20 text-right text-lg font-semibold">{money(item.effectivePrice, item.currency)}</span>
              <IconButton
                icon={EyeOff}
                label="Hide until it drops further"
                className="row-action max-sm:-mr-3"
                onClick={() => hide.mutate(item)}
              />
            </li>
          ))}
          {ebay.map((entry) => (
            <li key={`ebay-${entry.amazonItem.id}`} className="row-link flex items-center gap-3 px-4 py-2.5 md:px-5">
              <ProductImage src={entry.bestMatch?.imageUrl ?? entry.amazonItem.imageUrl} />
              <div className="min-w-0 flex-1">
                <Link
                  to={`/compare/${entry.amazonItem.id}`}
                  title={entry.amazonItem.title}
                  className="row-target line-clamp-1 font-medium max-sm:line-clamp-2"
                >
                  {shortTitle(entry.amazonItem.title)}
                </Link>
                <p className="mt-0.5 line-clamp-1 text-sm text-ink-2 max-sm:line-clamp-2">
                  {money(entry.link.savingsCad, "CAD")} less than Amazon with tax and shipping
                </p>
              </div>
              <span className="max-sm:hidden">
                <Tag tone="good">On eBay</Tag>
              </span>
              <span className="w-20 text-right text-lg font-semibold">{money(entry.link.bestEbayAllInCad, "CAD")}</span>
              <span aria-hidden className="grid size-9 place-items-center text-ink-3 max-md:size-11 max-sm:hidden">
                <ArrowRight size={18} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function ItemTable({
  items,
  comparisons,
  className,
}: {
  items: TrackedItem[] | undefined;
  comparisons: CrossMarketComparisonSummary[];
  className?: string;
}) {
  const ebayByItem = useMemo(() => new Map(comparisons.map((entry) => [entry.amazonItem.id, entry])), [comparisons]);
  const rows = useMemo(
    () =>
      [...(items ?? [])].sort(
        (a, b) => b.dealScore - a.dealScore || (b.priceChangedAt ?? "").localeCompare(a.priceChangedAt ?? ""),
      ),
    [items],
  );

  return (
    <Panel
      title="Everything you track"
      flush
      className={className}
      action={
        <Link to="/items" className={buttonClass("quiet", "sm")}>
          Open list
          <ArrowRight size={15} aria-hidden />
        </Link>
      }
    >
      {items === undefined ? (
        <SkeletonRows rows={8} />
      ) : (
        <>
          <table className="w-full table-fixed text-left @max-[44rem]:hidden">
            <thead className="text-sm text-ink-3">
              <tr>
                <th scope="col" className="pb-2 pl-4 font-normal md:pl-5">
                  Item
                </th>
                <th scope="col" className="w-20 pb-2 text-right font-normal">
                  Price
                </th>
                <th scope="col" className="w-24 pb-2 text-right font-normal">
                  Last change
                </th>
                <th scope="col" className="w-31 pb-2 pl-6 font-normal @max-[46rem]:hidden">
                  Last 90 days
                </th>
                <th scope="col" className="w-26 pb-2 text-right font-normal">
                  Best on eBay
                </th>
                <th scope="col" className="w-30 pr-4 pb-2 text-right font-normal md:pr-5">
                  Price seen
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.id} className="row-link h-14">
                  <td className="py-1.5 pr-4 pl-4 md:pl-5">
                    <div className="flex items-center gap-3">
                      <ProductImage src={item.imageUrl} size="sm" />
                      <div className="min-w-0">
                        <Link to={`/items/${item.id}`} title={item.title} className="row-target block truncate font-medium">
                          {shortTitle(item.title)}
                        </Link>
                        <p className="truncate text-sm text-ink-3">{BUCKET_LABEL[item.bucket]}</p>
                      </div>
                    </div>
                  </td>
                  <td className="text-right font-semibold">
                    {item.inStock ? money(item.effectivePrice, item.currency) : <span className="font-normal text-ink-3">Sold out</span>}
                  </td>
                  <td className="text-right text-sm">
                    <LastChange item={item} />
                  </td>
                  <td className="pl-6 @max-[46rem]:hidden">
                    <TrendLine trend={item.trend} currency={item.currency} />
                  </td>
                  <td className="text-right text-sm">
                    <EbayPrice entry={ebayByItem.get(item.id)} />
                  </td>
                  <td className="pr-4 text-right text-sm md:pr-5">
                    <PriceAge iso={item.lastPriceAt} status={item.priceStatus} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <ul className="@min-[44rem]:hidden">
            {rows.map((item) => (
              <li key={item.id} className="row-link flex items-center gap-3 px-4 py-2.5">
                <ProductImage src={item.imageUrl} />
                <div className="min-w-0 flex-1">
                  <Link to={`/items/${item.id}`} className="row-target line-clamp-1 font-medium">
                    {shortTitle(item.title, 56)}
                  </Link>
                  <p className="mt-0.5 text-sm">
                    <PriceAge iso={item.lastPriceAt} status={item.priceStatus} />
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-semibold">{item.inStock ? money(item.effectivePrice, item.currency) : "Sold out"}</p>
                  <p className="mt-0.5 text-sm">
                    <LastChange item={item} />
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}

function LastChange({ item }: { item: TrackedItem }) {
  if (item.previousPrice === null || item.effectivePrice === null) {
    return <span className="text-ink-3">{item.trackingDays > 0 ? "Steady" : "New"}</span>;
  }
  return <Change from={item.previousPrice} to={item.effectivePrice} currency={item.currency} compact />;
}

function EbayPrice({ entry }: { entry: CrossMarketComparisonSummary | undefined }) {
  if (!entry) return <span className="text-ink-3">Not compared</span>;
  if (entry.link.bestEbayAllInCad === null) {
    return <span className="text-ink-3">{entry.link.lastComparedAt ? "No match" : "Not checked"}</span>;
  }
  return (
    <span className={entry.link.winner === "ebay" ? "text-good" : "text-ink-2"}>
      {money(entry.link.bestEbayAllInCad, "CAD")}
    </span>
  );
}

function RecentChanges({ items }: { items: TrackedItem[] }) {
  const changes = items
    .filter((item) => item.priceChangedAt !== null && item.previousPrice !== null && item.effectivePrice !== null)
    .sort((a, b) => (b.priceChangedAt ?? "").localeCompare(a.priceChangedAt ?? ""))
    .slice(0, 6);
  return (
    <Panel title="Latest price changes" flush>
      {changes.length === 0 ? (
        <p className="px-4 pb-3 text-ink-2 md:px-5">No price has moved since tracking began.</p>
      ) : (
        <ul>
          {changes.map((item) => (
            <li key={item.id} className="row-link flex items-center gap-3 px-4 py-2 md:px-5">
              <div className="min-w-0 flex-1">
                <Link to={`/items/${item.id}`} title={item.title} className="row-target block truncate">
                  {shortTitle(item.title, 48)}
                </Link>
                <p className="text-sm text-ink-3">
                  <TimeAgo iso={item.priceChangedAt} />
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className="font-medium">{money(item.effectivePrice, item.currency)}</p>
                <p className="text-sm">
                  <Change from={item.previousPrice as number} to={item.effectivePrice as number} currency={item.currency} compact />
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function CartValue({ overview }: { overview: OverviewData }) {
  const { cartValueSeries, cartTotals } = overview;
  const points = useMemo(
    () => cartValueSeries.map((entry) => ({ t: new Date(`${entry.date}T12:00:00`).getTime(), v: entry.total })),
    [cartValueSeries],
  );
  if (points.length < 2) return null;
  return (
    <Panel title="Cart total, last 30 days">
      <TimeChart
        points={points}
        step
        currency={cartTotals.currency}
        label={`Cart total by day, now ${money(cartTotals.currentEffectiveTotal, cartTotals.currency)}`}
        height={296}
      />
    </Panel>
  );
}
