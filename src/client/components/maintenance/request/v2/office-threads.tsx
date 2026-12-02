import { useCallback, useEffect, useState } from "react";
import { MessageBubble } from "@/components/messages/message-bubble";
import { MessageComposer } from "@/components/messages/message-composer";
import { listUserAccounts, sendOfficeMessage, type OfficeMessage } from "@/lib/data";
import { announceInboxChanged } from "@/lib/inbox";
import type { RequestWorkflowV2 } from "@/lib/maintenance-workflow";
import { formatMessageTime, officeRegardingLabel } from "@/lib/messages";
import type { WorkOrder } from "@/types";
import {
  currentUserId,
  landlordIdForProperty,
  listRequestOfficeMessages,
  loginFor,
  speakerFor,
  threadsFor,
  workerStaffIdFor,
  type OfficeThreadSpec,
} from "./office-threads-data";

/**
 * The request's private office threads (contract §2.5): "Office ↔ worker" and
 * "Office ↔ landlord", each the participant's own OfficeMessages thread narrowed to
 * messages linked to this request (request_id). Admin sees both; the worker on the
 * offer / job sees theirs; the owning landlord sees theirs; the tenant sees nothing.
 * Each thread carries an audience chip. A message sent here is linked to the request
 * ("Regarding #MR-…", staging #127), so it also shows in Messages with that link.
 */
export function RequestOfficeThreads({ requestId, order, view }: { requestId: number; order: WorkOrder; view: RequestWorkflowV2 }) {
  const role = view.viewer_role;
  const [myUserId, setMyUserId] = useState<string | null>(null);
  const [counterparts, setCounterparts] = useState<{ worker: string | null; landlord: string | null }>({ worker: null, landlord: null });

  const workerStaffId = view.viewer_role === "admin" ? workerStaffIdFor(order.assigned_staff_id, view.offers) : null;
  const propertyId = order.property_id ?? null;

  useEffect(() => {
    let cancelled = false;
    void currentUserId().then((id) => {
      if (!cancelled) setMyUserId(id);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Admin: the worker's and the owner's logins (the office writes into their threads).
  useEffect(() => {
    if (role !== "admin") return;
    let cancelled = false;
    Promise.all([listUserAccounts(), propertyId != null ? landlordIdForProperty(propertyId) : Promise.resolve(null)])
      .then(([accounts, landlordId]) => {
        if (cancelled) return;
        setCounterparts({
          worker: workerStaffId != null ? loginFor(accounts, { staffId: workerStaffId }) : null,
          landlord: landlordId != null ? loginFor(accounts, { landlordId }) : null,
        });
      })
      .catch(() => {
        if (!cancelled) setCounterparts({ worker: null, landlord: null });
      });
    return () => {
      cancelled = true;
    };
  }, [role, workerStaffId, propertyId]);

  const threads = threadsFor({
    viewerRole: role,
    myUserId,
    workerUserId: counterparts.worker,
    landlordUserId: counterparts.landlord,
  });
  if (threads.length === 0) return null;

  return (
    <section
      aria-labelledby="request-office-threads-heading"
      className="flex flex-col gap-3 rounded-md border border-border bg-card p-4 md:p-5"
      data-testid="request-office-threads"
    >
      <h2 id="request-office-threads-heading" className="lg-section text-foreground">
        Private messages
      </h2>
      {threads.map((thread) => (
        <OfficeThread
          key={`${thread.kind}:${thread.threadUserId}`}
          requestId={requestId}
          requestNumber={order.request_number}
          thread={thread}
          viewer={{ role, userId: myUserId }}
        />
      ))}
    </section>
  );
}

function OfficeThread({
  requestId,
  requestNumber,
  thread,
  viewer,
}: {
  requestId: number;
  requestNumber: string | null | undefined;
  thread: OfficeThreadSpec;
  viewer: { role: RequestWorkflowV2["viewer_role"]; userId: string | null };
}) {
  const [messages, setMessages] = useState<OfficeMessage[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [sendError, setSendError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setMessages(await listRequestOfficeMessages(requestId, thread.threadUserId));
      setState("ready");
    } catch {
      setState("error");
    }
  }, [requestId, thread.threadUserId]);

  useEffect(() => {
    void load();
  }, [load]);

  const now = new Date();
  const headingId = `office-thread-${thread.kind}`;
  const placeholder = viewer.role === "admin"
    ? thread.kind === "worker" ? "Message the technician privately…" : "Message the owner privately…"
    : "Message the office privately…";

  async function send(body: string) {
    setSendError(null);
    try {
      await sendOfficeMessage(thread.threadUserId, body, { requestId });
      announceInboxChanged();
      await load();
    } catch (err) {
      setSendError(`Couldn't send: ${(err as Error).message}`);
      throw err;
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border" role="group" aria-labelledby={headingId}>
      <div className="flex flex-wrap items-center gap-2 px-3 pt-3">
        <h3 id={headingId} className="text-sm font-medium text-foreground">
          {thread.label}
        </h3>
        <span className="lg-micro rounded-xs bg-muted px-1.5 py-px text-muted-foreground" data-testid="audience-chip">
          {thread.chip}
        </span>
      </div>
      <div className="flex flex-col gap-2 px-3" aria-live="polite">
        {state === "loading" ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : state === "error" ? (
          <p className="text-sm text-muted-foreground">
            Couldn&apos;t load these messages.{" "}
            <button type="button" className="underline underline-offset-4" onClick={() => void load()}>
              Try again
            </button>
          </p>
        ) : messages.length === 0 ? (
          <p className="text-sm text-muted-foreground">No messages about this request yet.</p>
        ) : (
          messages.map((m) => {
            const who = speakerFor(m, viewer);
            return (
              <div key={m.id} className={who.ours ? "flex justify-end" : "flex justify-start"}>
                <MessageBubble
                  sender={who.name}
                  body={m.body}
                  time={formatMessageTime(m.created_at, now)}
                  side={who.ours ? "outgoing" : "incoming"}
                />
              </div>
            );
          })
        )}
      </div>
      <p className="lg-micro px-3 text-muted-foreground">{officeRegardingLabel(requestNumber)}</p>
      {sendError ? <p className="px-3 text-sm text-destructive" role="alert">{sendError}</p> : null}
      <MessageComposer placeholder={placeholder} onSend={(body) => send(body)} resetKey={thread.threadUserId} />
    </div>
  );
}
