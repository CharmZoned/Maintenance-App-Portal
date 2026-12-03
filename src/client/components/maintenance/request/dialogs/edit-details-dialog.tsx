import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { PRIORITY_OPTIONS } from "@/lib/request-status";
import { cn } from "@/lib/utils";
import { MAINTENANCE_CATEGORIES, type WorkOrderPriority } from "@/types";
import { FieldHint, ShortDialog } from "./short-dialog";

/** The fields of "Edit details", as typed. */
export interface EditDetailsDraft {
  title: string;
  category: string;
  priority: WorkOrderPriority;
  description: string;
  /** OK to Enter if No One Is Home. */
  entry: boolean;
}

/** Admin "Edit details": title (required), category, priority, description, entry. */
export function EditDetailsDialog({
  open,
  onOpenChange,
  draft,
  onDraftChange,
  busy,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: EditDetailsDraft;
  onDraftChange: (patch: Partial<EditDetailsDraft>) => void;
  busy: boolean;
  onSave: () => void;
}) {
  return (
    <ShortDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Edit details"
      primaryLabel="Save"
      primaryDisabled={!draft.title.trim()}
      busy={busy}
      onPrimary={onSave}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="edit-title">What's the problem?</Label>
        <Input
          id="edit-title"
          className={cn("h-11 md:h-8", !draft.title.trim() && "border-destructive")}
          value={draft.title}
          onChange={(e) => onDraftChange({ title: e.target.value })}
        />
        {!draft.title.trim() ? <FieldHint tone="error">Enter a title.</FieldHint> : null}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="edit-category">Category</Label>
          <Select value={draft.category} onValueChange={(category) => onDraftChange({ category })}>
            <SelectTrigger id="edit-category" className="h-11 md:h-8">
              <SelectValue placeholder="Choose a category" />
            </SelectTrigger>
            <SelectContent>
              {MAINTENANCE_CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="edit-priority">Priority</Label>
          <Select value={draft.priority} onValueChange={(v) => onDraftChange({ priority: v as WorkOrderPriority })}>
            <SelectTrigger id="edit-priority" className="h-11 md:h-8">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PRIORITY_OPTIONS.map((p) => (
                <SelectItem key={p.value} value={p.value}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="edit-description">Description</Label>
        <Textarea
          id="edit-description"
          rows={3}
          value={draft.description}
          onChange={(e) => onDraftChange({ description: e.target.value })}
        />
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm leading-5 text-foreground md:min-h-7">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={draft.entry}
          onChange={(e) => onDraftChange({ entry: e.target.checked })}
        />
        OK to Enter if No One Is Home
      </label>
    </ShortDialog>
  );
}
