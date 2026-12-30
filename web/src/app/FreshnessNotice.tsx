import { RefreshCw, ShoppingCart } from "lucide-react";
import { useCheckAllPrices, useSettings } from "../lib/data";
import { amazonCartUrl, plural, SHOP_LABEL } from "../lib/format";
import { Link } from "../lib/router";
import type { OverviewData } from "../types";
import { Button, OutLink } from "../ui/controls";
import { Notice } from "../ui/display";

/** Shown only when prices on screen are too old to act on. Says why, and the quickest way to fix it. */
export function FreshnessNotice({ overview }: { overview: OverviewData }) {
  const region = useSettings().data?.defaultRegion ?? "CA";
  const check = useCheckAllPrices();
  const { freshness, extension, counts } = overview;
  const old = freshness.stale + freshness.none;
  if (counts.active === 0 || old === 0) return null;

  const blocked = freshness.blockedMarketplaces;
  const amazonItems = counts.amazonCart + counts.amazonSaved > 0;
  const everSynced = extension.lastSyncAt !== null;

  return (
    <Notice
      tone="warn"
      title={
        old === counts.active
          ? "Every price is more than 3 days old"
          : `${plural(old, "price")} of ${counts.active} ${old === 1 ? "is" : "are"} more than 3 days old`
      }
      actions={
        <>
          {amazonItems && everSynced ? (
            <OutLink href={amazonCartUrl(region)} icon={ShoppingCart} tone="primary">
              Open Amazon cart
            </OutLink>
          ) : null}
          <Button icon={RefreshCw} busy={check.busy} onClick={check.run}>
            Check now
          </Button>
        </>
      }
    >
      {blocked.length > 0 ? `${blocked.map((shop) => SHOP_LABEL[shop]).join(" and ")} is refusing checks from the server at the moment. ` : null}
      {amazonItems ? (
        everSynced ? (
          "Opening your cart with the browser extension on updates every item in it and in Saved for later at once."
        ) : (
          <>
            The browser extension reads prices from your own cart page.{" "}
            <Link to="/settings/extension" className="text-accent-ink underline">
              Set it up
            </Link>
          </>
        )
      ) : (
        "Vantage tries again on its own. You can also start a check now."
      )}
    </Notice>
  );
}
