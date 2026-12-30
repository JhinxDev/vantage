import { Settings2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { useSettings } from "../lib/data";
import { money, plural, SENSITIVITY_LABEL, shortTitle } from "../lib/format";
import { Link, useQueryParam } from "../lib/router";
import type { AlertLog } from "../types";
import { buttonClass, Segmented } from "../ui/controls";
import { cx } from "../ui/cx";
import { Empty, LoadError, Notice, PageHeader, Panel, SkeletonRows, Tag, TimeAgo } from "../ui/display";

type Filter = "sent" | "suppressed" | "failed";

const EMPTY: Record<Filter, { title: string; text: string }> = {
  sent: {
    title: "No alert has been sent yet",
    text: "Vantage writes to Discord when an item reaches your target price or a real low. Quiet weeks are normal.",
  },
  suppressed: {
    title: "Nothing was held back",
    text: "A deal that is not good enough, falls in quiet hours or repeats a recent alert is listed here with the reason.",
  },
  failed: { title: "Every alert was delivered", text: "If Discord refuses a message, it shows up here." },
};

export default function Alerts() {
  const [filter, setFilter] = useQueryParam<Filter>("show", "sent");
  const alerts = useQuery({
    queryKey: ["alerts", filter],
    queryFn: async () => (await api.listAlerts(filter)).alerts,
  });
  const settings = useSettings().data;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Alerts">
        <Link to="/settings/alerts" className={buttonClass()}>
          <Settings2 size={16} aria-hidden />
          Alert settings
        </Link>
      </PageHeader>

      {settings && !settings.discordWebhookConfigured ? (
        <Notice
          tone="warn"
          title="Alerts have nowhere to go yet"
          actions={
            <Link to="/settings/alerts" className={buttonClass("primary")}>
              Connect Discord
            </Link>
          }
        >
          Connect a Discord channel and Vantage writes there when something is worth buying.
        </Notice>
      ) : null}

      <Panel
        flush
        title={
          <Segmented<Filter>
            label="Which alerts"
            className="-ml-1"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "sent", label: "Sent" },
              { value: "suppressed", label: "Held back" },
              { value: "failed", label: "Not delivered" },
            ]}
          />
        }
        action={
          settings ? (
            <p className="text-sm text-ink-3">Alerts for: {SENSITIVITY_LABEL[settings.defaultSensitivity].toLowerCase()}</p>
          ) : null
        }
      >
        {alerts.isPending ? <SkeletonRows rows={6} /> : null}
        {alerts.error && !alerts.data ? (
          <div className="px-4 md:px-5">
            <LoadError error={alerts.error} onRetry={() => void alerts.refetch()} />
          </div>
        ) : null}
        {alerts.data?.length === 0 ? (
          <div className="px-4 pb-2 md:px-5">
            <Empty title={(EMPTY[filter] ?? EMPTY.sent).title}>{(EMPTY[filter] ?? EMPTY.sent).text}</Empty>
          </div>
        ) : null}
        <ul className="divide-y divide-stroke">
          {alerts.data?.map((entry) => (
            <Row key={entry.id} entry={entry} />
          ))}
        </ul>
      </Panel>
    </div>
  );
}

function Row({ entry }: { entry: AlertLog }) {
  const body = (
    <>
      <div className="flex items-baseline justify-between gap-4">
        {entry.itemId !== null ? (
          <Link to={`/items/${entry.itemId}`} title={entry.title} className="row-target min-w-0 truncate font-medium">
            {shortTitle(entry.title, 80)}
          </Link>
        ) : (
          <span className="min-w-0 truncate font-medium" title={entry.title}>
            {shortTitle(entry.title, 80)}
          </span>
        )}
        <span className="shrink-0 font-semibold">
          {entry.effectivePrice === null ? "" : money(entry.effectivePrice, entry.currency)}
        </span>
      </div>
      <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm">
        <p className="min-w-0 text-ink-2">
          {entry.triggerReason}
          {entry.detail && entry.status !== "sent" ? <span className="text-ink-3">. {entry.detail}</span> : null}
        </p>
        <p className="flex shrink-0 items-center gap-2 text-ink-3">
          {entry.repeatCount > 1 ? <Tag>{plural(entry.repeatCount, "time")}</Tag> : null}
          <TimeAgo iso={entry.lastSeenAt || entry.createdAt} />
        </p>
      </div>
    </>
  );
  return <li className={cx("px-4 py-3 md:px-5", entry.itemId !== null && "row-link")}>{body}</li>;
}
