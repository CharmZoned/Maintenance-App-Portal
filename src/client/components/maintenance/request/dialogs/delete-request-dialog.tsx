import { ConfirmDelete } from "@/components/ui/alert-dialog";
import type { WorkOrder } from "@/types";
import { requestNumberLabel } from "../request-helpers";

/** Admin "Delete this maintenance request?" confirmation, naming the request and its number. */
export function DeleteRequestDialog({
  open,
  onOpenChange,
  order,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  order: Pick<WorkOrder, "id" | "request_number" | "title">;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDelete
      open={open}
      onOpenChange={onOpenChange}
      title="Delete this maintenance request?"
      description={`This removes “${order.title}” (${requestNumberLabel(order)}) with its photos and messages. This can’t be undone.`}
      confirmLabel="Delete Maintenance Request"
      onConfirm={onConfirm}
    />
  );
}
