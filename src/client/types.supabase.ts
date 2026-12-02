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
          /** Public listing fields (20261114002715_public_unit_listings). Written by publish_unit_listing. */
          listing_headline: string | null;
          listing_description: string | null;
          neighborhood: string | null;
          available_on: string | null;
          /** Private inquiry routing; never shown on the public page. */
          inquiry_email: string | null;
          inquiry_phone: string | null;
          listing_property_type: string | null;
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
          listing_headline?: string | null;
          listing_description?: string | null;
          neighborhood?: string | null;
          available_on?: string | null;
          inquiry_email?: string | null;
          inquiry_phone?: string | null;
          listing_property_type?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["Units"]["Insert"]>;
        Relationships: [];
      };
      /** Public marketing photos (20261114002715_public_unit_listings). Admin writes; files in listing-photos. */
      UnitListingPhotos: {
        Row: {
          id: number;
          created_at: string;
          unit_id: number;
          storage_path: string;
          alt_text: string;
          width: number;
          height: number;
          sort_order: number;
        };
        Insert: {
          id?: number;
          created_at?: string;
          unit_id: number;
          storage_path: string;
          alt_text: string;
          width: number;
          height: number;
          sort_order?: number;
        };
        Update: Partial<Database["public"]["Tables"]["UnitListingPhotos"]["Insert"]>;
        Relationships: [];
      };
      /** Website listing drafts (20261202210000). Immutable; each save inserts revision = latest + 1. Admin only. */
      UnitListingDrafts: {
        Row: {
          id: number;
          created_at: string;
          created_by: string | null;
          unit_id: number;
          revision: number;
          headline: string | null;
          description: string | null;
          market_rent: number | null;
          neighborhood: string | null;
          available_on: string | null;
          listing_property_type: string | null;
          inquiry_email: string | null;
          inquiry_phone: string | null;
          /** [{bucket, path, alt_text, width, height, cover}], max 3. */
          photos: Json;
        };
        Insert: {
          id?: number;
          created_at?: string;
          created_by?: string | null;
          unit_id: number;
          revision: number;
          headline?: string | null;
          description?: string | null;
          market_rent?: number | null;
          neighborhood?: string | null;
          available_on?: string | null;
          listing_property_type?: string | null;
          inquiry_email?: string | null;
          inquiry_phone?: string | null;
          photos?: Json;
        };
        Update: never;
        Relationships: [];
      };
      /** Website listing history (20261202210000). Admin read only; written by the listing RPCs and trigger. */
      UnitListingEvents: {
        Row: {
          id: number;
          created_at: string;
          unit_id: number;
          event_type: "published" | "taken_down" | "restored_to_draft";
          draft_revision: number | null;
          actor_user_id: string | null;
          reason: string | null;
          old_rent: number | null;
          new_rent: number | null;
          snapshot: Json;
        };
        Insert: never;
        Update: never;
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
      /** Singleton office contact. Approved accounts read; writes via admin_update_office_contact only. */
      OfficeContact: {
        Row: {
          id: boolean;
          office_phone: string | null;
          office_email: string | null;
          after_hours_phone: string | null;
          updated_at: string;
          updated_by: string | null;
        };
        Insert: {
          id?: boolean;
          office_phone?: string | null;
          office_email?: string | null;
          after_hours_phone?: string | null;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["OfficeContact"]["Insert"]>;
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
          info_requested_from: "tenant" | "worker" | "landlord" | null;
          emergency_version_id: number | null;
          emergency_until: string | null;
          emergency_reason: string | null;
          emergency_declared_by: string | null;
          emergency_declared_at: string | null;
          offered_staff_id: number | null;
          cancel_note: string | null;
          hold_note: string | null;
          created_at: string;
          updated_at: string;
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
      NotificationPreferences: {
        Row: {
          user_id: string;
          event_type: string;
          channel: string;
          enabled: boolean;
          updated_at: string;
        };
        Insert: {
          user_id?: string;
          event_type: string;
          channel: string;
          enabled?: boolean;
          updated_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["NotificationPreferences"]["Insert"]>;
        Relationships: [];
      };
      NotificationActivity: {
        Row: {
          event_id: string;
          recipient_user_id: string;
          event_type: string;
          created_at: string;
          request_id: number | null;
          history_id: number | null;
          in_app_key: string;
          href: string;
          presentation: string;
        };
        Insert: {
          event_id: string;
          recipient_user_id: string;
          event_type: string;
          created_at?: string;
          request_id?: number | null;
          history_id?: number | null;
          in_app_key: string;
          href: string;
          presentation?: string;
        };
        Update: Partial<Database["public"]["Tables"]["NotificationActivity"]["Insert"]>;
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
    Views: {
      /** Public feed for the marketing site. service_role only: the portal never reads it. */
      website_listings: {
        Row: {
          source_id: string;
          listing_headline: string | null;
          listing_description: string | null;
          neighborhood: string | null;
          available_on: string | null;
          inquiry_email: string | null;
          inquiry_phone: string | null;
          market_rent: number;
          bedrooms: number | null;
          bathrooms: number | null;
          sqft: number | null;
          unit_label: string;
          listing_property_type: string | null;
          street_address: string;
          city: string;
          state: string;
          zip: string;
          property_type: string;
          photos: Json;
        };
        Relationships: [];
      };
    };
    Functions: {
      /** Admin only (others 42501). One row per unit; the portal's Live status and dashboard count. */
      list_unit_listing_status: {
        Args: Record<string, never>;
        Returns: {
          unit_id: number;
          source_id: string;
          marketed: boolean;
          live: boolean;
          blockers: string[];
          draft_revision: number | null;
          draft_created_at: string | null;
          draft_blockers: string[];
          published_revision: number | null;
          last_event_type: string | null;
          last_event_at: string | null;
          last_event_reason: string | null;
          published_cover_path: string | null;
          draft_cover_bucket: string | null;
          draft_cover_path: string | null;
        }[];
      };
      /** Admin only. private.unit_listing_blockers evaluated on one saved draft. */
      unit_listing_draft_blockers: {
        Args: { p_unit_id: number; p_draft_revision: number };
        Returns: string[];
      };
      /** Admin only. Publishes a saved draft; repeat for the live revision is a no-op. */
      publish_unit_listing: {
        Args: { p_unit_id: number; p_draft_revision: number };
        Returns: Json;
      };
      /** Admin only. Reason required. */
      take_down_unit_listing: {
        Args: { p_unit_id: number; p_reason: string };
        Returns: Json;
      };
      /** Admin only. Restores a published version as a new draft; returns its revision. */
      restore_unit_listing_version: {
        Args: { p_unit_id: number; p_event_id: number };
        Returns: number;
      };
      /** Admin only. listing-photos objects under `<unitId>/` nothing references (older than an hour). */
      list_orphan_listing_photos: {
        Args: { p_unit_id: number };
        Returns: string[];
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
      /** Approved tenant: updates only their own mobile_phone. Returns the saved value. */
      update_tenant_phone: {
        Args: { p_mobile_phone: string | null };
        Returns: string | null;
      };
      /** Approved landlord: updates only their own Landlords.mobile_phone. Returns the saved value. */
      update_landlord_phone: {
        Args: { p_mobile_phone: string | null };
        Returns: string | null;
      };
      /** Admin only (42501 otherwise). Saves both keys together and writes one audit row. */
      admin_update_rent_defaults: {
        Args: { p_default_rent_due_day: number; p_late_fee_amount: number };
        Returns: { default_rent_due_day: string; late_fee_amount: string };
      };
      /** Admin only (42501 otherwise). Trims, validates and upserts the singleton. */
      admin_update_office_contact: {
        Args: {
          p_office_phone: string | null;
          p_office_email: string | null;
          p_after_hours_phone: string | null;
        };
        Returns: Database["public"]["Tables"]["OfficeContact"]["Row"];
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
      list_notification_preferences: {
        Args: Record<string, never>;
        Returns: {
          event_type: string;
          channel: string;
          enabled: boolean;
          updated_at: string | null;
        }[];
      };
      set_notification_preference: {
        Args: { p_event_type: string; p_channel: string; p_enabled: boolean };
        Returns: Database["public"]["Tables"]["NotificationPreferences"]["Row"];
      };
      set_notification_preference_category: {
        Args: { p_category: string; p_channel: string; p_enabled: boolean };
        Returns: number;
      };
      register_push_subscription: {
        Args: {
          p_endpoint: string;
          p_p256dh: string;
          p_auth: string;
          p_vapid_key_version: string;
          p_device_label?: string | null;
          p_user_agent?: string | null;
        };
        Returns: string;
      };
      revoke_push_subscription: {
        Args: { p_subscription_id: string };
        Returns: boolean;
      };
      revoke_push_subscription_by_endpoint: {
        Args: { p_endpoint: string };
        Returns: boolean;
      };
      list_push_devices: {
        Args: Record<string, never>;
        Returns: {
          id: string;
          device_label: string | null;
          user_agent: string | null;
          vapid_key_version: string;
          created_at: string;
          updated_at: string;
          revoked_at: string | null;
        }[];
      };
      request_test_notification: {
        Args: Record<string, never>;
        Returns: string;
      };
      notification_claim_deliveries: {
        Args: { p_worker_id: string; p_limit?: number; p_lease_seconds?: number; p_max_attempts?: number };
        Returns: {
          delivery_id: string;
          target_id: string | null;
          event_id: string;
          event_type: string;
          event_version: number;
          channel: string;
          recipient_user_id: string;
          recipient_email: string | null;
          destination_path: string;
          created_at: string;
          attempt_count: number;
          first_attempt_at: string | null;
          idempotency_key: string;
          subscription: Json | null;
          conversation_key: string | null;
          actor_user_id: string | null;
        }[];
      };
      notification_recheck_delivery: {
        Args: {
          p_delivery_id: string;
          p_target_id: string | null;
          p_recipient_user_id: string;
        };
        Returns: Json;
      };
      notification_ack_delivery: {
        Args: {
          p_delivery_id: string;
          p_target_id: string | null;
          p_worker_id: string;
          p_outcome: string;
          p_provider_id?: string | null;
          p_error?: string | null;
          p_mode?: string | null;
          p_attempts?: number | null;
        };
        Returns: undefined;
      };
      notification_retry_delivery: {
        Args: {
          p_delivery_id: string;
          p_target_id: string | null;
          p_next_attempt_at: string;
          p_error: string;
          p_retry_after_seconds?: number | null;
          p_worker_id?: string | null;
          p_attempts?: number | null;
        };
        Returns: undefined;
      };
      notification_recover_expired_leases: {
        Args: Record<string, never>;
        Returns: number;
      };
      notification_revoke_push_subscription: {
        Args: { p_subscription_id: string; p_reason?: string | null };
        Returns: undefined;
      };
      notification_record_provider_event: {
        Args: {
          p_provider: string;
          p_provider_id: string | null;
          p_type: string;
          p_payload?: Json;
          p_event_id?: string | null;
        };
        Returns: string;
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
