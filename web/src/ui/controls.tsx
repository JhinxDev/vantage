import { LoaderCircle, type LucideIcon } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  useId,
} from "react";
import { cx } from "./cx";

type Tone = "primary" | "plain" | "quiet" | "danger";

const TONES: Record<Tone, string> = {
  primary: "bg-accent text-white hover:bg-accent-hover",
  plain: "bg-raised text-ink hover:bg-hover",
  quiet: "text-ink-2 hover:bg-raised hover:text-ink",
  danger: "bg-bad-soft text-bad hover:bg-bad hover:text-canvas",
};

const BUTTON_BASE =
  "inline-flex shrink-0 select-none items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap transition-[background-color,color,transform,opacity] duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: Tone;
  size?: "sm" | "md";
  icon?: LucideIcon;
  /** Shows progress and blocks a second press. The label stays, so the button keeps its width. */
  busy?: boolean;
}

export function buttonClass(tone: Tone = "plain", size: "sm" | "md" = "md"): string {
  return cx(BUTTON_BASE, TONES[tone], size === "sm" ? "h-8 px-3 text-sm" : "h-9 px-3.5 text-base max-md:h-11");
}

export function Button({ tone = "plain", size = "md", icon: Icon, busy, children, className, disabled, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={cx(buttonClass(tone, size), className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? (
        <LoaderCircle size={16} className="animate-spin" aria-hidden />
      ) : Icon ? (
        <Icon size={16} aria-hidden />
      ) : null}
      {children}
    </button>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon;
  /** Spoken name and tooltip. */
  label: string;
  busy?: boolean;
  tone?: "plain" | "quiet";
}

export function IconButton({ icon: Icon, label, busy, tone = "quiet", className, disabled, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(BUTTON_BASE, TONES[tone], "size-9 max-md:size-11", className)}
      disabled={disabled || busy}
      {...rest}
    >
      {busy ? <LoaderCircle size={18} className="animate-spin" aria-hidden /> : <Icon size={18} aria-hidden />}
    </button>
  );
}

/** Opens another site in a new tab. */
export function OutLink({
  href,
  tone = "plain",
  size = "md",
  icon: Icon,
  className,
  children,
}: {
  href: string;
  tone?: Tone;
  size?: "sm" | "md";
  icon?: LucideIcon;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className={cx(buttonClass(tone, size), className)}>
      {Icon ? <Icon size={16} aria-hidden /> : null}
      {children}
    </a>
  );
}

const FIELD =
  "w-full rounded-lg bg-raised px-3 text-base text-ink placeholder:text-ink-3 border border-transparent transition-colors duration-150 hover:border-stroke-strong focus:border-accent-ink focus:outline-none aria-invalid:border-bad disabled:opacity-50";

/** Label, control, hint and error in one block. The child gets the id through a render function. */
export function Field({
  label,
  hint,
  error,
  className,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  className?: string;
  children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: true }) => ReactNode;
}) {
  const id = useId();
  const noteId = `${id}-note`;
  const note = error || hint;
  return (
    <div className={cx("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-sm font-medium text-ink-2">
        {label}
      </label>
      {children({ id, "aria-describedby": note ? noteId : undefined, "aria-invalid": error ? true : undefined })}
      {note ? (
        <p id={noteId} className={cx("text-xs", error ? "text-bad" : "text-ink-3")}>
          {note}
        </p>
      ) : null}
    </div>
  );
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cx(FIELD, "h-9 max-md:h-11 max-md:text-lg", className)} {...rest} />;
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx(FIELD, "min-h-20 resize-y py-2 max-md:text-lg", className)} {...rest} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cx(FIELD, "h-9 cursor-pointer pr-8 max-md:h-11 max-md:text-lg", className)} {...rest}>
      {children}
    </select>
  );
}

/** On or off, applied at once. Use a checkbox inside forms that have a save button. */
export function Switch({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <label htmlFor={id} className="min-w-0 cursor-pointer">
        <span className="block text-base text-ink">{label}</span>
        {hint ? <span className="mt-0.5 block max-w-[62ch] text-sm text-ink-3">{hint}</span> : null}
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          "relative mt-0.5 h-6 w-10 shrink-0 rounded-full transition-colors duration-150 disabled:opacity-45",
          checked ? "bg-accent" : "bg-stroke-strong",
        )}
      >
        <span
          className={cx(
            "absolute top-1 left-1 size-4 rounded-full bg-white transition-transform duration-150 ease-(--ease-out)",
            checked && "translate-x-4",
          )}
        />
      </button>
    </div>
  );
}

export function Checkbox({ label, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return (
    <label className={cx("inline-flex min-h-8 cursor-pointer items-center gap-2 text-base text-ink", className)}>
      <input type="checkbox" className="size-4 shrink-0" {...rest} />
      {label}
    </label>
  );
}

/** One choice out of a few. Counts are optional and shown quietly. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; count?: number }>;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cx("no-scrollbar flex max-w-full gap-1 overflow-x-auto rounded-lg", className)}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cx(
              "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors duration-150 max-md:h-10",
              active ? "bg-accent-soft text-accent-ink" : "text-ink-2 hover:bg-raised hover:text-ink",
            )}
          >
            {option.label}
            {option.count !== undefined ? (
              <span className={active ? "text-accent-ink" : "text-ink-3"}>{option.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
