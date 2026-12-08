/**
 * Keypad PIN events defer to a tracker that has reported a usable fix recently.
 * An iglooKey webhook does not. A query error leaves the padlock in charge so a
 * missing GPS table cannot freeze checkout and return.
 */

import { GPS_FRESH_MS } from "./gpsGeofence.ts";

// deno-lint-ignore no-explicit-any
type SupabaseClient = any;

type StateRow = {
  valid?: boolean | null;
  last_valid_at?: string | null;
  inside_yard?: boolean | null;
};
type TrackerRow = { is_active?: boolean | null; gps_tracker_state?: StateRow | StateRow[] | null };

export type GpsYardSide = "inside" | "outside" | "unknown";

const TRACKER_STATE_SELECT = "is_active, gps_tracker_state(valid, last_valid_at, inside_yard)";

function stateOf(row: TrackerRow): StateRow | null {
  const state = Array.isArray(row.gps_tracker_state) ? row.gps_tracker_state[0] : row.gps_tracker_state;
  return state ?? null;
}

function freshState(row: TrackerRow, freshAfterMs: number): boolean {
  if (row.is_active === false) return false;
  const state = stateOf(row);
  if (!state?.last_valid_at) return false;
  const at = new Date(state.last_valid_at).getTime();
  return Number.isFinite(at) && at >= freshAfterMs;
}

function sideFromRows(rows: TrackerRow[], freshAfterMs: number): GpsYardSide {
  const fresh = rows.filter((row) => freshState(row, freshAfterMs));
  if (!fresh.length) return "unknown";
  if (fresh.some((row) => stateOf(row)?.inside_yard === true)) return "inside";
  if (fresh.every((row) => stateOf(row)?.inside_yard === false)) return "outside";
  return "unknown";
}

async function loadTrackers(
  supabase: SupabaseClient,
  args: { bookingId?: number; deviceId?: string | null },
): Promise<TrackerRow[]> {
  const rows: TrackerRow[] = [];
  if (args.deviceId) {
    const { data: lock, error: lockError } = await supabase
      .from("lock_devices")
      .select("inventory_unit_id")
      .eq("device_id", args.deviceId)
      .maybeSingle();
    if (lockError) {
      console.error("[gpsClock] lock lookup failed:", lockError.message);
    } else if (lock?.inventory_unit_id) {
      const { data, error } = await supabase
        .from("gps_trackers")
        .select(TRACKER_STATE_SELECT)
        .eq("inventory_unit_id", lock.inventory_unit_id)
        .eq("is_active", true);
      if (error) console.error("[gpsClock] unit tracker lookup failed:", error.message);
      else rows.push(...(data ?? []));
    }

    const { data, error } = await supabase
      .from("gps_trackers")
      .select(TRACKER_STATE_SELECT)
      .eq("lock_device_id", args.deviceId)
      .eq("is_active", true);
    if (error) console.error("[gpsClock] tracker lookup failed:", error.message);
    else rows.push(...(data ?? []));
    if (rows.length) return rows;
  }

  if (!args.bookingId) return rows;
  const { data: lines, error: lineError } = await supabase
    .from("booking_unit_assignments")
    .select("inventory_unit_id")
    .eq("booking_id", args.bookingId)
    .is("released_at", null);
  if (lineError || !lines?.length) return rows;
  const unitIds = lines
    .map((line: { inventory_unit_id?: number | null }) => line.inventory_unit_id)
    .filter((id: number | null | undefined) => id != null);
  if (!unitIds.length) return rows;

  const { data, error } = await supabase
    .from("gps_trackers")
    .select(TRACKER_STATE_SELECT)
    .in("inventory_unit_id", unitIds)
    .eq("is_active", true);
  if (error) {
    console.error("[gpsClock] unit tracker lookup failed:", error.message);
    return rows;
  }
  return data ?? [];
}

export async function gpsOwnsLockClock(
  supabase: SupabaseClient,
  args: { bookingId?: number; deviceId?: string | null },
): Promise<boolean> {
  const freshAfterMs = Date.now() - GPS_FRESH_MS;
  try {
    const rows = await loadTrackers(supabase, args);
    return rows.some((row) => freshState(row, freshAfterMs));
  } catch (err) {
    console.error("[gpsClock] lookup exception:", err);
    return false;
  }
}

/** Where a fresh tracker says the trailer is. Unknown leaves iglooKey in charge. */
export async function gpsYardSide(
  supabase: SupabaseClient,
  args: { bookingId?: number; deviceId?: string | null },
): Promise<GpsYardSide> {
  const freshAfterMs = Date.now() - GPS_FRESH_MS;
  try {
    const rows = await loadTrackers(supabase, args);
    return sideFromRows(rows, freshAfterMs);
  } catch (err) {
    console.error("[gpsClock] yard side exception:", err);
    return "unknown";
  }
}
