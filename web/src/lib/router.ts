import { type AnchorHTMLAttributes, createElement, type MouseEvent, useCallback, useSyncExternalStore } from "react";

export type ViewName = "overview" | "items" | "compare" | "find" | "alerts" | "settings" | "missing";

export interface Route {
  view: ViewName;
  /** Selected record, for example the item in `/items/12`. */
  id: number | null;
  /** Second address part when it is a word, for example `radar` in `/find/radar`. */
  section: string | null;
}

const VIEWS: Record<string, ViewName> = {
  "": "overview",
  items: "items",
  compare: "compare",
  find: "find",
  alerts: "alerts",
  settings: "settings",
};

export function parseRoute(pathname: string): Route {
  const [head = "", ...rest] = pathname.split("/").filter(Boolean);
  const numeric = rest.find((part) => /^\d+$/.test(part));
  const word = rest.find((part) => !/^\d+$/.test(part));
  return { view: VIEWS[head] ?? "missing", id: numeric ? Number(numeric) : null, section: word ?? null };
}

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener("popstate", emit);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("popstate", emit);
  };
}

export function navigate(to: string, options: { replace?: boolean } = {}): void {
  const current = window.location.pathname + window.location.search;
  if (to === current) return;
  const before = parseRoute(window.location.pathname);
  window.history[options.replace ? "replaceState" : "pushState"](null, "", to);
  emit();
  if (parseRoute(window.location.pathname).view !== before.view) window.scrollTo(0, 0);
}

export function useRoute(): Route {
  const pathname = useSyncExternalStore(subscribe, () => window.location.pathname);
  return parseRoute(pathname);
}

/** A filter kept in the address, so reload, back and shared links keep it. */
export function useQueryParam<T extends string>(name: string, fallback: T): [T, (value: T) => void] {
  const search = useSyncExternalStore(subscribe, () => window.location.search);
  const value = (new URLSearchParams(search).get(name) as T | null) ?? fallback;
  const set = useCallback(
    (next: T) => {
      const params = new URLSearchParams(window.location.search);
      if (next === fallback || next === "") params.delete(name);
      else params.set(name, next);
      const query = params.toString();
      navigate(window.location.pathname + (query ? `?${query}` : ""), { replace: true });
    },
    [name, fallback],
  );
  return [value, set];
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { to: string; replace?: boolean };

export function Link({ to, replace, onClick, ...rest }: LinkProps) {
  return createElement("a", {
    ...rest,
    href: to,
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      onClick?.(event);
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(to, { replace });
    },
  });
}
