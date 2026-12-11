// Export the rows on screen with the same columns as the source file.
const pad = value => String(value).padStart(2, "0");

/** The source shape: MM/DD/YYYY hh:mm:ss AM/PM in UTC. */
export function sourceDate(milliseconds) {
  if (milliseconds === null || milliseconds === undefined) return "";
  const date = new Date(milliseconds);
  let hours = date.getUTCHours();
  const period = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;
  return pad(date.getUTCMonth() + 1) + "/" + pad(date.getUTCDate()) + "/" + date.getUTCFullYear() +
    " " + pad(hours) + ":" + pad(date.getUTCMinutes()) + ":" + pad(date.getUTCSeconds()) + " " + period;
}

function escape(value) {
  const text = String(value ?? "");
  return /[",\n\r]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function rowsToCsv(cases) {
  const withTitle = cases.some(item => item.title);
  const header = ["Unique Key", "Created Date", "Closed Date", "Agency", "Problem", "Borough", "Status"];
  if (withTitle) header.push("Title");
  const lines = [header.join(",")];
  for (const item of cases) {
    const row = [
      item.key,
      sourceDate(item.opened),
      sourceDate(item.closed),
      item.agency,
      item.problem,
      item.borough,
      item.status || (item.closed ? "Closed" : "Open"),
    ];
    if (withTitle) row.push(item.title || "");
    lines.push(row.map(escape).join(","));
  }
  return lines.join("\n") + "\n";
}
