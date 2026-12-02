/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string;
  readonly VITE_SUPABASE_ANON_KEY: string;
  /** "production" | "staging" | "local". Unset means production. See src/client/lib/env.ts. */
  readonly VITE_APP_ENV?: string;
  /** Demo-account password for one-click sign-in. Staging, preview and local only — never set in production. */
  readonly VITE_DEMO_PASSWORD?: string;
  /** Short build id shown on the staging ribbon (commit SHA prefix). */
  readonly VITE_BUILD_ID?: string;
  /** Optional git branch for preview ribbon label (`PREVIEW · <branch>`). */
  readonly VITE_GIT_BRANCH?: string;
  /** Office phone shown for urgent help. Unset renders "To be confirmed". See src/client/lib/support-contact.ts. */
  readonly VITE_SUPPORT_OFFICE_PHONE?: string;
  /** Office email shown for urgent help. */
  readonly VITE_SUPPORT_OFFICE_EMAIL?: string;
  /** After-hours phone line shown for urgent help. */
  readonly VITE_SUPPORT_AFTER_HOURS_PHONE?: string;
  /** "true" turns on technician self-claim (Job offers, Claim, Release). Off by default. See src/client/lib/feature-flags.ts. */
  readonly VITE_FEATURE_WORKER_SELF_CLAIM?: string;
  readonly VITE_FEATURE_STAFF_WORK_PROFILE?: string;
  /** Public VAPID application-server key for Web Push. Private key is server-only. */
  readonly VITE_VAPID_PUBLIC_KEY?: string;
  /** Marketing site origin (no trailing slash) for "View listing". Unset hides the link. See src/client/lib/listing-publishing.ts. */
  readonly VITE_MARKETING_SITE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
