import { ArrowLeft, Check, Pause, Pencil, Play, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { api } from "../../api";
import { JUNK_WORDS, rulesFrom, rulesPayload, type SearchRules, SearchRulesFields } from "../../app/SearchRules";
import { useAction } from "../../lib/data";
import { money, percent, plural } from "../../lib/format";
import { Link, navigate } from "../../lib/router";
import type { EbayHunt, EbayHuntListing } from "../../types";
import { Button, buttonClass, Field, IconButton, Input, OutLink } from "../../ui/controls";
import { cx } from "../../ui/cx";
import { Empty, LoadError, Panel, ProductImage, Skeleton, SkeletonRows, Tag, TimeAgo } from "../../ui/display";
import { ConfirmDialog, Dialog, Menu, toast } from "../../ui/overlay";
import { FindHeader } from "./FindHeader";

export default function Hunts({ id }: { id: number | null }) {
  const [creating, setCreating] = useState(false);
  const hunts = useQuery({ queryKey: ["hunts"], queryFn: api.listEbayHunts });
  const rows = hunts.data?.hunts;
  const shown = id ?? rows?.[0]?.id ?? null;

  return (
    <div className="flex flex-col gap-4">
      <div className={cx(id !== null && "max-lg:hidden")}>
        <FindHeader tab="hunts">
          <Button tone="primary" icon={Plus} onClick={() => setCreating(true)}>
            New hunt
          </Button>
        </FindHeader>
      </div>

      {hunts.error && !hunts.data ? <LoadError error={hunts.error} onRetry={() => void hunts.refetch()} /> : null}

      {rows?.length === 0 ? (
        <Panel>
          <Empty
            title="No hunt yet"
            action={
              <Button tone="primary" icon={Plus} onClick={() => setCreating(true)}>
                New hunt
              </Button>
            }
          >
            A hunt suits things you would buy used or whenever the price is right, such as a lens or a graphics card.
          </Empty>
        </Panel>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)] xl:grid-cols-[24rem_minmax(0,1fr)]">
          <section aria-label="Your hunts" className={cx("panel min-w-0 py-2 lg:sticky lg:top-5", id !== null && "max-lg:hidden")}>
            {hunts.isPending ? <SkeletonRows rows={4} /> : null}
            <ul>
              {rows?.map((hunt) => (
                <li
                  key={hunt.id}
                  className={cx(
                    "row-link mx-1.5 rounded-lg px-3 py-2.5",
                    hunt.id === shown && "lg:bg-accent-soft lg:hover:bg-accent-soft",
                  )}
                >
                  <div className="flex items-center justify-between gap-3">
                    <Link
                      to={`/find/hunts/${hunt.id}`}
                      aria-current={hunt.id === shown ? "true" : undefined}
                      className="row-target min-w-0 truncate font-medium"
                    >
                      {hunt.name}
                    </Link>
                    {!hunt.enabled ? (
                      <Tag>Paused</Tag>
                    ) : hunt.stealCount > 0 ? (
                      <Tag tone="good">{plural(hunt.stealCount, "steal")}</Tag>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate text-sm text-ink-3">
                    {hunt.lowestLandedCad === null
                      ? "Not searched yet"
                      : `From ${money(hunt.lowestLandedCad, "CAD")}${
                          hunt.marketMedianCad === null ? "" : `, usually ${money(hunt.marketMedianCad, "CAD")}`
                        }`}
                  </p>
                </li>
              ))}
            </ul>
          </section>
          <div className={cx("min-w-0", id === null && "max-lg:hidden")}>
            {shown !== null ? (
              <Detail key={shown} id={shown} automatic={hunts.data?.ebayApiConfigured ?? true} />
            ) : null}
          </div>
        </div>
      )}

      <Dialog open={creating} onClose={() => setCreating(false)} title="New eBay hunt">
        <HuntForm onClose={() => setCreating(false)} />
      </Dialog>
    </div>
  );
}

const EMPTY_RULES: SearchRules = {
  query: "",
  include: "",
  exclude: JUNK_WORDS,
  condition: "any",
  format: "bin",
  canadaOnly: true,
  notify: true,
};

function HuntForm({ hunt, onClose }: { hunt?: EbayHunt; onClose: () => void }) {
  const [rules, setRules] = useState<SearchRules>(() => (hunt ? rulesFrom(hunt) : EMPTY_RULES));
  const [name, setName] = useState(hunt?.name ?? "");
  const [target, setTarget] = useState(hunt?.targetPrice ? String(hunt.targetPrice) : "");
  const [touched, setTouched] = useState(false);
  const targetPrice = target.trim() === "" ? null : Number(target.replace(",", "."));
  const targetError = targetPrice !== null && !(targetPrice > 0) ? "Enter a price above 0, or leave it empty." : null;
  const save = useAction(
    async () => {
      const payload = { ...rulesPayload(rules), name: name.trim() || rules.query.trim(), targetPrice };
      return hunt ? (await api.patchEbayHunt(hunt.id, payload)).hunt : (await api.createEbayHunt(payload)).hunt;
    },
    hunt ? "Hunt saved." : "Hunt created.",
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!rules.query.trim() || targetError) return;
    save.mutate(undefined, {
      onSuccess: (saved) => {
        onClose();
        if (!hunt) navigate(`/find/hunts/${saved.id}`);
      },
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4 px-5 pt-3 pb-5">
      <SearchRulesFields
        rules={rules}
        onChange={setRules}
        autoFocus={!hunt}
        queryError={touched && !rules.query.trim() ? "Enter what to search for." : null}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Target price, optional" hint="With shipping." error={touched ? targetError : null}>
          {(props) => (
            <Input {...props} inputMode="decimal" autoComplete="off" value={target} onChange={(event) => setTarget(event.target.value)} />
          )}
        </Field>
        <Field label="Name, optional">
          {(props) => (
            <Input {...props} autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
          )}
        </Field>
      </div>
      <div className="flex justify-end gap-2">
        <Button tone="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" tone="primary" busy={save.isPending}>
          {hunt ? "Save" : "Create hunt"}
        </Button>
      </div>
    </form>
  );
}

function Detail({ id, automatic }: { id: number; automatic: boolean }) {
  const detail = useQuery({ queryKey: ["hunt", id], queryFn: () => api.getEbayHunt(id) });
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const toggle = useAction(
    (enabled: boolean) => api.patchEbayHunt(id, { enabled }),
    (_, enabled) => (enabled ? "Hunt is on again." : "Hunt paused."),
  );
  const remove = useAction(() => api.deleteEbayHunt(id), "Hunt deleted.");
  const research = useAction(
    () => api.researchEbayHunt(id),
    (result) => {
      if (!result.error) return "Searched eBay again.";
      toast(result.error, { tone: "bad" });
      return null;
    },
  );

  if (detail.isPending) return <Skeleton className="h-80 rounded-[14px]" />;
  if (!detail.data) {
    return <LoadError error={detail.error ?? new Error("This hunt does not exist.")} onRetry={() => void detail.refetch()} />;
  }

  const { hunt, searchUrl, soldCompsUrl } = detail.data;
  const visible = detail.data.listings.filter((entry) => entry.status !== "dismissed");
  const offers = visible.filter((entry) => !entry.isSoldComp);
  const sold = visible.filter((entry) => entry.isSoldComp);
  const words = [
    hunt.includeKeywords.length ? `with ${hunt.includeKeywords.join(", ")}` : null,
    hunt.excludeKeywords.length ? `without ${hunt.excludeKeywords.join(", ")}` : null,
    hunt.canadaOnly ? "from Canada" : null,
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-4">
      <Link to="/find" className={cx(buttonClass("quiet", "sm"), "self-start lg:hidden")}>
        <ArrowLeft size={16} aria-hidden />
        All hunts
      </Link>
      <Panel>
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0 flex-1 basis-64">
            <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold tracking-[-0.01em]">
              {hunt.name}
              {hunt.enabled ? null : <Tag>Paused</Tag>}
            </h2>
            <p className="mt-1 max-w-[70ch] text-sm text-ink-3">
              “{hunt.query}”{words.length ? `, ${words.join(", ")}` : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {automatic ? (
              <Button tone="primary" icon={RefreshCw} busy={research.isPending} onClick={() => research.mutate()}>
                Search now
              </Button>
            ) : (
              <OutLink href={searchUrl} tone="primary" icon={Search}>
                Search on eBay
              </OutLink>
            )}
            <Menu
              label="More actions"
              items={[
                { label: "Edit", icon: Pencil, onSelect: () => setEditing(true) },
                hunt.enabled
                  ? { label: "Pause", icon: Pause, onSelect: () => toggle.mutate(false) }
                  : { label: "Turn on", icon: Play, onSelect: () => toggle.mutate(true) },
                { label: "Delete", icon: Trash2, danger: true, onSelect: () => setConfirmDelete(true) },
              ]}
            />
          </div>
        </div>
        <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 border-t border-stroke pt-4 @min-[52rem]:grid-cols-4">
          {[
            { label: "Cheapest now", value: hunt.lowestLandedCad === null ? "Not known" : money(hunt.lowestLandedCad, "CAD") },
            { label: "Usual price", value: hunt.marketMedianCad === null ? "Not known" : money(hunt.marketMedianCad, "CAD") },
            { label: "Your target", value: hunt.targetPrice === null ? "None" : money(hunt.targetPrice, "CAD") },
            { label: "Last searched", value: <TimeAgo iso={hunt.lastResearchedAt} /> },
          ].map((fact) => (
            <div key={fact.label}>
              <dt className="text-sm text-ink-3">{fact.label}</dt>
              <dd className="mt-0.5 font-semibold">{fact.value}</dd>
            </div>
          ))}
        </dl>
      </Panel>

      <Panel
        flush
        title="Offers"
        action={
          <div className="flex flex-wrap gap-1">
            {automatic ? (
              <OutLink href={searchUrl} tone="quiet" size="sm">
                Open search
              </OutLink>
            ) : null}
            <OutLink href={soldCompsUrl} tone="quiet" size="sm">
              Sold prices
            </OutLink>
          </div>
        }
      >
        {offers.length === 0 ? (
          <div className="px-4 pb-2 md:px-5">
            <Empty title={hunt.lastResearchedAt ? "Nothing fits right now" : "Not searched yet"}>
              {hunt.lastResearchedAt
                ? "Try fewer required words or any condition."
                : automatic
                  ? "Press Search now to get the current offers."
                  : "Press Search on eBay with the browser extension on. It reads the results and they appear here."}
            </Empty>
          </div>
        ) : (
          <ul className="divide-y divide-stroke">
            {offers.map((entry) => (
              <ListingRow key={entry.id} entry={entry} />
            ))}
          </ul>
        )}
      </Panel>

      {sold.length > 0 ? (
        <Panel flush title="Recently sold">
          <ul className="divide-y divide-stroke">
            {sold.slice(0, 10).map((entry) => (
              <li key={entry.id} className="flex items-baseline justify-between gap-4 px-4 py-2 md:px-5">
                <span className="min-w-0 truncate text-ink-2" title={entry.title}>
                  {entry.title}
                </span>
                <span className="shrink-0 font-medium">{money(entry.landedPrice, entry.currency)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <Dialog open={editing} onClose={() => setEditing(false)} title="Edit hunt">
        <HuntForm hunt={hunt} onClose={() => setEditing(false)} />
      </Dialog>
      <ConfirmDialog
        open={confirmDelete}
        title="Delete this hunt?"
        confirmLabel="Delete"
        busy={remove.isPending}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => remove.mutate(undefined, { onSuccess: () => navigate("/find", { replace: true }) })}
      >
        <p>This removes “{hunt.name}” and the offers it found. Offers you already track stay in your items.</p>
      </ConfirmDialog>
    </div>
  );
}

function ListingRow({ entry }: { entry: EbayHuntListing }) {
  const set = useAction(
    (status: "active" | "tracked" | "dismissed") => api.patchEbayHuntListing(entry.id, status),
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
  const facts = [
    entry.conditionLabel,
    entry.listingType === "auction" ? "Auction" : null,
    entry.shippingCost > 0 ? `includes ${money(entry.shippingCost, entry.currency)} shipping` : "Free shipping",
  ].filter(Boolean);
  const below = entry.pctBelowMedian;
  return (
    <li className="flex items-center gap-x-3 gap-y-2 px-4 py-3 max-sm:flex-wrap md:px-5">
      <ProductImage src={entry.imageUrl} />
      <div className="min-w-0 flex-1 max-sm:basis-56">
        <a
          href={entry.url}
          target="_blank"
          rel="noreferrer noopener"
          title={entry.title}
          className="line-clamp-2 font-medium underline-offset-2 hover:underline"
        >
          {entry.title}
        </a>
        <p className="mt-0.5 text-sm text-ink-3">{facts.join(", ")}</p>
      </div>
      <div className="shrink-0 text-right max-sm:ml-14 max-sm:flex-1 max-sm:text-left">
        <p className="font-semibold">{money(entry.landedPrice, entry.currency)}</p>
        {below === null || Math.abs(below) < 1 ? null : (
          <p className={cx("text-sm", below > 0 ? "text-good" : "text-ink-3")}>
            {percent(below)} {below > 0 ? "below" : "above"} usual
          </p>
        )}
      </div>
      <div className="flex shrink-0 gap-1">
        {entry.status === "tracked" ? (
          <Tag tone="accent" icon={Check}>
            Tracked
          </Tag>
        ) : (
          <IconButton icon={Plus} label="Track this offer" busy={set.isPending} onClick={() => set.mutate("tracked")} />
        )}
        <IconButton icon={X} label="Hide this offer" disabled={set.isPending} onClick={() => set.mutate("dismissed")} />
      </div>
    </li>
  );
}
