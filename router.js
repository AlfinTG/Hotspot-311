// Hash routing. Each page has its own address and keeps the filters.
import {cleanFilter} from "./summary.js";

export const PAGES = ["overview", "cases", "queue", "map", "reports", "submit", "supervisor", "about"];

export const PAGE_LABELS = {
  overview: "Overview",
  cases: "Cases",
  queue: "Queue",
  map: "Map",
  reports: "Reports",
  submit: "Report issue",
  supervisor: "Supervisor",
  about: "About",
};

const PARAMS = {ward: "borough", type: "problem", status: "status", priority: "priority", q: "q", owner: "owner"};

/** "#/cases?status=Open&ward=Ward%204" becomes a page and a filter. */
export function parseHash(hash) {
  const text = String(hash || "").replace(/^#\/?/, "");
  const [name, query = ""] = text.split("?");
  const page = PAGES.includes(name) ? name : "overview";
  const params = new URLSearchParams(query);
  const filter = {status: "all"};
  for (const [param, key] of Object.entries(PARAMS)) {
    const value = params.get(param);
    if (value) filter[key] = value;
  }
  if (filter.status) filter.status = filter.status.toLowerCase();
  return {page, filter: cleanFilter(filter)};
}

/** The address for a page and the current filters. */
export function hashFor(page, filter = {}) {
  const active = cleanFilter(filter);
  const params = new URLSearchParams();
  if (active.borough) params.set("ward", active.borough);
  if (active.problem) params.set("type", active.problem);
  if (active.status !== "all") params.set("status", active.status);
  if (active.priority) params.set("priority", active.priority);
  if (active.q) params.set("q", active.q);
  if (active.owner) params.set("owner", active.owner);
  const query = params.toString();
  return "#/" + (PAGES.includes(page) ? page : "overview") + (query ? "?" + query : "");
}
