import { UpdatedAgo } from "@/components/patterns/updated-ago";
import type { DashboardIntroModel } from "./admin-dashboard-model";
import { AdminButton } from "./dashboard-primitives";
import { QuickAddMenu } from "./quick-add-menu";
import { cn } from "@/lib/utils";

/**
 * Page introduction (Figma "Page introduction" + "Page actions"): the greeting
 * as the page's `<h1>` over the date line, with "New request" and "Quick add"
 * on the same row from `sm` up (under it on phones). Kept to one compact row
 * so the cards below fit the first screen. The eyebrow is kept for screen
 * readers only. Shown in every dashboard state.
 */
export function DashboardIntro({
  intro,
  mobile = false,
  updatedAt = null,
  canCreateRequest,
  onNewRequest,
  onQuickAdd,
  defaultQuickAddOpen,
}: {
  intro: DashboardIntroModel;
  mobile?: boolean;
  updatedAt?: number | null;
  /** Hide "New request" when the signed-in user cannot create requests. */
  canCreateRequest: boolean;
  onNewRequest: () => void;
  /** Called with one of the ids in QUICK_ADD_ACTIONS (quick-add-menu.tsx). */
  onQuickAdd: (actionId: string) => void;
  /** Preview/testing only: render the Quick add menu open on mount. */
  defaultQuickAddOpen?: boolean;
}) {
  return (
    <header className={cn("flex min-w-0 flex-col gap-3", !mobile && "sm:flex-row sm:items-center sm:gap-4")}>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="sr-only">{intro.eyebrow}</p>
        <h1 className="lg-title break-words text-foreground">{intro.greeting}</h1>
        {mobile ? <UpdatedAgo updatedAt={updatedAt} /> : <p className="lg-caption break-words text-muted-foreground">{intro.dateLine}</p>}
      </div>
      <div className={cn("flex shrink-0 flex-wrap items-center gap-3", mobile && "w-full justify-center gap-2 [&>button]:h-auto [&>button]:min-h-11 [&>button]:min-w-0 [&>button]:max-w-full [&>button]:whitespace-normal [&>button]:px-3")}>
        {canCreateRequest ? (
          <AdminButton variant="default" className="min-w-36" onClick={onNewRequest}>
            Request Maintenance
          </AdminButton>
        ) : null}
        <QuickAddMenu onSelect={onQuickAdd} defaultOpen={defaultQuickAddOpen} />
      </div>
    </header>
  );
}
