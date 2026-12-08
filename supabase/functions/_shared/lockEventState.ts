/**
 * Lock-event state machine for self-pickup rentals.
 * Clock priority is iglooKey webhook, then GPS, then a keypad PIN.
 * - An iglooKey unlock from 30 minutes before the scheduled start (when the key
 *   turns on) marks the rental out and sends the started confirmation. GPS does
 *   not block it. A later GPS exit keeps that time.
 * - An iglooKey unlock inside the return window marks the rental returned when
 *   GPS says the trailer is in the yard or GPS has no fresh fix. If GPS says it
 *   is still outside, the unlock time is saved until the trailer comes back.
 * - A keypad PIN sets the clock only when the tracker is quiet and no stronger
 *   signal has already written it.
 * - A close is a return only inside the return window: from two hours before the
 *   due time onward, including the hour after the due time. Pickup-time lock
 *   fiddling before the pickup grace is outside that window.
 * - After the due time, the sweep reconciles any close the live path missed.
 *   Late fees and stolen flags wait until that pass has run.
 */

import { gpsOwnsLockClock, gpsYardSide } from "./gpsClock.ts";
import { ensureUnitAssignment, releaseUnitAssignment, unitIdForLock } from "./unitAssignment.ts";
import {
  BOOKING_WINDOW_COLUMNS,
  getBookingWindow,
  PIN_EARLY_ACTIVATION_MS,
  RETURN_GRACE_MS,
} from "./pinTiming.ts";
import { isDeliveryBooking } from "./deliveryBooking.ts";
import {
  bookingHasBridgeReturnPending,
  clearBridgeReturnPending,
  getBridgeReturnPending,
  requestBridgeReturnConfirm,
} from "./bridgeReturnConfirm.ts";

// deno-lint-ignore no-explicit-any
type SupabaseClient = any;

/** Admin remote unlock tag — never match to a customer iglooKey / booking. */
export const MANUAL_UNLOCK_KEY = "remote-unlock";

export type LockEventInput = {
  orderId: number;
  eventType: "unlock" | "lock" | "breakin";
  eventTimestamp: string;
  notes?: string;
  /** Lock hardware id, when the event came from a known device. */
  deviceId?: string | null;
  /**
   * True when the event was delivered by the yard Bridge (webhook type 5 or
   * sync-lock-activity pull). False/omitted for phone-only signals (iglooKey Used 1001).
   */
  bridgeSourced?: boolean;
  /** iglooKey webhook is the preferred clock. A keypad event is the backup. */
  signal?: "iglookey" | "pin";
};

/** Saved on the booking until GPS sees the trailer back in the yard. */
export const IGLOO_KEY_RETURN_AT = "iglooKeyReturnAt";

const CLOCK_RANK: Record<string, number> = { lock: 1, gps: 2, iglookey: 3, manual: 4 };

function clockRank(source: unknown): number {
  return CLOCK_RANK[String(source || "")] ?? 0;
}

function sourceFor(signal: "iglookey" | "pin"): "iglookey" | "lock" {
  return signal === "iglookey" ? "iglookey" : "lock";
}

export function getIglooKeyReturnAt(addons: unknown): string | null {
  if (!addons || typeof addons !== "object" || Array.isArray(addons)) return null;
  const value = (addons as Record<string, unknown>)[IGLOO_KEY_RETURN_AT];
  return typeof value === "string" && value ? value : null;
}

function addonsWithIglooKeyReturn(addons: unknown, at: string | null): Record<string, unknown> {
  const next =
    addons && typeof addons === "object" && !Array.isArray(addons)
      ? { ...(addons as Record<string, unknown>) }
      : {};
  if (at) next[IGLOO_KEY_RETURN_AT] = at;
  else delete next[IGLOO_KEY_RETURN_AT];
  return next;
}

export function consumeIglooKeyReturn(
  addons: unknown,
): { at: string | null; addons?: Record<string, unknown> } {
  const at = getIglooKeyReturnAt(addons);
  if (!at) return { at: null };
  return { at, addons: addonsWithIglooKeyReturn(addons, null) };
}

/** A close this soon after an unlock is the padlock auto-locking, not a return. */
export const AUTOLOCK_DWELL_MS = 2 * 60 * 1000;
/** Wake the bridge this long before drop-off so the pickup unlock is heard. */
export const PICKUP_LISTEN_LEAD_MS = 30 * 60 * 1000;
/** Keep listening this long after drop-off if they have not unlocked yet. */
export const PICKUP_LISTEN_TAIL_MS = 12 * 60 * 60 * 1000;
/** Wake the bridge this long before the scheduled return to catch the backlog. */
export const RETURN_LISTEN_LEAD_MS = 2 * 60 * 60 * 1000;
/** Stop the return wake a day after the scheduled end if they still have not come back. */
export const RETURN_LISTEN_TAIL_MS = 24 * 60 * 60 * 1000;
/** 5-minute checks start this long before the due time (10:30 when due is 11). */
export const RETURN_POLL_FAST_LEAD_MS = 30 * 60 * 1000;
/** 10-minute checks run for this long after the grace hour ends (midnight–2:00 AM). */
export const RETURN_POLL_POST_GRACE_MS = 2 * 60 * 60 * 1000;
export const RETURN_POLL_RELAXED_MS = 15 * 60 * 1000;
export const RETURN_POLL_TIGHT_MS = 5 * 60 * 1000;
export const RETURN_POLL_AFTER_MIDNIGHT_MS = 10 * 60 * 1000;

/**
 * How often to pull the lock while a return is still out.
 * Null means this booking is outside the watch (use the hourly cap, or skip).
 * For an 11:00 PM due time:
 *   9:00–10:30 PM every 15 minutes,
 *   10:30 PM–midnight every 5 minutes,
 *   midnight–2:00 AM every 10 minutes,
 *   2:00 AM until 24 hours after the due time every 15 minutes.
 * A recorded return is not passed in here: callers drop the booking first.
 */
export function returnPollMinMs(nowMs: number, endMs: number): number | null {
  if (!Number.isFinite(nowMs) || !Number.isFinite(endMs)) return null;
  const windowStart = endMs - RETURN_LISTEN_LEAD_MS;
  const watchEnd = endMs + RETURN_LISTEN_TAIL_MS;
  if (nowMs < windowStart || nowMs >= watchEnd) return null;
  const fastStart = endMs - RETURN_POLL_FAST_LEAD_MS;
  const graceEnd = endMs + RETURN_GRACE_MS;
  const afterTwo = graceEnd + RETURN_POLL_POST_GRACE_MS;
  if (nowMs >= afterTwo) return RETURN_POLL_RELAXED_MS;
  if (nowMs >= graceEnd) return RETURN_POLL_AFTER_MIDNIGHT_MS;
  if (nowMs >= fastStart) return RETURN_POLL_TIGHT_MS;
  return RETURN_POLL_RELAXED_MS;
}

/**
 * An unlock counts as pickup from the quiet early-activation grace (30 minutes
 * before the scheduled start, when the IglooKey / PIN turns on) onward. Late
 * unlocks after the scheduled start still count. Earlier than that grace is
 * ignored for the rental clock.
 */
export function unlockCountsAsPickup(
  unlockMs: number,
  startMs: number,
  activationMs?: number | null,
): boolean {
  if (!Number.isFinite(unlockMs) || !Number.isFinite(startMs)) return false;
  const openMs = Number.isFinite(activationMs as number)
    ? Number(activationMs)
    : startMs - PIN_EARLY_ACTIVATION_MS;
  return unlockMs >= openMs;
}

/**
 * A close counts as a return only inside the return window, and only after the
 * rental has started. The window opens two hours before the due time and stays
 * open afterward (including the one-hour return grace), so a 9:36 PM automatic
 * lock is a return and a 3:32 PM pickup close is not.
 */
export function closeCountsAsReturn(
  lockMs: number,
  endMs: number,
  rentedOutMs: number | null,
): boolean {
  if (!Number.isFinite(lockMs) || !Number.isFinite(endMs)) return false;
  if (lockMs < endMs - RETURN_LISTEN_LEAD_MS) return false;
  if (rentedOutMs !== null && lockMs <= rentedOutMs) return false;
  return true;
}

export type BridgeWakeReason = "pickup" | "return";

/** True when this close belongs to the unlock that just happened. */
export function isAutolockDwell(unlockMs: number, lockMs: number): boolean {
  return lockMs >= unlockMs && lockMs - unlockMs <= AUTOLOCK_DWELL_MS;
}

/**
 * The bridge should be woken for a pickup that has not unlocked yet, or for a
 * return that is due. It should stay asleep for the days in between.
 */
export function bookingNeedsBridgeWake(
  booking: Record<string, unknown>,
  now: Date = new Date(),
): BridgeWakeReason | null {
  if (!isCustomerPickupBooking(booking)) return null;
  // A recorded return ends every return check for this booking.
  if (booking.returned_at) return null;
  const status = String(booking.status || "");
  if (
    status === "Cancelled" ||
    status === "Completed" ||
    status === "flagged" ||
    status === "pending_checklist"
  ) return null;

  const window = getBookingWindow(booking);
  const nowMs = now.getTime();
  if (!Number.isFinite(window.startMs) || !Number.isFinite(window.endMs)) return null;

  if (
    !booking.rented_out_at &&
    nowMs >= window.startMs - PICKUP_LISTEN_LEAD_MS &&
    nowMs < window.startMs + PICKUP_LISTEN_TAIL_MS &&
    nowMs < window.endMs
  ) {
    return "pickup";
  }

  if (
    booking.rented_out_at &&
    (bookingHasBridgeReturnPending(booking) ||
      (nowMs >= window.endMs - RETURN_LISTEN_LEAD_MS &&
        nowMs < window.endMs + RETURN_LISTEN_TAIL_MS))
  ) {
    return "return";
  }

  return null;
}

function isCustomerPickupBooking(booking: Record<string, unknown>): boolean {
  if (isDeliveryBooking(booking)) return false;
  const plan = (booking.plan || {}) as Record<string, unknown>;
  if (plan.customer_pickup === true) return true;
  const id = Number(plan.id);
  return id === 2 || id === 5;
}

async function invokeNotify(
  supabase: SupabaseClient,
  functionName: string,
  body: Record<string, unknown>,
): Promise<void> {
  const base = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!base || !key) {
    console.error(`[lockEventState] Missing SUPABASE_URL/SERVICE_ROLE_KEY for ${functionName}`);
    return;
  }
  try {
    const res = await fetch(`${base}/functions/v1/${functionName}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      console.error(`[lockEventState] ${functionName} failed:`, await res.text());
    }
  } catch (err) {
    console.error(`[lockEventState] ${functionName} exception:`, err);
  }
}

/** Insert a tracking log, ignoring unique-constraint duplicates. Returns true if inserted. */
export async function insertTrackingLog(
  supabase: SupabaseClient,
  event: LockEventInput,
): Promise<boolean> {
  const { error } = await supabase.from("rental_tracking_logs").insert({
    order_id: event.orderId,
    event_type: event.eventType,
    event_timestamp: event.eventTimestamp,
    api_sync_timestamp: new Date().toISOString(),
    notes: event.notes || `${event.eventType} event via lock sync`,
  });
  if (error) {
    // Unique violation = already ingested
    if (error.code === "23505" || String(error.message || "").includes("duplicate")) {
      return false;
    }
    console.error(`[lockEventState] insertTrackingLog error:`, error);
    return false;
  }
  return true;
}

async function markRented(
  supabase: SupabaseClient,
  booking: Record<string, unknown>,
  eventTimestamp: string,
  deviceId?: string | null,
  signal: "iglookey" | "pin" = "pin",
): Promise<boolean> {
  const nextSource = sourceFor(signal);
  const currentSource = String(booking.checkout_clock_source || "");
  if (booking.rented_out_at && clockRank(currentSource) >= clockRank(nextSource)) return false;
  if (booking.rented_out_at && currentSource === "gps" && signal === "iglookey") {
    const currentMs = new Date(String(booking.rented_out_at)).getTime();
    const nextMs = new Date(eventTimestamp).getTime();
    if (Number.isFinite(currentMs) && Number.isFinite(nextMs) && nextMs > currentMs) return false;
  }
  if (signal === "pin" && await gpsOwnsLockClock(supabase, { bookingId: Number(booking.id), deviceId })) {
    return false;
  }
  const patch: Record<string, unknown> = {
    rented_out_at: eventTimestamp,
    checkout_clock_source: nextSource,
  };
  if (String(booking.status || "") === "Confirmed") patch.status = "Delivered";
  let update = supabase.from("bookings").update(patch).eq("id", booking.id);
  if (!booking.rented_out_at) update = update.is("rented_out_at", null);
  const { error } = await update;
  if (error) {
    console.error(`[lockEventState] markRented failed for #${booking.id}:`, error);
    return false;
  }
  console.log(`[lockEventState] Booking #${booking.id} marked Rented at ${eventTimestamp} via ${nextSource}`);
  booking.rented_out_at = eventTimestamp;
  booking.checkout_clock_source = nextSource;
  const unitId = await unitIdForLock(supabase, deviceId);
  if (unitId) await ensureUnitAssignment(supabase, Number(booking.id), unitId);

  if (!booking.rental_started_notified_at) {
    await invokeNotify(supabase, "send-rental-started", {
      order_id: booking.id,
      unlock_timestamp: eventTimestamp,
    });
  }
  return true;
}

async function rememberIglooKeyReturn(
  supabase: SupabaseClient,
  booking: Record<string, unknown>,
  unlockedAt: string,
): Promise<void> {
  const existing = getIglooKeyReturnAt(booking.addons);
  const existingMs = existing ? new Date(existing).getTime() : Number.NaN;
  const nextMs = new Date(unlockedAt).getTime();
  const at = existing && Number.isFinite(existingMs) && existingMs <= nextMs ? existing : unlockedAt;
  const addons = addonsWithIglooKeyReturn(booking.addons, at);
  const { error } = await supabase.from("bookings").update({ addons }).eq("id", booking.id);
  if (error) {
    console.error(`[lockEventState] iglooKey return wait failed for #${booking.id}:`, error);
    return;
  }
  booking.addons = addons;
}

async function markReturned(
  supabase: SupabaseClient,
  booking: Record<string, unknown>,
  eventTimestamp: string,
  deviceId?: string | null,
  signal: "iglookey" | "pin" = "pin",
): Promise<boolean> {
  if (!booking.rented_out_at) return false;
  const remembered = consumeIglooKeyReturn(booking.addons);
  const nextSource = remembered.at ? "iglookey" : sourceFor(signal);
  const currentSource = String(booking.return_clock_source || "");
  if (booking.returned_at && clockRank(currentSource) >= clockRank(nextSource)) return false;
  if (booking.returned_at && currentSource === "gps" && nextSource === "iglookey") {
    const currentMs = new Date(String(booking.returned_at)).getTime();
    const nextMs = new Date(remembered.at || eventTimestamp).getTime();
    if (Number.isFinite(currentMs) && Number.isFinite(nextMs) && nextMs > currentMs) return false;
  }
  if (signal === "pin" && await gpsOwnsLockClock(supabase, { bookingId: Number(booking.id), deviceId })) {
    return false;
  }
  const stamp = remembered.at || eventTimestamp;
  const addons = (() => {
    const base = remembered.addons ?? (
      booking.addons && typeof booking.addons === "object" && !Array.isArray(booking.addons)
        ? { ...(booking.addons as Record<string, unknown>) }
        : {}
    );
    if (!getBridgeReturnPending(base)) return remembered.addons ? base : undefined;
    delete base.bridgeReturnPending;
    return base;
  })();
  const patch: Record<string, unknown> = {
    returned_at: stamp,
    return_lock_at: stamp,
    return_clock_source: nextSource,
    ...(addons !== undefined ? { addons } : {}),
  };
  const status = String(booking.status || "");
  if (status === "Delivered" || status === "Confirmed") patch.status = "pending_checklist";
  let update = supabase.from("bookings").update(patch).eq("id", booking.id).not("rented_out_at", "is", null);
  if (!booking.returned_at) update = update.is("returned_at", null);
  const { data, error } = await update.select("id").maybeSingle();
  if (error || !data) {
    if (error) console.error(`[lockEventState] markReturned failed for #${booking.id}:`, error);
    return false;
  }
  booking.returned_at = stamp;
  booking.return_clock_source = nextSource;
  if (addons !== undefined) booking.addons = addons;
  console.log(`[lockEventState] Booking #${booking.id} marked Returned at ${stamp} via ${nextSource}`);
  await releaseUnitAssignment(supabase, Number(booking.id));

  if (!booking.return_notified_at) {
    await invokeNotify(supabase, "send-return-confirmation", {
      order_id: booking.id,
      lock_event_timestamp: stamp,
    });
  }
  return true;
}

/** Mark returned after Bridge yard contact is confirmed; clears pending state. */
export async function confirmBridgeYardReturn(
  supabase: SupabaseClient,
  orderId: number,
  confirmedAt: string,
): Promise<boolean> {
  const { data: booking, error } = await supabase
    .from("bookings")
    .select(
      `id, status, plan, addons, ${BOOKING_WINDOW_COLUMNS}, rented_out_at, returned_at, checkout_clock_source, return_clock_source, rental_started_notified_at, return_notified_at`,
    )
    .eq("id", orderId)
    .maybeSingle();
  if (error || !booking) {
    if (error) console.error(`[lockEventState] confirmBridgeYardReturn load failed:`, error);
    return false;
  }
  const pending = getBridgeReturnPending(booking.addons);
  const stamp = pending?.unlockedAt || confirmedAt;
  const ok = await markReturned(supabase, booking, stamp);
  if (ok) await clearBridgeReturnPending(supabase, booking);
  return ok;
}

/** True when a key/token id can be used to match an iglooKey row. */
export function isUsableAccessKeyId(keyId: string | null | undefined): boolean {
  if (!keyId) return false;
  const trimmed = keyId.trim();
  if (!trimmed) return false;
  if (trimmed === "0") return false;
  if (trimmed === MANUAL_UNLOCK_KEY) return false;
  if (trimmed.startsWith("remote-")) return false;
  return true;
}

/**
 * Apply a single lock/unlock event to the matching booking.
 * Returns a short action description for logging.
 */
export async function applyLockEvent(
  supabase: SupabaseClient,
  event: LockEventInput,
): Promise<string> {
  const inserted = await insertTrackingLog(supabase, event);

  // Break-ins belong on the booking timeline but never move rental state.
  if (event.eventType === "breakin") {
    return inserted ? "logged_breakin" : "duplicate_breakin";
  }

  const { data: booking, error } = await supabase
    .from("bookings")
    .select(
      `id, status, plan, addons, ${BOOKING_WINDOW_COLUMNS}, rented_out_at, returned_at, checkout_clock_source, return_clock_source, rental_started_notified_at, return_notified_at`,
    )
    .eq("id", event.orderId)
    .single();

  if (error || !booking) {
    return inserted ? "logged_no_booking" : "skipped";
  }

  if (!isCustomerPickupBooking(booking)) {
    return inserted ? "logged_not_self_pickup" : "skipped";
  }

  const window = getBookingWindow(booking);
  const eventMs = new Date(event.eventTimestamp).getTime();
  if (Number.isNaN(eventMs)) return "invalid_timestamp";

  const rentedOutMs = booking.rented_out_at
    ? new Date(String(booking.rented_out_at)).getTime()
    : null;

  const signal = event.signal || (event.bridgeSourced === false ? "iglookey" : "pin");

  if (event.eventType === "unlock") {
    let rentedNow = false;
    if (unlockCountsAsPickup(eventMs, window.startMs, window.activationMs)) {
      rentedNow = await markRented(supabase, booking, event.eventTimestamp, event.deviceId, signal);
    }

    const rentedForReturn = booking.rented_out_at
      ? new Date(String(booking.rented_out_at)).getTime()
      : null;
    const unlockInReturnWindow = closeCountsAsReturn(
      eventMs,
      window.endMs,
      rentedForReturn,
    );

    // iglooKey plus GPS decide the return. A keypad unlock is only a backup,
    // and a phone unlock that is not an iglooKey still waits for the yard Bridge.
    const iglooCanReplaceReturn = signal === "iglookey" &&
      (booking.return_clock_source === "gps" || booking.return_clock_source === "lock");
    if (unlockInReturnWindow && booking.rented_out_at && (!booking.returned_at || iglooCanReplaceReturn)) {
      if (signal === "iglookey") {
        const side = await gpsYardSide(supabase, {
          bookingId: Number(booking.id),
          deviceId: event.deviceId,
        });
        if (side === "outside" && !booking.returned_at) {
          await rememberIglooKeyReturn(supabase, booking, event.eventTimestamp);
          return rentedNow ? "marked_rented_iglookey_return_waiting" : "iglookey_return_waiting_on_gps";
        }
        if (side !== "outside") {
          await markReturned(supabase, booking, event.eventTimestamp, event.deviceId, "iglookey");
          return rentedNow ? "marked_rented_and_returned" : "marked_returned";
        }
      } else if (event.bridgeSourced) {
        await markReturned(supabase, booking, event.eventTimestamp, event.deviceId, "pin");
        return rentedNow ? "marked_rented_and_returned" : "marked_returned";
      } else {
        await requestBridgeReturnConfirm(supabase, booking, event.eventTimestamp);
        return rentedNow ? "marked_rented_bridge_return_pending" : "bridge_return_pending";
      }
    }

    if (rentedNow) return "marked_rented";
    return inserted ? "logged_unlock" : "duplicate_unlock";
  }

  const inReturnWindow = closeCountsAsReturn(eventMs, window.endMs, rentedOutMs);

  // Pickup-time auto-locks stay outside the return window and never finish the rental.
  if (!inReturnWindow) {
    const pairedUnlockMs = await latestUnlockMsBefore(supabase, event.orderId, eventMs);
    if (pairedUnlockMs !== null && isAutolockDwell(pairedUnlockMs, eventMs)) {
      return inserted ? "logged_autolock" : "duplicate_autolock";
    }
    return inserted ? "logged_lock" : "duplicate_lock";
  }

  if (!booking.rented_out_at || booking.returned_at) {
    return inserted ? "logged_lock" : "duplicate_lock";
  }

  // Bridge-pending returns: a Bridge-heard close confirms the unit is at the yard.
  if (bookingHasBridgeReturnPending(booking)) {
    if (event.bridgeSourced === false) {
      return inserted ? "logged_lock_awaiting_bridge" : "duplicate_lock";
    }
    const pending = getBridgeReturnPending(booking.addons);
    await markReturned(supabase, booking, pending?.unlockedAt || event.eventTimestamp, event.deviceId, "pin");
    return "marked_returned";
  }

  // Outside the Bridge-pending path (normal PIN return): only the latest close counts.
  const latest = await latestTrackingEvent(supabase, event.orderId);
  if (!latest || latest.event_type !== "lock") {
    return inserted ? "logged_lock_not_latest" : "duplicate_lock";
  }
  const latestMs = new Date(latest.event_timestamp).getTime();
  if (!closeCountsAsReturn(latestMs, window.endMs, rentedOutMs)) {
    return inserted ? "logged_lock" : "duplicate_lock";
  }

  await markReturned(supabase, booking, latest.event_timestamp, event.deviceId, signal);
  return "marked_returned";
}

async function latestUnlockMsBefore(
  supabase: SupabaseClient,
  orderId: number,
  lockMs: number,
): Promise<number | null> {
  const { data } = await supabase
    .from("rental_tracking_logs")
    .select("event_timestamp")
    .eq("order_id", orderId)
    .eq("event_type", "unlock")
    .lte("event_timestamp", new Date(lockMs).toISOString())
    .order("event_timestamp", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!data?.event_timestamp) return null;
  const ms = new Date(data.event_timestamp).getTime();
  return Number.isNaN(ms) ? null : ms;
}

async function latestTrackingEvent(
  supabase: SupabaseClient,
  orderId: number,
): Promise<{ event_type: string; event_timestamp: string } | null> {
  const { data } = await supabase
    .from("rental_tracking_logs")
    .select("event_type, event_timestamp")
    .eq("order_id", orderId)
    .in("event_type", ["unlock", "lock"])
    .order("event_timestamp", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!data?.event_timestamp || !data?.event_type) return null;
  return data;
}

/**
 * After the due time, finish any rental whose latest event is a close inside
 * the return window. Automatic locks count. This runs before late fees.
 */
export async function sweepGraceHourReturns(
  supabase: SupabaseClient,
  now: Date = new Date(),
): Promise<number> {
  const { data: candidates, error } = await supabase
    .from("bookings")
    .select(
      `id, status, plan, addons, ${BOOKING_WINDOW_COLUMNS}, rented_out_at, returned_at, rental_started_notified_at, return_notified_at`,
    )
    .not("rented_out_at", "is", null)
    .is("returned_at", null)
    .not("status", "in", '("Cancelled","Completed","flagged")');

  if (error || !candidates?.length) {
    if (error) console.error("[lockEventState] sweepGraceHourReturns query error:", error);
    return 0;
  }

  let closed = 0;
  const nowMs = now.getTime();

  for (const booking of candidates) {
    if (!isCustomerPickupBooking(booking)) continue;
    const window = getBookingWindow(booking);
    if (nowMs < window.endMs) continue;

    const latest = await latestTrackingEvent(supabase, Number(booking.id));
    if (!latest || latest.event_type !== "lock") continue;
    const lockMs = new Date(latest.event_timestamp).getTime();
    const rentedOutMs = booking.rented_out_at
      ? new Date(String(booking.rented_out_at)).getTime()
      : null;
    if (!closeCountsAsReturn(lockMs, window.endMs, rentedOutMs)) continue;

    const ok = await markReturned(supabase, booking, latest.event_timestamp);
    if (ok) closed += 1;
  }

  return closed;
}

/**
 * Resolve order_id from a PIN by looking up active rental_access_codes whose
 * validity window covers the event timestamp.
 */
export async function resolveOrderIdByPin(
  supabase: SupabaseClient,
  pinCode: string | null,
  eventTimestamp: string,
): Promise<number | null> {
  if (!pinCode) return null;
  const { data, error } = await supabase
    .from("rental_access_codes")
    .select("order_id, start_time, end_time, status")
    .eq("access_pin", pinCode)
    .in("status", ["active", "expired", "used"])
    .order("created_at", { ascending: false })
    .limit(10);

  if (error || !data?.length) return null;

  const eventMs = new Date(eventTimestamp).getTime();
  for (const row of data) {
    const start = new Date(row.start_time).getTime();
    const end = new Date(row.end_time).getTime();
    // Allow a small buffer before start (early unlock attempts) and after end
    if (eventMs >= start - 60 * 60 * 1000 && eventMs <= end + 2 * 60 * 60 * 1000) {
      return Number(row.order_id);
    }
  }
  // Fallback: most recent matching PIN
  return Number(data[0].order_id);
}

/**
 * Resolve order_id from an iglooKey / eKey id stored on rental_access_codes.pin_id.
 * Also accepts Access API token ids (lnk_…) from iglooKey Used (webhook type 1001).
 */
export async function resolveOrderIdByKeyId(
  supabase: SupabaseClient,
  keyId: string | null,
  eventTimestamp: string,
): Promise<number | null> {
  if (!isUsableAccessKeyId(keyId)) return null;
  const { data, error } = await supabase
    .from("rental_access_codes")
    .select("order_id, start_time, end_time, status, pin_type")
    .eq("pin_id", String(keyId).trim())
    .eq("pin_type", "iglookey")
    .in("status", ["active", "expired", "used"])
    .order("created_at", { ascending: false })
    .limit(10);

  if (error || !data?.length) return null;

  const eventMs = new Date(eventTimestamp).getTime();
  for (const row of data) {
    const start = new Date(row.start_time).getTime();
    const end = new Date(row.end_time).getTime();
    if (eventMs >= start - 60 * 60 * 1000 && eventMs <= end + 2 * 60 * 60 * 1000) {
      return Number(row.order_id);
    }
  }
  return Number(data[0].order_id);
}

/**
 * A padlock auto-lock has no PIN. Attach it to the booking the preceding
 * unlock on this device already matched, and only while that rental is still open.
 */
export async function resolvePrecedingUnlockOrderId(
  supabase: SupabaseClient,
  deviceId: string,
  eventTimestamp: string,
): Promise<number | null> {
  const { data: unlock, error } = await supabase
    .from("lock_device_events")
    .select("order_id")
    .eq("device_id", deviceId)
    .eq("event_kind", "unlock")
    .not("order_id", "is", null)
    .lte("occurred_at", eventTimestamp)
    .order("occurred_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !unlock?.order_id) return null;

  const orderId = Number(unlock.order_id);
  const { data: booking } = await supabase
    .from("bookings")
    .select("id, returned_at")
    .eq("id", orderId)
    .maybeSingle();
  if (!booking || booking.returned_at) return null;
  return orderId;
}
