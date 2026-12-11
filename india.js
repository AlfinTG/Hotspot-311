// The Indian sample has one extra column: Title, in Hindi or Marathi.
// csv.js (Arijit's file) reads the seven standard columns. This reads the title too.
import {readRequests} from "./csv.js";
import {normalizeCase} from "./normalize.js";

export function readIndia(text) {
  const clean = text.replace(/^\uFEFF/, "");
  const rows = readRequests(clean);
  const header = clean.split(/\r?\n/, 1)[0].split(",").map(name => name.trim().toLowerCase());
  const titleAt = header.indexOf("title");
  const lines = clean.split(/\r?\n/).slice(1).filter(line => line.trim());
  return rows
    .map((row, index) => {
      const title = titleAt >= 0
        ? (lines[index] || "").split(",")[titleAt]?.trim() || ""
        : "";
      return normalizeCase({...row, title}, "india");
    })
    .filter(item => item.key && item.opened !== null);
}
