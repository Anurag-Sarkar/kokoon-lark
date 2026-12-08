/* Dates for AI callers: they speak ISO 8601, often without an offset. A bare time means the team's own zone. */

import { appTimeZone, atWallClock, wallClock } from "../timezone";

/** Default hour for a date given without a time: end of the working day, like the app's own default. */
export const DEFAULT_HOUR = 17;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
const ZONED = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * "2026-12-12" → 17:00 that day in the team's zone; "2026-12-12T09:30" → 09:30 there;
 * anything with Z or an offset is taken as written. Returns null for anything else.
 */
export function parseWhen(raw: unknown, tz = appTimeZone()): Date | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  let m = DATE.exec(s);
  if (m) return checked(atWallClock({ year: +m[1]!, month: +m[2]!, day: +m[3]!, hour: DEFAULT_HOUR }, tz), +m[2]!, +m[3]!);
  m = LOCAL.exec(s);
  if (m) return checked(atWallClock({ year: +m[1]!, month: +m[2]!, day: +m[3]!, hour: +m[4]!, minute: +m[5]! }, tz), +m[2]!, +m[3]!, +m[4]!, +m[5]!);
  if (ZONED.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/** Rejects 2026-02-31 and 25:00 rather than letting them roll over. */
function checked(d: Date, month: number, day: number, hour = 0, minute = 0): Date | null {
  if (Number.isNaN(d.getTime()) || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  return d;
}

/** "2026-12-12T17:00:00+05:30": the instant, written in the team's zone. */
export function localIso(d: Date | string, tz = appTimeZone()): string {
  const date = typeof d === "string" ? new Date(d) : d;
  const w = wallClock(date, tz);
  const offsetMin = Math.round((Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(date.getTime() / 1000) * 1000) / 60000);
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${w.year}-${p(w.month)}-${p(w.day)}T${p(w.hour)}:${p(w.minute)}:${p(w.second)}${sign}${p(Math.floor(abs / 60))}:${p(abs % 60)}`;
}

/** "Sat, Dec 12, 2026, 5:00 PM" in the team's zone. */
export function localLabel(d: Date | string, tz = appTimeZone()): string {
  const date = typeof d === "string" ? new Date(d) : d;
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

export const WHEN_HELP = `Use ISO 8601: a date ("2026-12-12", meaning 5:00 PM that day), a local date and time ("2026-12-12T09:30"), or an exact instant with an offset ("2026-12-12T09:30:00+05:30"). Times without an offset are in the team's timezone.`;
