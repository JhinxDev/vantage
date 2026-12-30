import { Pause, Pencil, Play, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { api } from "../../api";
import { splitWords } from "../../app/SearchRules";
import { useAction, useJob } from "../../lib/data";
import { money, percent, plural } from "../../lib/format";
import { navigate } from "../../lib/router";
import type { RadarDeal, RadarRule } from "../../types";
import { Button, Checkbox, Field, IconButton, Input } from "../../ui/controls";
import { cx } from "../../ui/cx";
import { Empty, LoadError, Panel, ProductImage, SkeletonRows, Tag, TimeAgo } from "../../ui/display";
import { ConfirmDialog, Dialog, Menu, toast } from "../../ui/overlay";
import { FindHeader } from "./FindHeader";

const SOURCE: Record<RadarDeal["source"], string> = { rfd: "RedFlagDeals", camel: "CamelCamelCamel", ebay: "eBay" };

export default function Radar() {
  const [form, setForm] = useState<{ open: boolean; rule?: RadarRule }>({ open: false });
  const rules = useQuery({ queryKey: ["radar", "rules"], queryFn: async () => (await api.listRadarRules()).rules });
  const deals = useQuery({ queryKey: ["radar", "deals"], queryFn: async () => (await api.listRadarDeals("new")).deals });
  const job = useJob("radar_scan");
  const scan = useAction(api.scanRadar, (result) => (result.alreadyRunning ? "A search is already running." : null));
  const hasRules = (rules.data?.length ?? 0) > 0;
  const error = rules.error && !rules.data ? rules.error : deals.error && !deals.data ? deals.error : null;

  return (
    <div className="flex flex-col gap-4">
      <FindHeader tab="radar">
        {hasRules ? (
          <Button icon={RefreshCw} busy={scan.isPending || job?.status === "running"} onClick={() => scan.mutate()}>
            Search now
          </Button>
        ) : null}
        <Button tone="primary" icon={Plus} onClick={() => setForm({ open: true })}>
          New rule
        </Button>
      </FindHeader>

      {error ? (
        <LoadError
          error={error}
          onRetry={() => {
            void rules.refetch();
            void deals.refetch();
          }}
        />
      ) : null}

      {rules.data?.length === 0 ? (
        <Panel>
          <Empty
            title="No rule yet"
            action={
              <Button tone="primary" icon={Plus} onClick={() => setForm({ open: true })}>
                New rule
              </Button>
            }
          >
            A rule is a few words and a highest price, for example “2tb nvme” up to $180.
          </Empty>
        </Panel>
      ) : (
        <div className="grid items-start gap-4 @min-[64rem]:grid-cols-[minmax(0,1fr)_22rem]">
          <Panel
            flush
            title="New deals"
            action={
              job?.finishedAt ? (
                <p className="text-sm text-ink-3">
                  Searched <TimeAgo iso={job.finishedAt} />
                </p>
              ) : null
            }
          >
            {deals.isPending ? <SkeletonRows rows={5} /> : null}
            {deals.data?.length === 0 ? (
              <div className="px-4 pb-2 md:px-5">
                <Empty title="No new deal fits your rules">
                  Vantage looks again every few hours. Shorter words and a higher price limit find more.
                </Empty>
              </div>
            ) : null}
            <ul className="divide-y divide-stroke">
              {deals.data?.map((deal) => (
                <DealRow key={deal.id} deal={deal} />
              ))}
            </ul>
          </Panel>

          <Panel flush title="Your rules">
            {rules.isPending ? <SkeletonRows rows={3} /> : null}
            <ul className="divide-y divide-stroke">
              {rules.data?.map((rule) => (
                <RuleRow key={rule.id} rule={rule} onEdit={() => setForm({ open: true, rule })} />
              ))}
            </ul>
          </Panel>
        </div>
      )}

      <Dialog open={form.open} onClose={() => setForm({ open: false })} title={form.rule ? "Edit rule" : "New radar rule"}>
        <RuleForm rule={form.rule} onClose={() => setForm({ open: false })} />
      </Dialog>
    </div>
  );
}

function DealRow({ deal }: { deal: RadarDeal }) {
  const set = useAction(
    (status: "tracked" | "dismissed" | "new") => api.patchRadarDeal(deal.id, status),
    (result, status) => {
      if (status === "new") return null;
      const tracked = result.trackedItem;
      if (status === "tracked" && !tracked) {
        toast("Kept. This shop cannot be price tracked, so open the deal to buy it.");
        return null;
      }
      toast(status === "tracked" ? "Now tracking this item." : "Deal hidden.", {
        action: tracked
          ? { label: "Open", run: () => navigate(`/items/${tracked.id}`) }
          : { label: "Undo", run: () => set.mutate("new") },
      });
      return null;
    },
  );
  const facts = [
    deal.merchant ?? null,
    SOURCE[deal.source],
    deal.dropPct ? `${percent(deal.dropPct)} off` : null,
    deal.communityScore ? plural(deal.communityScore, "vote") : null,
  ].filter(Boolean);
  return (
    <li className="flex items-center gap-x-3 gap-y-2 px-4 py-3 max-sm:flex-wrap md:px-5">
      <ProductImage src={deal.imageUrl} />
      <div className="min-w-0 flex-1 max-sm:basis-56">
        <a
          href={deal.url}
          target="_blank"
          rel="noreferrer noopener"
          title={deal.title}
          className="line-clamp-2 font-medium underline-offset-2 hover:underline"
        >
          {deal.title}
        </a>
        <p className="mt-0.5 text-sm text-ink-3">
          {facts.join(", ")}, <TimeAgo iso={deal.discoveredAt} />
        </p>
      </div>
      <p className="shrink-0 text-right font-semibold max-sm:ml-14 max-sm:flex-1 max-sm:text-left">
        {deal.price === null ? <span className="font-normal text-ink-3">See deal</span> : money(deal.price, deal.currency)}
      </p>
      <div className="flex shrink-0 gap-1">
        <IconButton icon={Plus} label="Track this item" busy={set.isPending} onClick={() => set.mutate("tracked")} />
        <IconButton icon={X} label="Hide this deal" disabled={set.isPending} onClick={() => set.mutate("dismissed")} />
      </div>
    </li>
  );
}

function RuleRow({ rule, onEdit }: { rule: RadarRule; onEdit: () => void }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const toggle = useAction(
    (enabled: boolean) => api.patchRadarRule(rule.id, { enabled }),
    (_, enabled) => (enabled ? "Rule is on again." : "Rule paused."),
  );
  const remove = useAction(() => api.deleteRadarRule(rule.id), "Rule deleted.");
  const limits = [
    rule.maxPrice !== null ? `up to ${money(rule.maxPrice)}` : null,
    rule.minDropPct !== null ? `at least ${percent(rule.minDropPct)} off` : null,
    rule.minRfdScore !== null ? `${rule.minRfdScore}+ votes` : null,
  ].filter(Boolean);
  return (
    <li className={cx("flex items-start gap-2 py-2.5 pr-2 pl-4 md:pl-5", !rule.enabled && "text-ink-3")}>
      <div className="min-w-0 flex-1 py-1">
        <p className="flex items-center gap-2 font-medium">
          <span className="truncate">{rule.name}</span>
          {rule.enabled ? null : <Tag>Paused</Tag>}
        </p>
        <p className="mt-0.5 text-sm text-ink-2">{rule.keywords.join(", ")}</p>
        {limits.length ? <p className="text-sm text-ink-3">{limits.join(", ")}</p> : null}
      </div>
      <Menu
        label={`Actions for ${rule.name}`}
        items={[
          { label: "Edit", icon: Pencil, onSelect: onEdit },
          rule.enabled
            ? { label: "Pause", icon: Pause, onSelect: () => toggle.mutate(false) }
            : { label: "Turn on", icon: Play, onSelect: () => toggle.mutate(true) },
          { label: "Delete", icon: Trash2, danger: true, onSelect: () => setConfirmDelete(true) },
        ]}
      />
      <ConfirmDialog
        open={confirmDelete}
        title="Delete this rule?"
        confirmLabel="Delete"
        busy={remove.isPending}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => remove.mutate()}
      >
        <p>“{rule.name}” stops looking for deals. Deals it already found stay in the list.</p>
      </ConfirmDialog>
    </li>
  );
}

const PRESETS = [
  { name: "Storage", keywords: "nvme, ssd, hard drive", exclude: "enclosure, case, adapter", drop: "20" },
  { name: "Mini PCs and network", keywords: "mini pc, ddr5, synology, unifi", exclude: "cable, sticker", drop: "15" },
  { name: "Audio and desk", keywords: "headphones, mx master, keychron, airpods", exclude: "case, earpads, skin", drop: "20" },
  { name: "Monitors", keywords: "oled monitor, 4k monitor, 27 inch monitor", exclude: "arm, mount, stand", drop: "20" },
];

function RuleForm({ rule, onClose }: { rule?: RadarRule; onClose: () => void }) {
  const [name, setName] = useState(rule?.name ?? "");
  const [keywords, setKeywords] = useState(rule?.keywords.join(", ") ?? "");
  const [exclude, setExclude] = useState(rule?.excludeKeywords.join(", ") ?? "");
  const [maxPrice, setMaxPrice] = useState(rule?.maxPrice?.toString() ?? "");
  const [drop, setDrop] = useState(rule?.minDropPct?.toString() ?? "");
  const [votes, setVotes] = useState(rule?.minRfdScore?.toString() ?? "");
  const [notify, setNotify] = useState(rule?.notifyDiscord ?? true);
  const [touched, setTouched] = useState(false);

  const words = splitWords(keywords);
  const number = (text: string) => (text.trim() === "" ? null : Number(text.replace(",", ".")));
  const bad = (text: string) => {
    const value = number(text);
    return touched && value !== null && !(value >= 0) ? "Enter a number, or leave it empty." : null;
  };
  const save = useAction(
    async () => {
      const payload = {
        name: name.trim() || words[0],
        keywords: words,
        excludeKeywords: splitWords(exclude),
        maxPrice: number(maxPrice),
        minDropPct: number(drop),
        minRfdScore: number(votes),
        notifyDiscord: notify,
      };
      return rule
        ? api.patchRadarRule(rule.id, payload)
        : api.createRadarRule({ ...payload, sources: ["rfd", "camel"] });
    },
    rule ? "Rule saved." : "Rule created. Press Search now to look right away.",
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!words.length || [maxPrice, drop, votes].some((text) => number(text) !== null && !((number(text) as number) >= 0))) return;
    save.mutate(undefined, { onSuccess: onClose });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4 px-5 pt-3 pb-5">
      {rule ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-ink-2">Start from</span>
          {PRESETS.map((preset) => (
            <Button
              key={preset.name}
              size="sm"
              onClick={() => {
                setName(preset.name);
                setKeywords(preset.keywords);
                setExclude(preset.exclude);
                setDrop(preset.drop);
              }}
            >
              {preset.name}
            </Button>
          ))}
        </div>
      )}
      <Field
        label="Words to look for"
        hint="Separate them with commas. One of them has to be in the title."
        error={touched && !words.length ? "Enter at least one word." : null}
      >
        {(props) => (
          <Input
            {...props}
            autoFocus={!rule}
            autoComplete="off"
            placeholder="2tb nvme, 2tb ssd"
            value={keywords}
            onChange={(event) => setKeywords(event.target.value)}
          />
        )}
      </Field>
      <Field label="Skip titles with, optional">
        {(props) => (
          <Input {...props} autoComplete="off" value={exclude} onChange={(event) => setExclude(event.target.value)} />
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Highest price" error={bad(maxPrice)}>
          {(props) => (
            <Input {...props} inputMode="decimal" placeholder="Any" value={maxPrice} onChange={(event) => setMaxPrice(event.target.value)} />
          )}
        </Field>
        <Field label="At least % off" error={bad(drop)}>
          {(props) => <Input {...props} inputMode="decimal" placeholder="Any" value={drop} onChange={(event) => setDrop(event.target.value)} />}
        </Field>
        <Field label="At least votes" error={bad(votes)}>
          {(props) => (
            <Input {...props} inputMode="numeric" placeholder="Any" value={votes} onChange={(event) => setVotes(event.target.value)} />
          )}
        </Field>
      </div>
      <Field label="Name, optional">
        {(props) => <Input {...props} autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />}
      </Field>
      <Checkbox label="Alert me on Discord" checked={notify} onChange={(event) => setNotify(event.target.checked)} />
      <div className="flex justify-end gap-2">
        <Button tone="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" tone="primary" busy={save.isPending}>
          {rule ? "Save" : "Create rule"}
        </Button>
      </div>
    </form>
  );
}
