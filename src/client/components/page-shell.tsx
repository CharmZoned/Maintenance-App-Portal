import { Menu } from "lucide-react";
import { cn } from "@/lib/utils";
import { NotificationBell } from "@/components/chrome/notification-bell";
import { AccountMenu } from "@/components/chrome/account-menu";
import { useShellChrome } from "@/components/chrome/shell-chrome-context";
import { AdminPageShell } from "@/components/chrome/admin-page-shell";

/**
 * Page toolbar + scroll pane (Figma Page header / PageShell).
 *
 * 56px band aligned with the nav brand row. Title stacks above meta; chrome
 * actions (primary CTA, bell, account) sit on the right. The band stays outside
 * the scroll container.
 *
 * Inside the admin workspace (the only shell that sets `onOpenNav`) the page
 * renders in the admin frame instead — `AdminPageShell`, the same header and
 * paper pane as the Dashboard, with the title, meta and actions as the page
 * introduction. There `width` is ignored: admin pages run full width.
 */
export function PageShell({
  title,
  meta,
  actions,
  width = "max-w-7xl",
  titleIsPageHeading = true,
  section,
  compactMobile = false,
  children,
}: {
  title: React.ReactNode;
  /** Context line under the title — `Needs attention · portfolio overview`. */
  meta?: React.ReactNode;
  /** Page-specific actions (primary CTA belongs last / use brand variant). */
  actions?: React.ReactNode;
  width?: string;
  /**
   * False when the page renders its own `<h1>` (e.g. LandlordPageIntro): the
   * band title is then plain text, so the page has exactly one h1.
   */
  titleIsPageHeading?: boolean;
  /** Admin workspace breadcrumb ("Admin workspace / {section}"). Defaults to the active rail item. */
  section?: string;
  /** Home screens only: tighter phone gutters, desktop geometry unchanged. */
  compactMobile?: boolean;
  children: React.ReactNode;
}) {
  const chrome = useShellChrome();

  if (chrome?.onOpenNav) {
    return (
      <AdminPageShell section={section} title={title} meta={meta} actions={actions}>
        <div className="min-w-0 space-y-6">{children}</div>
      </AdminPageShell>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className={cn("flex h-toolbar shrink-0 items-center gap-3 border-b border-border px-6", compactMobile && "max-md:px-4", chrome?.onOpenMenu && "max-md:pl-2")}>
        {chrome?.onOpenMenu ? (
          <button
            type="button"
            onClick={chrome.onOpenMenu}
            aria-label={
              chrome.menuCount
                ? `Open navigation menu, ${chrome.menuCount} unread conversation${chrome.menuCount === 1 ? "" : "s"}`
                : "Open navigation menu"
            }
            aria-haspopup="dialog"
            className="relative -mr-1 flex size-11 shrink-0 items-center justify-center rounded-sm text-foreground transition-colors duration-150 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden"
          >
            <Menu aria-hidden size={22} strokeWidth={2} absoluteStrokeWidth />
            {chrome.menuCount ? (
              <span aria-hidden className="absolute right-2 top-2 size-2.5 rounded-full bg-brand ring-2 ring-background" />
            ) : null}
          </button>
        ) : null}
        <div className="min-w-0 flex-1 leading-none">
          {titleIsPageHeading ? (
            <h1 className="truncate text-[1.375rem] font-semibold tracking-[-0.01em]">{title}</h1>
          ) : (
            <p className="truncate text-[1.375rem] font-semibold tracking-[-0.01em]">{title}</p>
          )}
          {meta ? (
            <div className="mt-0.5 truncate text-sm leading-snug text-muted-foreground">{meta}</div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {actions}
          {chrome ? (
            <>
              <NotificationBell unread={chrome.unread} onClick={chrome.onNotifications} />
              <AccountMenu
                email={chrome.email}
                role={chrome.role}
                displayName={chrome.displayName}
                onAccount={chrome.onAccount}
                onSignOut={chrome.onSignOut}
              />
            </>
          ) : null}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className={cn("mx-auto w-full space-y-6 p-6", compactMobile && "max-md:space-y-4 max-md:p-4", width)}>{children}</div>
      </div>
    </div>
  );
}
