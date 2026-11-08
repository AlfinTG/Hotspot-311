const hour = 3600000;

function clock(year, month, day, hours, minutes, seconds) {
  const value = new Date(Date.UTC(year, month - 1, day, hours, minutes, seconds));
  if (value.getUTCFullYear() !== year || value.getUTCMonth() !== month - 1 ||
      value.getUTCDate() !== day || hours > 23 || minutes > 59 || seconds > 59) {
    return null;
  }
  return value.getTime();
}

function timestamp(text, createdColumn = false) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/.exec(text);
  if (iso) return clock(...iso.slice(1).map(part => Number(part || 0)));

  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AP]M))?)?$/i.exec(text);
  if (!parts) return null;
  const [, first, second, year, h, m, s, period] = parts;
  let hours = Number(h || 0);
  if (period) {
    if (hours < 1 || hours > 12) return null;
    hours = hours % 12 + (period.toUpperCase() === "PM" ? 12 : 0);
  }
  const [month, day] = createdColumn ? [second, first] : [first, second];
  return clock(Number(year), Number(month), Number(day), hours, Number(m || 0), Number(s || 0));
}

export function prepare(rows) {
  return rows.map(row => {
    const start = timestamp(row.created, true);
    const end = timestamp(row.closed);
    return {
      ...row,
      borough: row.borough.toUpperCase(),
      createdStamp: timestamp(row.created),
      day: start === null ? "" : new Date(start).toISOString().slice(0, 10),
      elapsed: end === null ? 0 : (end - timestamp(row.created)) / hour,
    };
  });
}

export function distinct(rows, field) {
  return [...new Set(rows.map(row => row[field]).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right));
}

function countBy(rows, field) {
  const counts = new Map();
  for (const row of rows) {
    const value = row[field];
    if (value) counts.set(value, (counts.get(value) || 0) + 1);
  }
  return [...counts.entries()];
}

export function daily(rows) {
  return countBy(rows, "day").sort(([left], [right]) => left.localeCompare(right));
}

export function byBorough(rows) {
  return countBy(rows, "borough").sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function meanElapsed(rows) {
  const times = rows.map(row => row.elapsed).filter(Number.isFinite);
  if (!times.length) return null;
  return times.reduce((sum, time) => sum + time, 0) / times.length;
}
