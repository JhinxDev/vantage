import { Copy, Download, KeyRound, Send } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { useAction, useHealth, useOverview, useSettings } from "../lib/data";
import { SENSITIVITY_LABEL, dateTime, plural } from "../lib/format";
import { Link, useRoute } from "../lib/router";
import { type ThemeChoice, useTheme } from "../lib/theme";
import type { AppSettings, CanadianProvinceCode, RegionCode, SensitivityPreset, SyncEvent } from "../types";
import { Button, buttonClass, Field, IconButton, Input, OutLink, Segmented, Select, Switch } from "../ui/controls";
import { cx } from "../ui/cx";
import { Empty, LoadError, Notice, PageHeader, Panel, Skeleton, SkeletonRows, Tag, TimeAgo } from "../ui/display";
import { ConfirmDialog, toast } from "../ui/overlay";

const SECTIONS = [
  { key: "general", label: "General" },
  { key: "alerts", label: "Alerts" },
  { key: "costs", label: "Taxes and fees" },
  { key: "ebay", label: "eBay search" },
  { key: "extension", label: "Browser extension" },
  { key: "agents", label: "Agents and command line" },
  { key: "activity", label: "Activity" },
] as const;

type SettingsPatch = Parameters<typeof api.updateSettings>[0];

export default function Settings() {
  const { section } = useRoute();
  const active = SECTIONS.find((entry) => entry.key === section)?.key ?? "general";
  const settings = useSettings();
  const nav = useRef<HTMLElement>(null);

  // On a phone the sections scroll sideways, so the open one has to be brought into view.
  useEffect(() => {
    const strip = nav.current;
    const link = strip?.querySelector<HTMLElement>('[aria-current="page"]');
    if (strip && link) strip.scrollLeft = link.offsetLeft - strip.offsetLeft - (strip.clientWidth - link.offsetWidth) / 2;
  }, [active]);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Settings" />
      <div className="grid items-start gap-4 @min-[60rem]:grid-cols-[13rem_minmax(0,1fr)]">
        <nav
          ref={nav}
          aria-label="Settings"
          className="no-scrollbar -mx-4 flex gap-1 overflow-x-auto px-4 md:mx-0 md:px-0 @min-[60rem]:sticky @min-[60rem]:top-5 @min-[60rem]:flex-col"
        >
          {SECTIONS.map((entry) => (
            <Link
              key={entry.key}
              to={`/settings/${entry.key}`}
              replace
              aria-current={entry.key === active ? "page" : undefined}
              className={cx(
                "flex h-9 shrink-0 items-center rounded-lg px-3 font-medium whitespace-nowrap transition-colors max-md:h-10",
                entry.key === active ? "bg-accent-soft text-accent-ink" : "text-ink-2 hover:bg-raised hover:text-ink",
              )}
            >
              {entry.label}
            </Link>
          ))}
        </nav>

        <div className="flex min-w-0 flex-col gap-4">
          {settings.error && !settings.data ? (
            <LoadError error={settings.error} onRetry={() => void settings.refetch()} />
          ) : !settings.data ? (
            <Skeleton className="h-72 rounded-[14px]" />
          ) : (
            <>
              {active === "general" ? <General settings={settings.data} /> : null}
              {active === "alerts" ? <AlertRules settings={settings.data} /> : null}
              {active === "costs" ? <Costs settings={settings.data} /> : null}
              {active === "ebay" ? <EbayKey settings={settings.data} /> : null}
              {active === "extension" ? <Extension settings={settings.data} /> : null}
              {active === "agents" ? <Agents /> : null}
              {active === "activity" ? <Activity /> : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const useSave = (text?: string) => useAction((patch: SettingsPatch) => api.updateSettings(patch), text ?? "Saved.");

/** Parses a number field. Empty text gives null. */
function toNumber(text: string): number | null {
  const value = text.trim().replace(",", ".");
  return value === "" ? null : Number(value);
}

function General({ settings }: { settings: AppSettings }) {
  const [theme, setTheme] = useTheme();
  const save = useSave();
  const health = useHealth().data;
  return (
    <Panel title="General">
      <div className="flex max-w-xl flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <p className="text-sm font-medium text-ink-2">Appearance</p>
          <Segmented<ThemeChoice>
            label="Appearance"
            value={theme}
            onChange={setTheme}
            options={[
              { value: "dark", label: "Dark" },
              { value: "light", label: "Light" },
              { value: "system", label: "Same as device" },
            ]}
          />
        </div>
        <Field label="Your marketplace" hint="Used for links you paste, new searches and the cart shortcut.">
          {(props) => (
            <Select
              {...props}
              className="max-w-72"
              value={settings.defaultRegion}
              onChange={(event) => save.mutate({ defaultRegion: event.target.value as RegionCode })}
            >
              <option value="CA">Canada</option>
              <option value="US">United States</option>
              <option value="UK">United Kingdom</option>
              <option value="DE">Germany</option>
              <option value="FR">France</option>
            </Select>
          )}
        </Field>
        <Field label="Currency for totals">
          {(props) => (
            <Select
              {...props}
              className="max-w-72"
              value={settings.defaultCurrency}
              onChange={(event) => save.mutate({ defaultCurrency: event.target.value })}
            >
              {[...new Set(["CAD", "USD", "GBP", "EUR", settings.defaultCurrency])].map((code) => (
                <option key={code}>{code}</option>
              ))}
            </Select>
          )}
        </Field>
        {health ? (
          <p className="text-sm text-ink-3">
            Vantage {health.version}, running since{" "}
            {dateTime(new Date(Date.now() - health.uptimeSec * 1000).toISOString())}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}

const WEBHOOK = /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/;

function AlertRules({ settings }: { settings: AppSettings }) {
  const save = useSave();
  const [webhook, setWebhook] = useState("");
  const [webhookError, setWebhookError] = useState<string | null>(null);
  const [editing, setEditing] = useState(!settings.discordWebhookConfigured);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [cooldown, setCooldown] = useState(String(settings.cooldownHours / 24));
  const [quiet, setQuiet] = useState({ start: settings.quietHoursStart, end: settings.quietHoursEnd });
  useEffect(() => setEditing(!settings.discordWebhookConfigured), [settings.discordWebhookConfigured]);
  useEffect(() => setQuiet({ start: settings.quietHoursStart, end: settings.quietHoursEnd }), [settings.quietHoursStart, settings.quietHoursEnd]);
  const test = useAction(() => api.sendTestAlert(webhook.trim() || undefined), "Test alert sent. Check your Discord channel.");
  const connect = useAction((url: string) => api.updateSettings({ discordWebhookUrl: url }), "Discord is connected.");
  const disconnect = useAction(() => api.updateSettings({ discordWebhookUrl: null }), "Discord is disconnected.");

  const days = toNumber(cooldown);

  function withWebhook(run: (url: string) => void) {
    const url = webhook.trim();
    const valid = WEBHOOK.test(url);
    setWebhookError(valid ? null : "This is not a Discord webhook. Copy the whole address, it starts with https://discord.com/api/webhooks/.");
    if (valid) run(url);
  }

  return (
    <>
      <Panel title="Discord">
        <div className="max-w-2xl">
          {editing ? (
            <form
              noValidate
              className="flex flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                withWebhook((url) => connect.mutate(url, { onSuccess: () => setWebhook("") }));
              }}
            >
              <Field
                label="Webhook address"
                error={webhookError}
                hint="In Discord: channel settings, Integrations, Webhooks, New Webhook, Copy Webhook URL. Anyone with this address can post in that channel, so Vantage only ever shows the last characters."
              >
                {(props) => (
                  <Input
                    {...props}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="https://discord.com/api/webhooks/..."
                    value={webhook}
                    onChange={(event) => {
                      setWebhook(event.target.value);
                      setWebhookError(null);
                    }}
                  />
                )}
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" tone="primary" disabled={!webhook.trim()} busy={connect.isPending}>
                  Connect
                </Button>
                <Button icon={Send} disabled={!webhook.trim()} busy={test.isPending} onClick={() => withWebhook(() => test.mutate())}>
                  Send a test
                </Button>
                {settings.discordWebhookConfigured ? (
                  <Button tone="quiet" onClick={() => setEditing(false)}>
                    Cancel
                  </Button>
                ) : null}
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="flex items-center gap-2 font-medium">
                  Connected <Tag tone="good">On</Tag>
                </p>
                <p className="mt-1 truncate text-sm text-ink-3">{settings.discordWebhookMasked}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button icon={Send} busy={test.isPending} onClick={() => test.mutate()}>
                  Send a test
                </Button>
                <Button onClick={() => setEditing(true)}>Replace</Button>
                <Button tone="danger" onClick={() => setConfirmRemove(true)}>
                  Disconnect
                </Button>
              </div>
            </div>
          )}
        </div>
      </Panel>

      <Panel title="When to send an alert">
        <div className="flex max-w-xl flex-col gap-5">
          <Field label="Send alerts for" hint="A target price you set on an item always counts, unless you turn alerts off.">
            {(props) => (
              <Select
                {...props}
                value={settings.defaultSensitivity}
                onChange={(event) => save.mutate({ defaultSensitivity: event.target.value as SensitivityPreset })}
              >
                {(Object.keys(SENSITIVITY_LABEL) as SensitivityPreset[]).map((key) => (
                  <option key={key} value={key}>
                    {SENSITIVITY_LABEL[key]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <form
            noValidate
            className="flex items-start gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (days !== null && days >= 0) save.mutate({ cooldownHours: Math.round(days * 24) });
            }}
          >
            <Field
              label="Days between two alerts for the same item"
              hint="A further drop of 5% or $5 is always worth a new alert."
              error={days === null || !(days >= 0 && days <= 60) ? "Enter a number from 0 to 60." : null}
              className="flex-1"
            >
              {(props) => (
                <Input
                  {...props}
                  inputMode="decimal"
                  className="max-w-28"
                  value={cooldown}
                  onChange={(event) => setCooldown(event.target.value)}
                />
              )}
            </Field>
            <Button
              type="submit"
              className="mt-6"
              disabled={days === null || !(days >= 0 && days <= 60) || Math.round(days * 24) === settings.cooldownHours}
            >
              Save
            </Button>
          </form>
          <div className="border-t border-stroke pt-5">
            <Switch
              label="Quiet hours"
              hint="No alerts in this time. A deal that is still there afterwards is sent then."
              checked={settings.quietHoursEnabled}
              onChange={(next) => save.mutate({ quietHoursEnabled: next })}
            />
            {settings.quietHoursEnabled ? (
              <div className="mt-4 flex flex-wrap items-end gap-3">
                {(["start", "end"] as const).map((edge) => (
                  <Field key={edge} label={edge === "start" ? "From" : "Until"}>
                    {(props) => (
                      <Input
                        {...props}
                        type="time"
                        className="w-32"
                        value={quiet[edge]}
                        onChange={(event) => setQuiet((before) => ({ ...before, [edge]: event.target.value }))}
                        onBlur={() => {
                          const saved = edge === "start" ? settings.quietHoursStart : settings.quietHoursEnd;
                          if (!quiet[edge] || quiet[edge] === saved) return;
                          save.mutate(edge === "start" ? { quietHoursStart: quiet.start } : { quietHoursEnd: quiet.end });
                        }}
                      />
                    )}
                  </Field>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </Panel>

      <ConfirmDialog
        open={confirmRemove}
        title="Disconnect Discord?"
        confirmLabel="Disconnect"
        busy={disconnect.isPending}
        onClose={() => setConfirmRemove(false)}
        onConfirm={() => disconnect.mutate(undefined, { onSuccess: () => setConfirmRemove(false) })}
      >
        <p>Alerts stop until you connect a webhook again. Prices are still tracked.</p>
      </ConfirmDialog>
    </>
  );
}

const PROVINCES: ReadonlyArray<[CanadianProvinceCode, string]> = [
  ["AB", "Alberta, 5%"],
  ["BC", "British Columbia, 12%"],
  ["MB", "Manitoba, 12%"],
  ["NB", "New Brunswick, 15%"],
  ["NL", "Newfoundland and Labrador, 15%"],
  ["NS", "Nova Scotia, 14%"],
  ["NT", "Northwest Territories, 5%"],
  ["NU", "Nunavut, 5%"],
  ["ON", "Ontario, 13%"],
  ["PE", "Prince Edward Island, 15%"],
  ["QC", "Quebec, 14.975%"],
  ["SK", "Saskatchewan, 11%"],
  ["YT", "Yukon, 5%"],
  ["CUSTOM", "Other, own rate"],
];

function Costs({ settings }: { settings: AppSettings }) {
  const save = useSave("Saved. All comparisons were worked out again.");
  const [province, setProvince] = useState(settings.taxProvince);
  const [rate, setRate] = useState(settings.customTaxRatePct === null ? "" : String(settings.customTaxRatePct));
  const [importFee, setImportFee] = useState(String(settings.ebayImportFeePct));
  const [shipping, setShipping] = useState(String(settings.amazonNonPrimeShipping));
  const [taxOnEbay, setTaxOnEbay] = useState(settings.applyTaxOnEbay);

  const between = (text: string, max: number) => {
    const value = toNumber(text);
    return value !== null && value >= 0 && value <= max;
  };
  const errors = {
    rate: province === "CUSTOM" && !between(rate, 50) ? "Enter a rate from 0 to 50." : null,
    importFee: between(importFee, 100) ? null : "Enter a percentage from 0 to 100.",
    shipping: between(shipping, 500) ? null : "Enter an amount of 0 or more.",
  };
  const valid = !errors.rate && !errors.importFee && !errors.shipping;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid) return;
    save.mutate({
      taxProvince: province,
      customTaxRatePct: province === "CUSTOM" ? toNumber(rate) : settings.customTaxRatePct,
      applyTaxOnEbay: taxOnEbay,
      ebayImportFeePct: toNumber(importFee) ?? 0,
      amazonNonPrimeShipping: toNumber(shipping) ?? 0,
    });
  }

  return (
    <Panel title="Taxes and fees">
      <p className="max-w-[68ch] text-ink-2">
        Vantage compares what you would really pay on Amazon and eBay. These numbers go into both totals.
      </p>
      <form onSubmit={submit} noValidate className="mt-5 flex max-w-xl flex-col gap-5">
        <div className="flex flex-wrap items-start gap-4">
          <Field label="Sales tax" className="min-w-60 flex-1">
            {(props) => (
              <Select {...props} value={province} onChange={(event) => setProvince(event.target.value as CanadianProvinceCode)}>
                {PROVINCES.map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {province === "CUSTOM" ? (
            <Field label="Rate in %" error={errors.rate} className="w-36">
              {(props) => <Input {...props} inputMode="decimal" value={rate} onChange={(event) => setRate(event.target.value)} />}
            </Field>
          ) : null}
        </div>
        <Field
          label="Import costs on eBay, in %"
          hint="Added only to listings that ship from outside your country and do not state an import charge."
          error={errors.importFee}
        >
          {(props) => (
            <Input {...props} inputMode="decimal" className="max-w-36" value={importFee} onChange={(event) => setImportFee(event.target.value)} />
          )}
        </Field>
        <Field label="Amazon shipping without Prime" hint="Counted for small orders of items without Prime." error={errors.shipping}>
          {(props) => (
            <Input {...props} inputMode="decimal" className="max-w-36" value={shipping} onChange={(event) => setShipping(event.target.value)} />
          )}
        </Field>
        <Switch
          label="Count sales tax on eBay"
          hint="Turn this off when you mostly buy from private sellers who do not charge tax."
          checked={taxOnEbay}
          onChange={setTaxOnEbay}
        />
        <div>
          <Button type="submit" tone="primary" disabled={!valid} busy={save.isPending}>
            Save
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function EbayKey({ settings }: { settings: AppSettings }) {
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const save = useAction(
    (patch: SettingsPatch) => api.updateSettings(patch),
    (_, patch) => (patch.ebayClientId ? "eBay search is on." : "eBay key removed."),
  );
  return (
    <Panel
      title="eBay search"
      action={<Tag tone={settings.ebayApiConfigured ? "good" : "neutral"}>{settings.ebayApiConfigured ? "Automatic" : "Through your browser"}</Tag>}
    >
      <p className="max-w-[68ch] text-ink-2">
        {settings.ebayApiConfigured
          ? "The server searches eBay by itself, day and night."
          : "Without a key, the browser extension runs the searches when you start them. With a free eBay developer key the server does it by itself, day and night."}
      </p>
      <form
        noValidate
        className="mt-5 flex max-w-xl flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(
            { ebayClientId: clientId.trim(), ebayClientSecret: secret.trim() },
            {
              onSuccess: () => {
                setClientId("");
                setSecret("");
              },
            },
          );
        }}
      >
        <Field label="App ID (Client ID)">
          {(props) => (
            <Input {...props} autoComplete="off" spellCheck={false} value={clientId} onChange={(event) => setClientId(event.target.value)} />
          )}
        </Field>
        <Field label="Cert ID (Client Secret)" hint="Kept on your server and never shown again.">
          {(props) => (
            <Input {...props} type="password" autoComplete="off" value={secret} onChange={(event) => setSecret(event.target.value)} />
          )}
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" tone="primary" disabled={!clientId.trim() || !secret.trim()} busy={save.isPending}>
            {settings.ebayApiConfigured ? "Replace key" : "Save key"}
          </Button>
          <OutLink href="https://developer.ebay.com/my/keys" tone="quiet">
            Get a free key from eBay
          </OutLink>
          {settings.ebayApiConfigured ? (
            <Button tone="danger" onClick={() => save.mutate({ ebayClientId: null, ebayClientSecret: null })}>
              Remove key
            </Button>
          ) : null}
        </div>
      </form>
    </Panel>
  );
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied.`);
  } catch {
    toast("Your browser did not allow copying. Select the text and copy it yourself.", { tone: "bad" });
  }
}

function CopyLine({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-sm font-medium text-ink-2">{label}</p>
      <div className="mt-1.5 flex items-center gap-1 rounded-lg bg-raised py-0.5 pr-0.5 pl-3">
        <span className="min-w-0 flex-1 truncate select-all">{value}</span>
        <IconButton icon={Copy} label={`Copy ${label.toLowerCase()}`} onClick={() => void copy(value, label)} />
      </div>
    </div>
  );
}

function Extension({ settings }: { settings: AppSettings }) {
  const status = useOverview().data?.extension;
  const [token, setToken] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const create = useAction(api.rotateApiToken, "New token created.");

  function generate() {
    create.mutate(undefined, {
      onSuccess: (result) => {
        setToken(result.token);
        setConfirm(false);
      },
    });
  }

  return (
    <>
      {status?.updateAvailable ? (
        <Notice
          tone="warn"
          title={`Your browser extension is out of date. Version ${status.latestVersion} is ready`}
          actions={
            <a href="/api/extension/download" className={buttonClass("primary")}>
              <Download size={16} aria-hidden />
              Download {status.latestVersion}
            </a>
          }
        >
          Unpack it over the old folder, press Reload on the extension in your browser's extension page, then reload open
          cart tabs. Your connection stays.
        </Notice>
      ) : null}

      <Panel title="Browser extension">
        <p className="max-w-[68ch] text-ink-2">
          It reads prices from the Amazon and eBay pages you open yourself: your cart, Saved for later and your eBay
          watchlist. Your shop passwords and cookies never leave the browser.
        </p>
        {status ? (
          <p className="mt-2 text-sm text-ink-3">
            {status.lastSyncAt ? (
              <>
                Last sync <TimeAgo iso={status.lastSyncAt} />
                {status.version ? `, version ${status.version}` : ""}
              </>
            ) : (
              "It has not sent anything yet."
            )}
          </p>
        ) : null}

        <ol className="mt-6 flex max-w-2xl flex-col gap-6">
          <Step number={1} title="Install it">
            <p className="text-ink-2">
              Unpack the download into a folder that can stay there. Open the extensions page of Chrome or Edge, turn on
              Developer mode, choose Load unpacked and pick the folder.
            </p>
            <a href="/api/extension/download" className={cx(buttonClass(), "mt-3")}>
              <Download size={16} aria-hidden />
              Download the extension
            </a>
          </Step>
          <Step number={2} title="Connect it">
            <p className="text-ink-2">
              Open the extension, enter this address and a token, and press “Save and connect”. Your browser asks once whether
              the extension may reach this address. Choose Allow.
            </p>
            <div className="mt-3 flex flex-col gap-3">
              <CopyLine label="Address" value={window.location.origin} />
              {token ? (
                <>
                  <CopyLine label="Token" value={token} />
                  <p className="text-sm text-warn">Copy it now. It is shown only this once.</p>
                </>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    icon={KeyRound}
                    busy={create.isPending}
                    onClick={() => (settings.apiTokenConfigured ? setConfirm(true) : generate())}
                  >
                    {settings.apiTokenConfigured ? "Create a new token" : "Create a token"}
                  </Button>
                  {settings.apiTokenConfigured ? (
                    <span className="text-sm text-ink-3">The token in use ends in {settings.apiTokenHint}</span>
                  ) : null}
                </div>
              )}
            </div>
          </Step>
          <Step number={3} title="Open your cart">
            <p className="text-ink-2">
              Every visit to your cart or watchlist updates the prices here. To keep them current without thinking about
              it, turn on “Check my cart in the background” in the extension.
            </p>
          </Step>
        </ol>
      </Panel>

      <ConfirmDialog
        open={confirm}
        title="Create a new token?"
        confirmLabel="Create new token"
        busy={create.isPending}
        onClose={() => setConfirm(false)}
        onConfirm={generate}
      >
        <p>The current token stops working at once. The extension and every script that uses it need the new one.</p>
      </ConfirmDialog>
    </>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-4">
      <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-raised text-sm font-semibold text-ink-2">
        {number}
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="mt-0.5 font-semibold">{title}</h3>
        <div className="mt-1">{children}</div>
      </div>
    </li>
  );
}

function Snippet({ label, code }: { label: string; code: string }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-4">
        <p className="text-sm font-medium text-ink-2">{label}</p>
        <IconButton icon={Copy} label={`Copy ${label}`} onClick={() => void copy(code, label)} />
      </div>
      <pre className="mt-1 overflow-x-auto rounded-lg bg-raised p-3 text-sm leading-relaxed text-ink">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function Agents() {
  const origin = window.location.origin;
  return (
    <Panel title="Agents and command line">
      <p className="max-w-[68ch] text-ink-2">
        Everything on these pages is also available to AI assistants through MCP, to scripts through the command line, and
        as plain JSON under <span className="text-ink">{origin}/api</span>.
      </p>
      <div className="mt-5 flex max-w-2xl flex-col gap-5">
        <Snippet label="MCP server" code={JSON.stringify({ mcpServers: { vantage: { url: `${origin}/mcp` } } }, null, 2)} />
        <Snippet
          label="Command line"
          code={["docker exec vantage node dist/server/cli.js overview", `node dist/server/cli.js items --json --url ${origin}`].join("\n")}
        />
      </div>
    </Panel>
  );
}

const SOURCE_LABEL: Record<string, string> = {
  extension: "Browser extension",
  scheduler: "Price check",
  radar: "Deal radar",
  manual: "Manual",
};

function Activity() {
  const events = useQuery({ queryKey: ["events"], queryFn: async () => (await api.listSyncEvents()).events });
  return (
    <Panel title="Activity" flush>
      <p className="max-w-[68ch] px-4 pb-3 text-ink-2 md:px-5">What the server and the browser extension did, newest first.</p>
      {events.isPending ? <SkeletonRows rows={6} /> : null}
      {events.error && !events.data ? (
        <div className="px-4 md:px-5">
          <LoadError error={events.error} onRetry={() => void events.refetch()} />
        </div>
      ) : null}
      {events.data?.length === 0 ? (
        <div className="px-4 md:px-5">
          <Empty title="Nothing has happened yet">The first price check runs a few minutes after the server starts.</Empty>
        </div>
      ) : null}
      <ul className="divide-y divide-stroke">
        {events.data?.map((event) => (
          <li key={event.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-2.5 md:px-5">
            <span className="w-36 shrink-0 font-medium">{SOURCE_LABEL[event.source] ?? event.source}</span>
            <span className="min-w-0 flex-1 basis-64 text-ink-2">{describe(event)}</span>
            {event.status === "ok" ? null : (
              <Tag tone={event.status === "error" ? "bad" : "warn"}>{event.status === "error" ? "No result" : "Partly"}</Tag>
            )}
            <span className="w-24 shrink-0 text-right text-sm text-ink-3 max-sm:w-auto">
              <TimeAgo iso={event.createdAt} />
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function describe(event: SyncEvent): string {
  const parts = [
    event.detail,
    event.itemsAdded ? `${event.itemsAdded} new` : null,
    event.itemsUpdated ? `${plural(event.itemsUpdated, "price")} updated` : null,
    event.itemsArchived ? `${event.itemsArchived} archived` : null,
    event.alertsSent ? plural(event.alertsSent, "alert") : null,
  ].filter(Boolean);
  return parts.join(", ") || `${event.itemsSeen} looked at, nothing changed`;
}
