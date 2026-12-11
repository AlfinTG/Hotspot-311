// Shared by the page and the server. Pure functions only: no DOM, no network.
// One place decides how a date is read, how a borough is named and when a case is open.

const HOUR = 3600000;

const KNOWN_BOROUGHS = {
  BRONX: "Bronx",
  BROOKLYN: "Brooklyn",
  MANHATTAN: "Manhattan",
  QUEENS: "Queens",
  "STATEN ISLAND": "Staten Island",
};

/**
 * Read the two date shapes we get:
 *   sample CSV 08/04/2026 12:00:14 AM   (month/day/year, 12 hour clock)
 *   live feed  2026-12-09T02:06:32.000
 * Return milliseconds since the epoch, or null when the text is not a date.
 * Month comes first in the US form. Never swap day and month.
 */
export function parseTimestamp(text) {
  if (text === null || text === undefined) return null;
  const value = String(text).trim();
  if (!value) return null;

  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(value);
  if (iso) {
    const [, year, month, day, hours = "0", minutes = "0", seconds = "0", fraction = "0", zone] = iso;
    if (zone) {
      const parsed = Date.parse(value);
      return Number.isFinite(parsed) ? parsed : null;
    }
    const milliseconds = Number((fraction + "000").slice(0, 3));
    const stamp = Date.UTC(+year, +month - 1, +day, +hours, +minutes, +seconds, milliseconds);
    const check = new Date(stamp);
    if (
      check.getUTCFullYear() !== +year ||
      check.getUTCMonth() !== +month - 1 ||
      check.getUTCDate() !== +day ||
      +hours > 23 || +minutes > 59 || +seconds > 59
    ) return null;
    return stamp;
  }

  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?)?$/i.exec(value);
  if (!us) return null;
  const [, monthText, dayText, yearText, hourText = "0", minuteText = "0", secondText = "0", period] = us;
  let hours = Number(hourText);
  if (period) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (period.toUpperCase() === "PM" ? 12 : 0);
  }
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const stamp = Date.UTC(year, month - 1, day, hours, Number(minuteText), Number(secondText));
  const check = new Date(stamp);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    hours > 23 || Number(minuteText) > 59 || Number(secondText) > 59
  ) return null;
  return stamp;
}

/** One name for each borough. "UNSPECIFIED" becomes "Unknown". */
export function canonicalBorough(value) {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  if (!text || /^(unspecified|unknown|n\/?a|not specified)$/i.test(text)) return "Unknown";
  const upper = text.toUpperCase();
  if (KNOWN_BOROUGHS[upper]) return KNOWN_BOROUGHS[upper];
  return upper.toLowerCase().replace(/\b[a-z]/g, letter => letter.toUpperCase());
}

/** The shape both sides read for one case. Dates are milliseconds since the epoch. */
export function normalizeCase(raw, source = "sample") {
  const opened = parseTimestamp(
    raw.opened ?? raw.created ?? raw.created_date ?? raw["Created Date"],
  );
  const closed = parseTimestamp(
    raw.closed ?? raw.closed_date ?? raw["Closed Date"],
  );
  const key = String(raw.key ?? raw.id ?? raw.unique_key ?? "").trim();
  const agency = String(raw.agency ?? "").trim();
  const problem = String(raw.problem ?? raw.complaint_type ?? "").trim();
  const status = String(raw.status ?? "").trim();
  const latRaw = raw.latitude ?? raw.lat;
  const lonRaw = raw.longitude ?? raw.lon;
  const lat = latRaw !== undefined && latRaw !== null && latRaw !== "" ? Number(latRaw) : null;
  const lon = lonRaw !== undefined && lonRaw !== null && lonRaw !== "" ? Number(lonRaw) : null;
  return {
    key,
    opened,
    closed,
    agency: agency || "Not stated",
    problem: problem || "Unspecified",
    borough: canonicalBorough(raw.borough),
    status: status || (closed === null ? "Open" : "Closed"),
    title: String(raw.title ?? "").trim(),
    ...(Number.isFinite(lat) && Number.isFinite(lon) ? {latitude: lat, longitude: lon} : {}),
    source,
  };
}

export function isOpen(item) {
  return item.closed === null || item.closed === undefined;
}

/** Hours from opened to closed. Null when the case is still open. Never zero for open. */
export function hoursToClose(item) {
  if (item.opened === null || item.opened === undefined) return null;
  if (isOpen(item)) return null;
  const hours = (item.closed - item.opened) / HOUR;
  return hours >= 0 ? hours : null;
}

export function dayKey(milliseconds) {
  if (milliseconds === null || milliseconds === undefined) return null;
  return new Date(milliseconds).toISOString().slice(0, 10);
}

export function median(values) {
  const numbers = values.filter(value => Number.isFinite(value)).sort((a, b) => a - b);
  if (!numbers.length) return null;
  const middle = Math.floor(numbers.length / 2);
  return numbers.length % 2 ? numbers[middle] : (numbers[middle - 1] + numbers[middle]) / 2;
}

const dayFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC", month: "short", day: "numeric", year: "numeric",
});
const dateTimeFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC", month: "short", day: "numeric", year: "numeric",
  hour: "numeric", minute: "2-digit",
});

export function formatDay(milliseconds) {
  if (milliseconds === null || milliseconds === undefined) return "—";
  return dayFormat.format(new Date(milliseconds));
}

export function formatDateTime(milliseconds) {
  if (milliseconds === null || milliseconds === undefined) return "—";
  return dateTimeFormat.format(new Date(milliseconds));
}

/** Days with one decimal, for close times that range from minutes to weeks. */
export function formatDays(hours) {
  if (hours === null || hours === undefined || !Number.isFinite(hours)) return "—";
  if (hours < 48) return hours.toFixed(1) + " h";
  return (hours / 24).toFixed(1) + " days";
}
