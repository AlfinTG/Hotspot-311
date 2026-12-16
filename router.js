// Hash routing. Each page has its own address and keeps the filters.
import {cleanFilter} from "./summary.js";

export const PAGES = ["home", "overview", "cases", "queue", "map", "reports", "workforce", "submit", "track", "about"];

export const PAGE_LABELS = {
  home: "Home",
  overview: "Overview",
  cases: "Cases",
  queue: "Queue",
  map: "Map",
  reports: "Reports",
  workforce: "Workforce",
  submit: "Report issue",
  track: "Track status",
  about: "About",
};

const PARAMS = {ward: "borough", type: "problem", status: "status", priority: "priority", q: "q", owner: "owner"};

/** "#/cases?status=Open&ward=Ward%204" becomes a page and a filter. */
export function parseHash(hash) {
  const text = String(hash || "").replace(/^#\/?/, "");
  const [name, query = ""] = text.split("?");
  const page = name === "" ? "home" : (PAGES.includes(name) ? name : "overview");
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
  if (page === "home") return "#/" + (query ? "?" + query : "");
  return "#/" + (PAGES.includes(page) ? page : "overview") + (query ? "?" + query : "");
}
