import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { StaffMember } from "@/lib/data";
import type { VisitChoice } from "@/lib/request-status";
import { VisitWindowFields, visitPatchFor } from "../../visit-window-fields";
import { personName } from "../request-helpers";
import { ShortDialog } from "./short-dialog";

/** Admin "Assign and schedule": who (approved workers, assignableStaff) and the visit window. */
export function AssignDialog({
  open,
  onOpenChange,
  context,
  people,
  staffId,
  onStaffIdChange,
  visit,
  onVisitChange,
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
  busy: boolean;
  onAssign: () => void;
}) {
  return (
    <ShortDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Assign and schedule"
      description={context}
      primaryLabel="Assign"
      primaryDisabled={!staffId || !visitPatchFor(visit)}
      busy={busy}
      onPrimary={onAssign}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="assign-staff">Assign to</Label>
        <Select value={staffId} onValueChange={onStaffIdChange}>
          <SelectTrigger id="assign-staff" className="h-11 md:h-8">
            <SelectValue placeholder="Choose a person" />
          </SelectTrigger>
          <SelectContent>
            {people.map((s) => (
              <SelectItem key={s.id} value={String(s.id)}>
                {personName(s.first_name, s.last_name)} · {s.job_title?.trim() || "Maintenance"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <VisitWindowFields value={visit} onChange={onVisitChange} idPrefix="assign" />
    </ShortDialog>
  );
}
