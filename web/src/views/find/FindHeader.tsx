import type { ReactNode } from "react";
import { navigate } from "../../lib/router";
import { Segmented } from "../../ui/controls";
import { PageHeader } from "../../ui/display";

type Tab = "hunts" | "radar";

const EXPLAIN: Record<Tab, string> = {
  hunts: "Name a product and Vantage learns what it usually costs on eBay, then points out the offers well below that.",
  radar: "Follow words on RedFlagDeals and CamelCamelCamel. New deals that fit your rules land here.",
};

export function FindHeader({ tab, children }: { tab: Tab; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Find deals">{children}</PageHeader>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented<Tab>
          label="Kind of search"
          value={tab}
          onChange={(next) => navigate(next === "radar" ? "/find/radar" : "/find")}
          options={[
            { value: "hunts", label: "eBay hunts" },
            { value: "radar", label: "Deal radar" },
          ]}
        />
        <p className="max-w-[75ch] text-sm text-ink-2">{EXPLAIN[tab]}</p>
      </div>
    </div>
  );
}
