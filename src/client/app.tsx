import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { reportLocation } from "@clawnify/app/client";
import { useAppState } from "./hooks/use-app-state";
import { useAuth } from "./hooks/use-auth";
import { useRouter, type Route } from "./hooks/use-router";
import { AppContext } from "./context";
import { ErrorBanner } from "./components/error-banner";
import { NoticeBanner } from "./components/notice-banner";
import { MAIN_CONTENT_ID } from "./lib/focus-return";
import { PortalErrorBoundary } from "./components/portal-error-boundary";
import { DashboardPage } from "./components/dashboard/dashboard-page";
import { PropertiesList } from "./components/properties/properties-list";
import { PropertyPage } from "./components/properties/property-page";
import { UnitPage } from "./components/units/unit-page";
import { LandlordPropertiesPage } from "./components/properties/landlord-properties-page";
import { LandlordPropertyPage } from "./components/properties/landlord-property-page";
import { TenantsList } from "./components/tenants/tenants-list";
import { TenantPage } from "./components/tenants/tenant-page";
import { LeasesPage } from "./components/leases/leases-page";
import { RentPage } from "./components/rent/rent-page";
import { LandlordRentRollPage } from "./components/rent/landlord-rent-roll-page";
import { LandlordPaymentHistoryPage } from "./components/rent/landlord-payment-history-page";
import { MaintenancePage } from "./components/maintenance/maintenance-page";
import { LandlordReportIssuePage } from "./components/maintenance/landlord-report-issue-page";
import { MyJobsPage } from "./components/maintenance/my-jobs-page";
import { RequestDetailPage } from "./components/maintenance/request-detail-page";
import { CalendarPage } from "./components/calendar/calendar-page";
import { TenantDocumentsPage } from "./components/documents/tenant-documents-page";
import { LandlordDocumentsPage } from "./components/documents/landlord-documents-page";
import { AdminDocumentsPage } from "./components/documents/admin-documents-page";
import { ListingEditorPage } from "./components/listings/listing-editor-page";
import { ListingsPage } from "./components/listings/listings-page";
import { SettingsPage } from "./components/settings/settings-page";
import { LandlordsPage } from "./components/landlords/landlords-page";
import { ApplicationsPage } from "./components/applications/applications-page";
import { UsersPage } from "./components/users/users-page";
import { LoginPage } from "./components/auth/login-page";
import {
  ResetConfirmPage,
  ResetLinkExpiredPage,
  ResetRequestPage,
} from "./components/auth/reset-password-page";
import { BlockedPage } from "./components/auth/blocked-page";
import { AccountPage } from "./components/account/account-page";
import { PageShell } from "./components/page-shell";
import {
  AdminWorkspace,
  PortalWorkspace,
  ShellChromeProvider,
  StagingChromeGate,
  useAdminNavCounts,
} from "./components/chrome";
import { FoundationGalleryPage } from "./components/foundation/foundation-gallery-page";
import { PeoplePage } from "./components/people/people-page";
import { MessagesPage } from "./components/messages/messages-page";
import { NotificationsHost } from "./components/messages/notifications-host";
import { NotificationRuntime } from "./components/messages/notification-runtime";
import { useInboxUnread } from "./components/messages/use-inbox-unread";
import { TenantHomePage } from "./components/home/tenant-home-page";
import { ViewerScopeProvider } from "./hooks/use-viewer-scope";
import { LandlordHomePage } from "./components/home/landlord-home-page";
import { useOwnerName } from "./components/landlord/use-owner-name";
import { PaymentsPage } from "./components/payments";
import {
  DEMO_ACCOUNTS,
  demoPassword,
  homePathForDemoRole,
  type DemoRoleKey,
} from "./lib/demo-accounts";
import {
  displayNameFromEmail,
  navItemsForAudience,
  PORTAL_BRAND,
  roleLabel,
  withNavCounts,
} from "./lib/portal-nav";
import {
  isLandlordAllowedRoute,
  ROLE_HOME,
  resolveReadyLanding,
  type PortalAudience,
} from "./lib/safe-redirect";

function activeFor(route: Route, staffShell: boolean): string {
  if (route.name === "property" || route.name === "unit") return "properties";
  if (route.name === "request" || route.name === "report-issue") return "maintenance";
  if (
    route.name === "tenant" ||
    route.name === "tenants" ||
    route.name === "landlords" ||
    route.name === "users"
  ) {
    return "people";
  }
  // Staff-only screens without a rail entry of their own: leases belong with the
  // rent roll, applications come in through the website listings, and the
  // calendar now lives on the dashboard. (Other shells have no such nav ids;
  // the technician shell lists Calendar itself.)
  if (route.name === "leases") return "rent";
  if (route.name === "applications" || route.name === "listing") return "listings";
  if (route.name === "calendar") return staffShell ? "dashboard" : "calendar";
  if (route.name === "account") return "account";
  // Payments are Home CTAs in Figma — keep Home nav highlight.
  if (route.name === "payments" || route.name === "payments-ledger") return "home";
  // Landlord rent roll / payment history sit under Home in Figma (LR / LRH).
  // Staff has no payment-history page: the staff shell renders Not found for it, so
  // highlight nothing (same as any not-found route). Tenant and maintenance
  // audiences are clamped off this route, so Home is only ever the landlord shell's.
  if (route.name === "rent-history") return staffShell ? "not-found" : "home";
  if (route.name === "rent" && !staffShell) return "home";
  return route.name;
}

type AuthScreen = "login" | "reset-request";

/** Where reset emails land. Choosing a new password is driven by this path. */
const RESET_PASSWORD_PATH = "/reset-password";

export function App() {
  const auth = useAuth();
  const [authScreen, setAuthScreen] = useState<AuthScreen>("login");
  const ready = auth.gate.state === "ready";
  const isAdmin = auth.gate.state === "ready" && auth.gate.role.role === "admin";
  const isTenant =
    auth.gate.state === "ready" &&
    auth.gate.role.role === "tenant" &&
    auth.gate.role.tenant_id != null;
  const isLandlord =
    auth.gate.state === "ready" &&
    auth.gate.role.role === "landlord" &&
    auth.gate.role.landlord_id != null;
  const isMaintenance =
    auth.gate.state === "ready" &&
    auth.gate.role.role === "maintenance" &&
    auth.gate.role.staff_id != null;
  const state = useAppState(ready, { isAdmin, isTenant, isLandlord, isMaintenance });
  // Owners are greeted by the name on their Landlords record, not their role.
  const ownerName = useOwnerName(isLandlord && auth.gate.state === "ready" ? auth.gate.role.landlord_id : null);
  // The viewer's own ids, so their own request-timeline entries read "You".
  const viewerIds =
    auth.gate.state === "ready"
      ? {
          userId: auth.gate.user.id as string | null,
          staffId: auth.gate.role.staff_id ?? null,
          tenantId: auth.gate.role.tenant_id ?? null,
        }
      : { userId: null, staffId: null, tenantId: null };
  const { path, search, route, navigate, replace } = useRouter();
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notifUnread, setNotifUnread] = useState(false);
  const notificationsPath = useRef(path);
  // The bell panel is modal. A route change (rail, tab, or deep link) closes it
  // so it cannot stay open over the next page.
  useEffect(() => {
    if (notificationsPath.current === path) return;
    notificationsPath.current = path;
    setNotificationsOpen(false);
  }, [path]);
  // Admin rail badges (staff shell only) — refreshed on every route change.
  const navCounts = useAdminNavCounts({
    enabled: ready && !isTenant && !isLandlord && !isMaintenance,
    isAdmin,
    refreshKey: path,
  });
  // Messages badge for the tenant / landlord / technician shells: the same inbox rule.
  const portalUnread = useInboxUnread({
    enabled: ready && (isTenant || isLandlord || isMaintenance),
    role: isTenant ? "tenant" : isLandlord ? "landlord" : isMaintenance ? "maintenance" : null,
    refreshKey: path,
    viewerKey: auth.gate.state === "ready" ? auth.gate.user.id : undefined,
  });

  useEffect(() => {
    if (ready) reportLocation(path);
  }, [path, ready]);

  // Phase 4b / WS-R + role shell: one replace landing (redirect/intent → clamp).
  // No separate effects — avoids same-tick order races and replace-then-push history.
  // Skip while choosing a new password from a recovery link — clamp would yank
  // /reset-password → role home before the form can submit.
  useEffect(() => {
    if (!ready) return;
    if (window.location.pathname === RESET_PASSWORD_PATH) return;
    const audience: PortalAudience = isTenant
      ? "tenant"
      : isLandlord
        ? "landlord"
        : isMaintenance
          ? "maintenance"
          : "staff";
    const landing = resolveReadyLanding({
      search: window.location.search,
      origin: window.location.origin,
      pathname: window.location.pathname,
      audience,
    });
    if (!landing.shouldNavigate) return;
    navigate(landing.path, { replace: true, search: landing.search });
  }, [ready, isTenant, isLandlord, isMaintenance, path, navigate]);

  const viewingRole =
    auth.gate.state === "ready" ||
    auth.gate.state === "unapproved" ||
    auth.gate.state === "forbidden"
      ? auth.gate.role.role
      : null;

  const goDemoHome = useCallback(
    (role: DemoRoleKey) => {
      // Clear `?as=` (and any leftover login params) so logout does not auto-sign in again.
      navigate(homePathForDemoRole(role), { replace: true, search: "" });
    },
    [navigate],
  );

  const switchDemoRole = useCallback(
    async (role: DemoRoleKey) => {
      const password = demoPassword();
      if (!password) {
        throw new Error(
          "Demo password is not configured (VITE_DEMO_PASSWORD). For staging, set it in the host env; for local, use pnpm dev:local.",
        );
      }
      if (!auth.configured) {
        throw new Error(
          "Supabase is not configured (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY). Copy .env.example or use pnpm dev:local.",
        );
      }
      await auth.logout();
      await auth.login(DEMO_ACCOUNTS[role].email, password);
      goDemoHome(role);
    },
    [auth.configured, auth.login, auth.logout, goDemoHome],
  );

  const withStagingChrome = (node: ReactNode) => (
    <>
      <StagingChromeGate viewingRole={viewingRole} onSwitchRole={switchDemoRole} />
      {node}
    </>
  );

  if (auth.gate.state === "loading") {
    return withStagingChrome(
      <div className="flex min-h-screen items-center justify-center text-muted-foreground">
        Restoring session…
      </div>,
    );
  }

  // Leaving /reset-password always moves the URL off it, so signing in next
  // does not land on the change-password screen.
  const leaveResetPassword = (screen: AuthScreen) => {
    auth.setAuthError(null);
    setAuthScreen(screen);
    if (path === RESET_PASSWORD_PATH) navigate("/", { search: "" });
  };

  if (auth.gate.state === "unauthenticated") {
    // No session on /reset-password: the link expired, was used, or the page
    // was opened directly. Password fields could never save here (UX-01).
    if (path === RESET_PASSWORD_PATH) {
      return withStagingChrome(
        <ResetLinkExpiredPage
          onRequestNew={() => leaveResetPassword("reset-request")}
          onBack={() => leaveResetPassword("login")}
        />,
      );
    }
    if (authScreen === "reset-request") {
      return withStagingChrome(
        <ResetRequestPage
          error={auth.authError}
          onBack={() => leaveResetPassword("login")}
          onSubmit={auth.requestPasswordReset}
        />,
      );
    }
    return withStagingChrome(
      <LoginPage
        configured={auth.configured}
        error={auth.authError}
        onLogin={auth.login}
        onSignup={auth.signup}
        onForgot={() => leaveResetPassword("reset-request")}
        onDemoSignedIn={goDemoHome}
      />,
    );
  }

  // Signed in on /reset-password: from a reset email link (any account state,
  // so a pending account can still set a password), or opened directly to
  // change the password — then Cancel goes back to the role home.
  if (path === RESET_PASSWORD_PATH) {
    const resetHome = ready
      ? ROLE_HOME[
          isTenant ? "tenant" : isLandlord ? "landlord" : isMaintenance ? "maintenance" : "staff"
        ]
      : "/";
    const goResetHome = () => navigate(resetHome, { replace: true, search: "" });
    return withStagingChrome(
      <ResetConfirmPage
        mode={auth.recovery ? "recovery" : "change"}
        email={auth.gate.user.email}
        error={auth.authError}
        onSubmit={auth.updatePassword}
        onCancel={
          auth.recovery
            ? () => void auth.logout().then(() => leaveResetPassword("login"))
            : goResetHome
        }
        onDone={goResetHome}
      />,
    );
  }

  if (auth.gate.state === "error") {
    return withStagingChrome(
      <BlockedPage
        title="Couldn’t load your role"
        message={auth.gate.message}
        onRetry={() => void auth.retryRole()}
        onLogout={() => void auth.logout()}
      />,
    );
  }

  if (auth.gate.state === "no_role") {
    return withStagingChrome(
      <BlockedPage
        title="Your account isn’t set up yet"
        message="You’re signed in, but no portal role is linked yet. Message us and we’ll sort it out. Administrators can assign a portal role on the Portal Accounts page."
        onRetry={() => void auth.retryRole()}
        retryLabel="Check Again"
        onLogout={() => void auth.logout()}
      />,
    );
  }

  if (auth.gate.state === "unapproved") {
    const status = auth.gate.role.account_status;
    const emailConfirmed = Boolean(auth.gate.user.email_confirmed_at);
    const blocked =
      status === "pending"
        ? emailConfirmed
          ? {
              title: "Thanks — we’re reviewing your account",
              message:
                "You’ve confirmed your email. We’ll be in touch within one business day once your account is approved. An administrator must approve your account before you can use the portal.",
            }
          : {
              title: "Confirm Your Email",
              message:
                "Check your email for a confirmation link. After you verify, we’ll review your account within one business day. An administrator must approve your account before you can use the portal.",
            }
        : status === "suspended"
          ? {
              title: "Your access is paused",
              message:
                "This account has been suspended. Contact the Landlord Gopher Team if you need access restored.",
            }
          : status === "rejected"
            ? {
                title: "We couldn’t approve this account",
                message:
                  "If you think this is a mistake, reply to the email we sent or contact the Landlord Gopher Team and we’ll take another look.",
              }
            : {
                title: "Account not approved",
                message: `Your account status is “${status}”. Contact an administrator if you believe this is a mistake. After they change your status, select Check Again.`,
              };
    return withStagingChrome(
      <BlockedPage
        title={blocked.title}
        message={blocked.message}
        onRetry={() => void auth.retryRole()}
        retryLabel="Check Again"
        onLogout={() => void auth.logout()}
      />,
    );
  }

  if (auth.gate.state === "forbidden") {
    const role = auth.gate.role.role;
    const hint =
      role === "landlord" && auth.gate.role.landlord_id == null
        ? "Ask an administrator to link your Landlord Record, then select Check Again."
        : role === "tenant" && auth.gate.role.tenant_id == null
          ? "Ask an administrator to link your Tenant Record, then select Check Again."
          : role === "maintenance" && auth.gate.role.staff_id == null
            ? "Ask an administrator to link your Team Member Record, then select Check Again."
            : "This portal is for administrators, maintenance technicians, linked tenants and linked landlords.";
    return withStagingChrome(
      <BlockedPage
        title="Your account isn’t set up yet"
        message={`Signed in as ${roleLabel(role)}. ${hint}`}
        onRetry={() => void auth.retryRole()}
        retryLabel="Check Again"
        onLogout={() => void auth.logout()}
      />,
    );
  }

  const audience: PortalAudience = isTenant
    ? "tenant"
    : isLandlord
      ? "landlord"
      : isMaintenance
        ? "maintenance"
        : "staff";

  const homePath = ROLE_HOME[audience];

  const isStaffShell = audience === "staff";
  const navItems = isStaffShell
    ? withNavCounts(navItemsForAudience(audience, { isAdmin }), navCounts)
    : withNavCounts(navItemsForAudience(audience), { messages: portalUnread });
  const metaFullName = auth.gate.user.user_metadata?.full_name;
  const displayName =
    typeof metaFullName === "string" && metaFullName.trim() ? metaFullName.trim() : ownerName;
  const chrome = {
    email: auth.gate.user.email ?? "",
    role: auth.gate.role.role,
    displayName,
    unread: notifUnread,
    onNotifications: () => setNotificationsOpen((v) => !v),
    onAccount: () => navigate("/account"),
    onSignOut: () => void auth.logout(),
  };

  const main = (
    <main
      id={MAIN_CONTENT_ID}
      tabIndex={-1}
      className="relative flex min-w-0 flex-1 flex-col overflow-hidden outline-none"
    >
      {/* Pages keep their own list loaders — do not blank the shell while lookups finish. */}
      <PortalErrorBoundary>
        {isTenant ? (
          <>
            {route.name === "home" && <TenantHomePage navigate={navigate} />}
            {route.name === "maintenance" && (
              <MaintenancePage search={search} replace={replace} navigate={navigate} />
            )}
            {route.name === "request" && (
              <RequestDetailPage
                id={route.id}
                navigate={navigate}
                viewerTenantId={viewerIds.tenantId}
                viewerUserId={viewerIds.userId}
              />
            )}
            {route.name === "messages" && (
              <MessagesPage search={search} navigate={navigate} replace={replace} />
            )}
            {route.name === "documents" && <TenantDocumentsPage />}
            {route.name === "payments" && (
              <PaymentsPage mode="pay" navigate={navigate} />
            )}
            {route.name === "payments-ledger" && (
              <PaymentsPage mode="ledger" navigate={navigate} />
            )}
            {route.name === "account" && (
              <AccountPage
                userId={auth.gate.user.id}
                email={auth.gate.user.email ?? ""}
                role={auth.gate.role.role}
                search={search}
                navigate={navigate}
                onSignOut={() => void auth.logout()}
              />
            )}
            {route.name !== "home" &&
              route.name !== "maintenance" &&
              route.name !== "request" &&
              route.name !== "messages" &&
              route.name !== "documents" &&
              route.name !== "payments" &&
              route.name !== "payments-ledger" &&
              route.name !== "account" && (
                <Placeholder
                  title="Tenant Portal"
                  message="Use Maintenance Requests to submit and track maintenance."
                />
              )}
          </>
        ) : isLandlord ? (
          <>
            {route.name === "home" && <LandlordHomePage navigate={navigate} search={search} />}
            {route.name === "properties" && <LandlordPropertiesPage navigate={navigate} />}
            {route.name === "property" && <LandlordPropertyPage id={route.id} navigate={navigate} />}
            {route.name === "unit" && (
              <UnitPage propertyId={route.propertyId} unitId={route.unitId} navigate={navigate} />
            )}
            {route.name === "rent" && <LandlordRentRollPage search={search} navigate={navigate} />}
            {route.name === "rent-history" && (
              <LandlordPaymentHistoryPage tenantId={route.tenantId} navigate={navigate} />
            )}
            {route.name === "maintenance" && (
              <MaintenancePage search={search} replace={replace} navigate={navigate} />
            )}
            {route.name === "report-issue" && (
              <LandlordReportIssuePage search={search} navigate={navigate} />
            )}
            {route.name === "request" && (
              <RequestDetailPage
                id={route.id}
                navigate={navigate}
                viewerUserId={viewerIds.userId}
                viewerDisplayName={displayName}
              />
            )}
            {route.name === "messages" && (
              <MessagesPage search={search} navigate={navigate} replace={replace} />
            )}
            {route.name === "documents" && <LandlordDocumentsPage />}
            {route.name === "account" && (
              <AccountPage
                userId={auth.gate.user.id}
                email={auth.gate.user.email ?? ""}
                role={auth.gate.role.role}
                search={search}
                navigate={navigate}
                onSignOut={() => void auth.logout()}
              />
            )}
            {!isLandlordAllowedRoute(route) && (
              <Placeholder
                title="Landlord Portal"
                message="That page isn’t part of your portal. Use the menu to view your properties, maintenance, messages and documents."
              />
            )}
          </>
        ) : isMaintenance ? (
          <>
            {route.name === "maintenance" && (
              <MyJobsPage search={search} replace={replace} navigate={navigate} />
            )}
            {route.name === "request" && (
              <RequestDetailPage
                id={route.id}
                navigate={navigate}
                viewerStaffId={viewerIds.staffId}
                viewerUserId={viewerIds.userId}
              />
            )}
            {route.name === "messages" && (
              <MessagesPage search={search} navigate={navigate} replace={replace} />
            )}
            {route.name === "calendar" && <CalendarPage navigate={navigate} />}
            {route.name === "account" && (
              <AccountPage
                userId={auth.gate.user.id}
                email={auth.gate.user.email ?? ""}
                role={auth.gate.role.role}
                search={search}
                navigate={navigate}
                onSignOut={() => void auth.logout()}
              />
            )}
            {route.name !== "maintenance" &&
              route.name !== "request" &&
              route.name !== "messages" &&
              route.name !== "calendar" &&
              route.name !== "account" && (
                <Placeholder title="My Jobs" message="Use My Jobs or Messages from the menu." />
              )}
          </>
        ) : (
          <>
            {route.name === "dashboard" && <DashboardPage navigate={navigate} />}
            {route.name === "properties" && <PropertiesList navigate={navigate} />}
            {route.name === "property" && <PropertyPage id={route.id} navigate={navigate} />}
            {route.name === "unit" && (
              <UnitPage propertyId={route.propertyId} unitId={route.unitId} navigate={navigate} />
            )}
            {route.name === "people" && (
              <PeoplePage search={search} navigate={navigate} replace={replace} />
            )}
            {route.name === "messages" && (
              <MessagesPage search={search} navigate={navigate} replace={replace} />
            )}
            {route.name === "documents" && <AdminDocumentsPage navigate={navigate} />}
            {route.name === "listings" &&
              (isAdmin ? (
                <ListingsPage navigate={navigate} />
              ) : (
                <Placeholder title="Administrators Only" message="Rental listings are managed by administrators." />
              ))}
            {route.name === "listing" &&
              (isAdmin ? (
                <ListingEditorPage key={route.unitId} unitId={route.unitId} navigate={navigate} />
              ) : (
                <Placeholder title="Administrators Only" message="Rental listings are managed by administrators." />
              ))}
            {route.name === "account" && (
              <AccountPage
                userId={auth.gate.user.id}
                email={auth.gate.user.email ?? ""}
                role={auth.gate.role.role}
                search={search}
                navigate={navigate}
                onSignOut={() => void auth.logout()}
              />
            )}
            {route.name === "foundation" && isAdmin && <FoundationGalleryPage />}
            {route.name === "landlords" && <LandlordsPage />}
            {route.name === "tenants" && <TenantsList navigate={navigate} />}
            {route.name === "tenant" && <TenantPage id={route.id} navigate={navigate} />}
            {route.name === "leases" && (
              <LeasesPage navigate={navigate} search={search} replace={replace} />
            )}
            {route.name === "rent" && <RentPage search={search} replace={replace} />}
            {route.name === "rent-history" && (
              <Placeholder title="Not found" message="That page doesn't exist." />
            )}
            {route.name === "maintenance" && (
              <MaintenancePage search={search} replace={replace} navigate={navigate} />
            )}
            {route.name === "request" && (
              <RequestDetailPage
                id={route.id}
                navigate={navigate}
                viewerStaffId={viewerIds.staffId}
                viewerUserId={viewerIds.userId}
              />
            )}
            {route.name === "calendar" && <CalendarPage navigate={navigate} />}
            {route.name === "applications" &&
              (isAdmin ? (
                <ApplicationsPage search={search} replace={replace} />
              ) : (
                <Placeholder
                  title="Administrators Only"
                  message="Rental applications include applicant income and other PII — administrators only."
                />
              ))}
            {route.name === "users" &&
              (isAdmin ? (
                <UsersPage search={search} navigate={navigate} />
              ) : (
                <Placeholder
                  title="Administrators Only"
                  message="Portal accounts and account approvals are restricted to administrators."
                />
              ))}
            {route.name === "settings" &&
              (isAdmin ? (
                <SettingsPage navigate={navigate} />
              ) : (
                <Placeholder
                  title="Administrators Only"
                  message="Office Settings are restricted to administrators."
                />
              ))}
            {(route.name === "not-found" || route.name === "report-issue") && (
              <Placeholder title="Not found" message="That page doesn't exist." />
            )}
          </>
        )}
      </PortalErrorBoundary>
      <NotificationsHost
        open={notificationsOpen}
        onOpenChange={setNotificationsOpen}
        onUnreadChange={setNotifUnread}
        onNavigate={(to) => {
          setNotificationsOpen(false);
          navigate(to);
        }}
      />
      <NotificationRuntime userId={auth.gate.user.id} onNavigate={navigate} />
    </main>
  );

  return withStagingChrome(
    <AppContext.Provider value={state}>
      <ViewerScopeProvider key={`${auth.gate.user.id}:${auth.gate.role.role}`} value={{ userId: auth.gate.user.id, role: auth.gate.role.role, page: path, unreadMessages: portalUnread }}>
      <ShellChromeProvider value={chrome}>
        <a
          href={`#${MAIN_CONTENT_ID}`}
          onClick={(e) => {
            e.preventDefault();
            document.getElementById(MAIN_CONTENT_ID)?.focus();
          }}
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[70] focus:rounded-sm focus:bg-card focus:px-4 focus:py-2.5 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-float focus:outline-none focus:ring-[3px] focus:ring-ring/40"
        >
          Skip to content
        </a>
        <div
          className="flex min-h-0 flex-col overflow-hidden bg-background text-foreground md:flex-row"
          style={{
            height: "calc(100vh - var(--staging-ribbon-offset, 0px))",
            marginTop: "var(--staging-ribbon-offset, 0px)",
          }}
        >
          {isStaffShell ? (
            <AdminWorkspace
              items={navItems}
              active={activeFor(route, isStaffShell)}
              homeHref={homePath}
              userName={displayName ?? displayNameFromEmail(chrome.email)}
              userMeta={`${roleLabel(chrome.role)} · ${PORTAL_BRAND}`}
              onNavigate={(href) => navigate(href)}
              onAccount={chrome.onAccount}
              onSignOut={chrome.onSignOut}
            >
              {main}
            </AdminWorkspace>
          ) : (
            <PortalWorkspace
              path={path}
              search={search}
              items={navItems}
              active={activeFor(route, isStaffShell)}
              homeHref={homePath}
              onNavigate={(href) => navigate(href)}
              menuCount={portalUnread}
            >
              {main}
            </PortalWorkspace>
          )}
          <ErrorBanner />
          <NoticeBanner />
        </div>
      </ShellChromeProvider>
      </ViewerScopeProvider>
    </AppContext.Provider>,
  );
}

function Placeholder({ title, message }: { title: string; message: string }) {
  return (
    <PageShell title={title}>
      <p className="text-sm text-muted-foreground">{message}</p>
    </PageShell>
  );
}
