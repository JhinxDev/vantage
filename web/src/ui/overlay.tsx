import { Check, CircleAlert, EllipsisVertical, type LucideIcon, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useSyncExternalStore } from "react";
import { Button, IconButton } from "./controls";
import { cx } from "./cx";

/** Native dialog: focus stays inside, Escape and a click beside it close it. */
export function Dialog({
  open,
  onClose,
  title,
  children,
  width = "max-w-lg",
  bare,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  width?: string;
  /** Leaves out the title row; the title is still announced. */
  bare?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={bare ? undefined : titleId}
      aria-label={bare ? title : undefined}
      onClose={onClose}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className={cx(
        "overlay-panel m-auto w-[calc(100vw-2rem)] rounded-2xl bg-surface p-0 text-ink shadow-(--lift)",
        bare && "mt-[12vh]",
        width,
      )}
    >
      {open ? (
        <div>
          {bare ? null : (
            <div className="flex items-center justify-between gap-4 pt-4 pr-3 pl-5">
              <h2 id={titleId} className="text-lg font-semibold tracking-[-0.01em]">
                {title}
              </h2>
              <IconButton icon={X} label="Close" onClick={onClose} />
            </div>
          )}
          {children}
        </div>
      ) : null}
    </dialog>
  );
}

/** Asks before something that cannot be taken back. */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  busy,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} title={title} width="max-w-md">
      <div className="px-5 pt-2 pb-5">
        <div className="text-ink-2">{children}</div>
        <div className="mt-5 flex justify-end gap-2">
          <Button tone="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button tone="danger" busy={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

/** Actions that are not needed every day. Opens in the top layer, so no panel can cut it off. */
export function Menu({ label, items, icon = EllipsisVertical }: { label: string; items: MenuItem[]; icon?: LucideIcon }) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLSpanElement>(null);

  function place() {
    const panel = popover.current;
    const anchor = trigger.current?.getBoundingClientRect();
    if (!panel || !anchor) return;
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const below = anchor.bottom + 6 + height <= window.innerHeight;
    panel.style.left = `${Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8))}px`;
    panel.style.top = `${below ? anchor.bottom + 6 : Math.max(8, anchor.top - 6 - height)}px`;
  }

  function moveFocus(step: number) {
    const buttons = [...(popover.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    if (buttons.length === 0) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(index + step + buttons.length) % buttons.length]?.focus();
  }

  return (
    <>
      <span ref={trigger} className="inline-flex">
        <IconButton icon={icon} label={label} popoverTarget={id} aria-haspopup="menu" />
      </span>
      <div
        ref={popover}
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        onToggle={(event) => {
          if (event.newState !== "open") return;
          place();
          popover.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            moveFocus(event.key === "ArrowDown" ? 1 : -1);
          }
        }}
        className="fixed inset-auto m-0 min-w-52 rounded-xl bg-raised p-1.5 text-ink shadow-(--lift)"
      >
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              popover.current?.hidePopover();
              item.onSelect();
            }}
            className={cx(
              "flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-base outline-none hover:bg-hover focus-visible:bg-hover disabled:opacity-45 max-md:h-11",
              item.danger ? "text-bad" : "text-ink",
            )}
          >
            {item.icon ? <item.icon size={16} aria-hidden className={item.danger ? "" : "text-ink-3"} /> : null}
            {item.label}
          </button>
        ))}
      </div>
    </>
  );
}

interface ToastEntry {
  id: number;
  text: string;
  tone: "good" | "bad";
  action?: { label: string; run: () => void };
}

let toasts: ToastEntry[] = [];
let nextToastId = 1;
const toastListeners = new Set<() => void>();

function publishToasts(next: ToastEntry[]) {
  toasts = next;
  for (const listener of toastListeners) listener();
}

function dropToast(id: number) {
  publishToasts(toasts.filter((entry) => entry.id !== id));
}

/** Short answer to something the person just did. Errors stay longer. */
export function toast(text: string, options: { tone?: "good" | "bad"; action?: ToastEntry["action"] } = {}) {
  const tone = options.tone ?? "good";
  const id = nextToastId++;
  publishToasts([...toasts.slice(-2), { id, text, tone, action: options.action }]);
  window.setTimeout(() => dropToast(id), tone === "bad" || options.action ? 8000 : 4000);
}

export function Toaster() {
  const entries = useSyncExternalStore(
    (listener) => {
      toastListeners.add(listener);
      return () => toastListeners.delete(listener);
    },
    () => toasts,
  );
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2 max-md:bottom-[calc(5rem+env(safe-area-inset-bottom))]"
    >
      {entries.map((entry) => (
        <div
          key={entry.id}
          className="overlay-panel pointer-events-auto flex items-start gap-3 rounded-xl bg-raised py-2.5 pr-2 pl-3.5 shadow-(--lift)"
        >
          {entry.tone === "bad" ? (
            <CircleAlert size={18} aria-hidden className="mt-1 shrink-0 text-bad" />
          ) : (
            <Check size={18} aria-hidden className="mt-1 shrink-0 text-good" />
          )}
          <p className="min-w-0 flex-1 py-1 text-base">{entry.text}</p>
          {entry.action ? (
            <Button
              size="sm"
              tone="quiet"
              className="text-accent-ink"
              onClick={() => {
                entry.action?.run();
                dropToast(entry.id);
              }}
            >
              {entry.action.label}
            </Button>
          ) : null}
          <IconButton icon={X} label="Dismiss" className="size-7! max-md:size-9!" onClick={() => dropToast(entry.id)} />
        </div>
      ))}
    </div>
  );
}
