import { useState } from "react";
import { X } from "lucide-react";
import { api } from "../api";
import type { ItemBucket } from "../types";

interface AddUrlModalProps {
  open: boolean;
  onClose: () => void;
  onAdded: (itemId: number) => void;
}

export function AddUrlModal({ open, onClose, onAdded }: AddUrlModalProps) {
  const [url, setUrl] = useState("");
  const [bucket, setBucket] = useState<ItemBucket>("manual");
  const [targetPrice, setTargetPrice] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!url.trim()) {
      setError("Paste an Amazon or eBay product URL.");
      return;
    }
    setSubmitting(true);
    try {
      const target = targetPrice.trim() ? Number.parseFloat(targetPrice) : null;
      const res = await api.addItem({
        url: url.trim(),
        bucket,
        targetPrice: target !== null && Number.isFinite(target) ? target : null,
      });
      setUrl("");
      setTargetPrice("");
      onAdded(res.item.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to track product");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Track a Product URL"
      onClick={onClose}
    >
      <div
        className="v-card w-full max-w-lg p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold">Track Amazon or eBay URL</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
          <label className="flex flex-col gap-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            Product URL (amazon.ca, amazon.com, ebay.ca, ebay.com, etc.)
            <input
              type="url"
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://www.amazon.ca/dp/..."
              className="v-input px-3 py-2 text-sm"
            />
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
              Bucket
              <select
                value={bucket}
                onChange={(e) => setBucket(e.target.value as ItemBucket)}
                className="v-input px-3 py-2 text-sm"
              >
                <option value="manual">Manual Watch</option>
                <option value="amazon_cart">Amazon Cart</option>
                <option value="amazon_saved">Saved for Later</option>
                <option value="ebay_watchlist">eBay Watchlist</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
              Target Price (optional)
              <input
                type="number"
                step="0.01"
                min="0"
                value={targetPrice}
                onChange={(e) => setTargetPrice(e.target.value)}
                placeholder="e.g. 149.99"
                className="v-input px-3 py-2 text-sm tabular-nums"
              />
            </label>
          </div>

          {error && (
            <p className="text-xs font-medium" style={{ color: "var(--rose)" }}>
              {error}
            </p>
          )}

          <div className="mt-1 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="v-btn rounded-lg border px-3.5 py-2 text-xs font-medium"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="v-btn rounded-lg px-4 py-2 text-xs font-semibold text-white"
              style={{ background: "var(--accent-primary)" }}
            >
              {submitting ? "Checking..." : "Start Tracking"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
