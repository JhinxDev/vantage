import { ArrowLeft, Check, Plus, RefreshCw, RotateCcw, Search, SlidersHorizontal, X } from "lucide-react";
import { type FormEvent, type ReactNode, useMemo, useState } from "react";
import { api } from "../api";
import { rulesFrom, rulesPayload, SearchRulesFields } from "../app/SearchRules";
import { useAction, useComparison, useComparisons, useJob } from "../lib/data";
import { money, percent, plural, shortTitle } from "../lib/format";
import { Link, navigate, useQueryParam, useRoute } from "../lib/router";
import type { CrossMarketComparisonDetail, CrossMarketComparisonSummary, CrossMarketMatch } from "../types";
import { Button, buttonClass, IconButton, Input, OutLink, Select } from "../ui/controls";
import { cx } from "../ui/cx";
import { Empty, LoadError, Notice, PageHeader, Panel, ProductImage, Skeleton, SkeletonRows, Tag, TimeAgo } from "../ui/display";
import { Dialog, toast } from "../ui/overlay";

type Filter = "all" | "ebay" | "amazon" | "pending";

export default function Compare() {
  const { id } = useRoute();
  const [filter, setFilter] = useQueryParam<Filter>("show", "all");
  const [query, setQuery] = useState("");
  const comparisons = useComparisons();
  const job = useJob("comparison_scan");
  const scanAll = useAction(api.scanAllComparisons, (result) => {
    if (result.mode === "extension_research") {
      return `${plural(result.queueLength, "item")} waiting. Press “Compare with eBay” in the browser extension to search them.`;
    }
    return result.alreadyRunning ? "A comparison is already running." : null;
  });

  const all = comparisons.data?.comparisons;
  const counts = useMemo(() => {
    const result: Record<Filter, number> = { all: 0, ebay: 0, amazon: 0, pending: 0 };
    for (const entry of all ?? []) {
      result.all += 1;
      result[groupOf(entry)] += 1;
    }
    return result;
  }, [all]);

  const rows = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (all ?? [])
      .filter((entry) => filter === "all" || groupOf(entry) === filter)
      .filter((entry) => words.every((word) => `${entry.amazonItem.title} ${entry.link.query}`.toLowerCase().includes(word)))
      .sort((a, b) => savings(b) - savings(a));
  }, [all, filter, query]);

  const shown = id ?? rows[0]?.amazonItem.id ?? null;
  const search = window.location.search;
  const automatic = comparisons.data?.ebayApiConfigured ?? true;

  return (
    <div className="flex flex-col gap-4">
      <div className={cx("flex flex-col gap-4", id !== null && "max-lg:hidden")}>
        <PageHeader title="Amazon vs eBay">
          {all?.length ? (
            <Button
              tone="primary"
              icon={RefreshCw}
              busy={scanAll.isPending || job?.status === "running"}
              onClick={() => scanAll.mutate()}
            >
              Compare all
            </Button>
          ) : null}
        </PageHeader>
        {!automatic && all?.length ? (
          <Notice
            title="eBay is searched through your browser"
            actions={
              <Link to="/settings/ebay" className={buttonClass()}>
                Add an eBay key
              </Link>
            }
          >
            Open a search from an item and the browser extension reads the results. With a free eBay key the server compares
            everything by itself.
          </Notice>
        ) : null}
      </div>

      {comparisons.error && !comparisons.data ? (
        <LoadError error={comparisons.error} onRetry={() => void comparisons.refetch()} />
      ) : null}

      {all?.length === 0 ? (
        <Panel>
          <Empty
            title="No Amazon items to compare yet"
            action={
              <Link to="/settings/extension" className={buttonClass("primary")}>
                Set up the browser extension
              </Link>
            }
          >
            Everything in your Amazon cart and Saved for later is compared with eBay, with tax, shipping and import costs
            counted in.
          </Empty>
        </Panel>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)] xl:grid-cols-[24rem_minmax(0,1fr)]">
          <section
            aria-label="Compared items"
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
                  aria-label="Search compared items"
                  placeholder="Search compared items"
                  className="pl-9"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <Select aria-label="Which items" value={filter} onChange={(event) => setFilter(event.target.value as Filter)}>
                <option value="all">All items ({counts.all})</option>
                <option value="ebay">Cheaper on eBay ({counts.ebay})</option>
                <option value="amazon">Amazon is fine ({counts.amazon})</option>
                <option value="pending">No eBay price yet ({counts.pending})</option>
              </Select>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto pb-2">
              {comparisons.isPending ? <SkeletonRows rows={8} /> : null}
              {all && rows.length === 0 ? (
                <div className="px-4 pb-2">
                  <Empty
                    title="No item matches"
                    action={
                      <Button
                        size="sm"
                        onClick={() => {
                          setQuery("");
                          setFilter("all");
                        }}
                      >
                        Show all
                      </Button>
                    }
                  />
                </div>
              ) : null}
              <ul>
                {rows.map((entry) => (
                  <ListRow key={entry.amazonItem.id} entry={entry} active={entry.amazonItem.id === shown} search={search} />
                ))}
              </ul>
            </div>
          </section>

          <div className={cx("min-w-0", id === null && "max-lg:hidden")}>
            {shown !== null ? <Detail key={shown} id={shown} search={search} automatic={automatic} /> : null}
          </div>
        </div>
      )}
    </div>
  );
}

function groupOf(entry: CrossMarketComparisonSummary): Exclude<Filter, "all"> {
  if (entry.link.bestEbayAllInCad === null || entry.link.winner === "pending") return "pending";
  return entry.link.winner === "ebay" ? "ebay" : "amazon";
}

const savings = (entry: CrossMarketComparisonSummary) => entry.link.savingsCad ?? Number.NEGATIVE_INFINITY;

function ListRow({ entry, active, search }: { entry: CrossMarketComparisonSummary; active: boolean; search: string }) {
  const { amazonItem, link } = entry;
  const group = groupOf(entry);
  return (
    <li
      className={cx(
        "row-link mx-1.5 flex items-center gap-3 rounded-lg px-2.5 py-2",
        active && "lg:bg-accent-soft lg:hover:bg-accent-soft",
      )}
    >
      <ProductImage src={amazonItem.imageUrl} />
      <div className="min-w-0 flex-1">
        <Link
          to={`/compare/${amazonItem.id}${search}`}
          title={amazonItem.title}
          aria-current={active ? "true" : undefined}
          className="row-target block truncate font-medium"
        >
          {shortTitle(amazonItem.title, 56)}
        </Link>
        <p className="mt-0.5 truncate text-sm text-ink-3">
          {group === "pending"
            ? link.lastComparedAt
              ? "No match on eBay"
              : "Not compared yet"
            : `${money(link.amazonAllInCad, "CAD")} on Amazon`}
        </p>
      </div>
      {group === "ebay" && link.savingsCad ? (
        <span className="shrink-0 text-right">
          <span className="block font-semibold text-good">{money(link.savingsCad, "CAD")}</span>
          <span className="block text-sm text-ink-3">less on eBay</span>
        </span>
      ) : group === "amazon" ? (
        <span className="shrink-0 text-sm text-ink-3">Amazon is fine</span>
      ) : null}
    </li>
  );
}

function Detail({ id, search, automatic }: { id: number; search: string; automatic: boolean }) {
  const detail = useComparison(id);
  if (detail.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-72 rounded-[14px]" />
        <Skeleton className="h-60 rounded-[14px]" />
      </div>
    );
  }
  if (!detail.data) {
    return (
      <LoadError error={detail.error ?? new Error("This comparison does not exist.")} onRetry={() => void detail.refetch()} />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <Link to={`/compare${search}`} className={cx(buttonClass("quiet", "sm"), "self-start lg:hidden")}>
        <ArrowLeft size={16} aria-hidden />
        All comparisons
      </Link>
      <Verdict data={detail.data} automatic={automatic} />
      <Matches data={detail.data} automatic={automatic} />
    </div>
  );
}

function headline({ link }: CrossMarketComparisonDetail): string {
  if (!link.lastComparedAt) return "Not compared yet";
  if (link.bestEbayAllInCad === null) return "Nothing on eBay matches this item";
  const amount = money(Math.abs(link.savingsCad ?? 0), "CAD");
  if (link.winner === "ebay") return `${amount} less on eBay`;
  if (link.winner === "amazon") return `Amazon is ${amount} cheaper`;
  return "About the same on both";
}

function Verdict({ data, automatic }: { data: CrossMarketComparisonDetail; automatic: boolean }) {
  const { amazonItem, amazonBreakdown: amazon, link, matches } = data;
  const [editing, setEditing] = useState(false);
  const best = matches.find((match) => match.status !== "dismissed" && match.allInPrice === link.bestEbayAllInCad) ?? null;
  const scan = useAction(
    () => api.scanComparison(amazonItem.id),
    (result) => {
      if (!result.error) return "Compared again.";
      toast(result.error, { tone: "bad" });
      return null;
    },
  );

  const rows: Array<{ label: string; amazon: string; ebay: string }> = [
    { label: "Price", amazon: money(amazon.listedPrice, "CAD"), ebay: best ? money(best.listedPrice, "CAD") : "" },
    ...(amazon.couponDiscount > 0
      ? [{ label: "Coupon", amazon: `-${money(amazon.couponDiscount, "CAD")}`, ebay: best ? "None" : "" }]
      : []),
    { label: "Shipping", amazon: free(amazon.shipping), ebay: best ? free(best.shippingCost) : "" },
    ...(best && best.importCharges > 0
      ? [{ label: "Import costs", amazon: "None", ebay: money(best.importCharges, "CAD") }]
      : []),
    {
      label: `Tax (${data.taxProfile.label})`,
      amazon: money(amazon.estimatedTax, "CAD"),
      ebay: best ? money(best.estimatedTax, "CAD") : "",
    },
  ];

  return (
    <Panel>
      <div className="flex items-center gap-3">
        <ProductImage src={amazonItem.imageUrl} />
        <div className="min-w-0 flex-1">
          <Link
            to={`/items/${amazonItem.id}`}
            title={amazonItem.title}
            className="line-clamp-2 text-ink-2 underline-offset-2 hover:text-ink hover:underline"
          >
            {shortTitle(amazonItem.title, 110)}
          </Link>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <h2 className={cx("text-2xl font-semibold tracking-[-0.02em]", link.winner === "ebay" && "text-good")}>
            {headline(data)}
          </h2>
          <p className="mt-1 text-sm text-ink-3">
            {link.lastComparedAt ? (
              <>
                Everything included. Compared <TimeAgo iso={link.lastComparedAt} />
              </>
            ) : (
              "Prices below will include tax, shipping and import costs."
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {automatic ? (
            <Button tone="primary" icon={RefreshCw} busy={scan.isPending} onClick={() => scan.mutate()}>
              Compare now
            </Button>
          ) : (
            <OutLink href={data.searchUrl} tone="primary" icon={Search}>
              Search on eBay
            </OutLink>
          )}
          <Button icon={SlidersHorizontal} onClick={() => setEditing(true)}>
            Edit search
          </Button>
        </div>
      </div>

      <table className="mt-5 w-full max-w-2xl text-left">
        <thead className="text-sm text-ink-3">
          <tr>
            <th scope="col" className="pb-2 font-normal">
              <span className="sr-only">Part of the price</span>
            </th>
            <th scope="col" className="w-1/3 pb-2 text-right font-normal">
              Amazon
            </th>
            <th scope="col" className="w-1/3 pb-2 text-right font-normal">
              Best on eBay
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className="h-8 text-ink-2">
              <th scope="row" className="font-normal">
                {row.label}
              </th>
              <td className="text-right">{row.amazon}</td>
              <td className="text-right">{row.ebay || <NoValue />}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="h-11 border-t border-stroke font-semibold">
            <th scope="row" className="font-semibold">
              You pay
            </th>
            <td className={cx("text-right", link.winner === "amazon" && "text-good")}>{money(amazon.allInPrice, "CAD")}</td>
            <td className={cx("text-right", link.winner === "ebay" && "text-good")}>
              {link.bestEbayAllInCad === null ? <NoValue /> : money(link.bestEbayAllInCad, "CAD")}
            </td>
          </tr>
        </tfoot>
      </table>
      <p className="mt-2 text-sm text-ink-3">
        <Link to="/settings/costs" className="underline underline-offset-2 hover:text-ink">
          Change taxes and fees
        </Link>
      </p>

      <Dialog open={editing} onClose={() => setEditing(false)} title="eBay search for this item">
        <EditSearch data={data} onClose={() => setEditing(false)} />
      </Dialog>
    </Panel>
  );
}

const free = (amount: number) => (amount > 0 ? money(amount, "CAD") : "Free");

const NoValue = (): ReactNode => (
  <>
    <span aria-hidden className="text-ink-3">
      –
    </span>
    <span className="sr-only">No value</span>
  </>
);

function EditSearch({ data, onClose }: { data: CrossMarketComparisonDetail; onClose: () => void }) {
  const [rules, setRules] = useState(() => rulesFrom(data.link));
  const [touched, setTouched] = useState(false);
  const id = data.amazonItem.id;
  const save = useAction(() => api.patchComparison(id, rulesPayload(rules)), "Search saved.");
  const reset = useAction(() => api.patchComparison(id, { resetQuery: true }), "Search words taken from the Amazon title again.");

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!rules.query.trim()) return;
    save.mutate(undefined, { onSuccess: onClose });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4 px-5 pt-3 pb-5">
      <SearchRulesFields
        rules={rules}
        onChange={setRules}
        queryError={touched && !rules.query.trim() ? "Enter what to search for." : null}
      />
      <div className="flex flex-wrap justify-between gap-2">
        <Button
          tone="quiet"
          icon={RotateCcw}
          className="-ml-3"
          busy={reset.isPending}
          onClick={() =>
            reset.mutate(undefined, { onSuccess: (result) => setRules(rulesFrom(result.comparison.link)) })
          }
        >
          Use Amazon title
        </Button>
        <div className="flex gap-2">
          <Button tone="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" tone="primary" busy={save.isPending}>
            Save
          </Button>
        </div>
      </div>
    </form>
  );
}

function Matches({ data, automatic }: { data: CrossMarketComparisonDetail; automatic: boolean }) {
  const matches = data.matches.filter((match) => match.status !== "dismissed");
  return (
    <Panel
      flush
      title="Matching offers on eBay"
      action={
        <div className="flex flex-wrap gap-1">
          {automatic ? (
            <OutLink href={data.searchUrl} tone="quiet" size="sm">
              Open search
            </OutLink>
          ) : null}
          <OutLink href={data.soldCompsUrl} tone="quiet" size="sm">
            Sold prices
          </OutLink>
        </div>
      }
    >
      {matches.length === 0 ? (
        <div className="px-4 pb-2 md:px-5">
          <Empty title={data.link.lastComparedAt ? "No offer is close enough" : "No offers yet"}>
            {data.link.lastComparedAt
              ? "Listings for other models, accessories and broken units are left out. A shorter search can find more."
              : automatic
                ? "Press Compare now and the offers for the same product appear here."
                : "Press Search on eBay with the browser extension on, and the offers for the same product appear here."}
          </Empty>
        </div>
      ) : (
        <ul className="divide-y divide-stroke">
          {matches.map((match) => (
            <MatchRow key={match.id} match={match} />
          ))}
        </ul>
      )}
    </Panel>
  );
}

function MatchRow({ match }: { match: CrossMarketMatch }) {
  const set = useAction(
    (status: "active" | "tracked" | "dismissed") => api.patchComparisonMatch(match.id, status),
    (result, status) => {
      if (status === "active") return null;
      const tracked = result.trackedItem;
      toast(status === "tracked" ? "Now tracking this offer." : "Offer hidden.", {
        action:
          status === "tracked" && tracked
            ? { label: "Open", run: () => navigate(`/items/${tracked.id}`) }
            : { label: "Undo", run: () => set.mutate("active") },
      });
      return null;
    },
  );
  const diff = match.savingsVsAmazonCad;
  const facts = [
    match.conditionLabel,
    match.sellerLocation,
    match.listingType === "auction" ? "Auction" : null,
    `${money(match.listedPrice, "CAD")} plus ${money(match.allInPrice - match.listedPrice, "CAD")} tax and costs`,
  ].filter(Boolean);
  return (
    <li className="flex items-center gap-x-3 gap-y-2 px-4 py-3 max-sm:flex-wrap md:px-5">
      <ProductImage src={match.imageUrl} />
      <div className="min-w-0 flex-1 max-sm:basis-56">
        <a
          href={match.url}
          target="_blank"
          rel="noreferrer noopener"
          title={match.title}
          className="line-clamp-2 font-medium underline-offset-2 hover:underline"
        >
          {match.title}
        </a>
        <p className="mt-0.5 text-sm text-ink-3">{facts.join(", ")}</p>
      </div>
      <div className="shrink-0 text-right max-sm:ml-14 max-sm:flex-1 max-sm:text-left">
        <p className="font-semibold">{money(match.allInPrice, "CAD")}</p>
        {diff === null ? null : (
          <p className={cx("text-sm", diff > 0 ? "text-good" : "text-ink-3")}>
            {Math.abs(diff) < 0.01
              ? "same as Amazon"
              : `${money(Math.abs(diff), "CAD")} ${diff > 0 ? "less" : "more"}${
                  match.savingsVsAmazonPct ? `, ${percent(match.savingsVsAmazonPct)}` : ""
                }`}
          </p>
        )}
      </div>
      <div className="flex shrink-0 gap-1">
        {match.status === "tracked" ? (
          <Tag tone="accent" icon={Check}>
            Tracked
          </Tag>
        ) : (
          <IconButton icon={Plus} label="Track this offer" busy={set.isPending} onClick={() => set.mutate("tracked")} />
        )}
        <IconButton icon={X} label="Not the same product, hide it" disabled={set.isPending} onClick={() => set.mutate("dismissed")} />
      </div>
    </li>
  );
}
