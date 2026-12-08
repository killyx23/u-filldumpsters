/**
 * sync-lock-activity
 *
 * 1) Bridge jobType 15 (GET_LOGS) — uploads on-device logs to Igloohome cloud
 * 2) GET /devices/{id}/activity — reads stored unlock/lock history
 * 3) Match PINs → bookings, apply rented/returned state machine
 *
 * The cron still ticks every 5 minutes. The bridge is only woken while a
 * pickup is waiting for its first unlock, while a return is due, or while a
 * lock is still recorded as open. Pickup and idle locks are pulled at most
 * once an hour. While a return is still out, the lock is pulled every 15
 * minutes from two hours before the due time, every 5 minutes from 30 minutes
 * before through the grace hour (10:30 PM–midnight when due at 11), every 10
 * minutes for the next two hours (midnight–2:00 AM), then every 15 minutes
 * until 24 hours after the due time. The instant a return is recorded, that
 * booking drops out of the wake and none of those checks continue.
 * POST { "force": true } always wakes it.
 *
 * Probe mode: POST { "probe": true } or ?probe=1 — returns raw payloads
 * without applying state changes.
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { getCorsHeaders } from "./cors.ts";
import {
  fetchDeviceActivityRows,
  fetchDeviceActivityUntilFresh,
  mergeActivityEvents,
  isEmptyActivityLogPayload,
} from "../_shared/iglooActivity.ts";
import { BOOKING_WINDOW_COLUMNS, getBookingWindow } from "../_shared/pinTiming.ts";
import {
  applyLockEvent,
  bookingNeedsBridgeWake,
  returnPollMinMs,
  sweepGraceHourReturns,
} from "../_shared/lockEventState.ts";
import {
  bookingHasBridgeReturnPending,
  BRIDGE_RETURN_RETRY_MS,
  processPendingBridgeReturns,
} from "../_shared/bridgeReturnConfirm.ts";
import { isManualAutolockClose, recordDeviceEvents } from "../_shared/lockDeviceState.ts";
import {
  getActivitySyncToken,
  getDeviceActivityToken,
  ACTIVITY_SYNC_SCOPE_HINT,
  DEVICE_ACTIVITY_SCOPE_HINT,
} from "../_shared/iglooAuth.ts";

const IGLOOHOME_API_BASE_URL = "https://api.igloodeveloper.co/igloohome";
const ACTIVITY_PULL_MIN_MS = 60 * 60 * 1000;
const JOB_TYPE_GET_LOGS = 15;

type BridgeWake = { reason: string; pollMinMs: number };

function makeJsonResponse(corsHeaders: Record<string, string>) {
  return (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
}

async function readResponse(res: Response) {
  const text = await res.text();
  try {
    return { text, json: text ? JSON.parse(text) : null };
  } catch {
    return { text, json: null };
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function createActivityLogJob(
  accessToken: string,
  lockId: string,
  bridgeId: string,
) {
  const url = `${IGLOOHOME_API_BASE_URL}/devices/${lockId}/jobs/bridges/${bridgeId}`;
  const payload = {
    jobType: 15,
    jobData: {
      lockTime: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
    },
  };
  console.log("[sync-lock-activity] Creating activity-log job:", payload);
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
  });
  const body = await readResponse(res);
  if (!res.ok && res.status !== 201) {
    return { success: false as const, error: body.text, raw: body.json };
  }
  const jobId = body.json?.jobId || body.json?.id || null;
  if (!jobId) {
    return { success: false as const, error: "No jobId in response", raw: body.json };
  }
  return { success: true as const, jobId: String(jobId), raw: body.json };
}

async function pollJobStatus(
  accessToken: string,
  jobId: string,
  maxAttempts = 24,
  intervalMs = 2500,
) {
  let last: unknown = null;
  for (let i = 0; i < maxAttempts; i++) {
    const res = await fetch(`${IGLOOHOME_API_BASE_URL}/jobs/${jobId}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
    });
    const body = await readResponse(res);
    last = body.json;
    if (!res.ok) {
      console.warn(`[sync-lock-activity] Job poll ${i + 1} status ${res.status}:`, body.text);
      await sleep(intervalMs);
      continue;
    }
    if (body.json?.completed === true || body.json?.jobResponse?.jobStatus === 0) {
      return { completed: true as const, raw: body.json };
    }
    if (body.json?.jobResponse?.jobStatus === 2) {
      return { completed: false as const, expired: true as const, raw: body.json };
    }
    await sleep(intervalMs);
  }
  return { completed: false as const, timedOut: true as const, raw: last };
}

/**
 * Wake only when a lock is still recorded open, a pickup is about to happen,
 * or a return is due. Otherwise the 5-minute cron leaves the bridge asleep.
 */
async function bridgeWakeReason(
  // deno-lint-ignore no-explicit-any
  supabase: any,
): Promise<BridgeWake | null> {
  const nowMs = Date.now();
  const { data: openDevice } = await supabase
    .from("lock_devices")
    .select("device_id")
    .eq("current_state", "unlocked")
    .eq("is_active", true)
    .limit(1)
    .maybeSingle();

  const { data: bookings, error } = await supabase
    .from("bookings")
    .select(`id, status, plan, addons, ${BOOKING_WINDOW_COLUMNS}, rented_out_at, returned_at`)
    .is("returned_at", null)
    .not("status", "in", '("Cancelled","Completed","flagged")');
  if (error) {
    console.error("[sync-lock-activity] wake query failed:", error.message);
    return { reason: "wake_query_failed", pollMinMs: ACTIVITY_PULL_MIN_MS };
  }

  let reason: string | null = openDevice?.device_id ? "lock_still_open" : null;
  let pollMinMs = ACTIVITY_PULL_MIN_MS;
  for (const booking of bookings ?? []) {
    if (bookingHasBridgeReturnPending(booking)) {
      reason = "bridge_return_pending";
      if (BRIDGE_RETURN_RETRY_MS < pollMinMs) pollMinMs = BRIDGE_RETURN_RETRY_MS;
    }
    const wake = bookingNeedsBridgeWake(booking);
    if (wake === "return") {
      if (reason !== "bridge_return_pending") reason = "return";
      const tier = returnPollMinMs(nowMs, getBookingWindow(booking).endMs);
      if (tier != null && tier < pollMinMs) pollMinMs = tier;
    } else if (wake && !reason) {
      reason = wake;
    }
  }
  if (!reason) return null;
  return { reason, pollMinMs };
}

function syncEmptyHint(activityRows: number, eventsParsed: number): string | undefined {
  if (eventsParsed > 0) return undefined;
  if (activityRows === 0) {
    return (
      "Bridge pull finished, but Igloohome cloud has no activity rows yet. " +
      "Unlock/lock with this booking’s PIN while the padlock is near the Bridge, wait ~30–60s, then Sync again."
    );
  }
  return (
    `Fetched ${activityRows} activity row(s) from Igloohome, but none were unlock/lock events ` +
    "we could match to a booking PIN or iglooKey. Confirm the PIN or Bluetooth key link was used."
  );
}

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  const jsonResponse = makeJsonResponse(corsHeaders);

  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const url = new URL(req.url);
    let probe = url.searchParams.get("probe") === "1";
    let force = url.searchParams.get("force") === "1";
    let ingest = url.searchParams.get("ingest") === "1";
    let ingestSince = "";
    if (req.method === "POST") {
      try {
        const body = await req.json();
        if (body?.probe === true || body?.probe === 1 || body?.probe === "1") {
          probe = true;
        }
        if (body?.force === true || body?.force === 1 || body?.force === "1") {
          force = true;
        }
        if (body?.ingest === true || body?.ingest === 1 || body?.ingest === "1") {
          ingest = true;
        }
        if (typeof body?.since === "string" && body.since.trim()) {
          ingestSince = body.since.trim();
        }
      } catch {
        // empty body is fine (cron)
      }
    }

    const clientId = Deno.env.get("IGLOOHOME_CLIENT_ID");
    const clientSecret = Deno.env.get("IGLOOHOME_CLIENT_SECRET");
    const lockId = Deno.env.get("IGLOOHOME_LOCK_ID") || Deno.env.get("IGLOOHOME_DEVICE_ID");
    const bridgeId = Deno.env.get("IGLOOHOME_BRIDGE_ID");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!clientId || !clientSecret || !lockId || !bridgeId) {
      return jsonResponse({
        success: false,
        error: "Missing IGLOOHOME_CLIENT_ID / SECRET / LOCK_ID / BRIDGE_ID",
      }, 500);
    }
    if (!supabaseUrl || !serviceKey) {
      return jsonResponse({ success: false, error: "Missing Supabase env" }, 500);
    }

    const supabase = createClient(supabaseUrl, serviceKey);
    let pollMinMs = ACTIVITY_PULL_MIN_MS;

    if (!probe && !force && !ingest) {
      const sweptEarly = await sweepGraceHourReturns(supabase);
      const pendingBridge = await processPendingBridgeReturns(supabase);
      if (pendingBridge.attempted > 0) {
        console.log(
          `[sync-lock-activity] Bridge return confirm retries: attempted=${pendingBridge.attempted} due=${pendingBridge.due}`,
        );
      }
      const wake = await bridgeWakeReason(supabase);
      if (!wake) {
        console.log("[sync-lock-activity] Bridge left asleep; no pickup or return window");
        return jsonResponse({
          success: true,
          skipped: true,
          reason: "bridge_idle",
          graceHourClosed: sweptEarly,
        });
      }
      pollMinMs = wake.pollMinMs;
      console.log(`[sync-lock-activity] Waking bridge for ${wake.reason} (poll every ${wake.pollMinMs / 60000} min)`);

      const { data: pullRow } = await supabase
        .from("lock_devices")
        .select("activity_pulled_at")
        .eq("device_id", lockId)
        .maybeSingle();
      const lastPullMs = pullRow?.activity_pulled_at
        ? new Date(String(pullRow.activity_pulled_at)).getTime()
        : NaN;
      if (Number.isFinite(lastPullMs) && Date.now() - lastPullMs < wake.pollMinMs) {
        console.log("[sync-lock-activity] Bridge left asleep; last GET_LOGS is still inside the poll interval");
        return jsonResponse({
          success: true,
          skipped: true,
          reason: "activity_pulled_recently",
          wake: wake.reason,
          pollMinMs: wake.pollMinMs,
          lastPulledAt: pullRow?.activity_pulled_at,
          graceHourClosed: sweptEarly,
        });
      }
    }

    let jobId: string | null = null;
    let jobResultRaw: unknown = null;
    let sinceIso = ingestSince || new Date().toISOString();

    if (!ingest) {
      const oauth = await getActivitySyncToken(clientId, clientSecret);
      if (!oauth.token) {
        return jsonResponse({
          success: false,
          error: oauth.reason || "OAuth failed",
          hint: ACTIVITY_SYNC_SCOPE_HINT,
        }, 502);
      }
      const accessToken = oauth.token;

      const jobCreate = await createActivityLogJob(accessToken, lockId, bridgeId);
      if (!jobCreate.success) {
        const forbidden = /403|401|Forbidden/i.test(String(jobCreate.error || ""));
        return jsonResponse({
          success: false,
          error: forbidden
            ? `Activity log job failed: ${jobCreate.error}. ${ACTIVITY_SYNC_SCOPE_HINT}`
            : `Activity log job failed: ${jobCreate.error}`,
          hint: forbidden ? ACTIVITY_SYNC_SCOPE_HINT : undefined,
          raw: jobCreate.raw,
          probe,
        }, 502);
      }
      jobId = jobCreate.jobId;
      await supabase.from("lock_jobs").upsert({
        job_id: jobCreate.jobId,
        device_id: lockId,
        job_type: JOB_TYPE_GET_LOGS,
        job_status: null,
        raw: jobCreate.raw,
        updated_at: new Date().toISOString(),
      }, { onConflict: "job_id" });

      const jobResult = await pollJobStatus(accessToken, jobCreate.jobId);
      jobResultRaw = jobResult.raw;
      if (!jobResult.completed && !probe) {
        return jsonResponse({
          success: false,
          error: jobResult.expired ? "Job expired" : "Job timed out",
          jobId: jobCreate.jobId,
          raw: jobResult.raw,
        }, 504);
      }
      sinceIso = new Date().toISOString();
    }

    // Bridge job body usually has no log array (opResult.result=0 = success).
    // Real history is on GET /devices/{id}/activity with a solo-scope token.
    // Igloo can keep serving the previous snapshot; retry until createdAt moves.
    const activityOauth = await getDeviceActivityToken(clientId, clientSecret);
    let activityRows: unknown[] = [];
    let activityError: string | undefined;
    let activityFresh = false;
    let activityAttempts = 0;
    let newestCreatedAt: string | null = null;
    if (!activityOauth.token) {
      activityError = activityOauth.reason || DEVICE_ACTIVITY_SCOPE_HINT;
    } else if (probe && !ingest) {
      const fetched = await fetchDeviceActivityRows(activityOauth.token, lockId, {
        maxPages: 5,
        pageSize: 50,
      });
      activityRows = fetched.rows;
      if (fetched.error) activityError = fetched.error;
      activityFresh = true;
      activityAttempts = 1;
    } else {
      const fetched = await fetchDeviceActivityUntilFresh(
        activityOauth.token,
        lockId,
        sinceIso,
        { maxPages: 5, pageSize: 50 },
      );
      activityRows = fetched.rows;
      if (fetched.error) activityError = fetched.error;
      activityFresh = fetched.fresh;
      activityAttempts = fetched.attempts;
      newestCreatedAt = fetched.newestCreatedAt;
      if (!activityFresh) {
        console.warn(
          `[sync-lock-activity] Activity list still stale after ${activityAttempts} reads ` +
            `(newestCreatedAt=${newestCreatedAt || "none"}); will retry on the next cron`,
        );
      }
    }

    const events = mergeActivityEvents(jobResultRaw, activityRows);
    const emptyBridgePayload = isEmptyActivityLogPayload(jobResultRaw);

    if (probe) {
      return jsonResponse({
        success: true,
        probe: true,
        jobId,
        jobResult: jobResultRaw,
        emptyBridgePayload,
        activityRowsFetched: activityRows.length,
        activityFresh,
        activityAttempts,
        newestCreatedAt,
        activityError,
        activitySample: activityRows.slice(0, 3),
        parsedEvents: events,
        message:
          "Probe complete — unlock/lock events come from GET /devices/.../activity after jobType 15",
      });
    }

    if (activityError && events.length === 0) {
      return jsonResponse({
        success: false,
        error: activityError,
        hint: DEVICE_ACTIVITY_SCOPE_HINT,
        jobId,
        emptyBridgePayload,
      }, 502);
    }

    console.log(
      `[sync-lock-activity] Parsed ${events.length} events (activityRows=${activityRows.length}) ` +
        `from job ${jobId || "ingest"} fresh=${activityFresh} attempts=${activityAttempts}`,
    );

    const pulledAtMs = activityFresh
      ? Date.now()
      : Date.now() - pollMinMs + 5 * 60 * 1000;
    const { error: stampError } = await supabase
      .from("lock_devices")
      .update({ activity_pulled_at: new Date(pulledAtMs).toISOString() })
      .eq("device_id", lockId);
    if (stampError) {
      console.error("[sync-lock-activity] activity_pulled_at stamp failed:", stampError.message);
    }

    // Keep device-level presence current even when the webhook missed a
    // delivery. Duplicates are dropped by the unique index. Newly stored
    // closes inherit the booking from the unlock that preceded them.
    const deviceTracking = await recordDeviceEvents(supabase, events, { deviceId: lockId, bridgeId });

    const actions: Array<{ pin: string | null; orderId: number | null; action: string }> = [];

    for (const { event, deviceId, orderId } of deviceTracking.recorded) {
      if (await isManualAutolockClose(supabase, deviceId, event)) {
        actions.push({ pin: event.pinCode, orderId, action: "manual_autolock" });
        continue;
      }
      if (!orderId) {
        actions.push({ pin: event.pinCode, orderId: null, action: "unmatched_pin" });
        continue;
      }
      const action = await applyLockEvent(supabase, {
        orderId,
        eventType: event.eventType,
        eventTimestamp: event.eventTimestamp,
        notes: `${event.eventType} via sync-lock-activity job ${jobId || "ingest"}`,
        bridgeSourced: true,
        signal: "pin",
        deviceId,
      });
      actions.push({ pin: event.pinCode, orderId, action });
    }

    const swept = await sweepGraceHourReturns(supabase);
    await processPendingBridgeReturns(supabase);

    return jsonResponse({
      success: true,
      jobId,
      eventsParsed: events.length,
      activityRowsFetched: activityRows.length,
      activityFresh,
      activityAttempts,
      newestCreatedAt,
      emptyBridgePayload,
      bridgeHint: syncEmptyHint(activityRows.length, events.length),
      actions,
      deviceEventsStored: deviceTracking.stored,
      graceHourClosed: swept,
    });
  } catch (error) {
    console.error("[sync-lock-activity] Unhandled:", error);
    return jsonResponse({
      success: false,
      error: error instanceof Error ? error.message : String(error),
    }, 500);
  }
});
