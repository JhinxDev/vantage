import type { EbayBuyingFormat, EbayConditionFilter } from "../types";
import { Checkbox, Field, Input, Select } from "../ui/controls";

/** The part an eBay search has in common, whether it belongs to a hunt or to an Amazon item. */
export interface SearchRules {
  query: string;
  include: string;
  exclude: string;
  condition: EbayConditionFilter;
  format: EbayBuyingFormat;
  canadaOnly: boolean;
  notify: boolean;
}

export const JUNK_WORDS = "box only, empty box, for parts, broken, defective, replica";

export const splitWords = (text: string): string[] =>
  text
    .split(",")
    .map((word) => word.trim())
    .filter(Boolean);

export function rulesFrom(source: {
  query: string;
  includeKeywords: string[];
  excludeKeywords: string[];
  conditionFilter: EbayConditionFilter;
  buyingFormat: EbayBuyingFormat;
  canadaOnly: boolean;
  notifyDiscord: boolean;
}): SearchRules {
  return {
    query: source.query,
    include: source.includeKeywords.join(", "),
    exclude: source.excludeKeywords.join(", "),
    condition: source.conditionFilter,
    format: source.buyingFormat,
    canadaOnly: source.canadaOnly,
    notify: source.notifyDiscord,
  };
}

export function rulesPayload(rules: SearchRules) {
  return {
    query: rules.query.trim(),
    includeKeywords: splitWords(rules.include),
    excludeKeywords: splitWords(rules.exclude),
    conditionFilter: rules.condition,
    buyingFormat: rules.format,
    canadaOnly: rules.canadaOnly,
    notifyDiscord: rules.notify,
  };
}

export function SearchRulesFields({
  rules,
  onChange,
  queryError,
  autoFocus,
}: {
  rules: SearchRules;
  onChange: (rules: SearchRules) => void;
  queryError?: string | null;
  autoFocus?: boolean;
}) {
  const set = <K extends keyof SearchRules>(key: K, value: SearchRules[K]) => onChange({ ...rules, [key]: value });
  return (
    <>
      <Field label="Search for" error={queryError}>
        {(props) => (
          <Input
            {...props}
            autoFocus={autoFocus}
            autoComplete="off"
            placeholder="Logitech MX Master 3S"
            value={rules.query}
            onChange={(event) => set("query", event.target.value)}
          />
        )}
      </Field>
      <Field label="Title must contain, optional" hint="Separate words with commas. Every one of them has to be in the title.">
        {(props) => (
          <Input {...props} autoComplete="off" value={rules.include} onChange={(event) => set("include", event.target.value)} />
        )}
      </Field>
      <Field label="Skip titles with" hint="Keeps empty boxes, broken units and accessories out.">
        {(props) => (
          <Input {...props} autoComplete="off" value={rules.exclude} onChange={(event) => set("exclude", event.target.value)} />
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Condition">
          {(props) => (
            <Select {...props} value={rules.condition} onChange={(event) => set("condition", event.target.value as EbayConditionFilter)}>
              <option value="any">Any</option>
              <option value="new">New</option>
              <option value="open_box">Open box</option>
              <option value="refurbished">Refurbished</option>
              <option value="used">Used</option>
            </Select>
          )}
        </Field>
        <Field label="Kind of offer">
          {(props) => (
            <Select {...props} value={rules.format} onChange={(event) => set("format", event.target.value as EbayBuyingFormat)}>
              <option value="bin">Buy It Now</option>
              <option value="all">Buy It Now and auctions</option>
              <option value="auction">Auctions</option>
            </Select>
          )}
        </Field>
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-1">
        <Checkbox
          label="Only offers from Canada"
          checked={rules.canadaOnly}
          onChange={(event) => set("canadaOnly", event.target.checked)}
        />
        <Checkbox label="Alert me on Discord" checked={rules.notify} onChange={(event) => set("notify", event.target.checked)} />
      </div>
    </>
  );
}
