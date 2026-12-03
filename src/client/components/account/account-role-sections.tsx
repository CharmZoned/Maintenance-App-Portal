import { useEffect, useState } from "react";
import { useApp } from "@/context";
import { ErrorRetry } from "@/components/patterns/error-retry";
import { SupportContactNotice, EMERGENCY_LINE } from "@/components/patterns/support-contact-notice";
import { getMyTrades } from "@/lib/data";
import { officeMessageHref } from "@/lib/messages";
import type { TenantHomeContext } from "@/types";
import type { AppRole } from "@/types.supabase";
import { SectionCard, SectionLink } from "./section-card";

type Navigate = (href: string) => void;

/** Tenant › My home: read-only unit context from the tenant relationship. */
export function TenantHomeSection({ navigate }: { navigate: Navigate }) {
  const { getTenantHomeContext } = useApp();
  const [state, setState] = useState<
    { status: "loading" } | { status: "error"; message: string } | { status: "ready"; home: TenantHomeContext | null }
  >({ status: "loading" });
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    getTenantHomeContext().then(
      (home) => {
        if (!cancelled) setState({ status: "ready", home });
      },
      (err: unknown) => {
        if (!cancelled) setState({ status: "error", message: (err as Error).message });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [getTenantHomeContext, reload]);

  return (
    <SectionCard title="My home" description="The Landlord Gopher Team manages your unit and lease details.">
      {state.status === "loading" ? (
        <p className="text-sm text-muted-foreground">Loading your home…</p>
      ) : state.status === "error" ? (
        <ErrorRetry message={state.message} onRetry={() => setReload((n) => n + 1)} />
      ) : state.home?.unit_id == null ? (
        <div className="flex flex-col gap-3" data-testid="account-home-missing">
          <p className="text-sm text-foreground">
            Your account isn't linked to a unit yet. Contact the Landlord Gopher Team and they'll link your home and lease.
          </p>
          <SupportContactNotice variant="list" />
          <SectionLink label="Message the Landlord Gopher Team" onClick={() => navigate(officeMessageHref())} />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <dl className="flex flex-col gap-2" data-testid="account-home">
            <div>
              <dt className="text-xs text-muted-foreground">Property</dt>
              <dd className="text-sm font-medium">{state.home.property_name ?? "—"}</dd>
              {state.home.property_address ? (
                <dd className="text-xs text-muted-foreground">{state.home.property_address}</dd>
              ) : null}
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Unit</dt>
              <dd className="text-sm font-medium">{state.home.unit_label ?? "—"}</dd>
            </div>
          </dl>
          <div className="flex flex-col gap-2">
            <SectionLink label="Payment Ledger" detail="Charges and payments" onClick={() => navigate("/payments/ledger")} />
            <SectionLink label="Documents" onClick={() => navigate("/documents")} />
            <SectionLink
              label="Message the Landlord Gopher Team"
              onClick={() =>
                navigate(officeMessageHref({ about: [state.home?.property_name, state.home?.unit_label] }))
              }
            />
          </div>
        </div>
      )}
    </SectionCard>
  );
}

/** Landlord › My properties: links to the owner's scoped lists. */
export function LandlordPropertiesSection({ navigate }: { navigate: Navigate }) {
  const app = useApp();
  const count = app.properties.length;
  return (
    <SectionCard title="My properties" description="The Landlord Gopher Team manages property details and rent policy.">
      <div className="flex flex-col gap-2">
        <SectionLink
          label="Properties"
          detail={!app.loading && count > 0 ? `${count} ${count === 1 ? "property" : "properties"}` : undefined}
          onClick={() => navigate("/properties")}
        />
        <SectionLink label="Rent Summary" detail="Rent status across your properties" onClick={() => navigate("/rent")} />
        <SectionLink label="Message the Landlord Gopher Team" onClick={() => navigate(officeMessageHref())} />
      </div>
    </SectionCard>
  );
}

/** Maintenance › Work profile: office-assigned trades (read-only) and job links. */
export function WorkProfileSection({ navigate }: { navigate: Navigate }) {
  const [state, setState] = useState<
    { status: "loading" } | { status: "error"; message: string } | { status: "ready"; trades: string[] | null }
  >({ status: "loading" });
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    getMyTrades().then(
      (trades) => {
        if (!cancelled) setState({ status: "ready", trades });
      },
      (err: unknown) => {
        if (!cancelled) setState({ status: "error", message: (err as Error).message });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [reload]);

  return (
    <SectionCard title="Work profile">
      <div className="flex flex-col gap-1" data-testid="account-trades">
        <p className="text-xs text-muted-foreground">Trades · Managed by the Landlord Gopher Team</p>
        {state.status === "loading" ? (
          <p className="text-sm text-muted-foreground">Loading trades…</p>
        ) : state.status === "error" ? (
          <ErrorRetry message={state.message} onRetry={() => setReload((n) => n + 1)} className="py-4" />
        ) : (
          <p className="text-sm font-medium">{state.trades?.length ? state.trades.join(", ") : "None yet"}</p>
        )}
        <p className="text-xs text-muted-foreground">
          Your trades decide which pooled jobs you're offered. Ask the Landlord Gopher Team to change them.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <SectionLink label="My Jobs" onClick={() => navigate("/maintenance")} />
        <SectionLink label="Calendar" detail="Your visits by day" onClick={() => navigate("/calendar")} />
      </div>
    </SectionCard>
  );
}

/** Help & support: the configured office contacts (OfficeContact, env fallback). */
export function HelpSection({ role, navigate }: { role: AppRole; navigate: Navigate }) {
  const canMessageOffice = role === "tenant" || role === "landlord";
  return (
    <SectionCard title="Help & support">
      <SupportContactNotice variant="list" />
      <p className="text-xs text-muted-foreground">{EMERGENCY_LINE}</p>
      {canMessageOffice ? (
        <SectionLink label="Message the Landlord Gopher Team" onClick={() => navigate(officeMessageHref())} />
      ) : null}
    </SectionCard>
  );
}
