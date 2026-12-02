/**
 * Untyped client for notification tables/RPCs that Agent A owns.
 * Do not add those relations to types.supabase.ts from this lane.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "./supabase";

export const notificationBackend = supabase as unknown as SupabaseClient;
