/**
 * Triage (`triage`): set priority and category (`mr_triage`). The category
 * may change only before any offer exists (contract §3); after that the
 * server refuses and the admin withdraws and re-offers instead.
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { PRIORITY_OPTIONS } from "@/lib/request-status";
import { MAINTENANCE_CATEGORIES } from "@/types";
import { fieldError, useAdminAction, type AdminPanelContext } from "./admin-action";
import { ActionError, PanelSection, SelectField, TOUCH_BUTTON } from "./admin-ui";

export function TriageSection({ ctx }: { ctx: AdminPanelContext }) {
  const { order } = ctx;
  const [priority, setPriority] = useState<string>(order.priority ?? "normal");
  const [category, setCategory] = useState<string>(order.category ?? "");
  const action = useAdminAction(ctx, "triage");
  const locked = ctx.view.offers.length > 0;
  const categories = MAINTENANCE_CATEGORIES.includes(category as never) || !category ? MAINTENANCE_CATEGORIES : [category, ...MAINTENANCE_CATEGORIES];
  const priorityError = fieldError(action.failure, "priority");
  const categoryError = fieldError(action.failure, "category");

  return (
    <PanelSection title="Triage" description="Confirm priority and trade before pricing.">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(
            (guard) => ctx.api.mrTriage({ ...guard, requestId: ctx.requestId, priority, category }),
            "Request triaged.",
          );
        }}
      >
        <SelectField id="triage-priority" label="Priority" value={priority} onChange={setPriority} error={priorityError}>
          {PRIORITY_OPTIONS.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="triage-category"
          label="Category"
          value={category}
          onChange={setCategory}
          error={categoryError}
          disabled={locked}
          hint={locked ? "An offer exists: withdraw it to change the trade." : undefined}
        >
          <option value="">Choose a category</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </SelectField>
        {action.failure && !priorityError && !categoryError ? (
          <ActionError failure={action.failure} onReload={() => void ctx.onChanged()} />
        ) : null}
        <Button type="submit" size="touch" className={TOUCH_BUTTON} disabled={action.busy || !category}>
          {action.busy ? "Saving…" : "Save triage"}
        </Button>
      </form>
    </PanelSection>
  );
}
