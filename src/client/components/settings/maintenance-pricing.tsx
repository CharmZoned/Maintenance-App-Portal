/**
 * Settings → Maintenance pricing (wave 3 contract §3; plan §11; decision #3).
 *
 * Lists the markup rules by scope and lets an admin edit the default (15%,
 * normal band 10–20%) and add or remove category, landlord and property
 * overrides (most specific wins: property > landlord > category > default).
 * Every change goes through the admin RPCs, which keep the old row and write
 * an event, and reaches NEW price versions only: offers already sent keep
 * their markup.
 */
import { useContext, useEffect, useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useFinanceApi } from "@/components/finance/finance-api-context";
import { FormError, NativeSelect, PlainField } from "@/components/finance/finance-ui";
import { AppContext } from "@/context";
import { useResource } from "@/hooks/use-resource";
import { bpsPercent, describeFinanceFailure, keepKeyAfter, percentTextToBps, type MarkupRule, type MarkupScope } from "@/lib/finance";
import { useIdempotencyKey } from "@/lib/idempotency";
import { MAINTENANCE_CATEGORIES } from "@/types";

/** The owner's default when no rule row exists (private.resolve_markup_rule). */
export const SYSTEM_DEFAULT = { markup_bps: 1500, min_bps: 1000, max_bps: 2000 } as const;

const SCOPE_TITLE: Record<Exclude<MarkupScope, "default">, string> = {
  category: "Category overrides",
  landlord: "Landlord overrides",
  property: "Property overrides",
};

export function ruleTarget(rule: MarkupRule): string {
  switch (rule.scope) {
    case "default":
      return "Default";
    case "category":
      return rule.category ?? "Category";
    case "landlord":
      return rule.landlord_name || `Landlord #${rule.landlord_id}`;
    case "property":
      return rule.property_name || `Property #${rule.property_id}`;
  }
}

/** Percent text for a bps value in an input ("15", "12.5"). */
function pctText(bps: number): string {
  return bpsPercent(bps).replace(/%$/, "");
}

type Draft = { markup: string; min: string; max: string };

/** A valid draft as bps, or a message for the first problem. */
export function parseDraft(d: Draft): { markupBps: number; minBps: number; maxBps: number } | { error: string } {
  const markupBps = percentTextToBps(d.markup);
  const minBps = percentTextToBps(d.min);
  const maxBps = percentTextToBps(d.max);
  if (markupBps === null) return { error: "Markup must be a percentage between 0 and 100 (at most two decimals)." };
  if (minBps === null || maxBps === null) return { error: "The band must be percentages between 0 and 100." };
  if (minBps > maxBps) return { error: "The band's low end is above its high end." };
  return { markupBps, minBps, maxBps };
}

export function MaintenancePricingSection() {
  const api = useFinanceApi();
  const app = useContext(AppContext);
  const res = useResource(() => api.listMarkupRules(), [api], { refetchOnFocus: false, refetchOnVisible: false });
  const rules = res.data ?? [];
  const active = rules.filter((r) => r.active);
  const def = active.find((r) => r.scope === "default") ?? null;
  const [banner, setBanner] = useState<string | null>(null);

  const reload = async (message: string) => {
    setBanner(message);
    await res.reload();
  };

  return (
    <Card>
      <div className="border-b p-4">
        <h2 className="text-sm font-semibold">Maintenance pricing</h2>
        <p className="text-xs text-muted-foreground">
          Markup added to the worker's pay to make the landlord price. The most specific rule wins: property, then landlord, then
          category, then the default. Changes apply to new prices only; offers already sent keep their markup.
        </p>
      </div>
      <div className="flex flex-col gap-6 p-4" data-testid="maintenance-pricing">
        {banner ? (
          <p role="status" className="rounded-sm bg-success-tint px-3 py-2 text-sm text-success">
            {banner}
          </p>
        ) : null}
        {res.error && !res.data ? (
          <FormError message="We couldn't load the pricing rules. Reload the page to try again." />
        ) : res.loading && !res.data ? (
          <p className="text-sm text-muted-foreground" role="status">
            Loading pricing rules…
          </p>
        ) : (
          <>
            <DefaultRule rule={def} onSaved={() => reload("Default markup saved. New prices use it.")} />
            {(["category", "landlord", "property"] as const).map((scope) => (
              <OverrideList
                key={scope}
                scope={scope}
                rules={active.filter((r) => r.scope === scope)}
                onRemoved={() => reload("Override removed. New prices use the next rule.")}
              />
            ))}
            <AddOverride
              landlords={(app?.landlords ?? []).map((l) => ({
                id: l.id,
                name: l.company_name || `${l.first_name} ${l.last_name}`.trim(),
              }))}
              properties={(app?.properties ?? []).map((p) => ({ id: p.id, name: p.name }))}
              onSaved={() => reload("Override saved. New prices use it.")}
            />
          </>
        )}
      </div>
    </Card>
  );
}

function useRuleSubmit(scope: string) {
  const { key, reset } = useIdempotencyKey(scope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(call: (key: string) => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await call(key);
      reset();
      return true;
    } catch (err) {
      if (!keepKeyAfter(err)) reset();
      setError(describeFinanceFailure(err).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

function DefaultRule({ rule, onSaved }: { rule: MarkupRule | null; onSaved: () => void }) {
  const api = useFinanceApi();
  const current = rule ?? SYSTEM_DEFAULT;
  const [draft, setDraft] = useState<Draft>({
    markup: pctText(current.markup_bps),
    min: pctText(current.min_bps),
    max: pctText(current.max_bps),
  });
  useEffect(() => {
    setDraft({ markup: pctText(current.markup_bps), min: pctText(current.min_bps), max: pctText(current.max_bps) });
  }, [current.markup_bps, current.min_bps, current.max_bps]);
  const parsed = parseDraft(draft);
  const submit = useRuleSubmit(`markup-default:${draft.markup}:${draft.min}:${draft.max}`);
  const unchanged =
    "error" in parsed
      ? false
      : rule != null && parsed.markupBps === rule.markup_bps && parsed.minBps === rule.min_bps && parsed.maxBps === rule.max_bps;

  async function save() {
    if ("error" in parsed) return;
    const ok = await submit.run((key) =>
      api.upsertMarkupRule({ scope: "default", markupBps: parsed.markupBps, minBps: parsed.minBps, maxBps: parsed.maxBps, idempotencyKey: key }),
    );
    if (ok) onSaved();
  }

  return (
    <section aria-labelledby="pricing-default-title" className="flex flex-col gap-3">
      <div>
        <h3 id="pricing-default-title" className="text-sm font-semibold">
          Default markup
        </h3>
        <p className="text-xs text-muted-foreground">
          Now {bpsPercent(current.markup_bps)}, normal band {bpsPercent(current.min_bps)}–{bpsPercent(current.max_bps)}
          {rule ? "" : " (built-in default)"}. Prices outside the band are flagged, not blocked.
        </p>
      </div>
      <form
        className="grid grid-cols-1 gap-3 sm:grid-cols-4 sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <PlainField id="pricing-default-markup" label="Markup %" value={draft.markup} onChange={(v) => setDraft((d) => ({ ...d, markup: v }))} />
        <PlainField id="pricing-default-min" label="Band from %" value={draft.min} onChange={(v) => setDraft((d) => ({ ...d, min: v }))} />
        <PlainField id="pricing-default-max" label="Band to %" value={draft.max} onChange={(v) => setDraft((d) => ({ ...d, max: v }))} />
        <Button type="submit" disabled={"error" in parsed || unchanged || submit.busy}>
          Save default
        </Button>
      </form>
      <FormError message={"error" in parsed ? parsed.error : submit.error} />
    </section>
  );
}

function OverrideList({ scope, rules, onRemoved }: { scope: Exclude<MarkupScope, "default">; rules: MarkupRule[]; onRemoved: () => void }) {
  return (
    <section aria-label={SCOPE_TITLE[scope]} className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{SCOPE_TITLE[scope]}</h3>
      {rules.length === 0 ? (
        <p className="text-xs text-muted-foreground">None.</p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-md shadow-edge">
          {rules.map((rule) => (
            <OverrideRow key={rule.id} rule={rule} onRemoved={onRemoved} />
          ))}
        </ul>
      )}
    </section>
  );
}

function OverrideRow({ rule, onRemoved }: { rule: MarkupRule; onRemoved: () => void }) {
  const api = useFinanceApi();
  const submit = useRuleSubmit(`markup-remove:${rule.id}`);
  return (
    <li className="flex flex-col gap-1 px-3 py-2 text-sm" data-rule-id={rule.id}>
      <div className="flex items-center justify-between gap-2">
        <span>
          <span className="font-medium">{ruleTarget(rule)}</span>
          <span className="text-muted-foreground">
            {" "}
            · {bpsPercent(rule.markup_bps)} · band {bpsPercent(rule.min_bps)}–{bpsPercent(rule.max_bps)}
          </span>
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={submit.busy}
          aria-label={`Remove the ${ruleTarget(rule)} override`}
          onClick={async () => {
            const ok = await submit.run((key) => api.deactivateMarkupRule({ id: rule.id, idempotencyKey: key }));
            if (ok) onRemoved();
          }}
        >
          Remove
        </Button>
      </div>
      <FormError message={submit.error} />
    </li>
  );
}

function AddOverride({
  landlords,
  properties,
  onSaved,
}: {
  landlords: Array<{ id: number; name: string }>;
  properties: Array<{ id: number; name: string }>;
  onSaved: () => void;
}) {
  const api = useFinanceApi();
  const [scope, setScope] = useState<Exclude<MarkupScope, "default">>("category");
  const [target, setTarget] = useState<string>(MAINTENANCE_CATEGORIES[0]);
  const [draft, setDraft] = useState<Draft>({ markup: "15", min: "10", max: "20" });
  const options = useMemo(() => {
    if (scope === "category") return MAINTENANCE_CATEGORIES.map((c) => ({ value: c, label: c }));
    if (scope === "landlord") return landlords.map((l) => ({ value: String(l.id), label: l.name }));
    return properties.map((p) => ({ value: String(p.id), label: p.name }));
  }, [scope, landlords, properties]);
  useEffect(() => {
    setTarget(options[0]?.value ?? "");
  }, [options]);
  const parsed = parseDraft(draft);
  const submit = useRuleSubmit(`markup-add:${scope}:${target}:${draft.markup}:${draft.min}:${draft.max}`);

  async function save() {
    if ("error" in parsed || !target) return;
    const ok = await submit.run((key) =>
      api.upsertMarkupRule({
        scope,
        category: scope === "category" ? target : null,
        landlordId: scope === "landlord" ? Number(target) : null,
        propertyId: scope === "property" ? Number(target) : null,
        markupBps: parsed.markupBps,
        minBps: parsed.minBps,
        maxBps: parsed.maxBps,
        idempotencyKey: key,
      }),
    );
    if (ok) onSaved();
  }

  return (
    <section aria-labelledby="pricing-add-title" className="flex flex-col gap-3">
      <div>
        <h3 id="pricing-add-title" className="text-sm font-semibold">
          Add or change an override
        </h3>
        <p className="text-xs text-muted-foreground">Saving an override for something that already has one replaces it.</p>
      </div>
      <form
        className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <NativeSelect id="pricing-add-scope" label="Applies to" value={scope} onChange={(v) => setScope(v as Exclude<MarkupScope, "default">)}>
          <option value="category">A category</option>
          <option value="landlord">A landlord</option>
          <option value="property">A property</option>
        </NativeSelect>
        <NativeSelect id="pricing-add-target" label={scope === "category" ? "Category" : scope === "landlord" ? "Landlord" : "Property"} value={target} onChange={setTarget}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </NativeSelect>
        <PlainField id="pricing-add-markup" label="Markup %" value={draft.markup} onChange={(v) => setDraft((d) => ({ ...d, markup: v }))} />
        <PlainField id="pricing-add-min" label="Band from %" value={draft.min} onChange={(v) => setDraft((d) => ({ ...d, min: v }))} />
        <PlainField id="pricing-add-max" label="Band to %" value={draft.max} onChange={(v) => setDraft((d) => ({ ...d, max: v }))} />
        <Button type="submit" disabled={"error" in parsed || !target || submit.busy}>
          Save override
        </Button>
      </form>
      <FormError message={"error" in parsed ? parsed.error : submit.error} />
    </section>
  );
}
