import type { MouseEvent, ReactNode } from "react";
import {
  Building2,
  Calendar,
  ChevronRight,
  CircleCheck,
  DollarSign,
  FileText,
  TriangleAlert,
  User,
  Wrench,
} from "lucide-react";
import { SupportContactNotice } from "@/components/patterns/support-contact-notice";
import {
  LandlordDocumentRow,
  LandlordPageIntro,
  LandlordPropertyHeading,
  LandlordScopeHeading,
} from "@/components/landlord";
import { StatusChip } from "@/components/patterns/status-chip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  plural,
  type ActivityIcon,
  type AttentionIcon,
  type AttentionItem,
  type AttentionTone,
  type PropertyCardModel,
  type ReadyHomeModel,
  type RentCardModel,
} from "./landlord-home-model";

export function HomeIntro({
  greeting,
  subtitle,
  onMessage,
  onReport,
}: {
  greeting: string;
  subtitle?: string;
  onMessage: () => void;
  onReport?: () => void;
}) {
  return (
    <>
      <LandlordPageIntro
        eyebrow="Your portfolio, at a glance"
        title={greeting}
        description={subtitle}
        action={
          <div className="hidden gap-2 md:flex">
            {onReport ? (
              <Button type="button" variant="brand" size="touch" onClick={onReport}>
                Report an issue
              </Button>
            ) : null}
            <Button type="button" variant={onReport ? "secondary" : "brand"} size="touch" onClick={onMessage}>
              Message Landlord Gopher
            </Button>
          </div>
        }
      />
      <div className="mt-3 md:hidden"><PhoneActions onMessage={onMessage} onReport={onReport} /></div>
    </>
  );
}

export function PhoneActions({ onMessage, onReport }: { onMessage: () => void; onReport?: () => void }) {
  return (
    <div className="md:hidden">
      <div className={cn("flex gap-2", !onReport && "block")}>
        {onReport ? (
          <Button type="button" variant="brand" size="touch" className="min-w-0 flex-1" onClick={onReport}>
            Report issue
          </Button>
        ) : null}
        <Button
          type="button"
          variant={onReport ? "secondary" : "brand"}
          size="touch"
          className={onReport ? "min-w-0 flex-1" : "w-full"}
          onClick={onMessage}
        >
          Message office
        </Button>
      </div>
    </div>
  );
}

export function AttentionCard({
  items,
  total,
  partial,
  navigate,
  onDownload,
  downloadingId,
  className,
}: {
  items: AttentionItem[];
  total: number;
  partial: boolean;
  navigate: (to: string) => void;
  onDownload: (documentId: number) => void;
  downloadingId: number | null;
  className?: string;
}) {
  const count = items.length;
  return (
    <section className={cn("rounded-lg border border-border bg-card p-5 md:p-6", className)} aria-labelledby="home-attention">
      <div className="flex items-center gap-3">
        <h2 id="home-attention" className="min-w-0 flex-1 lg-section text-foreground">
          Needs your attention
        </h2>
        {count === 0 ? (
          <Badge variant="success">All clear</Badge>
        ) : (
          <Badge variant="warning">
            <span className="md:hidden">{count}</span>
            <span className="hidden md:inline">{total > count ? `Top ${count} of ${total}` : plural(count, "item", "items")}</span>
          </Badge>
        )}
      </div>
      {count > 0 ? (
        <p className="mt-1 hidden lg-caption text-muted-foreground md:block">
          Ranked by urgency. Select an item to open it.
        </p>
      ) : null}
      {count === 0 ? (
        <div className="mt-4 flex gap-3">
          <IconBox tone="success">
            <CircleCheck className="size-5" strokeWidth={2} aria-hidden />
          </IconBox>
          <div className="min-w-0">
            <p className="lg-body-medium text-foreground">Nothing needs you right now.</p>
            <p className="lg-caption text-muted-foreground">
              Urgent repairs, late rent, leases ending soon and anything waiting on you will show up here.
            </p>
          </div>
        </div>
      ) : (
        <ul className="mt-2 divide-y divide-border">
          {items.map((item) =>
            item.kind === "document" ? (
              <li key={item.id} className="py-3">
                <LandlordDocumentRow
                  className="border-0 bg-transparent p-0 shadow-none"
                  model={item.model}
                  onDownload={() => onDownload(item.documentId)}
                  downloading={downloadingId === item.documentId}
                />
              </li>
            ) : (
              <li key={item.id}>
                <a
                  {...go(navigate, item.href)}
                  className="flex min-h-16 items-center gap-3 py-3 transition-colors hover:bg-muted/60"
                >
                  <IconBox tone={item.tone}>
                    <AttentionGlyph name={item.icon} />
                  </IconBox>
                  <span className="min-w-0 flex-1">
                    <span className="block lg-body-medium text-foreground">{item.title}</span>
                    <span className="block lg-caption text-muted-foreground">{item.context}</span>
                  </span>
                  <ChevronRight className="size-5 shrink-0 text-foreground" strokeWidth={2} aria-hidden />
                </a>
              </li>
            ),
          )}
        </ul>
      )}
      {partial ? (
        <p className="mt-3 lg-caption text-muted-foreground">Some of this list couldn&apos;t be loaded.</p>
      ) : null}
    </section>
  );
}

export function PropertiesSection({
  properties,
  navigate,
  className,
}: {
  properties: PropertyCardModel[];
  navigate: (to: string) => void;
  className?: string;
}) {
  return (
    <section className={className} aria-labelledby="home-properties">
      <div className="rounded-lg border border-border bg-card p-4 md:rounded-none md:border-0 md:bg-transparent md:p-0">
        <div className="flex items-center justify-between gap-3">
          <h2 id="home-properties" className="lg-section text-foreground">
            Your properties
          </h2>
          <Button type="button" variant="ghost" size="touch" onClick={() => navigate("/properties")}>
            <span className="xl:hidden">View all</span>
            <span className="hidden xl:inline">View all properties</span>
          </Button>
        </div>
        <ul className="mt-1 divide-y divide-border md:hidden">
          {properties.map((property) => (
            <li key={property.id}>
              <a {...go(navigate, property.href)} className="flex min-h-16 items-center gap-3 py-3">
                <IconBox tone="muted">
                  <Building2 className="size-5" strokeWidth={2} aria-hidden />
                </IconBox>
                <span className="min-w-0 flex-1">
                  <span className="block lg-body-medium text-foreground">{property.name}</span>
                  <span className="block lg-caption text-muted-foreground">{property.phoneMeta}</span>
                </span>
                <ChevronRight className="size-5 shrink-0" strokeWidth={2} aria-hidden />
              </a>
            </li>
          ))}
        </ul>
        <ul className="mt-4 hidden gap-4 md:grid md:grid-cols-2">
          {properties.map((property) => (
            <li key={property.id} className="min-w-0">
              <a
                {...go(navigate, property.href)}
                className="flex h-full flex-col overflow-hidden rounded-lg border border-border bg-card transition-colors hover:border-ring"
              >
                <span className="flex h-[140px] flex-col items-center justify-center gap-1.5 bg-muted text-muted-foreground">
                  <Building2 className="size-5" strokeWidth={2} aria-hidden />
                  <span className="lg-caption">Property photo</span>
                </span>
                <span className="flex flex-col gap-2 px-5 pb-5 pt-4">
                  <LandlordPropertyHeading name={property.name} />
                  {property.address ? <span className="lg-body text-muted-foreground">{property.address}</span> : null}
                  <span className="flex flex-wrap gap-1.5">
                    {property.chips.map((chip) => (
                      <Badge key={chip.label} variant={chip.tone === "neutral" ? "neutral" : chip.tone}>
                        {chip.label}
                      </Badge>
                    ))}
                  </span>
                  {property.unread > 0 ? (
                    <span className="flex items-center gap-2 lg-caption text-foreground">
                      <span className="size-2 rounded-full bg-foreground" aria-hidden />
                      {plural(property.unread, "unread message", "unread messages")}
                    </span>
                  ) : null}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function RentCard({
  rent,
  onRetry,
  navigate,
  className,
}: {
  rent: RentCardModel;
  onRetry: () => void;
  navigate: (to: string) => void;
  className?: string;
}) {
  return (
    <section className={cn("rounded-lg border border-border bg-card p-5 md:p-6", className)} aria-labelledby="home-rent">
      <h2 id="home-rent" className="lg-section text-foreground">
        {rent.title}
      </h2>
      {rent.unavailable ? (
        <div className="mt-3">
          <p className="lg-body text-muted-foreground">Rent totals couldn&apos;t be loaded.</p>
          <Button type="button" variant="secondary" size="touch" className="mt-3" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          <p className="text-lg font-semibold leading-[1.625rem] text-foreground xl:text-2xl xl:leading-8">
            {rent.headline}
          </p>
          <div className="flex flex-col gap-2">
            <p className="lg-body-medium text-foreground">{rent.percent}% collected</p>
            <div
              className="h-2 overflow-hidden rounded-xs bg-muted"
              role="progressbar"
              aria-valuenow={rent.percent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Rent collected"
            >
              <div className="h-full rounded-xs bg-success-solid" style={{ width: `${rent.percent}%` }} />
            </div>
            {rent.caption ? <p className="lg-caption text-muted-foreground">{rent.caption}</p> : null}
          </div>
          {rent.badges.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {rent.badges.map((badge) => (
                <Badge key={badge.label} variant={badge.tone === "neutral" ? "neutral" : badge.tone}>
                  {badge.label}
                </Badge>
              ))}
            </div>
          ) : null}
          {rent.pendingLine ? (
            <p className="flex items-center gap-2 lg-body text-foreground">
              <DollarSign className="size-4 shrink-0" strokeWidth={2} aria-hidden />
              {rent.pendingLine}
            </p>
          ) : null}
          <Button type="button" variant="secondary" size="touch" className="w-full" onClick={() => navigate("/rent")}>
            View rent roll
          </Button>
        </div>
      )}
    </section>
  );
}

export function MaintenanceCard({
  maintenance,
  navigate,
  onRetry,
  className,
}: {
  maintenance: ReadyHomeModel["maintenance"];
  navigate: (to: string) => void;
  onRetry: () => void;
  className?: string;
}) {
  return (
    <section className={cn("rounded-lg border border-border bg-card p-5 md:p-6", className)} aria-labelledby="home-maintenance">
      <div className="flex items-center justify-between gap-2">
        <h2 id="home-maintenance" className="lg-section text-foreground">
          Maintenance
        </h2>
        <Button type="button" variant="ghost" size="touch" onClick={() => navigate("/maintenance")}>
          View all
        </Button>
      </div>
      {maintenance.unavailable ? (
        <div className="mt-3">
          <p className="lg-body text-muted-foreground">Maintenance couldn&apos;t be loaded.</p>
          <Button type="button" variant="secondary" size="touch" className="mt-3" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : (
        <div className="mt-2">
          <p className="text-lg font-semibold leading-[1.625rem] text-foreground xl:text-2xl xl:leading-8">
            {maintenance.countLine}
          </p>
          {maintenance.billedLine ? (
            <p className="mt-1 lg-body text-foreground">{maintenance.billedLine}</p>
          ) : (
            <p className="mt-1 lg-caption text-muted-foreground">Billed amounts couldn&apos;t be loaded.</p>
          )}
          {maintenance.rows.length === 0 ? (
            <p className="mt-4 lg-body text-muted-foreground">No open requests.</p>
          ) : (
            <ul className="mt-3 divide-y divide-border">
              {maintenance.rows.map((row) => (
                <li key={row.id}>
                  <a {...go(navigate, row.href)} className="flex items-center gap-3 py-3 hover:bg-muted/60">
                    <span className="min-w-0 flex-1">
                      <span className="block lg-body-medium text-foreground">{row.title}</span>
                      <StatusChip className="mt-1" status={row.status} nextStep={row.nextStep} />
                    </span>
                    <ChevronRight className="size-5 shrink-0" strokeWidth={2} aria-hidden />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

export function MessagesCard({
  messages,
  navigate,
  onRetry,
  className,
}: {
  messages: ReadyHomeModel["messages"];
  navigate: (to: string) => void;
  onRetry: () => void;
  className?: string;
}) {
  return (
    <section className={cn("rounded-lg border border-border bg-card p-5 md:p-6", className)} aria-labelledby="home-messages">
      <div className="flex items-center gap-3">
        <h2 id="home-messages" className="min-w-0 flex-1 lg-section text-foreground">
          Messages
        </h2>
        {!messages.unavailable && messages.threads.length > 0 ? (
          <Badge variant={messages.unread > 0 ? "warning" : "success"}>
            {messages.unread > 0 ? `${messages.unread} unread` : "All read"}
          </Badge>
        ) : null}
      </div>
      {messages.unavailable ? (
        <div className="mt-3">
          <p className="lg-body text-muted-foreground">Messages couldn&apos;t be loaded.</p>
          <Button type="button" variant="secondary" size="touch" className="mt-3" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : messages.threads.length === 0 ? (
        <p className="mt-3 lg-body text-muted-foreground">No conversations yet.</p>
      ) : (
        <ul className="mt-2 divide-y divide-border">
          {messages.threads.map((thread) => (
            <li key={thread.id}>
              <a {...go(navigate, thread.href)} className="flex min-h-14 items-center gap-3 py-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-tint text-foreground">
                  {thread.icon === "user" ? (
                    <User className="size-5" strokeWidth={2} aria-hidden />
                  ) : (
                    <Wrench className="size-5" strokeWidth={2} aria-hidden />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className={cn("min-w-0 flex-1 truncate text-foreground", thread.unread ? "lg-body-medium" : "lg-body")}>
                      {thread.name}
                    </span>
                    <span className="shrink-0 lg-caption text-muted-foreground">{thread.time}</span>
                  </span>
                  <span className="block truncate lg-caption text-muted-foreground">{thread.preview}</span>
                </span>
                {thread.unread ? <span className="size-2.5 shrink-0 rounded-full bg-foreground" aria-label="Unread" /> : null}
              </a>
            </li>
          ))}
        </ul>
      )}
      <Button type="button" variant="secondary" size="touch" className="mt-3 w-full" onClick={() => navigate("/messages")}>
        Open messages
      </Button>
    </section>
  );
}

export function ActivityCard({
  activity,
  navigate,
  onRetry,
  className,
}: {
  activity: ReadyHomeModel["activity"];
  navigate: (to: string) => void;
  onRetry: () => void;
  className?: string;
}) {
  return (
    <section className={cn("rounded-lg border border-border bg-card p-5 md:p-6", className)} aria-labelledby="home-activity">
      <h2 id="home-activity" className="lg-section text-foreground">
        Recent activity
      </h2>
      {activity.unavailable ? (
        <div className="mt-3">
          <p className="lg-body text-muted-foreground">Recent activity couldn&apos;t be loaded.</p>
          <Button type="button" variant="secondary" size="touch" className="mt-3" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : activity.days.length === 0 ? (
        <p className="mt-3 lg-body text-muted-foreground">Nothing new across your properties.</p>
      ) : (
        <div className="mt-3 flex flex-col gap-4">
          {activity.days.map((day) => (
            <div key={day.label}>
              <LandlordScopeHeading label={day.label} />
              <ul>
                {day.items.map((item) => {
                  const body = (
                    <>
                      <IconBox tone="muted" size="sm">
                        <ActivityGlyph name={item.icon} />
                      </IconBox>
                      <span className="min-w-0 flex-1">
                        <span className="block lg-body text-foreground">{item.event}</span>
                        <span className="block lg-caption text-muted-foreground">{item.meta}</span>
                      </span>
                    </>
                  );
                  return (
                    <li key={item.id} className="py-2">
                      {item.href ? (
                        <a {...go(navigate, item.href)} className="flex items-start gap-3">
                          {body}
                        </a>
                      ) : (
                        <div className="flex items-start gap-3">{body}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function SupportCard({ onMessage, className }: { onMessage: () => void; className?: string }) {
  return (
    <section className={cn("rounded-lg border border-border bg-card p-5 md:p-6", className)} aria-labelledby="home-support">
      <h2 id="home-support" className="lg-section text-foreground">
        A little help, when you need it.
      </h2>
      <p className="mt-3 hidden lg-body text-muted-foreground md:block">Your Landlord Gopher contact</p>
      <SupportContactNotice variant="list" className="mt-2" />
      <p className="mt-1 lg-caption text-muted-foreground">Or message us and we&apos;ll get you connected.</p>
      <Button type="button" variant="secondary" size="touch" className="mt-4 w-full" onClick={onMessage}>
        Message
      </Button>
    </section>
  );
}

function IconBox({
  tone,
  size = "md",
  children,
}: {
  tone: AttentionTone | "brand" | "success";
  size?: "md" | "sm";
  children: ReactNode;
}) {
  const tones: Record<typeof tone, string> = {
    warning: "bg-warning-tint text-foreground",
    info: "bg-info-tint text-foreground",
    muted: "bg-muted text-foreground",
    brand: "bg-brand-tint text-foreground",
    success: "bg-success-tint text-success",
  };
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center",
        size === "sm" ? "size-8 rounded-lg" : "size-10 rounded-md",
        tones[tone],
      )}
    >
      {children}
    </span>
  );
}

function AttentionGlyph({ name }: { name: AttentionIcon }) {
  const className = "size-5";
  if (name === "alert") return <TriangleAlert className={className} strokeWidth={2} aria-hidden />;
  if (name === "calendar") return <Calendar className={className} strokeWidth={2} aria-hidden />;
  if (name === "wrench") return <Wrench className={className} strokeWidth={2} aria-hidden />;
  return <Building2 className={className} strokeWidth={2} aria-hidden />;
}

function ActivityGlyph({ name }: { name: ActivityIcon }) {
  const className = "size-4";
  if (name === "file") return <FileText className={className} strokeWidth={2} aria-hidden />;
  if (name === "dollar") return <DollarSign className={className} strokeWidth={2} aria-hidden />;
  return <Wrench className={className} strokeWidth={2} aria-hidden />;
}

export function Bone({ className }: { className?: string }) {
  return <div className={cn("rounded-xs bg-muted motion-safe:animate-pulse", className)} />;
}

export function BoneCard({ rows }: { rows: number }) {
  return (
    <div className="rounded-lg border border-border bg-card p-6">
      <Bone className="h-4 w-40" />
      <div className="mt-4 space-y-3">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="flex gap-3">
            <Bone className="size-10 rounded-md" />
            <div className="flex-1 space-y-2 py-1">
              <Bone className="h-3 w-full" />
              <Bone className="h-2.5 w-24" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function go(navigate: (to: string) => void, href: string) {
  return {
    href,
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      event.preventDefault();
      navigate(href);
    },
  };
}
