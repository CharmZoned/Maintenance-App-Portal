-- Wave 3 / WS-6: per-audience notification text (contract §2.2; plan §6, §12).
--
-- private.notification_text(kind, audience, payload) → {title, body}. The fan-out builds a
-- payload per AUDIENCE before calling it, so the only amount a payload ever carries is the
-- one that audience may see (payload ->> 'amount', integer cents):
--   * tenant   — never any amount. The template also ignores 'amount' for the tenant, and
--                tenant copy never names the owner/landlord, an approval or a price (it says
--                "the office" / "our team"; the company name is not used either because it
--                contains the word "landlord").
--   * worker   — only their own compensation (offer amount, own comp, own payout).
--   * landlord — only the landlord price / their own invoice amounts.
--   * admin    — full detail.
-- Other payload keys: title (request title), number (MR-…), action / decision, approval_kind,
-- threshold ('50' | 't2h'), count, invoice_number, by (tenant | worker | landlord),
-- change_order (bool), priority.
--
-- Text is plain (no markup). Unknown kinds fall back to a neutral "There is an update".

CREATE OR REPLACE FUNCTION private.notification_money(p_cents bigint)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN p_cents IS NULL THEN NULL
    ELSE '$' || to_char(p_cents / 100.0, 'FM999,999,999,990.00')
  END
$function$;

REVOKE ALL ON FUNCTION private.notification_money(bigint) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_text(p_kind text, p_audience text, p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $function$
DECLARE
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  v_raw text := NULLIF(btrim(COALESCE(p ->> 'title', '')), '');
  q text;
  v_amount text;
  v_action text := COALESCE(p ->> 'action', '');
  v_soon text;
  v_who text;
  t text;
  b text;
BEGIN
  q := '“' || left(COALESCE(v_raw, 'a request'), 80) || '”';
  -- Defence in depth: only these kinds have tenant copy. Any other kind addressed to a tenant
  -- (a fan-out bug) gets the neutral line, never the admin / owner / worker wording.
  IF p_audience = 'tenant' AND p_kind NOT IN (
    'info_requested', 'technician_changed', 'request_moving', 'visit_scheduled', 'work_started',
    'work_completed', 'request_closed', 'request_reopened', 'request_cancelled'
  ) THEN
    RETURN jsonb_build_object('title', 'Update', 'body', left('There is an update on your request ' || q || '.', 600));
  END IF;
  -- The tenant never gets an amount, whatever the payload says.
  v_amount := CASE WHEN p_audience = 'tenant' THEN NULL
                   ELSE private.notification_money(NULLIF(p ->> 'amount', '')::bigint) END;
  v_soon := CASE WHEN p ->> 'threshold' = 't2h' THEN 'expires in about 2 hours' ELSE 'is halfway to its deadline' END;
  v_who := CASE p ->> 'by'
             WHEN 'tenant' THEN 'The tenant'
             WHEN 'worker' THEN 'The technician'
             WHEN 'maintenance' THEN 'The technician'
             WHEN 'landlord' THEN 'The owner'
             ELSE 'Someone' END;

  CASE p_kind
  WHEN 'request_submitted' THEN
    IF p_audience = 'admin' THEN
      t := CASE WHEN p ->> 'priority' = 'Urgent' THEN 'New emergency request'
                WHEN p ->> 'priority' = 'High' THEN 'New high-priority request'
                ELSE 'New request' END;
      b := 'A new request ' || q || ' was submitted.';
    ELSIF p_audience = 'landlord' THEN
      t := CASE WHEN p ->> 'priority' = 'Urgent' THEN 'Emergency request' ELSE 'High-priority request' END;
      b := q || ' was reported at your property.';
    END IF;

  WHEN 'info_requested' THEN
    t := 'A question for you';
    IF p_audience = 'tenant' THEN
      b := 'Our office has a question about your request ' || q || '. Open it to reply.';
    ELSE
      b := 'The office has a question about ' || q || '. Reply in your office thread.';
    END IF;

  WHEN 'info_provided' THEN
    t := 'Answer received';
    b := v_who || ' answered your question on ' || q || '.';

  WHEN 'offer_new' THEN
    IF (p ->> 'change_order')::boolean IS TRUE THEN
      t := 'Change to your job';
      b := 'The change to ' || q || ' pays ' || COALESCE(v_amount, 'a new amount') || '. Open it to accept or decline.';
    ELSIF v_action = 'admin_counter' THEN
      t := 'New offer from the office';
      b := 'The office replied with ' || COALESCE(v_amount, 'a new amount') || ' for ' || q || '. Open it to answer.';
    ELSE
      t := 'New job offer';
      b := 'You have a job offer for ' || q || ': ' || COALESCE(v_amount, 'see the offer') || '. Open it to accept, counter or decline.';
    END IF;

  WHEN 'offer_response' THEN
    CASE v_action
    WHEN 'accept' THEN t := 'Offer accepted'; b := 'The technician accepted ' || q || COALESCE(' at ' || v_amount, '') || '.';
    WHEN 'counter' THEN t := 'Counter offer'; b := 'The technician countered ' || q || COALESCE(' at ' || v_amount, '') || '.';
    WHEN 'decline' THEN t := 'Offer declined'; b := 'The technician declined ' || q || '.';
    ELSE t := 'Question on an offer'; b := 'The technician asked a question about ' || q || '.';
    END CASE;

  WHEN 'counter_accepted' THEN
    t := 'Counter accepted';
    b := 'The office accepted your counter' || COALESCE(' of ' || v_amount, '') || ' for ' || q || '.';

  WHEN 'counter_declined' THEN
    t := 'Counter declined';
    b := 'The office declined your counter on ' || q || '.';

  WHEN 'offer_withdrawn' THEN
    t := 'Offer withdrawn';
    b := 'The job offer for ' || q || ' was withdrawn.';

  WHEN 'job_withdrawn' THEN
    t := 'Job reassigned';
    b := q || ' is no longer assigned to you.';

  WHEN 'technician_changed' THEN
    t := 'New technician';
    b := 'Your request ' || q || ' is being given to a new technician.';

  WHEN 'approval_requested' THEN
    t := 'Your approval is needed';
    b := CASE p ->> 'approval_kind'
           WHEN 'change_order' THEN 'A change to ' || q || ' needs your approval'
           WHEN 'final' THEN 'The final price for ' || q || ' needs your approval'
           WHEN 'reconsideration' THEN 'The office sent a revised price for ' || q
           ELSE 'Please review the price for ' || q
         END || COALESCE(': ' || v_amount, '') || '.';

  WHEN 'approval_recorded' THEN
    t := 'Approval recorded';
    b := 'The office recorded your approval' || COALESCE(' of ' || v_amount, '') || ' for ' || q || '.';

  WHEN 'landlord_response' THEN
    CASE v_action
    WHEN 'approve' THEN t := 'Owner approved'; b := 'The owner approved ' || q || COALESCE(' at ' || v_amount, '') || '.';
    WHEN 'reject' THEN t := 'Owner rejected the price'; b := 'The owner rejected the price for ' || q || '.';
    WHEN 'reconsider' THEN
      t := 'Priority: owner asks to reconsider';
      b := 'The owner asked to reconsider the price for ' || q || COALESCE(' (target ' || v_amount || ')', '') || '.';
    ELSE t := 'Owner question'; b := 'The owner asked a question about ' || q || '.';
    END CASE;

  WHEN 'job_authorized' THEN
    IF (p ->> 'change_order')::boolean IS TRUE THEN
      t := 'Change approved';
      b := 'The change to ' || q || ' is approved.' || COALESCE(' You''ll earn ' || v_amount || '.', '');
    ELSE
      t := 'Go ahead';
      b := 'You can go ahead with ' || q || '.' || COALESCE(' You''ll earn ' || v_amount || '.', '') || ' The office will book the visit.';
    END IF;

  WHEN 'request_moving' THEN
    t := 'Moving ahead';
    b := 'Your request ' || q || ' is moving ahead. We''re scheduling a visit next.';

  WHEN 'emergency_declared' THEN
    t := 'Emergency repair';
    b := 'We sent a technician for urgent make-safe work on ' || q || '.'
         || COALESCE(' The make-safe price is ' || v_amount || '.', '') || ' Please confirm it.';

  WHEN 'emergency_job' THEN
    t := 'Emergency job';
    b := 'You''re assigned to urgent make-safe work on ' || q || '.' || COALESCE(' You''ll earn ' || v_amount || '.', '');

  WHEN 'emergency_response' THEN
    IF v_action = 'dispute' THEN
      t := 'Priority: emergency disputed';
      b := 'The owner disputed the emergency work on ' || q || '.';
    ELSE
      t := 'Emergency ratified';
      b := 'The owner ratified the emergency work on ' || q || '.';
    END IF;

  WHEN 'visit_scheduled' THEN
    t := 'Visit booked';
    b := CASE p_audience
           WHEN 'tenant' THEN 'A visit is booked for your request ' || q || '. Open it for the time.'
           WHEN 'worker' THEN 'You''re booked for ' || q || '. Open it for the time.'
           ELSE 'A visit is booked for ' || q || '.'
         END;

  WHEN 'work_started' THEN
    t := 'Work started';
    b := CASE p_audience
           WHEN 'tenant' THEN 'Work started on your request ' || q || '.'
           WHEN 'worker' THEN 'Your job ' || q || ' was marked started.'
           ELSE 'Work started on ' || q || '.'
         END;

  WHEN 'work_on_hold' THEN
    t := 'Job on hold';
    b := CASE p_audience WHEN 'worker' THEN 'Your job ' || q || ' was put on hold.' ELSE q || ' is on hold.' END;

  WHEN 'work_resumed' THEN
    t := 'Work resumed';
    b := CASE p_audience WHEN 'worker' THEN 'Your job ' || q || ' can continue.' ELSE 'Work resumed on ' || q || '.' END;

  WHEN 'change_order_proposed' THEN
    t := 'Change proposed';
    b := CASE p_audience
           WHEN 'worker' THEN 'The office proposed a change to your job ' || q || '.'
           ELSE 'The technician proposed a change to ' || q || '.'
         END;

  WHEN 'change_order_decided' THEN
    IF p_audience = 'landlord' THEN
      t := 'Price updated';
      b := 'The price for ' || q || ' changed' || COALESCE(' to ' || v_amount, '') || '.';
    ELSIF v_action = 'reject' THEN
      t := 'Change declined';
      b := 'The office declined the change to ' || q || '.';
    ELSE
      t := 'Change accepted';
      b := 'The office accepted the change to ' || q || '.';
    END IF;

  WHEN 'work_completed' THEN
    t := 'Work completed';
    b := CASE p_audience
           WHEN 'tenant' THEN 'Work on your request ' || q || ' is done. Is it fixed? Let us know.'
           WHEN 'admin' THEN 'The technician completed ' || q || '. Check it and close it.'
           ELSE q || ' was completed.'
         END;

  WHEN 'request_closed' THEN
    t := 'Request closed';
    b := CASE p_audience
           WHEN 'tenant' THEN 'Your request ' || q || ' is closed.'
           WHEN 'worker' THEN 'Your job ' || q || ' was checked and closed.'
           ELSE q || ' was checked and closed.'
         END;

  WHEN 'request_reopened' THEN
    t := 'Request reopened';
    b := CASE
           WHEN p_audience = 'admin' AND p ->> 'by' = 'tenant' THEN 'The tenant says ' || q || ' is not fixed; it was reopened.'
           WHEN p_audience = 'tenant' THEN 'Your request ' || q || ' was reopened.'
           WHEN p_audience = 'worker' THEN 'Your job ' || q || ' was reopened.'
           ELSE q || ' was reopened.'
         END;

  WHEN 'request_cancelled' THEN
    t := 'Request cancelled';
    b := CASE
           WHEN p_audience = 'admin' AND p ->> 'by' = 'tenant' THEN 'The tenant withdrew ' || q || '.'
           WHEN p_audience = 'tenant' THEN 'Your request ' || q || ' was cancelled.'
           WHEN p_audience = 'worker' THEN 'The job ' || q || ' was cancelled.'
           ELSE q || ' was cancelled.'
         END;

  WHEN 'tenant_fix_response' THEN
    IF v_action = 'confirmed' THEN
      t := 'Fix confirmed'; b := 'The tenant confirmed ' || q || ' is fixed.';
    ELSE
      t := 'Not fixed'; b := 'The tenant says ' || q || ' is not fixed.';
    END IF;

  WHEN 'offer_reminder' THEN
    t := CASE WHEN p ->> 'threshold' = 't2h' THEN 'Offer expiring soon' ELSE 'Offer waiting' END;
    b := 'Your job offer for ' || q || COALESCE(' (' || v_amount || ')', '') || ' ' || v_soon || '.';

  WHEN 'approval_reminder' THEN
    t := CASE WHEN p ->> 'threshold' = 't2h' THEN 'Approval expiring soon' ELSE 'Approval waiting' END;
    b := 'The price for ' || q || COALESCE(' (' || v_amount || ')', '') || ' is waiting for your approval and ' || v_soon || '.';

  WHEN 'offer_expired' THEN
    t := 'Offer expired';
    b := CASE p_audience
           WHEN 'worker' THEN 'Your job offer for ' || q || ' expired.'
           ELSE 'The offer for ' || q || ' expired without an answer.'
         END;

  WHEN 'approval_expired' THEN
    t := 'Approval expired';
    b := CASE p_audience
           WHEN 'landlord' THEN 'The price request for ' || q || ' expired. The office will follow up.'
           ELSE 'The owner did not answer the price for ' || q || ' in time.'
         END;

  WHEN 'emergency_expired' THEN
    t := 'Priority: emergency window ended';
    b := 'The emergency authorization for ' || q || ' has ended. Get the owner''s approval to continue.';

  WHEN 'invoice_overdue' THEN
    t := 'Invoice past due';
    b := 'Invoice ' || COALESCE(p ->> 'invoice_number', '') || ' for ' || q || ' is past due'
         || COALESCE(': ' || v_amount || ' outstanding', '') || '.';

  WHEN 'invoice_overdue_digest' THEN
    t := 'Invoices past due';
    b := COALESCE(p ->> 'count', 'Some') || ' invoice(s) are past due'
         || COALESCE(': ' || v_amount || ' outstanding', '') || '.';

  WHEN 'invoice_issued' THEN
    t := 'New invoice';
    b := 'Invoice ' || COALESCE(p ->> 'invoice_number', '') || ' for ' || q || COALESCE(': ' || v_amount, '') || '.';

  WHEN 'payment_recorded' THEN
    t := 'Payment recorded';
    b := CASE p_audience
           WHEN 'landlord' THEN 'We recorded your payment' || COALESCE(' of ' || v_amount, '') || ' for ' || q || '.'
           ELSE 'A payment' || COALESCE(' of ' || v_amount, '') || ' was recorded for ' || q || '.'
         END;

  WHEN 'payout_recorded' THEN
    t := 'Payout recorded';
    b := CASE p_audience
           WHEN 'worker' THEN 'Your payout' || COALESCE(' of ' || v_amount, '') || ' for ' || q || ' was recorded.'
           ELSE 'A payout' || COALESCE(' of ' || v_amount, '') || ' was recorded for ' || q || '.'
         END;

  ELSE
    NULL;
  END CASE;

  RETURN jsonb_build_object(
    'title', left(COALESCE(t, 'Update'), 120),
    'body', left(COALESCE(b, 'There is an update on ' || q || '.'), 600)
  );
END;
$function$;

COMMENT ON FUNCTION private.notification_text(text, text, jsonb) IS
  'Per-audience notification copy {title, body} for a kind (plan §12). The payload is already audience-scoped by the fan-out; the tenant never gets an amount, and tenant copy never names the owner, an approval or a price.';

REVOKE ALL ON FUNCTION private.notification_text(text, text, jsonb) FROM public, anon, authenticated;
