/**
 * Catalogue scans behind the [CAT] guards (tests/catalogue/money-guards.test.ts).
 *
 * Everything is discovered from the Postgres catalog at run time: no table,
 * column or function name is hard-coded, so tables added by later migrations
 * (the v2 schema) are checked the moment they exist. Each scan takes the
 * schemas to look in, so the guards can prove themselves on a throwaway schema.
 *
 * The scans only need a superuser `sql(query, params)`; the emulator's
 * /__emulator/sql route (tests/support/harness.ts) is one.
 */

export type SqlFn = <T = Record<string, unknown>>(query: string, params?: unknown[]) => Promise<T[]>;

/**
 * A column that holds or reveals an amount of money (plan §13 and §18.2):
 * prices, cents, markups, profit, margins, payouts, amounts, basis points
 * (anywhere in the name), and cost, fee, discount, tax, total, charge as a
 * whole word or an `_`-separated part (`cost`, `worker_cost`, `tax_cents`,
 * `landlord_charge`, `charge_id`), so look-alikes such as `costume`,
 * `taxonomy`, `feedback` or `totally` do not match.
 */
export const MONEY_COLUMN =
  /(price|cents|markup|profit|margin|payout|amount|bps)|(^|_)(cost|costs|fee|fees|discount|discounts|tax|taxes|total|totals|charge|charges)(_|$)/i;

/**
 * Rent-side money columns the pattern above misses (monthly_rent, market_rent,
 * deposit, late_fee). Whole words only, so `parent_id` or `current_*` do not match.
 * Used for the allow-list (guard c), not for the Realtime / request-row guards.
 */
export const RENT_COLUMN = /(^|_)(rent|deposit|fee|fees)(_|$)/i;

/** Postgres (ARE) spelling of a JS regex source; the patterns above use only portable syntax. */
const pg = (re: RegExp) => re.source;

export interface ColumnHit {
  schema: string;
  relation: string;
  column: string;
}

/** Columns matching MONEY_COLUMN on tables in the `supabase_realtime` publication (within `schemas`). */
export async function realtimeMoneyColumns(sql: SqlFn, schemas: string[]): Promise<ColumnHit[]> {
  return sql<ColumnHit>(
    `select pt.schemaname::text as schema, pt.tablename::text as relation, a.attname::text as column
       from pg_publication_tables pt
       join pg_namespace n on n.nspname = pt.schemaname
       join pg_class c on c.relnamespace = n.oid and c.relname = pt.tablename
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where pt.pubname = 'supabase_realtime'
        and pt.schemaname = any($1::text[])
        and a.attname ~* $2
      order by 1, 2, 3`,
    [schemas, pg(MONEY_COLUMN)],
  );
}

/** Every table in the `supabase_realtime` publication (within `schemas`). */
export async function realtimeTables(sql: SqlFn, schemas: string[]): Promise<string[]> {
  const rows = await sql<{ t: string }>(
    `select format('%s.%s', schemaname, tablename) as t from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = any($1::text[]) order by 1`,
    [schemas],
  );
  return rows.map((r) => r.t);
}

/** Columns of one relation matching MONEY_COLUMN. */
export async function moneyColumnsOf(sql: SqlFn, schema: string, relation: string): Promise<string[]> {
  const rows = await sql<{ column: string }>(
    `select a.attname::text as column
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where n.nspname = $1 and c.relname = $2 and a.attname ~* $3
      order by a.attnum`,
    [schema, relation, pg(MONEY_COLUMN)],
  );
  return rows.map((r) => r.column);
}

export async function relationExists(sql: SqlFn, schema: string, relation: string): Promise<boolean> {
  const rows = await sql<{ ok: boolean }>(`select to_regclass(format('%I.%I', $1::text, $2::text)) is not null as ok`, [
    schema,
    relation,
  ]);
  return rows[0]?.ok === true;
}

export interface MoneyRelation {
  schema: string;
  relation: string;
  /** r table, p partitioned table, v view, m materialized view, f foreign table */
  kind: "r" | "p" | "v" | "m" | "f";
  columns: string[];
  rls: boolean;
  forceRls: boolean;
  securityInvoker: boolean;
  /** For materialized / foreign tables, which have no RLS: can anon or authenticated read it? */
  apiReadable: boolean;
}

/** Tables and views (within `schemas`) with a MONEY_COLUMN or RENT_COLUMN column. */
export async function moneyRelations(sql: SqlFn, schemas: string[]): Promise<MoneyRelation[]> {
  const rows = await sql<{
    schema: string;
    relation: string;
    kind: MoneyRelation["kind"];
    columns: string[];
    rls: boolean;
    force_rls: boolean;
    security_invoker: boolean;
    api_readable: boolean;
  }>(
    `select n.nspname::text as schema, c.relname::text as relation, c.relkind::text as kind,
            array_agg(a.attname::text order by a.attnum) as columns,
            c.relrowsecurity as rls, c.relforcerowsecurity as force_rls,
            coalesce((select lower(split_part(o, '=', 2)) in ('true', 'on', '1', 'yes')
                        from unnest(c.reloptions) as o where o like 'security_invoker=%'), false) as security_invoker,
            (has_table_privilege('anon', c.oid, 'SELECT') or has_table_privilege('authenticated', c.oid, 'SELECT'))
              as api_readable
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where n.nspname = any($1::text[])
        and c.relkind in ('r', 'p', 'v', 'm', 'f')
        and (a.attname ~* $2 or a.attname ~* $3)
      group by n.nspname, c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity, c.reloptions, c.oid
      order by 1, 2`,
    [schemas, pg(MONEY_COLUMN), pg(RENT_COLUMN)],
  );
  return rows.map((r) => ({
    schema: r.schema,
    relation: r.relation,
    kind: r.kind,
    columns: r.columns,
    rls: r.rls,
    forceRls: r.force_rls,
    securityInvoker: r.security_invoker,
    apiReadable: r.api_readable,
  }));
}

/** Why a money relation is not protected enough, or null when it is. */
export function moneyRelationProblem(r: MoneyRelation): string | null {
  switch (r.kind) {
    case "r":
    case "p":
      if (!r.rls || !r.forceRls) return `table without FORCE ROW LEVEL SECURITY (rls=${r.rls}, force=${r.forceRls})`;
      return null;
    case "v":
      return r.securityInvoker ? null : "view without security_invoker = true (runs with the owner's rights, bypassing RLS)";
    default:
      return r.apiReadable ? `relkind ${r.kind} has no RLS and is readable by anon/authenticated` : null;
  }
}

export interface ViewInfo {
  schema: string;
  view: string;
  securityInvoker: boolean;
}

/** Every view (not materialized) in `schemas`, with its security_invoker setting. */
export async function views(sql: SqlFn, schemas: string[]): Promise<ViewInfo[]> {
  const rows = await sql<{ schema: string; view: string; security_invoker: boolean }>(
    `select n.nspname::text as schema, c.relname::text as view,
            coalesce((select lower(split_part(o, '=', 2)) in ('true', 'on', '1', 'yes')
                        from unnest(c.reloptions) as o where o like 'security_invoker=%'), false) as security_invoker
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind = 'v' and n.nspname = any($1::text[])
        and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
      order by 1, 2`,
    [schemas],
  );
  return rows.map((r) => ({ schema: r.schema, view: r.view, securityInvoker: r.security_invoker }));
}

export interface DefinerFunction {
  /** schema.name(identity args), the allow-list key. */
  signature: string;
  /** The pinned search_path, or null when the function does not pin one. */
  searchPath: string | null;
  /** anon can call it: EXECUTE on the function and USAGE on its schema. Trigger functions never count. */
  anonExecutable: boolean;
}

/** Every SECURITY DEFINER function in `schemas` (extension members excluded). */
export async function definerFunctions(sql: SqlFn, schemas: string[]): Promise<DefinerFunction[]> {
  const rows = await sql<{ signature: string; search_path: string | null; anon_executable: boolean }>(
    `select format('%s.%s(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) as signature,
            (select substr(cfg, length('search_path=') + 1) from unnest(p.proconfig) as cfg
              where cfg like 'search_path=%') as search_path,
            (p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
              and has_function_privilege('anon', p.oid, 'EXECUTE')
              and has_schema_privilege('anon', n.oid, 'USAGE')) as anon_executable
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where p.prosecdef and n.nspname = any($1::text[])
        and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
      order by 1`,
    [schemas],
  );
  return rows.map((r) => ({
    signature: r.signature,
    searchPath: r.search_path,
    anonExecutable: r.anon_executable,
  }));
}

/**
 * Why a function's search_path setting is a problem, or null. Flags only two
 * things: no pinned search_path at all, and a pinned path that includes
 * "$user" (a caller-named schema could shadow what the function calls). It does
 * not judge other schemas in the path (`public` is accepted), nor whether the
 * function body schema-qualifies its references.
 */
export function searchPathProblem(searchPath: string | null): string | null {
  if (searchPath === null) return "does not pin search_path (SET search_path TO '')";
  if (/\$user/.test(searchPath)) return `search_path includes "$user": ${searchPath}`;
  return null;
}
