import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { Client } from "pg";

import { assertApprovedRecoveryConnectionString } from "./dr-verify-recovery.ts";

/**
 * Step 12C.2B — Isolated PITR Drill Source Marker Script.
 *
 * Commits synthetic PRE-RECOVERY and POST-RECOVERY audit markers ONLY on the
 * isolated `clearcod-dr-source` branch, separated by a 20-second window with a
 * clean whole-second UTC recovery timestamp (`T_recover`) and WAL LSN right in
 * the middle (10s after PRE, 10s before POST).
 *
 * Hard-blocks production (`ep-billowing-glade`) and primary dev (`ep-young-thunder-bi5ywtn5`).
 * Never prints credentials.
 */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatDhakaTime(utcIso: string): string {
  const d = new Date(utcIso);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")} +06:00 (Asia/Dhaka)`;
}

async function main() {
  if (existsSync(".env.dr.local")) {
    process.loadEnvFile(".env.dr.local");
  }

  const verifiedUrl = assertApprovedRecoveryConnectionString(
    process.env.DR_SOURCE_DATABASE_URL,
  );
  const parsedHost = new URL(verifiedUrl).hostname;

  const nonce = randomBytes(4).toString("hex");
  const preMarker = `dr-pitr-pre-${nonce}`;
  const postMarker = `dr-pitr-post-${nonce}`;

  const client = new Client({
    connectionString: verifiedUrl,
    ssl: { rejectUnauthorized: true },
  });
  await client.connect();

  try {
    // 1. Confirm authorized synthetic-only data before writing
    const prov = await client.query<{ rb: number; rr: number; rn: number }>(`
      SELECT
        (SELECT count(*)::int FROM public.settlement_batches WHERE eligible_for_real_settlement = true) AS rb,
        (SELECT count(*)::int FROM public.receipts WHERE eligible_for_real_allocation = true) AS rr,
        (SELECT count(*)::int FROM public.reconciliation_runs WHERE eligible_for_real_settlement = true) AS rn
    `);
    const p = prov.rows[0]!;
    if (p.rb !== 0 || p.rr !== 0 || p.rn !== 0) {
      throw new Error("Refusing drill write: non-zero eligible_for_real_* rows detected.");
    }

    const orgRes = await client.query<{ id: string }>(
      "SELECT id FROM public.organizations ORDER BY created_at DESC LIMIT 1",
    );
    const orgId = orgRes.rows[0]?.id;
    if (!orgId) {
      throw new Error("No synthetic organization found on clearcod-dr-source.");
    }

    // 2. Commit PRE-RECOVERY synthetic marker
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
    const preInsert = await client.query<{
      created_utc: string;
      lsn: string;
    }>(
      `INSERT INTO public.audit_logs (
         id, organization_id, actor_user_id, action, entity_type, entity_id, request_id, before_state, after_state
       ) VALUES ($1::uuid, $2::uuid, NULL, 'DR_PITR_DRILL_PRE_MARKER', 'DR_PITR_DRILL', NULL, $3, NULL, $4::jsonb)
       RETURNING
         to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_utc,
         pg_current_wal_lsn()::text AS lsn`,
      [
        randomUUID(),
        orgId,
        preMarker,
        JSON.stringify({ synthetic: true, drillStep: "12C.2B", phase: "pre_recovery" }),
      ],
    );
    await client.query("COMMIT");

    const preUtc = preInsert.rows[0]!.created_utc;
    const preLsn = preInsert.rows[0]!.lsn;

    // 3. Choose a clean whole-minute recovery timestamp at least 75 seconds after PRE,
    // wait until that exact whole minute to capture WAL LSN, then wait at least 110 more
    // seconds before committing POST (guaranteeing >= 3 full minutes between PRE and POST
    // and >= 1 full minute margin on both sides of the Neon Console whole-minute picker).
    const preMs = Date.parse(preUtc);
    const minRecoverMs = preMs + 75_000;
    const recoverTargetMs = Math.ceil(minRecoverMs / 60_000) * 60_000;
    const waitToRecoverMs = Math.max(1_000, recoverTargetMs - Date.now() + 1_500);
    await sleep(waitToRecoverMs);

    const midRes = await client.query<{
      exact_utc: string;
      lsn: string;
    }>(`
      SELECT
        to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS exact_utc,
        pg_current_wal_lsn()::text AS lsn
    `);
    const recoverWholeMinUtc = new Date(recoverTargetMs).toISOString().replace(".000Z", "Z");
    const recoverLsn = midRes.rows[0]!.lsn;

    // Wait until at least 190 seconds after PRE AND at least 90 seconds after recoverWholeMinUtc
    const minPostMs = Math.max(preMs + 190_000, recoverTargetMs + 95_000);
    const waitToPostMs = Math.max(1_000, minPostMs - Date.now());
    await sleep(waitToPostMs);

    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
    const postInsert = await client.query<{
      created_utc: string;
      lsn: string;
    }>(
      `INSERT INTO public.audit_logs (
         id, organization_id, actor_user_id, action, entity_type, entity_id, request_id, before_state, after_state
       ) VALUES ($1::uuid, $2::uuid, NULL, 'DR_PITR_DRILL_POST_MARKER', 'DR_PITR_DRILL', NULL, $3, NULL, $4::jsonb)
       RETURNING
         to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_utc,
         pg_current_wal_lsn()::text AS lsn`,
      [
        randomUUID(),
        orgId,
        postMarker,
        JSON.stringify({ synthetic: true, drillStep: "12C.2B", phase: "post_recovery" }),
      ],
    );
    await client.query("COMMIT");

    const postUtc = postInsert.rows[0]!.created_utc;
    const postLsn = postInsert.rows[0]!.lsn;

    // 5. Verify both markers exist on source and source integrity is intact
    await client.query("BEGIN READ ONLY");
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
    const verifyRes = await client.query<{ pre_cnt: number; post_cnt: number }>(
      `SELECT
         count(*) FILTER (WHERE request_id = $1)::int AS pre_cnt,
         count(*) FILTER (WHERE request_id = $2)::int AS post_cnt
       FROM public.audit_logs`,
      [preMarker, postMarker],
    );
    const migRes = await client.query<{ cnt: number }>(
      "SELECT count(*)::int AS cnt FROM drizzle.__drizzle_migrations",
    );
    const tblRes = await client.query<{ pub: number; auth: number }>(`
      SELECT
        count(*) FILTER (WHERE n.nspname = 'public')::int AS pub,
        count(*) FILTER (WHERE n.nspname = 'auth')::int AS auth
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r' AND n.nspname IN ('public', 'auth')
    `);
    await client.query("COMMIT");

    const recMs = Date.parse(recoverWholeMinUtc);
    const postMs = Date.parse(postUtc);
    const orderingValid = preMs < recMs && recMs < postMs && postMs - preMs >= 180_000;

    if (
      verifyRes.rows[0]?.pre_cnt !== 1 ||
      verifyRes.rows[0]?.post_cnt !== 1 ||
      !orderingValid
    ) {
      throw new Error("Source marker verification failed.");
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          sourceHost: parsedHost,
          sourceIntegrity: {
            publicTables: tblRes.rows[0]?.pub,
            authTables: tblRes.rows[0]?.auth,
            migrations: migRes.rows[0]?.cnt,
            realEligibilityCounts: p,
          },
          markers: {
            preMarker,
            preCommittedUtc: preUtc,
            preCommittedDhaka: formatDhakaTime(preUtc),
            preLsn,
            recoveryTimestampUtc: recoverWholeMinUtc,
            recoveryTimestampDhaka: formatDhakaTime(recoverWholeMinUtc),
            recoveryLsn: recoverLsn,
            postMarker,
            postCommittedUtc: postUtc,
            postCommittedDhaka: formatDhakaTime(postUtc),
            postLsn,
            totalSeparationSec: Math.round(((postMs - preMs) / 1000) * 10) / 10,
            marginAfterPreSec: Math.round(((recMs - preMs) / 1000) * 10) / 10,
            marginBeforePostSec: Math.round(((postMs - recMs) / 1000) * 10) / 10,
          },
          sourceMarkersVerified: {
            preMarkerCount: verifyRes.rows[0]?.pre_cnt,
            postMarkerCount: verifyRes.rows[0]?.post_cnt,
            strictOrderingPreLtRecoverLtPost: orderingValid,
          },
        },
        null,
        2,
      ),
    );
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("DR source drill failed:", err instanceof Error ? err.message : "Unknown error");
  process.exit(1);
});
