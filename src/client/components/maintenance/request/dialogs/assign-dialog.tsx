import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { StaffMember } from "@/lib/data";
import type { VisitChoice } from "@/lib/request-status";
import { VisitWindowFields, visitPatchFor } from "../../visit-window-fields";
import { personName } from "../request-helpers";
import { WORKER_PRICE_REQUIRED } from "../../work-order-status";
import { FieldHint, ShortDialog } from "./short-dialog";

/**
 * Admin "Assign Technician and Schedule Visit": who (approved workers,
 * assignableStaff) and the visit window. One submit needs both, so the title
 * and button name the combined action (terminology D19).
 */
export function AssignDialog({
  open,
  onOpenChange,
  context,
  people,
  staffId,
  onStaffIdChange,
  visit,
  onVisitChange,
  requiresWorkerPrice,
  onAddCost,
  busy,
  onAssign,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "Kitchen faucet leaking · Unit 1A · Maple Court". */
  context: string;
  /** Who can be picked (assignableStaff). */
  people: readonly StaffMember[];
  /** Picked Staff id as a string, "" for none. */
  staffId: string;
  onStaffIdChange: (staffId: string) => void;
  visit: VisitChoice;
  onVisitChange: (visit: VisitChoice) => void;
  requiresWorkerPrice: boolean;
  onAddCost: () => void;
  busy: boolean;
  onAssign: () => void;
}) {
  return (
    <ShortDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Assign Technician and Schedule Visit"
      description={context}
      primaryLabel="Assign Technician and Schedule Visit"
      primaryDisabled={requiresWorkerPrice || !staffId || !visitPatchFor(visit)}
      busy={busy}
      onPrimary={onAssign}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="assign-staff">Assignee</Label>
        <Select value={staffId} onValueChange={onStaffIdChange}>
          <SelectTrigger id="assign-staff" className="h-11 md:h-8">
            <SelectValue placeholder="Choose a technician" />
          </SelectTrigger>
          <SelectContent>
            {people.map((s) => (
              <SelectItem key={s.id} value={String(s.id)}>
                {personName(s.first_name, s.last_name)} · {s.job_title?.trim() || "Maintenance Technician"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <VisitWindowFields value={visit} onChange={onVisitChange} idPrefix="assign" />
      {requiresWorkerPrice ? (
        <div>
          <FieldHint>{WORKER_PRICE_REQUIRED}</FieldHint>
          <Button type="button" variant="link" size="touch" className="px-0 md:h-7" disabled={busy} onClick={onAddCost}>
            Add Technician Pay
          </Button>
        </div>
      ) : null}
    </ShortDialog>
  );
}
