export type AppRole = "admin" | "landlord" | "tenant" | "maintenance";
export type AccountStatus = "pending" | "approved" | "rejected" | "suspended";

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

/** Maintenance workflow v2 (docs/plans/maintenance-workflow-v2.md §5, §8). */
export type MaintenanceWorkStage =
  | "submitted"
  | "reviewing"
  | "authorized"
  | "scheduled"
  | "in_progress"
  | "on_hold"
  | "work_completed"
  | "closed"
  | "cancelled";
export type MaintenanceHoldKind = "parts" | "access" | "change_order" | "other";
export type MaintenanceCancelCode =
  | "tenant_withdrew"
  | "duplicate"
  | "resolved_without_visit"
  | "landlord_declined"
  | "other";
export type MaintenancePriceVersionKind =
  | "initial"
  | "worker_counter"
  | "admin_counter"
  | "change_order"
  | "reconsideration"
  | "emergency"
  | "final"
  | "legacy"
  | "warranty"
  | "cancellation";
export type MaintenancePriceVersionStatus = "draft" | "proposed" | "approved" | "superseded" | "rejected" | "legacy";
export type MarkupFlag = "in_band" | "out_of_band" | "above_35" | "below_cost";

/** W2 (docs/plans/maintenance-workflow-v2-rpc-contract.md §0.1): what every v2 mutation returns. */
export type WorkflowEnvelope<R extends Record<string, unknown> = Record<string, Json>> = {
  request_id: number;
  row_version: number;
  work_stage: MaintenanceWorkStage;
  /** RPC-specific, shaped for the caller; {} when empty. */
  result: R;
};
/** W2 mutations take these two last (contract §0). */
export type WorkflowMutationTail = {
  p_expected_version: number;
  p_idempotency_key: string;
};
export type WorkflowViewerRole = "admin" | "worker" | "landlord" | "tenant";
export type WorkflowWaitingOn = "office" | "worker" | "landlord" | "tenant";
export type WorkflowAction =
  | "triage"
  | "answer_info"
  | "price_and_offer"
  | "respond_offer"
  | "review_worker_response"
  | "approve_price"
  | "review_landlord_response"
  | "schedule_visit"
  | "start_work"
  | "complete_work"
  | "review_change_order"
  | "resolve_hold"
  | "resume_work"
  | "ratify_emergency"
  | "verify_completion"
  | "confirm_fix";
export type LandlordApprovalKind = "initial" | "change_order" | "emergency_ratification";

/** W3 finance (docs/plans/maintenance-workflow-v2-wave3-contract.md §1; plan §5.3). */
export type LandlordBillingStatus =
  | "not_billable"
  | "unbilled"
  | "invoiced"
  | "partially_paid"
  | "paid"
  | "credit_balance"
  | "disputed"
  | "written_off"
  | "legacy_unknown";
export type WorkerPayoutStatus = "not_due" | "due" | "scheduled" | "paid" | "adjusted" | "clawback_pending";
export type SettlementStatus = "open" | "settled";
export type MaintenanceInvoiceStatus = "draft" | "issued" | "void";
export type LandlordTransactionType = "payment" | "refund" | "credit" | "chargeback" | "chargeback_reversal" | "write_off";
export type FinanceMethod = "cash" | "check" | "ach" | "zelle" | "card" | "other";
export type WorkerPayoutRowStatus = "pending" | "scheduled" | "paid" | "failed" | "void";
export type FinancialAdjustmentKind = "adjustment" | "dispute" | "dispute_resolved";
export type FinanceReportKind = "ar_aging" | "payouts_due" | "job_profitability" | "cash_in" | "exceptions";
/** get_request_workflow (contract §2): common keys; admin / worker / landlord add their own. v1 rows return only {request_id, workflow_version: 1}. */
export type RequestWorkflowView = {
  request_id: number;
  workflow_version: 1 | 2;
  work_stage?: MaintenanceWorkStage;
  row_version?: number;
  viewer_role?: WorkflowViewerRole;
  my_action?: WorkflowAction | null;
  waiting_on?: WorkflowWaitingOn | null;
  hold_kind?: MaintenanceHoldKind | null;
  is_emergency?: boolean;
  visit?: { visit_no: number; window_start: string; window_end: string | null; status: string } | null;
  [key: string]: Json | undefined;
};

export interface Database {
  public: {
    Tables: {
      user_roles: {
        Row: {
          user_id: string;
          role: AppRole;
          landlord_id: number | null;
          tenant_id: number | null;
          staff_id: number | null;
          created_at: string;
          account_status: AccountStatus;
        };
        Insert: {
          user_id: string;
          role: AppRole;
          landlord_id?: number | null;
          tenant_id?: number | null;
          staff_id?: number | null;
          created_at?: string;
          account_status?: AccountStatus;
        };
        Update: Partial<Database["public"]["Tables"]["user_roles"]["Insert"]>;
        Relationships: [];
      };
      Landlords: {
        Row: {
          id: number;
          created_at: string;
          source_id: string;
          first_name: string;
          last_name: string;
          company_name: string | null;
          email: string;
          mobile_phone: string | null;
          preferred_contact: string | null;
          notes: string | null;
          is_test_data: boolean;
        };
        Insert: {
          id?: number;
          created_at?: string;
          source_id?: string;
          first_name: string;
          last_name: string;
          company_name?: string | null;
          email: string;
          mobile_phone?: string | null;
          preferred_contact?: string | null;
          notes?: string | null;
          is_test_data?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["Landlords"]["Insert"]>;
        Relationships: [];
      };
      Properties: {
        Row: {
          id: number;
          created_at: string;
          source_id: string;
          property_name: string | null;
          street_address: string;
          city: string;
          state: string;
          zip: string;
          property_type: string;
          landlord_id: number;
          notes: string | null;
          is_test_data: boolean;
          management_status: string;
          occupancy_status: string;
          management_end_date: string | null;
          year_built: number | null;
          color: string;
        };
        Insert: {
          id?: number;
          created_at?: string;
          source_id?: string;
          property_name?: string | null;
          street_address: string;
          city: string;
          state: string;
          zip: string;
          property_type: string;
          landlord_id: number;
          notes?: string | null;
          is_test_data?: boolean;
          management_status?: string;
          occupancy_status?: string;
          management_end_date?: string | null;
          year_built?: number | null;
          color?: string;
        };
        Update: Partial<Database["public"]["Tables"]["Properties"]["Insert"]>;
        Relationships: [];
      };
      Units: {
        Row: {
          id: number;
          created_at: string;
          source_id: string;
          property_id: number;
          unit_label: string;
          bedrooms: number | null;
          bathrooms: number | null;
          status: string;
          notes: string | null;
          is_test_data: boolean;
          management_status: string;
          occupancy_status: string | null;
          readiness_status: string;
          currently_being_marketed: boolean;
          management_end_date: string | null;
          expected_move_out_date: string | null;
          sqft: number | null;
          market_rent: number;
        };
        Insert: {
          id?: number;
          created_at?: string;
          source_id?: string;
          property_id: number;
          unit_label: string;
          bedrooms?: number | null;
          bathrooms?: number | null;
          status?: string;
          notes?: string | null;
          is_test_data?: boolean;
          management_status?: string;
          occupancy_status?: string | null;
          readiness_status?: string;
          currently_being_marketed?: boolean;
          management_end_date?: string | null;
          expected_move_out_date?: string | null;
          sqft?: number | null;
          market_rent?: number;
        };
        Update: Partial<Database["public"]["Tables"]["Units"]["Insert"]>;
        Relationships: [];
      };
      Tenants: {
        Row: {
          id: number;
          created_at: string;
          source_id: string;
          first_name: string;
          last_name: string;
          /** NULL for a worker unless they hold an open job in this tenant's unit. */
          email: string | null;
          mobile_phone: string | null;
          unit_id: number | null;
          primary_on_lease: boolean;
          invite_to_app: boolean;
          notes: string | null;
          is_test_data: boolean;
          date_of_birth: string | null;
          emergency_contact: string | null;
          employer: string | null;
          monthly_income: number | null;
        };
        Insert: {
          id?: number;
          created_at?: string;
          source_id?: string;
          first_name: string;
          last_name: string;
          email: string;
          mobile_phone?: string | null;
          unit_id?: number | null;
          primary_on_lease?: boolean;
          invite_to_app?: boolean;
          notes?: string | null;
          is_test_data?: boolean;
          date_of_birth?: string | null;
          emergency_contact?: string | null;
          employer?: string | null;
          monthly_income?: number | null;
        };
        Update: Partial<Database["public"]["Tables"]["Tenants"]["Insert"]>;
        Relationships: [];
      };
      Staff: {
        Row: {
          id: number;
          created_at: string;
          first_name: string;
          last_name: string;
          email: string;
          job_title: string | null;
          gets_request_alerts: boolean;
          is_test_data: boolean;
          company_name: string | null;
          phone: string | null;
          services: string[];
          /** Office flag (20261124090000). False = no longer takes new work. */
          active: boolean;
        };
        Insert: {
          id?: number;
          created_at?: string;
          first_name: string;
          last_name: string;
          email: string;
          job_title?: string | null;
          gets_request_alerts?: boolean;
          is_test_data?: boolean;
          company_name?: string | null;
          phone?: string | null;
          services?: string[];
          active?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["Staff"]["Insert"]>;
        Relationships: [];
      };
      Leases: {
        Row: {
          id: number;
          created_at: string;
          unit_id: number;
          primary_tenant_id: number | null;
          start_date: string;
          end_date: string;
          monthly_rent: number;
          deposit: number;
          rent_due_day: number;
          late_fee: number;
          status: string;
          notes: string | null;
          is_test_data: boolean;
        };
        Insert: {
          id?: number;
          created_at?: string;
          unit_id: number;
          primary_tenant_id?: number | null;
          start_date: string;
          end_date: string;
          monthly_rent?: number;
          deposit?: number;
          rent_due_day?: number;
          late_fee?: number;
          status?: string;
          notes?: string | null;
          is_test_data?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["Leases"]["Insert"]>;
        Relationships: [];
      };
      LeaseTenants: {
        Row: { lease_id: number; tenant_id: number };
        Insert: { lease_id: number; tenant_id: number };
        Update: Partial<Database["public"]["Tables"]["LeaseTenants"]["Insert"]>;
        Relationships: [];
      };
      RentCharges: {
        Row: {
          id: number;
          created_at: string;
          lease_id: number;
          period: string;
          due_date: string;
          amount: number;
          amount_paid: number;
          status: string;
          notes: string | null;
          is_test_data: boolean;
        };
        Insert: {
          id?: number;
          created_at?: string;
          lease_id: number;
          period: string;
          due_date: string;
          amount?: number;
          amount_paid?: number;
          status?: string;
          notes?: string | null;
          is_test_data?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["RentCharges"]["Insert"]>;
        Relationships: [];
      };
      Payments: {
        Row: {
          id: number;
          created_at: string;
          charge_id: number;
          paid_at: string;
          amount: number;
          method: string;
          reference: string | null;
          notes: string | null;
          is_test_data: boolean;
          idempotency_key: string | null;
          /** md5 of the payment the key recorded; set by record_payment. */
          idempotency_hash: string | null;
        };
        Insert: {
          id?: number;
          created_at?: string;
          charge_id: number;
          paid_at?: string;
          amount?: number;
          method?: string;
          reference?: string | null;
          notes?: string | null;
          is_test_data?: boolean;
          idempotency_key?: string | null;
          idempotency_hash?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["Payments"]["Insert"]>;
        Relationships: [];
      };
      Vendors: {
        Row: {
          id: number;
          created_at: string;
          name: string;
          category: string;
          phone: string | null;
          email: string | null;
          notes: string | null;
          color: string;
          is_test_data: boolean;
        };
        Insert: {
          id?: number;
          created_at?: string;
          name: string;
          category?: string;
          phone?: string | null;
          email?: string | null;
          notes?: string | null;
          color?: string;
          is_test_data?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["Vendors"]["Insert"]>;
        Relationships: [];
      };
      Settings: {
        Row: { key: string; value: string; updated_at: string };
        Insert: { key: string; value: string; updated_at?: string };
        Update: Partial<Database["public"]["Tables"]["Settings"]["Insert"]>;
        Relationships: [];
      };
      MaintenanceRequests: {
        Row: {
          id: number;
          request_number: string;
          unit_id: number | null;
          submitted_by_tenant_id: number | null;
          submitted_by_landlord_id: number | null;
          title: string;
          description: string;
          category: string;
          priority: string;
          status: string;
          assigned_staff_id: number | null;
          created_at: string;
          scheduled_for: string | null;
          scheduled_end_at: string | null;
          started_at: string | null;
          hold_reason: string | null;
          next_follow_up_date: string | null;
          closed_at: string | null;
          resolution_notes: string | null;
          is_test_data: boolean;
          property_id: number | null;
          vendor_id: number | null;
          location: string | null;
          permission_to_enter: boolean;
          client_submission_id: string | null;
          offered_at: string | null;
          offered_by_user_id: string | null;
          accepted_at: string | null;
          released_at: string | null;
          released_by_staff_id: number | null;
          tenant_fix_response: string | null;
          tenant_fix_responded_at: string | null;
          tenant_fix_note: string | null;
          /** 1 = legacy, 2 = maintenance workflow v2 (20261202130000). Set by the server at insert. */
          workflow_version: 1 | 2;
          /** v2 stage; NULL on v1 rows. status always equals legacy_status_for_stage(work_stage) on v2 rows. */
          work_stage: MaintenanceWorkStage | null;
          hold_kind: MaintenanceHoldKind | null;
          cancel_code: MaintenanceCancelCode | null;
          admin_closed_at: string | null;
          admin_closed_by: string | null;
          cancelled_at: string | null;
          /** Bumped by the server on every update (optimistic concurrency for v2 RPCs). */
          row_version: number;
        };
        Insert: {
          id?: number;
          request_number?: string;
          unit_id?: number | null;
          submitted_by_tenant_id?: number | null;
          submitted_by_landlord_id?: number | null;
          title: string;
          description: string;
          category: string;
          priority?: string;
          status?: string;
          assigned_staff_id?: number | null;
          created_at?: string;
          scheduled_for?: string | null;
          scheduled_end_at?: string | null;
          started_at?: string | null;
          hold_reason?: string | null;
          next_follow_up_date?: string | null;
          closed_at?: string | null;
          resolution_notes?: string | null;
          is_test_data?: boolean;
          property_id?: number | null;
          vendor_id?: number | null;
          location?: string | null;
          permission_to_enter?: boolean;
          client_submission_id?: string | null;
          offered_at?: string | null;
          offered_by_user_id?: string | null;
          accepted_at?: string | null;
          released_at?: string | null;
          released_by_staff_id?: number | null;
          tenant_fix_response?: string | null;
          tenant_fix_responded_at?: string | null;
          tenant_fix_note?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["MaintenanceRequests"]["Insert"]>;
        Relationships: [];
      };
      MaintenanceRequestWorkerPrices: {
        Row: {
          maintenance_request_id: number;
          amount: number;
          updated_at: string;
        };
        Insert: {
          maintenance_request_id: number;
          amount: number;
          updated_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["MaintenanceRequestWorkerPrices"]["Insert"]>;
        Relationships: [];
      };
      MaintenanceRequestLandlordPrices: {
        Row: {
          maintenance_request_id: number;
          amount: number;
          updated_at: string;
        };
        Insert: {
          maintenance_request_id: number;
          amount: number;
          updated_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["MaintenanceRequestLandlordPrices"]["Insert"]>;
        Relationships: [];
      };
      MarkupRules: {
        Row: {
          id: number;
          scope: "default" | "category" | "landlord" | "property";
          category: string | null;
          landlord_id: number | null;
          property_id: number | null;
          markup_bps: number;
          min_bps: number;
          max_bps: number;
          active: boolean;
          note: string | null;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        /** Admin-only reads; writes go through RPCs (none granted to clients). */
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      MaintenancePriceVersions: {
        Row: {
          id: number;
          request_id: number;
          version_no: number;
          kind: MaintenancePriceVersionKind;
          status: MaintenancePriceVersionStatus;
          currency: string;
          worker_comp_cents: number;
          materials_cents: number;
          pass_through_cents: number;
          fee_cents: number;
          discount_cents: number;
          tax_cents: number;
          markup_base_cents: number;
          cost_cents: number;
          /** NULL for legacy and custom_flat versions. */
          markup_bps: number | null;
          /** 'rule:<id>' | 'system_default' | 'override' | 'custom_flat' | 'legacy' */
          markup_source: string;
          /** Signed: the implied markup when the landlord price is overridden. NULL only on a legacy version with no landlord price. */
          markup_cents: number | null;
          landlord_price_cents: number | null;
          is_override: boolean;
          override_reason: string | null;
          markup_flag: MarkupFlag | null;
          band_min_bps: number;
          band_max_bps: number;
          gross_profit_cents: number | null;
          /** false only on a legacy snapshot with no worker price: cost unknown, markup_flag NULL; exclude from profit reports. */
          cost_known: boolean;
          supersedes_id: number | null;
          landlord_id_snapshot: number | null;
          scope_text_worker: string | null;
          scope_text_landlord: string | null;
          scope_hash: string | null;
          approved_at: string | null;
          created_by: string | null;
          created_at: string;
          idempotency_key: string | null;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      MaintenancePriceLines: {
        Row: {
          id: number;
          version_id: number;
          line_no: number;
          kind: "labor" | "trip" | "materials" | "pass_through" | "tax" | "discount" | "cancellation_fee";
          description: string | null;
          amount_cents: number;
          markup_applies: boolean;
          receipt_photo_id: number | null;
          created_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      MaintenanceJobOffers: {
        Row: {
          id: number;
          request_id: number;
          price_version_id: number;
          staff_id: number | null;
          currency: string;
          worker_amount_cents: number;
          status: "open" | "accepted" | "countered" | "declined" | "info_requested" | "withdrawn" | "expired" | "superseded";
          expires_at: string | null;
          responded_at: string | null;
          response_reason: string | null;
          idempotency_key: string | null;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      MaintenanceOfferEvents: {
        Row: {
          id: number;
          offer_id: number;
          seq: number;
          kind:
            | "offer"
            | "worker_counter"
            | "admin_counter"
            | "accept"
            | "decline"
            | "info_request"
            | "info_reply"
            | "withdraw"
            | "expire";
          actor_role: "admin" | "maintenance" | "system";
          actor_user_id: string | null;
          worker_amount_cents: number | null;
          reason: string | null;
          created_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      LandlordApprovals: {
        Row: {
          id: number;
          request_id: number;
          price_version_id: number;
          landlord_id: number;
          currency: string;
          landlord_price_cents: number;
          scope_text: string | null;
          status:
            | "not_requested"
            | "pending"
            | "approved"
            | "rejected"
            | "info_requested"
            | "reconsideration_requested"
            | "withdrawn"
            | "expired"
            | "superseded"
            | "auto_approved_nte"
            | "emergency_pending_ratification"
            | "ratified"
            | "disputed"
            | "grandfathered";
          requested_at: string | null;
          responded_by: string | null;
          responded_at: string | null;
          response_note: string | null;
          reconsider_target_cents: number | null;
          expires_at: string | null;
          idempotency_key: string | null;
          created_by: string | null;
          created_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      MaintenanceChangeOrders: {
        Row: {
          id: number;
          request_id: number;
          seq: number;
          staff_id: number | null;
          requested_by_role: "admin" | "maintenance";
          requested_by: string | null;
          scope_change: string;
          currency: string;
          worker_delta_cents: number;
          materials_delta_cents: number;
          reason: string | null;
          is_material: boolean | null;
          status: "proposed" | "admin_accepted" | "rejected" | "withdrawn" | "applied";
          resulting_price_version_id: number | null;
          decided_by: string | null;
          decided_at: string | null;
          created_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      MaintenanceVisits: {
        Row: {
          id: number;
          request_id: number;
          visit_no: number;
          staff_id: number | null;
          window_start: string;
          window_end: string | null;
          status: "planned" | "done" | "missed" | "cancelled";
          scheduled_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      MaintenanceRequestWorkflow: {
        Row: {
          request_id: number;
          current_price_version_id: number | null;
          approved_price_version_id: number | null;
          landlord_approved_version_id: number | null;
          info_requested_from: "tenant" | "worker" | "landlord" | null;
          emergency_version_id: number | null;
          emergency_until: string | null;
          emergency_reason: string | null;
          emergency_declared_by: string | null;
          emergency_declared_at: string | null;
          offered_staff_id: number | null;
          cancel_note: string | null;
          hold_note: string | null;
          admin_my_action: WorkflowAction | null;
          admin_waiting_on: WorkflowWaitingOn | null;
          admin_action_expires_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      // ── W3 finance tables (SELECT only; writes go through the fin_* RPCs) ──
      MaintenanceInvoices: {
        Row: {
          id: number;
          request_id: number;
          price_version_id: number;
          landlord_id: number;
          invoice_number: string;
          total_cents: number;
          currency: string;
          status: MaintenanceInvoiceStatus;
          issued_at: string | null;
          due_date: string | null;
          // issued_by, voided_by, idempotency_key: not granted to authenticated (W3 review m4);
          // admins read them through get_request_workflow → finance.
          voided_at: string | null;
          created_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      LandlordTransactions: {
        Row: {
          id: number;
          invoice_id: number;
          request_id: number;
          type: LandlordTransactionType;
          /** Signed: payment / credit / write_off > 0, refund and credit / write-off reversals < 0. */
          amount_cents: number;
          currency: string;
          method: FinanceMethod | null;
          received_at: string;
          reference: string | null;
          processor: "manual" | "stripe" | "stripe_connect";
          processor_ref: string | null;
          reverses_id: number | null;
          // recorded_by, idempotency_key: not granted to authenticated (W3 review m4).
          created_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      WorkerPayouts: {
        Row: {
          id: number;
          staff_id: number;
          status: WorkerPayoutRowStatus;
          method: FinanceMethod;
          reference: string | null;
          paid_at: string | null;
          total_cents: number;
          currency: string;
          processor: "manual" | "stripe" | "stripe_connect";
          processor_ref: string | null;
          // idempotency_key, created_by: not granted to authenticated (W3 review m4).
          created_at: string;
          voided_at: string | null;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      WorkerPayoutItems: {
        Row: {
          id: number;
          payout_id: number;
          request_id: number;
          staff_id: number;
          price_version_id: number;
          amount_cents: number;
          currency: string;
          kind: "payout" | "adjustment" | "clawback";
          voided: boolean;
          created_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      FinancialAdjustments: {
        Row: {
          id: number;
          request_id: number;
          side: "landlord" | "worker";
          kind: FinancialAdjustmentKind;
          amount_cents: number;
          currency: string;
          reason: string;
          approved_by: string | null;
          idempotency_key: string | null;
          created_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      MaintenanceRequestFinancials: {
        Row: {
          request_id: number;
          landlord_billing_status: LandlordBillingStatus;
          worker_payout_status: WorkerPayoutStatus;
          settlement_status: SettlementStatus;
          original_version_id: number | null;
          final_version_id: number | null;
          original_landlord_price_cents: number | null;
          final_landlord_price_cents: number | null;
          original_worker_comp_cents: number | null;
          final_worker_comp_cents: number | null;
          cost_known: boolean | null;
          invoice_id: number | null;
          invoiced_cents: number | null;
          landlord_paid_cents: number;
          landlord_credited_cents: number;
          landlord_written_off_cents: number;
          landlord_balance_cents: number | null;
          worker_paid_cents: number;
          landlord_adjustments_cents: number;
          worker_adjustments_cents: number;
          dispute_open: boolean;
          currency: string;
          settled_at: string | null;
          updated_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      StaffPayoutAccounts: {
        Row: {
          id: number;
          staff_id: number;
          processor: "stripe_connect";
          processor_account_id: string;
          status: "pending" | "active" | "restricted" | "disabled";
          created_at: string;
          updated_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      ProcessorFees: {
        Row: {
          id: number;
          transaction_id: number;
          fee_cents: number;
          currency: string;
          borne_by: "lg" | "landlord";
          created_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      MaintenanceWorkflowEvents: {
        Row: {
          id: number;
          request_id: number | null;
          event_type: string;
          axis: "operational" | "approval" | "financial";
          from_state: string | null;
          to_state: string | null;
          entity: string | null;
          entity_id: number | null;
          actor_user_id: string | null;
          actor_role: string | null;
          payload: Json;
          reason: string | null;
          dedupe_key: string | null;
          txid: number;
          created_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      OfficeMessages: {
        Row: {
          id: number;
          created_at: string;
          thread_user_id: string;
          author_user_id: string | null;
          author_role: Database["public"]["Enums"]["app_role"];
          body: string;
          request_id: number | null;
        };
        Insert: {
          id?: number;
          created_at?: string;
          thread_user_id: string;
          author_user_id?: string | null;
          author_role: Database["public"]["Enums"]["app_role"];
          body: string;
          request_id?: number | null;
        };
        Update: Partial<Database["public"]["Tables"]["OfficeMessages"]["Insert"]>;
        Relationships: [];
      };
      OfficeThreadReads: {
        Row: {
          user_id: string;
          thread_user_id: string;
          last_read_at: string;
        };
        Insert: {
          user_id?: string;
          thread_user_id: string;
          last_read_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["OfficeThreadReads"]["Insert"]>;
        Relationships: [];
      };
      MaintenanceThreadReads: {
        Row: {
          user_id: string;
          maintenance_request_id: number;
          thread: string;
          last_read_at: string;
        };
        Insert: {
          user_id?: string;
          maintenance_request_id: number;
          thread: string;
          last_read_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["MaintenanceThreadReads"]["Insert"]>;
        Relationships: [];
      };
      NotificationReads: {
        Row: {
          user_id: string;
          item_key: string;
          read_at: string;
        };
        Insert: {
          user_id?: string;
          item_key: string;
          read_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["NotificationReads"]["Insert"]>;
        Relationships: [];
      };
      // ── W3 notifications (WS-6; 20261204200000): own rows only, text pre-rendered per audience ──
      NotificationRecipients: {
        Row: {
          id: number;
          event_id: number | null;
          user_id: string;
          audience: "admin" | "worker" | "landlord" | "tenant";
          kind: string;
          title: string;
          body: string;
          href: string | null;
          dedupe_key: string | null;
          created_at: string;
          read_at: string | null;
        };
        /** No INSERT / UPDATE grant: written by the server fan-out; read_at only via notification_mark_read. */
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      NotificationPreferences: {
        Row: {
          user_id: string;
          kind: string;
          email: boolean;
          updated_at: string;
        };
        Insert: {
          user_id?: string;
          kind: string;
          email?: boolean;
          updated_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["NotificationPreferences"]["Insert"]>;
        Relationships: [];
      };
      MaintenanceRequestStaffNotes: {
        Row: {
          maintenance_request_id: number;
          notes: string | null;
          updated_at: string;
        };
        Insert: {
          maintenance_request_id: number;
          notes?: string | null;
          updated_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["MaintenanceRequestStaffNotes"]["Insert"]>;
        Relationships: [];
      };
      Applications: {
        Row: {
          id: number;
          created_at: string;
          unit_id: number | null;
          first_name: string;
          last_name: string;
          email: string | null;
          phone: string | null;
          monthly_income: number | null;
          employer: string | null;
          desired_move_in: string | null;
          status: string;
          notes: string | null;
          is_test_data: boolean;
        };
        Insert: {
          id?: number;
          created_at?: string;
          unit_id?: number | null;
          first_name: string;
          last_name: string;
          email?: string | null;
          phone?: string | null;
          monthly_income?: number | null;
          employer?: string | null;
          desired_move_in?: string | null;
          status?: string;
          notes?: string | null;
          is_test_data?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["Applications"]["Insert"]>;
        Relationships: [];
      };
      MaintenanceRequestPhotos: {
        Row: {
          id: number;
          created_at: string;
          maintenance_request_id: number;
          storage_path: string;
          uploaded_by_role: AppRole | null;
          uploaded_by_user_id: string | null;
          caption: string | null;
        };
        Insert: {
          id?: number;
          created_at?: string;
          maintenance_request_id: number;
          storage_path: string;
          uploaded_by_role?: AppRole | null;
          uploaded_by_user_id?: string | null;
          caption?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["MaintenanceRequestPhotos"]["Insert"]>;
        Relationships: [];
      };
      MaintenanceRequestComments: {
        Row: {
          id: number;
          created_at: string;
          maintenance_request_id: number;
          author_user_id: string | null;
          author_role: AppRole | null;
          author_staff_id: number | null;
          author_tenant_id: number | null;
          body: string;
          visibility: string;
          /** Internal comments: the one worker who may read it (set by trigger). NULL = office only. */
          audience_staff_id: number | null;
        };
        Insert: {
          id?: number;
          created_at?: string;
          maintenance_request_id: number;
          author_user_id?: string | null;
          author_role?: AppRole | null;
          author_staff_id?: number | null;
          author_tenant_id?: number | null;
          body: string;
          visibility?: string;
          /** Ignored: the BEFORE INSERT trigger sets it. */
          audience_staff_id?: number | null;
        };
        Update: Partial<Database["public"]["Tables"]["MaintenanceRequestComments"]["Insert"]>;
        Relationships: [];
      };
      MaintenanceRequestStatusHistory: {
        Row: {
          id: number;
          created_at: string;
          maintenance_request_id: number;
          from_status: string | null;
          to_status: string;
          changed_by_user_id: string | null;
          changed_by_role: AppRole | null;
          note: string | null;
        };
        Insert: {
          id?: number;
          created_at?: string;
          maintenance_request_id: number;
          from_status?: string | null;
          to_status: string;
          changed_by_user_id?: string | null;
          changed_by_role?: AppRole | null;
          note?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["MaintenanceRequestStatusHistory"]["Insert"]>;
        Relationships: [];
      };
      PropertyDocuments: {
        Row: {
          id: number;
          created_at: string;
          property_id: number;
          unit_id: number | null;
          title: string;
          file_name: string;
          content_type: string | null;
          byte_size: number | null;
          storage_path: string;
          visibility: string;
          category: string;
          uploaded_by_user_id: string | null;
          uploaded_by_role: AppRole | null;
          uploaded_by_tenant_id: number | null;
          notes: string | null;
          is_test_data: boolean;
        };
        Insert: {
          id?: number;
          created_at?: string;
          property_id: number;
          unit_id?: number | null;
          title: string;
          file_name: string;
          content_type?: string | null;
          byte_size?: number | null;
          storage_path: string;
          visibility?: string;
          category?: string;
          uploaded_by_user_id?: string | null;
          uploaded_by_role?: AppRole | null;
          uploaded_by_tenant_id?: number | null;
          notes?: string | null;
          is_test_data?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["PropertyDocuments"]["Insert"]>;
        Relationships: [];
      };
      PropertyZelleInstructions: {
        Row: {
          id: number;
          created_at: string;
          updated_at: string;
          property_id: number;
          recipient_name: string;
          zelle_target: string;
          instructions: string | null;
          is_enabled: boolean;
          is_test_data: boolean;
        };
        Insert: {
          id?: number;
          created_at?: string;
          updated_at?: string;
          property_id: number;
          recipient_name: string;
          zelle_target: string;
          instructions?: string | null;
          is_enabled?: boolean;
          is_test_data?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["PropertyZelleInstructions"]["Insert"]>;
        Relationships: [];
      };
      PaymentIntents: {
        Row: {
          id: number;
          created_at: string;
          updated_at: string;
          charge_id: number;
          tenant_id: number;
          amount: number;
          method: string;
          status: string;
          processor: string | null;
          processor_payment_id: string | null;
          client_reference: string | null;
          bank_confirmation_ref: string | null;
          payment_id: number | null;
          failure_reason: string | null;
          is_test_data: boolean;
        };
        Insert: {
          id?: number;
          created_at?: string;
          updated_at?: string;
          charge_id: number;
          tenant_id: number;
          amount: number;
          method: string;
          status?: string;
          processor?: string | null;
          processor_payment_id?: string | null;
          client_reference?: string | null;
          bank_confirmation_ref?: string | null;
          payment_id?: number | null;
          failure_reason?: string | null;
          is_test_data?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["PaymentIntents"]["Insert"]>;
        Relationships: [];
      };
      PaymentProcessorEvents: {
        Row: {
          id: number;
          created_at: string;
          provider: string;
          event_id: string;
          event_type: string;
          payload: Record<string, unknown>;
          payment_intent_id: number | null;
          processed_at: string | null;
          processing_error: string | null;
        };
        Insert: {
          id?: number;
          created_at?: string;
          provider: string;
          event_id: string;
          event_type: string;
          payload?: Record<string, unknown>;
          payment_intent_id?: number | null;
          processed_at?: string | null;
          processing_error?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["PaymentProcessorEvents"]["Insert"]>;
        Relationships: [];
      };
      PaymentReceipts: {
        Row: {
          id: number;
          created_at: string;
          payment_id: number;
          storage_path: string;
          file_name: string;
          content_type: string;
          byte_size: number | null;
          generated_at: string;
          is_test_data: boolean;
        };
        Insert: {
          id?: number;
          created_at?: string;
          payment_id: number;
          storage_path: string;
          file_name: string;
          content_type?: string;
          byte_size?: number | null;
          generated_at?: string;
          is_test_data?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["PaymentReceipts"]["Insert"]>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      // ── W2 workflow RPCs (contract §2, §3; EXECUTE for authenticated only) ──
      get_request_workflow: {
        Args: { p_request_id: number };
        Returns: RequestWorkflowView;
      };
      list_my_offers: {
        Args: Record<string, never>;
        Returns: {
          offer_id: number;
          request_id: number;
          request_number: string;
          title: string;
          category: string;
          area_label: string;
          worker_amount_cents: number;
          status: string;
          expires_at: string | null;
          priority: string;
        }[];
      };
      list_my_pending_approvals: {
        Args: Record<string, never>;
        Returns: {
          approval_id: number;
          request_id: number;
          request_number: string;
          title: string;
          property_name: string | null;
          unit_name: string | null;
          landlord_price_cents: number;
          kind: LandlordApprovalKind;
          expires_at: string | null;
          previous_approved_cents: number | null;
        }[];
      };
      admin_workflow_queue: {
        Args: {
          p_filter?: "needs_office" | "waiting_worker" | "waiting_landlord" | "all_open";
          p_limit?: number;
          p_offset?: number;
        };
        Returns: {
          request_id: number;
          request_number: string;
          title: string;
          work_stage: MaintenanceWorkStage;
          my_action: WorkflowAction | null;
          waiting_on: WorkflowWaitingOn | null;
          priority: string;
          is_emergency: boolean;
          current_landlord_price_cents: number | null;
          markup_flag: MarkupFlag | null;
          updated_at: string;
        }[];
      };
      mr_triage: {
        Args: { p_request_id: number; p_priority: string | null; p_category: string | null } & WorkflowMutationTail;
        Returns: WorkflowEnvelope;
      };
      mr_request_info: {
        Args: { p_request_id: number; p_from: "tenant" | "worker" | "landlord"; p_question: string } & WorkflowMutationTail;
        Returns: WorkflowEnvelope;
      };
      mr_provide_info: {
        Args: { p_request_id: number; p_answer: string } & WorkflowMutationTail;
        Returns: WorkflowEnvelope;
      };
      mr_create_offer: {
        Args: {
          p_request_id: number;
          p_staff_id: number;
          p_lines: Json;
          p_markup_bps: number | null;
          p_markup_flat_cents: number | null;
          p_landlord_override_cents: number | null;
          p_note: string | null;
          p_scope_worker: string | null;
          p_scope_landlord: string | null;
          p_expires_at: string | null;
        } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ version_id: number; offer_id: number }>;
      };
      mr_worker_respond: {
        Args: {
          p_offer_id: number;
          p_action: "accept" | "counter" | "decline" | "ask";
          p_counter_cents: number | null;
          p_reason: string | null;
        } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ offer_id: number; status: string }>;
      };
      mr_admin_respond: {
        Args: {
          p_offer_id: number;
          p_action: "accept_counter" | "counter" | "reject_counter";
          p_comp_cents: number | null;
          p_markup_bps: number | null;
          p_markup_flat_cents: number | null;
          p_override_cents: number | null;
          p_reason: string | null;
        } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ version_id?: number }>;
      };
      mr_withdraw_offer: {
        Args: { p_request_id: number; p_reason: string | null } & WorkflowMutationTail;
        Returns: WorkflowEnvelope;
      };
      mr_admin_reprice: {
        Args: {
          p_request_id: number;
          p_markup_bps: number | null;
          p_markup_flat_cents: number | null;
          p_override_cents: number | null;
          p_reason: string | null;
        } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ version_id: number; approval_id: number }>;
      };
      mr_landlord_decide: {
        Args: {
          p_approval_id: number;
          p_decision: "approve" | "reject" | "ask" | "reconsider";
          p_note: string | null;
          p_target_cents: number | null;
        } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ approval_id: number; status: string }>;
      };
      mr_record_verbal_approval: {
        Args: { p_approval_id: number; p_note: string } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ approval_id: number; status: string }>;
      };
      mr_reassign: {
        Args: { p_request_id: number; p_reason: string } & WorkflowMutationTail;
        Returns: WorkflowEnvelope;
      };
      mr_declare_emergency: {
        Args: {
          p_request_id: number;
          p_reason: string;
          p_staff_id: number;
          p_lines: Json;
          p_until: string | null;
        } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ version_id: number; approval_id: number }>;
      };
      mr_ratify_emergency: {
        Args: { p_approval_id: number; p_decision: "ratify" | "dispute"; p_note: string | null } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ approval_id: number; status: string }>;
      };
      mr_schedule_visit: {
        Args: { p_request_id: number; p_window_start: string; p_window_end: string | null } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ visit_no: number }>;
      };
      mr_start_work: {
        Args: { p_request_id: number } & WorkflowMutationTail;
        Returns: WorkflowEnvelope;
      };
      mr_hold: {
        Args: {
          p_request_id: number;
          p_hold_kind: "parts" | "access" | "other";
          p_note: string | null;
          p_follow_up: string | null;
        } & WorkflowMutationTail;
        Returns: WorkflowEnvelope;
      };
      mr_resume: {
        Args: { p_request_id: number } & WorkflowMutationTail;
        Returns: WorkflowEnvelope;
      };
      mr_propose_change_order: {
        Args: {
          p_request_id: number;
          p_scope_change: string;
          p_worker_delta_cents: number | null;
          p_materials_delta_cents: number | null;
          p_reason: string | null;
        } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ change_order_id: number }>;
      };
      mr_decide_change_order: {
        Args: {
          p_change_order_id: number;
          p_action: "accept" | "reject";
          p_lines: Json | null;
          p_markup_bps: number | null;
          p_markup_flat_cents: number | null;
          p_override_cents: number | null;
          p_reason: string | null;
        } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ change_order_id: number; version_id?: number; material?: boolean }>;
      };
      mr_mark_work_complete: {
        Args: { p_request_id: number; p_notes: string; p_final_lines: Json | null } & WorkflowMutationTail;
        Returns: WorkflowEnvelope;
      };
      mr_verify_and_close: {
        Args: { p_request_id: number; p_note: string | null } & WorkflowMutationTail;
        Returns: WorkflowEnvelope;
      };
      mr_reopen: {
        Args: { p_request_id: number; p_reason: string } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ version_id: number }>;
      };
      mr_cancel: {
        Args: {
          p_request_id: number;
          p_cancel_code: MaintenanceCancelCode;
          p_note: string | null;
          p_fee_cents: number | null;
        } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ version_id?: number }>;
      };
      offer_maintenance_request: {
        Args: {
          p_request_id: number;
          p_scheduled_for: string;
          p_worker_price: number;
          p_landlord_price?: number | null;
          p_scheduled_end_at?: string | null;
        };
        Returns: Database["public"]["Tables"]["MaintenanceRequests"]["Row"];
      };
      withdraw_maintenance_offer: {
        Args: { p_request_id: number };
        Returns: Database["public"]["Tables"]["MaintenanceRequests"]["Row"];
      };
      accept_maintenance_request: {
        Args: { p_request_id: number };
        Returns: Database["public"]["Tables"]["MaintenanceRequests"]["Row"];
      };
      release_maintenance_request: {
        Args: { p_request_id: number; p_reason: string };
        Returns: undefined;
      };
      confirm_maintenance_request_fixed: {
        Args: { p_request_id: number; p_fixed: boolean; p_note?: string | null };
        Returns: Database["public"]["Tables"]["MaintenanceRequests"]["Row"];
      };
      // ── W3 notifications (WS-6): mark own rows read; returns how many changed ──
      notification_mark_read: {
        Args: { p_ids: number[] };
        Returns: number;
      };
      notification_mark_all_read: {
        Args: { p_before?: string | null };
        Returns: number;
      };
      list_request_reporter_names: {
        Args: { p_request_ids: number[] };
        Returns: { request_id: number; landlord_name: string | null }[];
      };
      reopen_maintenance_request_not_fixed: {
        Args: { p_request_id: number; p_note: string };
        Returns: Database["public"]["Tables"]["MaintenanceRequests"]["Row"];
      };
      list_available_job_locations: {
        Args: Record<string, never>;
        Returns: {
          maintenance_request_id: number;
          unit_label: string | null;
          property_name: string | null;
          street_address: string | null;
          city: string | null;
          state: string | null;
          zip: string | null;
        }[];
      };
      update_staff_profile: {
        Args: {
          p_first_name?: string | null;
          p_last_name?: string | null;
          p_company_name?: string | null;
          p_phone?: string | null;
          /** Office-set: a non-admin passing a different list gets 42501 "Trades are set by the office". */
          p_services?: string[] | null;
        };
        Returns: Database["public"]["Tables"]["Staff"]["Row"];
      };
      record_payment: {
        Args: {
          p_charge_id: number;
          p_amount: number;
          p_method?: string;
          p_reference?: string | null;
          p_notes?: string | null;
          p_paid_at?: string;
          p_idempotency_key?: string | null;
        };
        Returns: Database["public"]["Tables"]["RentCharges"]["Row"];
      };
      delete_payment: {
        Args: { p_payment_id: number };
        Returns: Database["public"]["Tables"]["RentCharges"]["Row"];
      };
      update_tenant_profile: {
        Args: {
          p_first_name: string;
          p_last_name: string;
          p_mobile_phone?: string | null;
          p_emergency_contact?: string | null;
        };
        Returns: Database["public"]["Tables"]["Tenants"]["Row"];
      };
      initiate_tenant_payment: {
        Args: { p_charge_id: number; p_amount: number; p_method: string };
        Returns: Database["public"]["Tables"]["PaymentIntents"]["Row"];
      };
      report_zelle_sent: {
        Args: { p_intent_id: number; p_bank_confirmation_ref?: string | null };
        Returns: Database["public"]["Tables"]["PaymentIntents"]["Row"];
      };
      cancel_tenant_payment_intent: {
        Args: { p_intent_id: number };
        Returns: Database["public"]["Tables"]["PaymentIntents"]["Row"];
      };
      confirm_zelle_payment: {
        Args: { p_intent_id: number; p_notes?: string | null };
        Returns: Database["public"]["Tables"]["PaymentIntents"]["Row"];
      };
      attach_payment_intent_processor_id: {
        Args: {
          p_intent_id: number;
          p_processor_payment_id: string;
          p_status?: string;
        };
        Returns: Database["public"]["Tables"]["PaymentIntents"]["Row"];
      };
      submit_tenant_property_document: {
        Args: {
          p_title: string;
          p_file_name: string;
          p_storage_path: string;
          p_category?: string;
          p_content_type?: string | null;
          p_byte_size?: number | null;
          p_notes?: string | null;
        };
        Returns: Database["public"]["Tables"]["PropertyDocuments"]["Row"];
      };
      submit_landlord_property_document: {
        Args: {
          p_property_id: number;
          p_title: string;
          p_file_name: string;
          p_storage_path: string;
          p_visibility: string;
          p_unit_id?: number | null;
          p_category?: string;
          p_content_type?: string | null;
          p_byte_size?: number | null;
          p_notes?: string | null;
        };
        Returns: Database["public"]["Tables"]["PropertyDocuments"]["Row"];
      };
      register_payment_receipt: {
        Args: {
          p_payment_id: number;
          p_file_name?: string;
          p_content_type?: string;
          p_byte_size?: number | null;
        };
        Returns: Database["public"]["Tables"]["PaymentReceipts"]["Row"];
      };
      list_user_accounts_for_admin: {
        Args: Record<string, never>;
        Returns: {
          user_id: string;
          email: string | null;
          role: AppRole | null;
          landlord_id: number | null;
          tenant_id: number | null;
          staff_id: number | null;
          account_status: AccountStatus;
          created_at: string;
          email_confirmed_at: string | null;
          /** Sign-up metadata (20261124090000), clamped server-side. */
          full_name: string | null;
          intent_role: "tenant" | "landlord" | null;
          signup_address: string | null;
          phone: string | null;
        }[];
      };
      set_account_status: {
        Args: { p_user_id: string; p_status: string };
        Returns: Database["public"]["Tables"]["user_roles"]["Row"];
      };
      admin_set_user_role: {
        Args: {
          p_user_id: string;
          p_role: AppRole;
          p_landlord_id?: number | null;
          p_tenant_id?: number | null;
          p_staff_id?: number | null;
        };
        Returns: Database["public"]["Tables"]["user_roles"]["Row"];
      };
      admin_assign_account_role: {
        Args: {
          p_user_id: string;
          p_role: AppRole;
          p_link_id?: number | null;
          p_create?: Record<string, unknown> | null;
          p_approve?: boolean;
        };
        Returns: Database["public"]["Tables"]["user_roles"]["Row"];
      };
      // ── W3 finance RPCs (wave 3 contract §1.3; admin only except fin_my_*) ──
      fin_issue_invoice: {
        Args: { p_request_id: number; p_due_date?: string | null } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{ invoice_id: number; invoice_number: string; total_cents: number }>;
      };
      fin_void_invoice: {
        Args: { p_invoice_id: number; p_reason: string; p_idempotency_key: string };
        Returns: WorkflowEnvelope<{ invoice_id: number; landlord_billing_status: LandlordBillingStatus }>;
      };
      fin_record_landlord_txn: {
        Args: {
          p_invoice_id: number;
          p_type: "payment" | "refund" | "credit" | "write_off";
          /** Always positive; a refund is stored negative. */
          p_amount_cents: number;
          p_method: FinanceMethod | null;
          p_received_at: string | null;
          p_reference: string | null;
          p_idempotency_key: string;
          p_reverses_id?: number | null;
          p_force_duplicate?: boolean;
        };
        Returns: WorkflowEnvelope<{
          transaction_id: number;
          landlord_billing_status: LandlordBillingStatus;
          balance_cents: number;
        }>;
      };
      fin_record_payout: {
        Args: {
          p_staff_id: number;
          p_items: Json;
          p_method: FinanceMethod;
          p_paid_at: string | null;
          p_reference: string | null;
          p_idempotency_key: string;
          p_note?: string | null;
        };
        Returns: WorkflowEnvelope<{ payout_id: number; total_cents: number; request_ids: number[] }>;
      };
      fin_void_payout: {
        Args: { p_payout_id: number; p_reason: string; p_idempotency_key: string };
        Returns: WorkflowEnvelope<{ payout_id: number; request_ids: number[] }>;
      };
      fin_record_adjustment: {
        Args: {
          p_request_id: number;
          p_side: "landlord" | "worker";
          p_amount_cents: number;
          p_reason: string;
          p_kind?: FinancialAdjustmentKind;
        } & WorkflowMutationTail;
        Returns: WorkflowEnvelope<{
          adjustment_id: number;
          landlord_billing_status: LandlordBillingStatus;
          worker_payout_status: WorkerPayoutStatus;
        }>;
      };
      fin_report: {
        Args: { p_kind: FinanceReportKind; p_from?: string | null; p_to?: string | null };
        Returns: Json[];
      };
      fin_my_invoices: {
        Args: Record<string, never>;
        Returns: Json[];
      };
      fin_my_payouts: {
        Args: Record<string, never>;
        Returns: Json[];
      };
      fin_my_billed: {
        Args: { p_year: number };
        Returns: Json[];
      };
      // ── W3 notifications: fan-out failures (approved admins only) ──
      admin_list_notification_failures: {
        Args: { p_limit?: number };
        Returns: Json[];
      };
      // ── W3 markup settings (contract §3; admin only) ──
      admin_list_markup_rules: {
        Args: Record<string, never>;
        Returns: Json[];
      };
      admin_upsert_markup_rule: {
        Args: {
          p_scope: "default" | "category" | "landlord" | "property";
          p_category: string | null;
          p_landlord_id: number | null;
          p_property_id: number | null;
          p_markup_bps: number;
          p_min_bps: number;
          p_max_bps: number;
          p_idempotency_key: string;
        };
        Returns: { rule_id: number; rule: Json };
      };
      admin_deactivate_markup_rule: {
        Args: { p_id: number; p_idempotency_key: string };
        Returns: { rule_id: number; rule: Json };
      };
      preview_maintenance_price: {
        /** Admin only (others get 42501). Lines as in src/client/lib/pricing.ts PriceLineInput. */
        Args: {
          p_lines: Json;
          p_markup_bps?: number | null;
          p_markup_flat_cents?: number | null;
          p_override_cents?: number | null;
          p_request_id?: number | null;
        };
        Returns: {
          worker_comp: number;
          materials: number;
          pass_through: number;
          fee: number;
          discount: number;
          tax: number;
          cost: number;
          markup_base: number;
          markup_cents: number;
          landlord_price: number;
          gross_profit: number;
          margin_bps: number | null;
          effective_markup_cents: number;
          effective_markup_bps: number | null;
          is_override: boolean;
          markup_flag: MarkupFlag;
          band_min_bps: number;
          band_max_bps: number;
          default_markup_bps: number;
          default_markup_source: string;
        };
      };
    };
    Enums: { app_role: AppRole };
    CompositeTypes: Record<string, never>;
  };
}

export type Tables<T extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][T]["Row"];
export type TablesInsert<T extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][T]["Insert"];
