import { type FormEvent, useState } from "react";
import { api } from "../api";
import { useAction } from "../lib/data";
import { shortTitle } from "../lib/format";
import { navigate } from "../lib/router";
import { Button, Field, Input } from "../ui/controls";
import { Dialog } from "../ui/overlay";

const SHOP_LINK = /^https?:\/\/(?:[\w-]+\.)*(?:amazon|ebay)\.[a-z.]{2,6}\//i;

export function TrackDialog({ open, onClose, initialUrl = "" }: { open: boolean; onClose: () => void; initialUrl?: string }) {
  return (
    <Dialog open={open} onClose={onClose} title="Track an item">
      <TrackForm initialUrl={initialUrl} onClose={onClose} />
    </Dialog>
  );
}

function TrackForm({ initialUrl, onClose }: { initialUrl: string; onClose: () => void }) {
  const [url, setUrl] = useState(initialUrl);
  const [target, setTarget] = useState("");
  const [touched, setTouched] = useState(false);
  const track = useAction(api.addItem, (result) => `Now tracking ${shortTitle(result.item.title, 48)}.`);

  const urlError = SHOP_LINK.test(url.trim()) ? null : "Paste the address of an Amazon or eBay product page.";
  const targetValue = target.trim() === "" ? null : Number(target.replace(",", "."));
  const targetError = targetValue !== null && !(targetValue > 0) ? "Enter a price above 0, or leave it empty." : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (urlError || targetError) return;
    track.mutate(
      { url: url.trim(), bucket: "manual", targetPrice: targetValue },
      {
        onSuccess: ({ item }) => {
          onClose();
          navigate(`/items/${item.id}`);
        },
      },
    );
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4 px-5 pt-3 pb-5">
      <Field label="Link" error={touched ? urlError : null}>
        {(props) => (
          <Input
            {...props}
            autoFocus
            type="url"
            inputMode="url"
            autoComplete="off"
            placeholder="https://www.amazon.ca/dp/..."
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        )}
      </Field>
      <Field
        label="Target price, optional"
        hint="You get an alert as soon as the price is at or below it."
        error={touched ? targetError : null}
      >
        {(props) => (
          <Input
            {...props}
            inputMode="decimal"
            autoComplete="off"
            placeholder="120.00"
            className="max-w-40"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          />
        )}
      </Field>
      <div className="flex justify-end gap-2">
        <Button tone="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" tone="primary" busy={track.isPending}>
          Track item
        </Button>
      </div>
    </form>
  );
}
