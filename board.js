// The page controller. Plain browser JavaScript, no build step.
import {readRequests} from "./csv.js";
import {normalizeCase, formatDay, formatDateTime, isOpen, median} from "./normalize.js";
import {answerFor, ageReference, buildSummary, cleanFilter, filterCases} from "./summary.js";
import {
  formatCount, prettyName, renderAgeBands, renderDonut, renderMap, renderProblemBars, renderTrendChart,
} from "./visuals.js";
import {fetchLive, fetchRelatedReports, LIVE_TIMEOUT_MS} from "./live.js";
import {readIndia} from "./india.js";
import {getCityProfile, resolveCityByQuery} from "./map/cities.js";
import {createGeoMap} from "./map/geospatial.js?v=3";
import {buildDepartmentFeatures, extractComplaintFeatures} from "./map/intelligence.js";
import {repeatGroups, triageCases, explainCase} from "./triage.js";
import {buildBrief} from "./brief.js";
import {englishFor} from "./i18n.js";
import {ASK_EXAMPLES, answerQuestion} from "./ask.js";
import {rowsToCsv} from "./export.js";
import {PAGES, PAGE_LABELS, hashFor, parseHash} from "./router.js";

const $ = id => document.getElementById(id);
const PAGE = 200;
const ROSTER = [
  "Alfin Tom George",
  "Arijit",
  "Desk officer",
  "Field crew A",
  "Field crew B",
  "Contractor — Roadworks",
  "Contractor — Electrical",
  "Contractor — Water & Sewer",
  "Contractor — Sanitation",
];

const state = {
  cases: [],
  sampleCases: null,
  source: "sample",
  server: false,
  filter: cleanFilter({status: "all"}),
  summary: null,
  queue: [],
  drill: null,
  drillSort: "opened_desc",
  deskKey: null,
  deskNote: null,
  showAllProblems: false,
  trendGranularity: "daily",
  geoMetric: "total",
  geoLayers: new Set(["zones", "concentration", "departments"]),
  theme: "light",
  customCity: null,
  askRows: null,
  page: "home",
  caseSort: "age",
  casesLimit: 50,
};
let geoMap = null;
let askRequestId = 0;
const submittedPhotos = new Map();
const demoWorkItems = new Map();
const demoHistory = new Map();
let demoWorkIdSeq = 1;

const number = value => Number(value || 0).toLocaleString("en-US");
const dayShort = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC", day: "numeric", month: "short",
});

function abortAfter(milliseconds) {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), milliseconds);
  return controller.signal;
}

function setNotice(text, warning = false) {
  const line = $("notice");
  line.textContent = text || "";
  line.classList.toggle("is-warning", Boolean(warning) && Boolean(text));
}

function setThemeIcon(button, theme) {
  if (!button) return;
  const switchToDark = theme === "light";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [name, value] of [["viewBox", "0 0 24 24"], ["width", "17"], ["height", "17"], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "2"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"], ["aria-hidden", "true"]]) svg.setAttribute(name, value);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", switchToDark ? "M20.5 14.2A8.2 8.2 0 0 1 9.8 3.5 8.2 8.2 0 1 0 20.5 14.2Z" : "M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z");
  svg.append(path);
  button.replaceChildren(svg);
  const label = switchToDark ? "Switch to dark theme" : "Switch to light theme";
  button.setAttribute("aria-label", label);
  button.title = label;
}

function filterParams(extra = {}) {
  const params = new URLSearchParams();
  const {borough, problem, status, q, age, owner, due, closedDay} = state.filter;
  if (borough) params.set("borough", borough);
  if (problem) params.set("problem", problem);
  if (status !== "all") params.set("status", status);
  if (q) params.set("q", q);
  if (age) params.set("age", age);
  if (owner) params.set("owner", owner);
  if (due) params.set("due", due);
  if (closedDay) params.set("closedDay", closedDay);
  if (state.filter.priority) params.set("priority", state.filter.priority);
  for (const [key, value] of Object.entries(extra)) params.set(key, String(value));
  return params;
}

function readUrl() {
  return parseHash(location.hash).filter;
}

function writeUrl() {
  history.replaceState(null, "", location.pathname + hashFor(state.page, state.filter));
}

/** Show one page, move the shared blocks into it and mark the rail. */
function applyRoute() {
  const route = parseHash(location.hash);
  state.page = PAGES.includes(route.page) ? route.page : "overview";
  document.documentElement.classList.remove("is-landing-boot");
  document.body.classList.toggle("is-landing", state.page === "home");
  for (const page of PAGES) {
    const view = $("view-" + page);
    if (view) view.hidden = page !== state.page;
  }
  for (const link of document.querySelectorAll("[data-page]")) {
    const on = link.dataset.page === state.page;
    link.classList.toggle("is-current", on);
    if (on) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if ($("crumb-view")) $("crumb-view").textContent = PAGE_LABELS[state.page];
  document.title = "Hotspot 311 — " + PAGE_LABELS[state.page];

  const view = $("view-" + state.page);
  const toolsSlot = view.querySelector('[data-slot="tools"]');
  (toolsSlot || $("tools-home")).append($("page-tools"));

  const mapSlot = view.querySelector('[data-slot="map"]');
  if (mapSlot) {
    mapSlot.append($("map-panel"));
    requestAnimationFrame(() => { if (geoMap) geoMap.resize(); });
  }

  const repeat = $("repeat-panel");
  const showRepeat = state.page === "overview";
  repeat.hidden = !showRepeat;
  const slot = showRepeat ? view.querySelector('[data-slot="repeat"]') : null;
  if (slot) slot.append(repeat);

  if (state.page === "submit") {
    try { if (window.ensureSubmitMap) window.ensureSubmitMap(); } catch (e) {}
    try { if (window.populateSubmitAreas) window.populateSubmitAreas(); } catch (e) {}
    try { if (window.populateSubmitTypes) window.populateSubmitTypes(); } catch (e) {}
  }
  paintPageBlocks();
}

function paintPageBlocks() {
  const summary = state.summary || buildSummary(state.cases, state.filter);
  paintCases(summary);
  paintQueuePage(summary);
  paintMapNumbers(summary);
  paintWorkforce(summary);
}

function triageMap(summary = state.summary) {
  const asOf = summary?.asOf ? Date.parse(summary.asOf) : null;
  return asOf ? triageCases(state.cases, asOf) : new Map();
}

function paintCases(summary) {
  const body = $("cases-body");
  if (!body) return;
  let rows = filterCases(state.cases, state.filter);
  if (state.filter.owner && state.filter.owner !== "none") {
    const keys = new Set(state.queue.filter(row => (row.owner || "").trim() === state.filter.owner).map(row => row.key));
    rows = rows.filter(item => keys.has(item.key));
  }
  const triage = triageMap(summary);
  const rank = item => ({High: 3, Medium: 2, Low: 1}[triage.get(item.key)?.priority] || 0);
  if (state.caseSort === "priority") {
    rows.sort((left, right) => rank(right) - rank(left) || (right.opened || 0) - (left.opened || 0));
  } else if (state.caseSort === "ward") {
    rows.sort((left, right) => left.borough.localeCompare(right.borough) || (right.opened || 0) - (left.opened || 0));
  } else {
    rows.sort((left, right) => (left.opened || 0) - (right.opened || 0));
  }
  body.replaceChildren();
  for (const item of rows.slice(0, state.casesLimit)) body.append(caseRow(item, {fromServer: false}));
  if (!rows.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 7;
    cell.className = "no-data";
    cell.textContent = "No cases match this view. Clear a filter to see the city again.";
    row.append(cell);
    body.append(row);
  }
  $("cases-meta").textContent = number(Math.min(state.casesLimit, rows.length)) + " of " + number(rows.length) + " cases";
  $("cases-more").hidden = rows.length <= state.casesLimit;
}

function paintQueuePage(summary) {
  const body = $("queue-page-body");
  if (!body) return;
  body.replaceChildren();
  for (const row of state.queue) body.append(queueRow(row));
  if (!state.queue.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 7;
    cell.className = "no-data";
    cell.textContent = "No open cases in this view.";
    row.append(cell);
    body.append(row);
  }
  $("queue-page-meta").textContent = state.queue.length + " shown · " +
    number(summary.totals.open) + " open";
}

function paintMapNumbers(summary) {
  const list = $("map-numbers-list");
  if (!list) return;
  list.replaceChildren();
  const wards = summary.byBorough.filter(entry => entry.borough !== "Unknown");
  for (const entry of wards) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "rank-button";
    button.addEventListener("click", () => pickBorough(entry.borough));
    const name = document.createElement("span");
    name.className = "rank-name";
    name.textContent = entry.borough;
    const value = document.createElement("span");
    value.className = "rank-value";
    value.textContent = number(entry.open);
    button.append(name, value);
    item.append(button);
    list.append(item);
  }
  $("map-numbers-meta").textContent = wards.length + " wards · " + number(summary.totals.open) + " open";
}

let toastTimer = null;
function toast(text) {
  const line = $("toast");
  if (!line) return;
  line.textContent = text;
  line.classList.add("is-on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => line.classList.remove("is-on"), 2600);
}

function applyTheme(theme) {
  const next = theme === "light" ? "light" : "dark";
  state.theme = next;
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("hotspot-theme", next); } catch { /* private mode */ }
  const label = next === "light" ? "Dark" : "Light";
  if ($("theme-toggle")) $("theme-toggle").textContent = label;
  if ($("landing-theme-toggle")) $("landing-theme-toggle").textContent = label;
  if (state.summary && geoMap) paintMap(state.summary);
}

function scopeParams() {
  const params = filterParams();
  params.delete("status");
  return params;
}

/* ---------- loading ---------- */

function fillSelects() {
  const options = buildSummary(state.cases, {});
  $("filter-borough").replaceChildren(new Option("All boroughs", ""));
  for (const entry of options.byBorough) $("filter-borough").add(new Option(entry.borough, entry.borough));
  $("filter-problem").replaceChildren(new Option("All problems", ""));
  for (const entry of options.byProblem) $("filter-problem").add(new Option(prettyName(entry.problem), entry.problem));
  $("filter-borough").value = state.filter.borough;
  $("filter-problem").value = state.filter.problem;

  if ($("submit-borough")) {
    const prevB = $("submit-borough").value;
    $("submit-borough").replaceChildren(new Option("Select area…", ""));
    for (const entry of options.byBorough) {
      if (entry.borough !== "Unknown") $("submit-borough").add(new Option(entry.borough, entry.borough));
    }
    if (prevB) $("submit-borough").value = prevB;
  }
  if ($("submit-problem")) {
    const prevP = $("submit-problem").value;
    $("submit-problem").replaceChildren(new Option("Select issue type…", ""));
    for (const entry of options.byProblem) {
      $("submit-problem").add(new Option(prettyName(entry.problem), entry.problem));
    }
    if (prevP) $("submit-problem").value = prevP;
  }
}

function localQueue() {
  const scope = {...state.filter, status: "open", owner: "", due: "", closedDay: ""};
  return filterCases(state.cases, scope)
    .sort((left, right) => (left.opened || 0) - (right.opened || 0))
    .slice(0, 20)
    .map(item => ({
      key: item.key,
      problem: item.problem,
      agency: item.agency,
      borough: item.borough,
      owner: "",
      due: null,
      state: "Open",
      pastDue: false,
    }));
}

function setCases(cases, source, label, {preserveFilter = false} = {}) {
  state.cases = cases;
  state.source = source;
  if (!preserveFilter) state.filter = cleanFilter({status: state.filter.status});
  state.drill = null;
  state.deskKey = null;
  state.showAllProblems = false;
  $("source-name")?.replaceChildren(label);
  if ($("crumb-view")) $("crumb-view").textContent = source === "live" ? "Live feed" : (PAGE_LABELS[state.page] || "City Overview");
  $("dataset-note").hidden = source !== "india";
  $("india-button").textContent = source === "india" ? "Back to New York" : "Load Indian sample";
  const count = (state.cases || []).length;
  const sourceFooter = $("foot-source");
  if (sourceFooter) sourceFooter.textContent = "";
  if ($("live-button")) $("live-button").textContent = source === "live" ? "Back to sample" : "Live feed";
  hideDrill();
  $("desk").hidden = true;
  fillSelects();
  try { if (window.populateSubmitAreas) window.populateSubmitAreas(); } catch (e) {}
  state.summary = buildSummary(state.cases, state.filter);
  state.queue = localQueue();
  render();
  void label;
}

async function loadIndia() {
  if (state.source === "india") {
    await loadSample();
    await checkServer();
    return;
  }
  try {
    const response = await fetch("data/requests-india.csv", {signal: abortAfter(10000)});
    if (!response.ok) throw new Error("Could not open the Indian sample.");
    const cases = readIndia(await response.text());
    if (!cases.length) throw new Error("The Indian sample has no readable rows.");
    state.server = false;
    setCases(cases, "india", "Indian sample");
    if ($("crumb-view")) $("crumb-view").textContent = "Nagar · City Overview";
    setNotice("Sample data — fictional city of Nagar. 400 requests across 12 wards.");
  } catch (error) {
    setNotice(error.message, true);
  }
}

async function loadSample(options = {}) {
  const response = await fetch("data/requests.csv", {signal: abortAfter(10000)});
  if (!response.ok) throw new Error("Could not open the sample file.");
  const text = await response.text();
  const cases = readRequests(text)
    .map(row => normalizeCase(row, "sample"))
    .filter(item => item.key && item.opened !== null);
  if (!cases.length) throw new Error("The sample file has no readable rows.");
  state.sampleCases = cases;
  setCases(cases, "sample", "Sample file", options);
}

async function fetchJson(path, milliseconds = 8000) {
  const response = await fetch(path, {signal: abortAfter(milliseconds)});
  if (!response.ok) throw new Error("The server did not answer.");
  return response.json();
}

async function loadServerData() {
  const [summary, queue] = await Promise.all([
    fetchJson("/api/summary?" + filterParams()),
    fetchJson("/api/queue?" + scopeParams()),
  ]);
  state.summary = summary;
  state.queue = queue.rows || [];
}

async function checkServer() {
  try {
    const health = await fetchJson("/api/health", 4000);
    if (!health.db) {
      state.server = false;
      setNotice("Showing the sample file. The database is not connected.");
      return;
    }
    state.server = true;
    await loadServerData();
    if (!state.summary || !state.summary.totals || !state.summary.totals.total) {
      state.server = false;
      state.summary = buildSummary(state.cases, state.filter);
      state.queue = localQueue();
      render();
      setNotice("The database is empty. Showing the saved file.");
      return;
    }
    render();
    setNotice("");
  } catch {
    state.server = false;
    state.summary = buildSummary(state.cases, state.filter);
    state.queue = localQueue();
    render();
    setNotice("Showing the sample file. The server is not reachable.");
  }
}

async function refresh({drill = Boolean(state.drill) && !$("drill").hidden, reset = true} = {}) {
  if (reset) state.drill = null;
  if (state.server) {
    try {
      await loadServerData();
    } catch {
      state.server = false;
      state.summary = buildSummary(state.cases, state.filter);
      state.queue = localQueue();
      setNotice("Showing the sample file. The server is not reachable.");
    }
  } else {
    state.summary = buildSummary(state.cases, state.filter);
    state.queue = localQueue();
  }
  render();
  writeUrl();
  if (drill) await openDrill(false);
  else if (reset) hideDrill();
}

/* ---------- render ---------- */

function render() {
  const summary = state.summary || buildSummary(state.cases, state.filter);
  try { populateSubmitAreas(); } catch (e) {}
  paintAnswer(summary);
  paintKpis(summary);
  paintMap(summary);
  paintQueue(summary);
  paintBoroughs(summary);
  paintProblems(summary);
  paintAge(summary);
  paintReportMetrics(summary);
  paintTrends(summary);
  paintRepeat(summary);
  paintControls(summary);
  paintShowing(summary);
  paintCases(summary);
  paintQueuePage(summary);
  paintMapNumbers(summary);
  document.querySelector("main")?.classList.remove("is-loading");
}

function paintShowing(summary) {
  const active = state.filter.status !== "all" || ["borough", "problem", "priority", "q", "age", "owner", "due", "closedDay"]
    .some(key => state.filter[key]);
  $("showing").textContent = active
    ? "Showing " + number(summary.totals.total) + " of " + number(state.cases.length) + " cases"
    : "";
  $("empty-state").hidden = summary.totals.total !== 0;
}

function paintAnswer(summary) {
  if (!$("answer") || !$("answer-detail")) return;
  const answer = answerFor(summary, state.filter);
  $("answer").textContent = answer.lead;
  $("answer-detail").textContent = answer.detail;
}

function referenceShort(summary) {
  if (!summary.asOf) return "the last row";
  return dayShort.format(new Date(summary.asOf));
}

function formatAge(days) {
  if (days === null || days === undefined) return "—";
  return (days >= 10 ? Math.round(days) : Math.round(days * 10) / 10) + " d";
}

function paintKpis(summary) {
  const {open, closedOnReference, medianAgeDays, pastDue} = summary.insights;
  const reference = referenceShort(summary);
  $("value-open").textContent = number(open);
  $("hint-open").textContent = number(summary.totals.total) + " rows in view";

  $("value-past").textContent = pastDue === null ? "—" : number(pastDue);
  $("hint-past").textContent = pastDue === null ? "Desk offline" : "due before " + reference;
  $("kpi-past-due").classList.toggle("is-idle", pastDue === null);

  const dataReference = ageReference(state.cases);
  $("value-closed").textContent = number(closedOnReference);
  $("label-closed").textContent = "Closed " + (dataReference ? dayShort.format(new Date(dataReference)) : reference);
  $("hint-closed").textContent = "latest day in file";

  $("value-age").textContent = formatAge(medianAgeDays);
  $("hint-age").textContent = "open cases, as of " + reference;
}

function isToday(iso) {
  return iso.slice(0, 10) === new Date().toISOString().slice(0, 10);
}

function paintMap(summary) {
  const drawn = summary.byBorough.filter(entry => entry.borough !== "Unknown");
  const cityProfile = state.customCity || getCityProfile(state.source);
  const asOf = summary.asOf ? Date.parse(summary.asOf) : Date.now();
  const visibleCases = filterCases(state.cases, state.filter, {asOf});
  const departmentsGeoJson = buildDepartmentFeatures(cityProfile, visibleCases, asOf);
  const complaintsGeoJson = extractComplaintFeatures(visibleCases, asOf).geojson;

  if (!geoMap) {
    geoMap = createGeoMap($("map"), {
      onPickZone: pickBorough,
      onPickDepartment: deptId => {
        state.filter.q = deptId;
        $("search").value = deptId;
        refresh({drill: true});
      },
      onPickComplaint: key => openCase(key),
    });
  }

  geoMap.update({
    cityProfile,
    summary,
    cases: visibleCases,
    selectedZone: state.filter.borough,
    metric: state.geoMetric,
    layers: state.geoLayers,
    departmentsGeoJson,
    complaintsGeoJson,
    theme: state.theme,
  });

  const crumb = $("geo-crumb");
  if (crumb) {
    crumb.textContent = state.filter.borough
      ? `${cityProfile.name} / ${state.filter.borough}`
      : cityProfile.name;
  }
  const back = $("geo-back");
  if (back) back.hidden = !state.filter.borough;

  const legend = $("geo-legend");
  if (legend) {
    const metricName = state.geoMetric === "critical"
      ? "Critical complaints"
      : state.geoMetric === "open"
        ? "Open complaints"
        : "Total complaints";
    legend.textContent = `Ranked by ${metricName} · ${cityProfile.divisionLabel}-level precision (Legend)`;
  }

  $("map-meta").textContent = drawn.length + " " + cityProfile.divisionPlural.toLowerCase() +
    " · " + number(summary.totals.open) + " open";
  if ($("geo-total-count")) {
    $("geo-total-count").textContent = "Total complaints: " + number(summary.totals.total);
  }
}

function queueRow(row, compact = false) {
  const tr = document.createElement("tr");
  if (row.pastDue) tr.className = "is-past-due";
  tr.title = "Open case " + row.key + " at the desk";
  tr.addEventListener("click", () => openCase(row.key));
  const triage = row.triage;

  const keyCell = document.createElement("td");
  const key = document.createElement("button");
  key.type = "button";
  key.className = "queue-key";
  key.textContent = row.key;
  key.addEventListener("click", event => {
    event.stopPropagation();
    openCase(row.key);
  });
  keyCell.append(key);

  const problem = document.createElement("td");
  problem.textContent = prettyName(row.problem) || "Not stated";
  if (triage) {
    const reason = document.createElement("span");
    reason.className = "queue-reason";
    reason.textContent = triage.reason;
    problem.append(reason);
  }
  const borough = document.createElement("td");
  borough.textContent = row.borough || "Unknown";
  const owner = document.createElement("td");
  owner.className = row.owner ? "queue-owner" : "queue-missing";
  owner.textContent = row.owner || "Unassigned";
  const due = document.createElement("td");
  const dueValue = row.due ? row.due.slice(0, 10) : triage ? new Date(triage.due).toISOString().slice(0, 10) : null;
  if (dueValue) {
    due.textContent = dueValue;
    if (row.pastDue) due.className = "past-flag";
  } else {
    due.className = "queue-missing";
    due.textContent = "—";
  }
  const priorityCell = document.createElement("td");
  if (triage) {
    const tag = document.createElement("span");
    tag.className = "priority priority-" + triage.priority.toLowerCase();
    tag.textContent = triage.priority;
    tag.title = "Priority " + triage.score + " of 14";
    priorityCell.append(tag);
  } else {
    priorityCell.className = "queue-missing";
    priorityCell.textContent = "—";
  }
  const arrow = document.createElement("td");
  arrow.className = "queue-arrow";
  arrow.textContent = "→";

  if (compact) {
    tr.append(keyCell, problem, priorityCell);
  } else {
    tr.append(keyCell, problem, borough, owner, due, priorityCell, arrow);
  }
  return tr;
}

function paintQueue(summary) {
  const body = $("queue-body");
  body.replaceChildren();
  const asOf = summary.asOf ? Date.parse(summary.asOf) : null;
  const triage = asOf ? triageCases(state.cases, asOf) : new Map();
  const byKey = new Map(state.cases.map(item => [item.key, item]));
  state.queue = state.queue
    .map(row => ({...row, triage: triage.get(row.key), item: byKey.get(row.key)}))
    .sort((left, right) => (right.triage ? right.triage.score : 0) - (left.triage ? left.triage.score : 0));
  if (!state.queue.length) {
    const tr = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 3;
    cell.className = "no-data";
    cell.textContent = "No open cases in this view.";
    tr.append(cell);
    body.append(tr);
  } else {
      for (const row of state.queue) body.append(queueRow(row, true));
}
  const past = state.queue.filter(row => row.pastDue).length;
  const high = state.queue.filter(row => row.triage && row.triage.priority === "High").length;
  $("queue-meta").textContent = state.queue.length + " shown · " + number(summary.totals.open) +
    " open" + (high ? " · " + high + " high" : "") + (past ? " · " + past + " past due" : "");
}

function paintRepeat(summary) {
  const dataAsOf = ageReference(state.cases);
  const asOf = dataAsOf || (summary.asOf ? Date.parse(summary.asOf) : null);
  const groups = asOf ? repeatGroups(state.cases, asOf) : [];
  const body = $("repeat-body");
  body.replaceChildren();
  if (!groups.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 4;
    cell.className = "no-data";
    cell.textContent = "No repeats in this view.";
    row.append(cell);
    body.append(row);
  } else {
    for (const group of groups) {
      const row = document.createElement("tr");
      row.title = "Open " + group.problem + " in " + group.borough;
      row.addEventListener("click", () => {
        state.filter.problem = group.problem;
        state.filter.borough = group.borough;
        state.filter.status = "all";
        state.filter.age = "";
        state.filter.owner = "";
        state.filter.due = "";
        state.filter.closedDay = "";
        refresh({drill: true});
      });
      const type = document.createElement("td");
      type.textContent = prettyName(group.problem);
      const ward = document.createElement("td");
      ward.textContent = group.borough;
      const total = document.createElement("td");
      total.textContent = number(group.total);
      const open = document.createElement("td");
      open.textContent = number(group.open);
      row.append(type, ward, total, open);
      body.append(row);
    }
  }
  const repeatReference = dataAsOf ? dayShort.format(new Date(dataAsOf)) : referenceShort(summary);
  $("repeat-meta").textContent = groups.length + " groups · 30 days to " + repeatReference;
}

function paintBoroughs(summary) {
  renderDonut($("borough-chart"), summary.byBorough, {
    selected: state.filter.borough,
    onPick: pickBorough,
  });
  $("borough-meta").textContent = number(summary.totals.open) + " open";
}

function paintProblems(summary) {
  const all = summary.byProblem;
  const shown = state.showAllProblems ? all : all.slice(0, 6);
  renderProblemBars($("problem-chart"), shown, {
    selected: state.filter.problem,
    onPick: pickProblem,
  });
  $("problem-meta").textContent = shown.length + " of " + all.length + " · " + number(summary.totals.open) + " open";
  const button = $("show-all-problems");
  button.hidden = all.length <= 6;
  button.textContent = state.showAllProblems ? "Show top 6" : "View all " + all.length;
}

function paintAge(summary) {
  renderAgeBands($("age-chart"), summary.byAge, {
    selected: state.filter.age,
    onPick: pickAge,
  });
  const total = summary.byAge.reduce((sum, entry) => sum + entry.total, 0);
  $("age-meta").textContent = number(total) + " open";
  $("age-hint").textContent = "Ages run to " + referenceShort(summary) + ", the newest row in the file.";
}

function paintReportMetrics(summary) {
  const borough = summary.byBorough.find(entry => entry.open > 0) || null;
  const problem = summary.byProblem.find(entry => entry.open > 0) || null;
  $("report-open-total").textContent = number(summary.totals.open);
  $("report-top-borough").textContent = borough ? borough.borough || "Unknown" : "—";
  $("report-top-borough-detail").textContent = borough ? number(borough.open) + " open" : "No open complaints";
  $("report-top-problem").textContent = problem ? prettyName(problem.problem) || "Not stated" : "—";
  $("report-top-problem-detail").textContent = problem ? number(problem.open) + " open" : "No open complaints";
  $("report-resolved-total").textContent = number(summary.totals.closed);
  $("report-resolved-detail").textContent = summary.totals.total ? "of " + number(summary.totals.total) + " records in view" : "No records in view";
  if ($("report-median-close")) {
    const mh = summary.totals.medianCloseHours;
    $("report-median-close").textContent = mh == null ? "—" : (mh >= 24 ? `${Math.round(mh / 24 * 10) / 10} d` : `${Math.round(mh * 10) / 10} h`);
    $("report-median-detail").textContent = mh == null ? "No closed records in view" : `${Math.round(mh)}h median close time`;
  }
  const resolvedBody = $("report-resolved-body");
  if (resolvedBody) {
    const resolvedRows = filterCases(state.cases, {...state.filter, status: "closed"})
      .filter(item => item.closed)
      .sort((a, b) => (b.closed || 0) - (a.closed || 0))
      .slice(0, 25);
    resolvedBody.replaceChildren();
    if (!resolvedRows.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 6;
      td.className = "no-data";
      td.textContent = "No resolved complaints in this filter view.";
      tr.append(td);
      resolvedBody.append(tr);
    } else {
      for (const item of resolvedRows) {
        const tr = document.createElement("tr");
        tr.className = "case-row";
        tr.addEventListener("click", () => openCase(item.key));
        const hours = item.opened && item.closed && item.closed >= item.opened
          ? Math.round((item.closed - item.opened) / 360000) / 10
          : null;
        const respText = hours == null ? "—" : (hours >= 24 ? `${Math.round(hours / 24 * 10) / 10} d (${Math.round(hours)}h)` : `${hours} h`);
        for (const val of [item.key, prettyName(item.problem) || "Not stated", item.borough || "Unknown", formatDay(item.opened), formatDay(item.closed), respText]) {
          const td = document.createElement("td");
          td.textContent = val;
          tr.append(td);
        }
        resolvedBody.append(tr);
      }
    }
    if ($("report-resolved-log-meta")) {
      $("report-resolved-log-meta").textContent = `Showing ${resolvedRows.length} recent resolved cases`;
    }
  }
}

async function paintWorkforce(summary) {
  const body = $("workforce-body");
  if (!body) return;
  let workers = [];
  if (state.server) {
    try {
      const data = await fetchJson("/api/workforce");
      workers = (data.workers || []).map(w => ({...w, isServer: true}));
    } catch { workers = []; }
  }
  const byOwner = new Map();
  for (const name of ROSTER) {
    byOwner.set(name, {owner: name, assigned: 0, pending: 0, completed: 0, overdue: 0, hours: []});
  }
  for (const w of workers) {
    byOwner.set(w.owner, {
      owner: w.owner,
      assigned: Number(w.assigned) || 0,
      pending: Number(w.pending) || 0,
      completed: Number(w.completed) || 0,
      overdue: Number(w.overdue) || 0,
      average_resolution_hours: w.average_resolution_hours,
    });
  }
  const asOf = summary?.asOf ? Date.parse(summary.asOf) : Date.now();
  for (const [key, list] of demoWorkItems.entries()) {
    const item = state.cases.find(c => c.key === key);
    for (const work of list) {
      const entry = byOwner.get(work.owner) || {owner: work.owner, assigned: 0, pending: 0, completed: 0, overdue: 0, hours: []};
      entry.assigned += 1;
      if (work.state === "closed") {
        entry.completed += 1;
        if (work.closed_at && item?.opened) {
          const h = Math.max(0, (Date.parse(work.closed_at) - item.opened) / 3600000);
          entry.hours.push(h);
        }
      } else {
        entry.pending += 1;
        if (work.due && Date.parse(work.due) < asOf) entry.overdue += 1;
      }
      byOwner.set(work.owner, entry);
    }
  }
  const rows = [...byOwner.values()].sort((a, b) => b.overdue - a.overdue || b.pending - a.pending || b.assigned - a.assigned || a.owner.localeCompare(b.owner));
  const totals = rows.reduce((acc, r) => ({
    assigned: acc.assigned + r.assigned,
    pending: acc.pending + r.pending,
    completed: acc.completed + r.completed,
  }), {assigned: 0, pending: 0, completed: 0});
  if ($("wf-workers")) $("wf-workers").textContent = number(rows.length);
  if ($("wf-assigned")) $("wf-assigned").textContent = number(totals.assigned);
  if ($("wf-pending")) $("wf-pending").textContent = number(totals.pending);
  if ($("wf-completed")) $("wf-completed").textContent = number(totals.completed);
  if ($("workforce-meta")) $("workforce-meta").textContent = `${rows.length} workers & contractors`;
  body.replaceChildren();
  for (const r of rows) {
    const tr = document.createElement("tr");
    const avg = r.average_resolution_hours != null
      ? `${r.average_resolution_hours} h`
      : r.hours?.length
        ? `${Math.round(r.hours.reduce((s, v) => s + v, 0) / r.hours.length)} h`
        : "—";
    for (const val of [r.owner, number(r.assigned), number(r.pending), number(r.completed), number(r.overdue), avg]) {
      const td = document.createElement("td");
      td.textContent = val;
      tr.append(td);
    }
    body.append(tr);
  }
}

function paintTrends(summary) {
  const card = $("trend-card");
  const entries = Array.isArray(summary.byTrend) ? summary.byTrend : [];
  const usable = entries.filter(entry => entry.day && (entry.created || entry.resolved));
  card.hidden = usable.length < 2;
  if (card.hidden) return;
  renderTrendChart($("trend-chart"), usable, {
    granularity: state.trendGranularity,
    onGranularityChange: granularity => {
      state.trendGranularity = granularity;
      if (state.summary) paintTrends(state.summary);
    },
  });
  $("trend-meta").textContent = state.trendGranularity === "weekly" ? "Weekly" : "Daily";
}

function paintControls(summary) {
  $("filter-borough").value = state.filter.borough;
  $("filter-problem").value = state.filter.problem;
  $("filter-status").value = state.filter.status;
  $("search").value = state.filter.q;
  $("filter-priority").value = state.filter.priority;
  paintChips(summary);
}

function paintChips() {
  const chips = $("chips");
  chips.replaceChildren();
  const entries = [];
  if (state.filter.q) entries.push({key: "q", label: "Search: " + state.filter.q});
  if (state.filter.age) entries.push({key: "age", label: "Age: " + state.filter.age + " days"});
  if (state.filter.owner === "none") entries.push({key: "owner", label: "No owner"});
  if (state.filter.due === "past") entries.push({key: "due", label: "Past due"});
  if (state.filter.closedDay) entries.push({key: "closedDay", label: "Closed " + state.filter.closedDay});
  for (const entry of entries) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.append(entry.label);
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "Clear " + entry.label);
    close.addEventListener("click", () => {
      state.filter[entry.key] = "";
      if (entry.key === "age") state.filter.status = "all";
      refresh({drill: false});
    });
    chip.append(close);
    chips.append(chip);
  }
}

/* ---------- filter actions ---------- */

function pickBorough(name) {
  state.filter.borough = state.filter.borough === name ? "" : name;
  state.filter.age = "";
  state.filter.owner = "";
  state.filter.due = "";
  state.filter.closedDay = "";
  refresh({drill: true});
}

function pickProblem(name) {
  state.filter.problem = state.filter.problem === name ? "" : name;
  state.filter.age = "";
  state.filter.owner = "";
  state.filter.due = "";
  state.filter.closedDay = "";
  refresh({drill: true});
}

function pickAge(band) {
  state.filter.status = "open";
  state.filter.age = state.filter.age === band ? "" : band;
  refresh({drill: true});
}

function setScopeFilter(changes) {
  Object.assign(state.filter, changes);
  refresh({drill: true});
}

/* ---------- drill ---------- */

function drillLabel() {
  const parts = [];
  if (state.filter.borough) parts.push(state.filter.borough);
  if (state.filter.problem) parts.push(prettyName(state.filter.problem));
  if (state.filter.q) parts.push("“" + state.filter.q + "”");
  if (state.filter.age) parts.push(state.filter.age + " days");
  if (state.filter.owner === "none") parts.push("no owner");
  if (state.filter.due === "past") parts.push("past due");
  if (state.filter.closedDay) parts.push("closed " + state.filter.closedDay);
  if (state.filter.status !== "all") parts.push(state.filter.status + " only");
  return parts.length ? parts.join(" · ") : "All rows";
}

function hideDrill() {
  state.drill = null;
  $("drill").hidden = true;
  $("drill-body").replaceChildren();
}

function caseRow(item, {fromServer}) {
  const row = document.createElement("tr");
  row.className = "case-row";
  row.title = "Open case " + item.key;
  row.addEventListener("click", () => openCase(item.key));
  const keyCell = document.createElement("td");
  const keyButton = document.createElement("button");
  keyButton.type = "button";
  keyButton.className = "case-key";
  keyButton.textContent = item.key;
  keyButton.title = "Open " + item.key + " at the desk";
  keyButton.addEventListener("click", event => {
    event.stopPropagation();
    openCase(item.key);
  });
  keyCell.append(keyButton);

  const problem = document.createElement("td");
  problem.textContent = prettyName(item.problem) || "Not stated";
  if (item.title) {
    const original = document.createElement("span");
    original.className = "case-title";
    original.textContent = item.title;
    const english = document.createElement("span");
    english.className = "case-title-en";
    english.textContent = englishFor(item.title);
    problem.append(original, english);
  }
  const agency = document.createElement("td");
  agency.textContent = item.agency || "—";
  const borough = document.createElement("td");
  borough.textContent = item.borough || "Unknown";
  const opened = document.createElement("td");
  const openedMs = fromServer ? Date.parse(item.opened) : item.opened;
  opened.textContent = formatDay(openedMs);
  const daysCell = document.createElement("td");
  const closedMs = fromServer ? (item.closed ? Date.parse(item.closed) : null) : item.closed;
  const refMs = state.summary?.asOf ? Date.parse(state.summary.asOf) : Date.now();
  if (openedMs && !closedMs) {
    daysCell.textContent = `${Math.max(0, Math.round((refMs - openedMs) / 86400000))} d`;
  } else if (openedMs && closedMs) {
    daysCell.textContent = `${Math.max(0, Math.round((closedMs - openedMs) / 86400000))} d (closed)`;
  } else {
    daysCell.textContent = "—";
  }
  const status = document.createElement("td");
  const tag = document.createElement("span");
  const openNow = fromServer ? item.closed === null : isOpen(item);
  tag.className = "status-tag " + (openNow ? "is-open" : "is-closed");
  tag.textContent = item.status || (openNow ? "Open" : "Closed");
  status.append(tag);

  row.append(keyCell, problem, agency, borough, opened, daysCell, status);
  return row;
}

async function fetchDrillRows(offset) {
  if (state.server) {
    const params = filterParams({limit: PAGE, offset, sort: state.drillSort});
    return fetchJson("/api/cases?" + params);
  }
  let rows = filterCases(state.cases, state.filter);
  rows = rows.sort((left, right) => state.drillSort === "opened_asc"
    ? (left.opened || 0) - (right.opened || 0)
    : (right.opened || 0) - (left.opened || 0));
  return {total: rows.length, rows: rows.slice(offset, offset + PAGE)};
}

async function openDrill(scroll = true) {
  const offset = state.drill ? state.drill.rows.length : 0;
  try {
    const payload = await fetchDrillRows(offset);
    const rows = state.drill ? state.drill.rows.concat(payload.rows) : payload.rows;
    state.drill = {total: payload.total, rows};
    paintDrill();
    if (scroll) {
      $("drill").hidden = false;
      $("drill").scrollIntoView({behavior: "smooth", block: "start"});
    }
  } catch (error) {
    setNotice(error.message + " Still showing the sample file.", true);
  }
}

function paintDrill() {
  if (!state.drill) return;
  const {total, rows} = state.drill;
  $("drill").hidden = false;
  $("drill-meta").textContent = number(total) + " cases · showing " + number(rows.length);
  const body = $("drill-body");
  body.replaceChildren();
  if (!rows.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 7;
    cell.className = "no-data";
    cell.textContent = "No rows match this view.";
    row.append(cell);
    body.append(row);
  } else {
    for (const item of rows) body.append(caseRow(item, {fromServer: state.server}));
  }
  const more = $("drill-more");
  more.hidden = rows.length >= total;
  more.textContent = "Show " + Math.min(PAGE, total - rows.length) + " more of " + number(total);
  $("drill-sub").textContent = drillLabel() + ". Click a key to open that case at the desk.";
}

/* ---------- desk ---------- */

function deskMessage(text, good = false) {
  const line = document.createElement("p");
  line.className = "desk-alert" + (good ? " is-good" : "");
  line.setAttribute("role", good ? "status" : "alert");
  line.textContent = text;
  return line;
}

function field(labelText, input) {
  const wrapper = document.createElement("label");
  wrapper.className = "field";
  wrapper.textContent = labelText;
  wrapper.append(input);
  return wrapper;
}

function textInput(name, {value = "", type = "text", required = false, placeholder = "", maxLength = 120} = {}) {
  const input = document.createElement("input");
  input.name = name;
  input.type = type;
  input.value = value;
  input.required = required;
  input.placeholder = placeholder;
  input.maxLength = maxLength;
  return input;
}

async function api(path, method, body) {
  const response = await fetch(path, {
    method,
    headers: {"Content-Type": "application/json"},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || "The server could not finish that request.");
  return payload;
}

async function openCase(key) {
  state.deskKey = key;
  state.deskNote = null;
  $("desk").hidden = false;
  $("panel-scrim").hidden = false;
  if ($("desk-sub")) $("desk-sub").textContent = state.server ? "Live record with history." : "Read-only from the loaded file.";
  showDeskEmpty("Loading case details…");
  await loadDesk();
}

function closePanel() {
  state.deskKey = null;
  $("desk").hidden = true;
  $("panel-scrim").hidden = true;
}

function panelTriage(key) {
  const asOf = state.summary?.asOf ? Date.parse(state.summary.asOf) : null;
  return asOf ? triageCases(state.cases, asOf).get(key) || null : null;
}

function repeatPeers(item) {
  if (!item) return [];
  return state.cases.filter(other => other.key !== item.key &&
    other.problem === item.problem && other.borough === item.borough &&
    Math.abs(other.opened - item.opened) <= 30 * 86400000)
    .sort((left, right) => (right.opened || 0) - (left.opened || 0))
    .slice(0, 5);
}

function factList(pairs) {
  const dl = document.createElement("dl");
  for (const [label, value] of pairs) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value || "—";
    dl.append(dt, dd);
  }
  return dl;
}

function formatSourceLabel(source) {
  const map = {
    sample: "Sample extract (NYC 311)",
    live: "NYC Open Data (Live)",
    india: "Indian sample (Nagar)",
    upload: "Uploaded CSV",
    submitted: "Citizen submission",
  };
  return map[source] || source || "—";
}

function cdSection(titleText) {
  const section = document.createElement("section");
  section.className = "cd-section";
  const heading = document.createElement("h3");
  heading.className = "cd-section-title";
  heading.textContent = titleText;
  section.append(heading);
  return section;
}

function cdGrid(items) {
  const grid = document.createElement("div");
  grid.className = "cd-grid";
  for (const item of items) {
    if (!item) continue;
    const [label, value, {wide = false, extra = null} = {}] = item;
    const cell = document.createElement("div");
    cell.className = "cd-item" + (wide ? " is-wide" : "");
    const dt = document.createElement("span");
    dt.className = "cd-label";
    dt.textContent = label;
    const dd = document.createElement("span");
    dd.className = "cd-value";
    dd.textContent = value || "—";
    if (extra) dd.append(extra);
    cell.append(dt, dd);
    grid.append(cell);
  }
  return grid;
}

function cdBadge(text, cls = "") {
  const span = document.createElement("span");
  span.className = "cd-badge" + (cls ? " " + cls : "");
  span.textContent = text;
  return span;
}

function buildRelatedSection(item, peers) {
  const section = cdSection("Related complaints");
  if (peers.length) {
    const sub = document.createElement("div");
    sub.className = "cd-subblock";
    sub.append(factList(peers.map(peer => [
      peer.key, formatDay(peer.opened) + " · " + peer.status,
    ])));
    section.append(sub);
  }
  const relatedBtn = document.createElement("button");
  relatedBtn.type = "button";
  relatedBtn.id = "find-related";
  relatedBtn.className = "button button-ghost";
  relatedBtn.textContent = "Find related reports";
  const relatedBox = document.createElement("div");
  relatedBox.className = "related-list";
  relatedBtn.addEventListener("click", async () => {
    relatedBtn.disabled = true;
    relatedBtn.textContent = "Searching city feed…";
    relatedBox.replaceChildren();
    try {
      const hits = await fetchRelatedReports(item.problem, item.borough, item.key);
      if (!hits.length) {
        const empty = document.createElement("p");
        empty.className = "desk-empty";
        empty.textContent = "No other matching reports in the open city feed for this area.";
        relatedBox.append(empty);
      } else {
        for (const hit of hits) {
          const row = document.createElement("div");
          row.className = "related-item";
          const left = document.createElement("span");
          left.textContent = `${hit.key} · ${prettyName(hit.problem)} (${hit.borough})`;
          const right = document.createElement("span");
          right.className = "muted";
          right.textContent = `${hit.status}${hit.opened ? " · " + formatDateTime(hit.opened) : ""}`;
          row.append(left, right);
          relatedBox.append(row);
        }
      }
    } catch (error) {
      const err = document.createElement("p");
      err.className = "desk-empty";
      err.textContent = error.message || "Could not reach the open city feed.";
      relatedBox.append(err);
    } finally {
      relatedBtn.disabled = false;
      relatedBtn.textContent = "Find related reports";
    }
  });
  section.append(relatedBtn, relatedBox);
  return section;
}

function buildCaseDetailsBody(item, {workItems = [], history = [], readOnly = false} = {}) {
  const localMatch = state.cases.find(c => c.key === item.key) || {};
  const merged = {...localMatch, ...item};
  const openedMs = typeof merged.opened === "number" ? merged.opened : (merged.opened ? Date.parse(merged.opened) : null);
  const closedMs = typeof merged.closed === "number" ? merged.closed : (merged.closed ? Date.parse(merged.closed) : null);
  const entry = panelTriage(merged.key);
  const latestWork = workItems[workItems.length - 1] || null;
  const peers = repeatPeers({...merged, opened: openedMs});
  const cityProfile = state.customCity || getCityProfile(merged.source || state.source);

  const shell = document.createElement("div");
  shell.className = "cd-shell";

  // Hero header
  const hero = document.createElement("div");
  hero.className = "cd-hero";
  const heroTop = document.createElement("div");
  heroTop.className = "cd-hero-top";
  const ref = document.createElement("span");
  ref.className = "cd-ref";
  ref.textContent = "Case #" + merged.key;
  const badges = document.createElement("div");
  badges.className = "cd-badges";
  const isClosed = closedMs !== null || String(merged.status || "").toLowerCase() === "closed";
  badges.append(cdBadge(merged.status || (isClosed ? "Closed" : "Open"), isClosed ? "is-closed" : "is-open"));
  if (entry && entry.priority) {
    const pCls = entry.priority === "High" ? "is-high" : entry.priority === "Medium" ? "is-medium" : "is-low";
    badges.append(cdBadge(entry.priority + " priority", pCls));
  }
  heroTop.append(ref, badges);
  const titleEl = document.createElement("h3");
  titleEl.className = "cd-title";
  titleEl.textContent = merged.title || prettyName(merged.problem);
  hero.append(heroTop, titleEl);
  shell.append(hero);

  // 1. Case Overview
  const overview = cdSection("Case Overview");
  overview.append(cdGrid([
    ["Case reference ID", merged.key],
    ["Complaint title", merged.title || prettyName(merged.problem)],
    ["Current status", merged.status || (isClosed ? "Closed" : "Open")],
    ["Priority level", entry ? `${entry.priority} (${entry.reason})` : "—"],
    ["Complaint category", prettyName(merged.problem)],
    ["Assigned department", merged.agency || "Not stated"],
  ]));
  shell.append(overview);

  // 2. Complaint Information
  const info = cdSection("Complaint Information");
  let lastUpdatedMs = null;
  if (history.length && history[0].at) lastUpdatedMs = Date.parse(history[0].at);
  else if (latestWork?.closed_at) lastUpdatedMs = Date.parse(latestWork.closed_at);
  else if (closedMs) lastUpdatedMs = closedMs;

  const ageDays = entry
    ? Math.round(entry.ageDays) + " days"
    : (openedMs ? Math.max(0, Math.round(((closedMs || Date.now()) - openedMs) / 86400000)) + " days" : "—");

  const descExtra = merged.title && englishFor(merged.title)
    ? (() => {
        const s = document.createElement("span");
        s.className = "case-title-en";
        s.textContent = englishFor(merged.title);
        return s;
      })()
    : null;

  info.append(cdGrid([
    merged.title ? ["Complete description", merged.title, {wide: true, extra: descExtra}] : null,
    ["Reported date & time", formatDateTime(openedMs)],
    lastUpdatedMs ? ["Last updated", formatDateTime(lastUpdatedMs)] : null,
    ["Complaint age", ageDays],
    ["Complaint source", formatSourceLabel(merged.source || state.source)],
  ]));
  shell.append(info);

  // 3. Location Details
  const loc = cdSection("Location Details");
  const hasCoords = Number.isFinite(merged.latitude) && Number.isFinite(merged.longitude);
  loc.append(cdGrid([
    ["City", cityProfile.name],
    ["Borough / ward", merged.borough || "Unknown"],
    merged.address ? ["Street address", merged.address] : null,
    merged.zip ? ["ZIP / postal code", merged.zip] : null,
    hasCoords ? ["Coordinates", `${merged.latitude.toFixed(5)}, ${merged.longitude.toFixed(5)}`] : null,
  ]));
  shell.append(loc);

  // 4. Supporting Evidence
  const evidence = cdSection("Supporting Evidence");
  const photoUrl = merged.photo || submittedPhotos.get(merged.key);
  const allProofs = workItems.flatMap(w => (w.proofs || []).map(p => ({...p, workState: w.state})));
  if (photoUrl) {
    const img = document.createElement("img");
    img.className = "cd-photo";
    img.src = photoUrl;
    img.alt = "Complaint photograph for case " + merged.key;
    evidence.append(img);
  }
  if (allProofs.length) {
    const evList = document.createElement("div");
    evList.className = "cd-evidence-list";
    for (const p of allProofs) {
      const note = document.createElement("p");
      note.className = "proof";
      note.textContent = p.note;
      const by = document.createElement("small");
      by.textContent = `${p.workState === "closed" ? "Resolution note" : "Attached evidence"} · ${p.by || "—"} · ${p.at ? formatDateTime(Date.parse(p.at)) : ""}`;
      note.append(by);
      evList.append(note);
    }
    evidence.append(evList);
  }
  if (!photoUrl && !allProofs.length) {
    const emptyEv = document.createElement("p");
    emptyEv.className = "desk-empty";
    emptyEv.textContent = "No supporting evidence attached yet.";
    evidence.append(emptyEv);
  }
  shell.append(evidence);

  // 5. Case Management
  const mgmt = cdSection("Case Management");
  const progressText = latestWork
    ? latestWork.state.replaceAll("_", " ") + (latestWork.due ? " (due " + String(latestWork.due).slice(0, 10) + ")" : "")
    : (isClosed ? "Closed" : "Awaiting assignment");
  const resolutionNotes = allProofs.length ? allProofs.map(p => p.note).join(" · ") : null;

  mgmt.append(cdGrid([
    ["Assigned officer", latestWork?.owner || "Unassigned"],
    ["Current progress", progressText],
    resolutionNotes ? ["Resolution notes", resolutionNotes, {wide: true}] : null,
  ]));

  if (state.deskNote) mgmt.append(deskMessage(state.deskNote.text, state.deskNote.good));

  const explainBtn = document.createElement("button");
  explainBtn.type = "button";
  explainBtn.className = "button button-ghost explain-toggle";
  explainBtn.textContent = "Explain this case";
  const explainBox = document.createElement("div");
  explainBox.className = "case-explain";
  explainBox.hidden = true;
  explainBtn.addEventListener("click", () => {
    if (explainBox.hidden) {
      const lines = explainCase({...merged, opened: openedMs, closed: closedMs}, entry, {
        owner: latestWork?.owner || null,
        due: latestWork?.due || entry?.due || null,
      });
      explainBox.replaceChildren();
      for (const line of lines) {
        const p = document.createElement("p");
        p.className = "explain-line";
        const mark = document.createElement("span");
        mark.className = "explain-mark";
        mark.textContent = "\u2022";
        p.append(mark, document.createTextNode(" " + line));
        explainBox.append(p);
      }
      explainBox.hidden = false;
      explainBtn.textContent = "Hide explanation";
    } else {
      explainBox.hidden = true;
      explainBtn.textContent = "Explain this case";
    }
  });
  mgmt.append(explainBtn, explainBox);

  if (readOnly) {
    const offline = document.createElement("p");
    offline.className = "desk-empty";
    offline.textContent = "Demo workspace mode: assignments, completion proof, and case closure update this session live.";
    mgmt.append(offline);
  }
  {
    if (workItems.length) {
      const list = document.createElement("div");
      list.className = "work-list";
      for (const work of workItems) list.append(workCard(work, {readOnly, caseKey: merged.key}));
      mgmt.append(list);
    }

    const takeSection = document.createElement("div");
    takeSection.className = "cd-subblock";
    const takeTitle = document.createElement("h4");
    takeTitle.className = "cd-label";
    takeTitle.textContent = "Assign to officer, crew, or contractor";
    const form = document.createElement("form");
    form.className = "desk-form";
    const owner = document.createElement("input");
    owner.name = "owner";
    owner.required = true;
    owner.placeholder = "Officer or contractor name";
    owner.setAttribute("list", "demo-roster-list");
    const rosterList = document.createElement("datalist");
    rosterList.id = "demo-roster-list";
    for (const r of ROSTER) rosterList.append(new Option(r, r));
    const due = textInput("due", {type: "date"});
    const openedBy = textInput("opened_by", {value: "Desk officer"});
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "button button-solid";
    submit.textContent = "Assign work";
    form.append(rosterList, field("Worker / Contractor", owner), field("Due date", due), field("Assigned by", openedBy), submit);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      submit.disabled = true;
      const ownerVal = owner.value.trim();
      const dueVal = due.value || null;
      const byVal = openedBy.value.trim() || "Desk officer";
      try {
        if (readOnly) {
          const list = demoWorkItems.get(merged.key) || [];
          const newItem = {id: demoWorkIdSeq++, case_key: merged.key, owner: ownerVal, state: "open", due: dueVal, opened_by: byVal, proofs: []};
          list.push(newItem);
          demoWorkItems.set(merged.key, list);
          const hist = demoHistory.get(merged.key) || [];
          hist.push({action: "work_item_opened", old_state: null, new_state: "open", note: `Assigned to ${ownerVal}${dueVal ? `, due ${dueVal}` : ""}`, by: byVal, at: new Date().toISOString()});
          demoHistory.set(merged.key, hist);
          const idx = state.cases.findIndex(c => c.key === merged.key);
          if (idx >= 0) state.cases[idx] = {...state.cases[idx], owner: ownerVal};
        } else {
          await api("/api/work-items", "POST", {
            case_key: merged.key,
            owner: ownerVal,
            due: dueVal,
            opened_by: byVal,
          });
        }
        state.deskNote = {text: `Assigned to ${ownerVal}. Add completion proof when work finishes.`, good: true};
        await loadDesk();
        await refresh({drill: false, reset: false});
      } catch (error) {
        state.deskNote = {text: error.message, good: false};
        await loadDesk();
      }
    });
    takeSection.append(takeTitle, form);
    mgmt.append(takeSection);

    if (latestWork) {
      const manage = document.createElement("div");
      manage.className = "cd-subblock";
      const reassign = document.createElement("form");
      reassign.className = "desk-form";
      const roster = document.createElement("select");
      roster.name = "owner";
      for (const name of ROSTER) roster.add(new Option(name, name));
      roster.value = ROSTER.includes(latestWork.owner) ? latestWork.owner : ROSTER[0];
      const assign = document.createElement("button");
      assign.type = "submit";
      assign.className = "button button-ghost";
      assign.textContent = "Reassign";
      reassign.append(field("Worker / Contractor", roster), assign);
      reassign.addEventListener("submit", async event => {
        event.preventDefault();
        assign.disabled = true;
        try {
          if (readOnly) {
            const prev = latestWork.owner;
            latestWork.owner = roster.value;
            const hist = demoHistory.get(merged.key) || [];
            hist.push({action: "work_item_updated", old_state: latestWork.state, new_state: latestWork.state, note: `Reassigned from ${prev} to ${roster.value}`, by: "Desk officer", at: new Date().toISOString()});
            demoHistory.set(merged.key, hist);
          } else {
            await api("/api/work-items/" + latestWork.id, "PATCH", {
              owner: roster.value,
              by: "Desk officer",
              note: "Reassigned to " + roster.value,
            });
          }
          state.deskNote = {text: "Assigned worker changed to " + roster.value + ".", good: true};
          toast("Worker reassigned");
          await loadDesk();
          await refresh({drill: false, reset: false});
        } catch (error) {
          state.deskNote = {text: error.message, good: false};
          await loadDesk();
        }
      });

      const noteForm = document.createElement("form");
      noteForm.className = "desk-form wide";
      const noteInput = textInput("note", {required: true, maxLength: 2000, placeholder: "Add a case update note"});
      const noteBy = textInput("by", {value: "Desk officer"});
      const noteSave = document.createElement("button");
      noteSave.type = "submit";
      noteSave.className = "button button-ghost";
      noteSave.textContent = "Save note";
      noteForm.append(field("Note", noteInput), field("By", noteBy), noteSave);
      noteForm.addEventListener("submit", async event => {
        event.preventDefault();
        noteSave.disabled = true;
        try {
          if (readOnly) {
            const hist = demoHistory.get(merged.key) || [];
            hist.push({action: "note_added", note: noteInput.value.trim(), by: noteBy.value.trim() || "Desk officer", at: new Date().toISOString()});
            demoHistory.set(merged.key, hist);
          } else {
            await api("/api/cases/" + encodeURIComponent(merged.key) + "/note", "POST", {
              note: noteInput.value.trim(),
              by: noteBy.value.trim() || "Desk officer",
            });
          }
          state.deskNote = {text: "Note saved on " + merged.key + ".", good: true};
          toast("Note saved");
          await loadDesk();
        } catch (error) {
          state.deskNote = {text: error.message, good: false};
          await loadDesk();
        }
      });

      manage.append(reassign, noteForm);
      mgmt.append(manage);
    }
  }
  shell.append(mgmt);

  // Related complaints
  shell.append(buildRelatedSection({...merged, opened: openedMs}, peers));

  // Case activity timeline
  const timelineSec = cdSection("Case activity timeline");
  if (history.length) {
    const list = document.createElement("div");
    list.className = "history-list";
    for (const h of [...history].reverse()) {
      const row = document.createElement("div");
      row.className = "history-row";
      const time = document.createElement("time");
      time.textContent = h.at ? formatDateTime(Date.parse(h.at)) : "";
      const text = document.createElement("div");
      const action = document.createElement("span");
      action.className = "history-action";
      action.textContent = h.action.replaceAll("_", " ");
      text.append(action);
      if (h.old_state || h.new_state) {
        text.append(" · " + (h.old_state || "none") + " to " + (h.new_state || "none"));
      }
      if (h.note) text.append(" · " + h.note);
      if (h.by) text.append(" · " + h.by);
      row.append(time, text);
      list.append(row);
    }
    timelineSec.append(list);
  } else {
    const timeline = [["Reported", formatDateTime(openedMs)]];
    if (closedMs) timeline.push(["Closed", formatDateTime(closedMs)]);
    timelineSec.append(factList(timeline));
  }
  shell.append(timelineSec);

  return shell;
}

function paintReadOnly(key) {
  const item = state.cases.find(entry => entry.key === key);
  const body = deskBody();
  if (!item) {
    showDeskEmpty("That case is not in the loaded file.");
    return;
  }
  body.append(buildCaseDetailsBody(item, {
    workItems: demoWorkItems.get(key) || [],
    history: demoHistory.get(key) || [],
    readOnly: true,
  }));
}

function deskBody() {
  const body = $("desk-body");
  body.replaceChildren();
  return body;
}

function showDeskEmpty(message) {
  const line = document.createElement("p");
  line.className = "desk-empty";
  line.textContent = message;
  deskBody().append(line);
}

async function loadDesk() {
  const key = state.deskKey;
  $("desk-meta").textContent = key ? "Case " + key : "";
  if (!key) {
    $("desk").hidden = true;
    return;
  }
  if (!state.server) {
    paintReadOnly(key);
    return;
  }
  try {
    const payload = await fetchJson("/api/cases/" + encodeURIComponent(key));
    paintDesk(payload);
  } catch (error) {
    // A live-feed or uploaded case may not exist in the local operations
    // database. Its currently loaded record is still safe to inspect.
    if (state.cases.some(item => item.key === key)) {
      if ($("desk-sub")) $("desk-sub").textContent = "Details from the current loaded dataset.";
      paintReadOnly(key);
      return;
    }
    showDeskEmpty(error.message);
  }
}

function paintDesk(payload) {
  const body = $("desk-body");
  body.replaceChildren();
  body.append(buildCaseDetailsBody(payload.case, {
    workItems: payload.workItems || [],
    history: payload.history || [],
    readOnly: false,
  }));
}

function workCard(work, {readOnly = false, caseKey = ""} = {}) {
  const card = document.createElement("article");
  card.className = "work-item";

  const head = document.createElement("div");
  head.className = "work-head";
  const owner = document.createElement("span");
  owner.className = "work-owner";
  owner.textContent = work.owner || "No owner";
  const meta = document.createElement("span");
  meta.className = "work-meta";
  meta.textContent = [
    work.state.replaceAll("_", " "),
    work.due ? "due " + work.due.slice(0, 10) : "no due date",
    "opened by " + (work.opened_by || "—"),
  ].join(" · ");
  head.append(owner, meta);
  card.append(head);

  if (work.proofs && work.proofs.length) {
    const proofs = document.createElement("div");
    proofs.className = "proofs";
    for (const proof of work.proofs) {
      const note = document.createElement("p");
      note.className = "proof";
      note.textContent = proof.note;
      const by = document.createElement("small");
      by.textContent = (proof.by || "—") + " · " +
        (proof.at ? formatDateTime(Date.parse(proof.at)) : "");
      note.append(by);
      proofs.append(note);
    }
    card.append(proofs);
  }

  const actions = document.createElement("div");
  actions.className = "work-actions";

  const proofForm = document.createElement("form");
  proofForm.className = "desk-form wide";
  const note = textInput("note", {required: true, maxLength: 2000, placeholder: "Completion proof note: what was repaired/verified?"});
  const by = textInput("by", {value: "Desk officer"});
  const add = document.createElement("button");
  add.type = "submit";
  add.className = "button button-ghost";
  add.textContent = "Add completion proof";
  proofForm.append(field("Completion proof", note), field("By", by), add);
  proofForm.addEventListener("submit", async event => {
    event.preventDefault();
    add.disabled = true;
    try {
      if (readOnly) {
        work.proofs = work.proofs || [];
        const proofNote = note.value.trim();
        const proofBy = by.value.trim() || "Desk officer";
        work.proofs.push({note: proofNote, by: proofBy, at: new Date().toISOString()});
        work.state = "in_progress";
        const hist = demoHistory.get(caseKey) || [];
        hist.push({action: "proof_added", old_state: "open", new_state: "in_progress", note: proofNote, by: proofBy, at: new Date().toISOString()});
        demoHistory.set(caseKey, hist);
      } else {
        await api("/api/work-items/" + work.id + "/proof", "POST", {
          note: note.value.trim(),
          by: by.value.trim() || "Desk officer",
        });
      }
      state.deskNote = {text: "Completion proof saved on work item " + work.id + ".", good: true};
      await loadDesk();
    } catch (error) {
      state.deskNote = {text: error.message, good: false};
      await loadDesk();
    }
  });
  actions.append(proofForm);

  if (work.state !== "closed") {
    const close = document.createElement("button");
    close.type = "button";
    close.className = "button button-solid";
    close.textContent = "Verify & close case";
    close.title = "Closing needs a proof note (what you did or verified).";
    close.addEventListener("click", async () => {
      close.disabled = true;
      try {
        if (readOnly) {
          if (!work.proofs || !work.proofs.length) {
            throw new Error("Add a completion proof note before verifying and closing this case.");
          }
          work.state = "closed";
          work.closed_at = new Date().toISOString();
          const idx = state.cases.findIndex(c => c.key === caseKey);
          if (idx >= 0) {
            state.cases[idx] = {...state.cases[idx], status: "Closed", closed: Date.now()};
          }
          const hist = demoHistory.get(caseKey) || [];
          hist.push({action: "closed", old_state: "in_progress", new_state: "closed", note: "Verified and closed", by: by.value.trim() || "Desk officer", at: work.closed_at});
          demoHistory.set(caseKey, hist);
        } else {
          await api("/api/work-items/" + work.id + "/close", "POST", {
            by: by.value.trim() || "Desk officer",
          });
          const idx = state.cases.findIndex(c => c.key === caseKey);
          if (idx >= 0) state.cases[idx] = {...state.cases[idx], status: "Closed", closed: Date.now()};
        }
        state.deskNote = {text: "Completion verified and case closed.", good: true};
        toast("Case verified & closed");
        await loadDesk();
        await refresh({drill: false, reset: false});
      } catch (error) {
        state.deskNote = {text: error.message, good: false};
        await loadDesk();
      }
    });
    actions.append(close);
  } else {
    const closed = document.createElement("span");
    closed.className = "form-note";
    closed.textContent = "Verified & closed" + (work.closed_at ? " on " + formatDateTime(Date.parse(work.closed_at)) : "");
    actions.append(closed);
  }

  card.append(actions);
  return card;
}

/* ---------- ask box ---------- */

function analyticsForAsk(summary) {
  return {
    referenceDay: summary.referenceDay,
    totals: summary.totals,
    insights: {pastDue: summary.insights?.pastDue},
    byBorough: summary.byBorough,
    byProblem: summary.byProblem,
    byAge: summary.byAge,
    byTrend: summary.byTrend,
  };
}

async function askQuestion(text) {
  const question = String(text || "").trim();
  if (!question) return;
  const summary = state.summary || buildSummary(state.cases, state.filter);
  const fallback = answerQuestion({
    cases: state.cases,
    summary,
    question,
  });
  const requestId = ++askRequestId;
  state.askRows = fallback.rows;
  $("ask-lead").textContent = fallback.lead;
  $("ask-detail").textContent = "Checking the current aggregate data…";
  $("ask-answer").hidden = false;
  $("ask-rows").hidden = !fallback.rows;
  try {
    const response = await fetch("/api/ask-analytics", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({question, analytics: analyticsForAsk(summary)}),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body?.answer) throw new Error(body.error || "AI answers are unavailable.");
    if (requestId !== askRequestId) return;
    $("ask-lead").textContent = body.answer.lead;
    $("ask-detail").textContent = body.answer.detail || "";
  } catch {
    if (requestId !== askRequestId) return;
    $("ask-detail").textContent = fallback.detail || "Answered from the current dashboard calculation.";
  }
}

/* ---------- live feed ---------- */

let lastSyncSeen = null;

function formatSyncTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], {hour: "2-digit", minute: "2-digit", hour12: false});
}

function updateSyncBadge(status) {
  const el = $("sync-status");
  if (!el || !status) return;
  if (status.lastUpdatedAt) {
    el.textContent = "Last updated at " + formatSyncTime(status.lastUpdatedAt);
  } else if (status.lastError) {
    el.textContent = "Update unavailable";
  }
}

async function runSync(manual = false) {
  const btn = $("sync-now");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Updating…";
  }
  try {
    const res = await fetch("/api/sync", {method: "POST"});
    const data = await res.json().catch(() => ({}));
    updateSyncBadge(data);
    if (!res.ok || !data.ok) {
      if (manual) setNotice(data.error || "Could not reach live city feed. Existing data preserved.", true);
      return;
    }
    if (data.lastUpdatedAt && data.lastUpdatedAt !== lastSyncSeen) {
      lastSyncSeen = data.lastUpdatedAt;
      if (state.server) await loadServerData();
      else if (state.source === "live") {
        const rows = await fetchLive(fetch, LIVE_TIMEOUT_MS, 5000);
        setCases(rows, "live", "Live feed");
      }
    }
    if (manual) {
      setNotice(data.added ? `Added ${data.added} new records.` : "Feed checked; up to date.");
    }
  } catch {
    if (manual) setNotice("Could not reach live city feed. Existing data preserved.", true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Update now";
    }
  }
}

async function pollSyncStatus() {
  try {
    const res = await fetch("/api/sync/status");
    if (!res.ok) return;
    const status = await res.json();
    updateSyncBadge(status);
    if (status.lastUpdatedAt && status.lastUpdatedAt !== lastSyncSeen) {
      const initial = lastSyncSeen === null;
      lastSyncSeen = status.lastUpdatedAt;
      if (!initial && state.server) await loadServerData();
    }
  } catch { /* ignore transient poll errors */ }
}

async function loadLive() {
  const button = $("live-button");
  if (state.source === "live") {
    if (state.sampleCases) {
      setCases(state.sampleCases, "sample", "Sample file");
    } else {
      await loadSample();
    }
    setNotice("Back on the sample file.");
    await checkServer();
    return;
  }
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "Loading live feed…";
  setNotice("Asking the live city feed for the newest requests. The sample stays on screen.");
  try {
    const rows = await fetchLive(fetch, LIVE_TIMEOUT_MS, 5000);
    state.server = false;
    state.deskKey = null;
    setCases(rows, "live", "Live feed");
    setNotice("Live feed loaded at " + new Date().toLocaleTimeString("en-US") +
      ". The desk stays on the sample database.");
    button.textContent = "Back to sample";
  } catch (error) {
    setNotice(error.message + " The sample file stays on screen.", true);
    button.textContent = label;
  } finally {
    button.disabled = false;
  }
}

/* ---------- wiring ---------- */

function clearFilters() {
  state.filter = cleanFilter({status: "all"});
  state.drillSort = "opened_desc";
  hideDrill();
  closePanel();
  $("ask-answer").hidden = true;
  refresh({drill: false});
  toast("Filters cleared");
}

function exportRows() {
  const rows = filterCases(state.cases, state.filter);
  const blob = new Blob([rowsToCsv(rows)], {type: "text/csv;charset=utf-8"});
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "hotspot-311-rows.csv";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("Export started — " + rows.length + " rows.");
}

function clearAdvanced() {
  state.filter.age = "";
  state.filter.owner = "";
  state.filter.due = "";
  state.filter.closedDay = "";
}

function wire() {
  $("filter-borough").addEventListener("change", event => {
    state.filter.borough = event.target.value;
    clearAdvanced();
    state.drillSort = "opened_desc";
    refresh();
  });
  $("filter-problem").addEventListener("change", event => {
    state.filter.problem = event.target.value;
    clearAdvanced();
    state.drillSort = "opened_desc";
    refresh();
  });
  $("filter-status").addEventListener("change", event => {
    state.filter.status = event.target.value;
    refresh();
  });
  $("clear-filters").addEventListener("click", clearFilters);
  $("search-form").addEventListener("submit", event => {
    event.preventDefault();
    state.filter.q = $("search").value.trim();
    refresh({drill: true});
  });
  $("search").addEventListener("input", event => {
    if (!event.target.value && state.filter.q) {
      state.filter.q = "";
      refresh({drill: Boolean(state.drill) && !$("drill").hidden});
    }
  });
  $("live-button").addEventListener("click", loadLive);
  $("india-button").addEventListener("click", loadIndia);
  if ($("sync-now")) {
    $("sync-now").addEventListener("click", () => runSync(true));
  }
  // Photo-first submit state
  const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
  let submitPhotoBase64 = null;
  let submitPhotoMime = null;
  let submitPhotoUrl = null;
  let submitPhotoDataUrl = null;
  let submitPoint = null; // {lat, lon}
  let submitBorough = "";
  let submitIdempotencyKey = "";

  function revokePhotoUrl() {
    if (submitPhotoUrl) {
      URL.revokeObjectURL(submitPhotoUrl);
      submitPhotoUrl = null;
    }
  }

  function resetPhotoUI() {
    revokePhotoUrl();
    if ($("submit-photo")) $("submit-photo").value = "";
    if ($("submit-photo-preview")) {
      $("submit-photo-preview").removeAttribute("src");
      $("submit-photo-preview").hidden = true;
    }
    if ($("submit-preview-wrap")) $("submit-preview-wrap").hidden = true;
    if ($("submit-dropzone")) $("submit-dropzone").hidden = false;
    if ($("submit-photo-remove")) $("submit-photo-remove").hidden = true;
    submitPhotoBase64 = null;
    submitPhotoMime = null;
    submitPhotoDataUrl = null;
  }

  function boroughFromPoint(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (lat < 40.47 || lat > 40.95 || lon < -74.28 || lon > -73.68) return null;
    if (lat >= 40.78 && lat <= 40.92 && lon >= -73.94 && lon <= -73.75) return "Bronx";
    if (lat >= 40.57 && lat <= 40.74 && lon >= -74.05 && lon <= -73.83) return "Staten Island";
    if (lat >= 40.57 && lat <= 40.73 && lon >= -74.05 && lon <= -73.70 && lon > -73.90) return "Brooklyn";
    if (lat >= 40.50 && lat <= 40.80 && lon >= -73.98 && lon <= -73.70) return "Queens";
    if (lat >= 40.70 && lat <= 40.88 && lon >= -74.02 && lon <= -73.90) return "Manhattan";
    return "Manhattan";
  }

  function updatePlaceText() {
    const el = $("submit-place-text");
    if (!el) return;
    if (!submitPoint && !submitBorough) {
      el.textContent = "Click map or pick a borough";
      return;
    }
    if (submitPoint) {
      el.textContent = `${submitBorough || "NYC"}, near ${submitPoint.lat.toFixed(4)}, ${submitPoint.lon.toFixed(4)}`;
    } else {
      el.textContent = `Selected: ${submitBorough}`;
    }
  }

  function setPinLocation(lat, lon) {
    const detected = boroughFromPoint(lat, lon);
    const placeErr = $("submit-place-error");
    if (!detected) {
      if (placeErr) {
        placeErr.textContent = "Selected location is outside the supported NYC service area. Pick a point inside NYC or select a borough below.";
        placeErr.hidden = false;
      }
      return false;
    }
    if (placeErr) placeErr.hidden = true;
    submitPoint = {lat, lon};
    submitBorough = detected;
    updatePlaceText();
    document.querySelectorAll("#submit-areas button").forEach(b => b.classList.toggle("is-selected", b.textContent === submitBorough));
    if (submitMap && typeof maplibregl !== "undefined") {
      if (submitMarker) {
        submitMarker.setLngLat([lon, lat]);
      } else {
        submitMarker = new maplibregl.Marker({color: "#f59e0b", draggable: true})
          .setLngLat([lon, lat])
          .addTo(submitMap);
        submitMarker.on("dragend", () => {
          const pos = submitMarker.getLngLat();
          if (!setPinLocation(pos.lat, pos.lng) && submitPoint) {
            submitMarker.setLngLat([submitPoint.lon, submitPoint.lat]);
          }
        });
      }
    }
    return true;
  }

  function populateTypeButtons() {
    const container = $("submit-type-buttons");
    if (!container || container.children.length) return;
    const types = ["WATER LEAK", "Street Condition", "Noise", "Graffiti", "Illegal Dumping", "Rodent", "HEAT/HOT WATER", "PLUMBING", "Street Light Condition", "Dirty Condition", "other"];
    for (const t of types) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "button";
      btn.textContent = t;
      btn.addEventListener("click", () => {
        btn.parentElement.querySelectorAll(".button").forEach(b => b.classList.remove("is-selected"));
        btn.classList.add("is-selected");
        container.dataset.chosen = t;
      });
      container.append(btn);
    }
  }
  window.populateSubmitTypes = populateTypeButtons;

  if ($("submit-photo")) {
    $("submit-photo").addEventListener("change", event => {
      const file = event.target.files && event.target.files[0];
      const err = $("submit-photo-error");
      const preview = $("submit-photo-preview");
      const previewWrap = $("submit-preview-wrap");
      const dropzone = $("submit-dropzone");
      const remove = $("submit-photo-remove");
      err.hidden = true;
      if (!file) {
        resetPhotoUI();
        return;
      }
      if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
        resetPhotoUI();
        err.textContent = "Unsupported format. Please upload a JPG, PNG, or WebP image.";
        err.hidden = false;
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        resetPhotoUI();
        err.textContent = "The photo is over the 5 MB limit.";
        err.hidden = false;
        return;
      }
      revokePhotoUrl();
      const objectUrl = URL.createObjectURL(file);
      submitPhotoUrl = objectUrl;
      preview.onload = () => {
        preview.hidden = false;
        if (previewWrap) previewWrap.hidden = false;
        if (dropzone) dropzone.hidden = true;
        if (remove) remove.hidden = false;
      };
      preview.onerror = () => {
        resetPhotoUI();
        err.textContent = "Could not load that image file. Please try another photo.";
        err.hidden = false;
      };
      preview.src = objectUrl;

      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
        submitPhotoMime = match ? match[1] : file.type;
        submitPhotoBase64 = match ? match[2] : null;
        submitPhotoDataUrl = dataUrl;
        submitIdempotencyKey = "";
      };
      reader.readAsDataURL(file);
    });
    $("submit-photo-replace")?.addEventListener("click", () => {
      $("submit-photo")?.click();
    });
    $("submit-photo-remove")?.addEventListener("click", () => {
      resetPhotoUI();
      if ($("submit-photo-error")) $("submit-photo-error").hidden = true;
    });
  }

  if ($("submit-locate")) {
    $("submit-locate").addEventListener("click", () => {
      const placeErr = $("submit-place-error");
      if (placeErr) placeErr.hidden = true;
      if (!navigator.geolocation) {
        if (placeErr) {
          placeErr.textContent = "Geolocation is not supported in this browser. Select a point on the map or pick a borough.";
          placeErr.hidden = false;
        }
        return;
      }
      const locateBtn = $("submit-locate");
      locateBtn.disabled = true;
      locateBtn.textContent = "Locating…";
      navigator.geolocation.getCurrentPosition(pos => {
        locateBtn.disabled = false;
        locateBtn.textContent = "Use my location";
        if (setPinLocation(pos.coords.latitude, pos.coords.longitude) && submitMap) {
          submitMap.flyTo({center: [pos.coords.longitude, pos.coords.latitude], zoom: 13});
        }
      }, error => {
        locateBtn.disabled = false;
        locateBtn.textContent = "Use my location";
        if (placeErr) {
          placeErr.textContent = error.code === 1
            ? "Location permission denied. Click the map or pick a borough below."
            : "Could not determine your GPS location. Click the map or pick a borough below.";
          placeErr.hidden = false;
        }
      }, {timeout: 8000, maximumAge: 60_000});
    });
  }

  // small map
  let submitMap = null;
  let submitMarker = null;
  let submitMapTimer = null;
  function buildSubmitMap() {
    const el = $("submit-map");
    const mapErr = $("submit-map-error");
    if (!el || submitMap) return;
    if (el.clientWidth === 0 || el.clientHeight === 0) {
      requestAnimationFrame(ensureSubmitMap);
      return;
    }
    if (typeof maplibregl === "undefined") {
      setTimeout(ensureSubmitMap, 250);
      return;
    }
    if (mapErr) mapErr.hidden = true;
    let tilesReady = false;
    try {
      submitMap = new maplibregl.Map({
        container: el,
        style: {
          version: 8,
          sources: {
            basemap: {
              type: "raster",
              tiles: [
              "https://a.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png",
              "https://b.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png",
              "https://c.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png",
            ],
              tileSize: 256,
              attribution: "© OpenStreetMap contributors · Tiles style by HOT",
            },
          },
          layers: [{id: "basemap", type: "raster", source: "basemap"}],
        },
        center: [-73.99, 40.73],
        zoom: 11,
      });
      submitMap.addControl(new maplibregl.NavigationControl({showCompass: false}), "top-right");
      clearTimeout(submitMapTimer);
      submitMapTimer = setTimeout(() => {
        if (!tilesReady && mapErr) mapErr.hidden = false;
      }, 3500);
      submitMap.on("sourcedata", e => {
        if (e.sourceId === "basemap" && e.isSourceLoaded) {
          tilesReady = true;
          clearTimeout(submitMapTimer);
          if (mapErr) mapErr.hidden = true;
        }
      });
      submitMap.on("load", () => {
        tilesReady = true;
        clearTimeout(submitMapTimer);
        if (mapErr) mapErr.hidden = true;
        try { submitMap.resize(); } catch (e) {}
      });
      submitMap.on("error", () => {
        if (!tilesReady && mapErr) mapErr.hidden = false;
      });
      submitMap.on("click", e => {
        setPinLocation(e.lngLat.lat, e.lngLat.lng);
      });
    } catch {
      if (mapErr) mapErr.hidden = false;
    }
  }
  function ensureSubmitMap() {
    if (submitMap) {
      requestAnimationFrame(() => { try { submitMap.resize(); } catch (e) {} });
      return;
    }
    buildSubmitMap();
  }
  window.ensureSubmitMap = ensureSubmitMap;

  $("submit-map-retry")?.addEventListener("click", () => {
    if (submitMap) {
      try { submitMap.remove(); } catch (e) {}
      submitMap = null;
      submitMarker = null;
    }
    buildSubmitMap();
  });

  function populateSubmitAreas() {
    const list = $("submit-areas");
    if (!list || list.children.length) return;
    const areas = [...new Set((state.cases || []).map(item => item.borough).filter(b => b && b !== "Unknown"))];
    for (const area of areas) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = area;
      button.addEventListener("click", () => {
        submitBorough = area;
        submitPoint = null;
        if (submitMarker) { submitMarker.remove(); submitMarker = null; }
        if ($("submit-place-error")) $("submit-place-error").hidden = true;
        list.querySelectorAll("button").forEach(b => b.classList.remove("is-selected"));
        button.classList.add("is-selected");
        updatePlaceText();
      });
      item.append(button);
      list.append(item);
    }
  }
  window.populateSubmitAreas = populateSubmitAreas;

  if ($("submit-form")) {
    $("submit-form").addEventListener("submit", async event => {
      event.preventDefault();
      const feedback = $("submit-feedback");
      const topError = $("submit-top-error");
      const btn = $("submit-btn");
      const description = $("submit-description").value.trim();

      const showFeedback = (msg, isError = false) => {
        feedback.textContent = msg;
        feedback.classList.toggle("is-error", isError);
        feedback.hidden = false;
      };
      const showError = (msg) => {
        topError.textContent = msg;
        topError.hidden = false;
      };
      topError.hidden = true;
      feedback.hidden = true;

      if (!submitPhotoBase64) {
        showError("Please upload a photo of the issue.");
        return;
      }
      if (!submitBorough) {
        showError("Please select a valid location on the map or pick a borough.");
        return;
      }

      const problem = $("submit-type-buttons")?.dataset?.chosen || "";
      if (!problem) {
        showError("Please select a complaint category.");
        return;
      }
      const finalDescription = description || `${problem} reported in ${submitBorough}`;
      if (finalDescription.length > 1000) {
        showError("Keep the description under 1000 characters.");
        return;
      }
      if (!submitIdempotencyKey) {
        submitIdempotencyKey = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      }

      btn.disabled = true;
      btn.textContent = "Submitting…";
      try {
        let photoPayload = submitPhotoDataUrl && submitPhotoDataUrl.length <= 2_000_000 ? submitPhotoDataUrl : null;
        if (!photoPayload && $("submit-photo-preview")?.naturalWidth) {
          try {
            const img = $("submit-photo-preview");
            const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
            canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
            photoPayload = canvas.toDataURL("image/jpeg", 0.8);
          } catch { photoPayload = null; }
        }
        const result = await api("/api/complaints", "POST", {
          borough: submitBorough,
          problem,
          description: finalDescription,
          idempotencyKey: submitIdempotencyKey,
          photo: photoPayload,
          latitude: submitPoint ? submitPoint.lat : null,
          longitude: submitPoint ? submitPoint.lon : null,
        });
        if (result.case) {
          if (submitPhotoDataUrl && result.key) submittedPhotos.set(result.key, submitPhotoDataUrl);
          state.cases = [result.case, ...state.cases];
          if (state.sampleCases) state.sampleCases = [result.case, ...state.sampleCases];
        }
        $("submit-form").reset();
        resetPhotoUI();
        document.querySelectorAll("#submit-areas button, #submit-type-buttons .button").forEach(b => b.classList.remove("is-selected"));
        if ($("submit-type-buttons")) delete $("submit-type-buttons").dataset.chosen;
        if (submitMarker) { submitMarker.remove(); submitMarker = null; }
        submitPoint = null;
        submitBorough = "";
        submitIdempotencyKey = "";
        updatePlaceText();
        await refresh({drill: false});
        if (!state.queue.some(row => row.key === result.key)) {
          state.queue = [{key: result.key, problem: result.case.problem, agency: result.case.agency, borough: result.case.borough, opened: result.case.opened, closed: result.case.closed, status: result.case.status, owner: "", state: "open", due: null, pastDue: false}, ...state.queue];
        }
        render();
        showFeedback(`Complaint submitted. Case reference: ${result.key}`);
      } catch (error) {
        showError(error.message || "Could not submit complaint. Please try again.");
      } finally {
        btn.disabled = false;
        btn.textContent = "Submit complaint";
      }
    });
  }
  if ($("landing-theme-toggle")) {
    $("landing-theme-toggle").addEventListener("click", () => {
      applyTheme(state.theme === "light" ? "dark" : "light");
    });
  }
  const loginModal = $("login-modal");
  if ($("landing-login-btn") && loginModal) {
    let loginPortal = "government";
    let citizenMode = "signin";
    const syncModalMode = () => {
      const citizen = loginPortal === "citizen";
      const tabs = $("login-tabs");
      if (tabs) tabs.hidden = !citizen;
      const registering = citizen && citizenMode === "register";
      $("login-title").textContent = !citizen
        ? "Government Portal sign in"
        : (registering ? "Create Citizen Account" : "Citizen Portal sign in");
      $("login-sub").textContent = !citizen
        ? "Use your city-provisioned officer or administrator account."
        : (registering ? "Register with your email and a 12+ character passcode." : "Sign in to submit complaints and track resolutions.");
      $("login-user").placeholder = citizen ? "you@example.com" : "officer@city.gov";
      if ($("login-pass-label")) $("login-pass-label").textContent = registering ? "Create passcode (12+ characters)" : "Passcode";
      if ($("login-submit-btn")) $("login-submit-btn").textContent = registering ? "Create account" : "Log in";
      $("login-tab-signin")?.classList.toggle("is-active", !registering);
      $("login-tab-register")?.classList.toggle("is-active", registering);
      $("login-status").textContent = "";
    };
    const openLogin = (portal, mode = "signin") => {
      loginPortal = portal === "citizen" ? "citizen" : "government";
      citizenMode = mode === "register" ? "register" : "signin";
      syncModalMode();
      loginModal.hidden = false;
      $("login-user")?.focus();
    };
    $("landing-login-btn").addEventListener("click", () => openLogin("government"));
    for (const button of document.querySelectorAll("[data-portal-login]")) {
      button.addEventListener("click", () => openLogin(button.dataset.portalLogin));
    }
    $("login-tab-signin")?.addEventListener("click", () => { citizenMode = "signin"; syncModalMode(); });
    $("login-tab-register")?.addEventListener("click", () => { citizenMode = "register"; syncModalMode(); });
    for (const el of loginModal.querySelectorAll("[data-login-close]")) {
      el.addEventListener("click", () => { loginModal.hidden = true; });
    }
    window.addEventListener("keydown", event => {
      if (event.key === "Escape" && !loginModal.hidden) loginModal.hidden = true;
    });
    $("login-form")?.addEventListener("submit", async event => {
      event.preventDefault();
      const submit = event.currentTarget.querySelector('button[type="submit"]');
      const status = $("login-status");
      const email = $("login-user").value;
      const password = $("login-pass").value;
      const registering = loginPortal === "citizen" && citizenMode === "register";
      submit.disabled = true;
      status.textContent = registering ? "Creating account…" : "Signing in…";
      try {
        if (registering) {
          const reg = await fetch("/api/v2/auth/citizens/register", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            credentials: "same-origin",
            body: JSON.stringify({email, password}),
          });
          const regBody = await reg.json().catch(() => ({}));
          if (!reg.ok) throw new Error(regBody.error || "Could not create your account.");
        }
        const response = await fetch("/api/v2/auth/login", {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          credentials: "same-origin",
          body: JSON.stringify({email, password, portal: loginPortal}),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || "We could not sign you in.");
        sessionStorage.setItem("hotspot311.csrf", body.csrfToken || "");
        sessionStorage.setItem("hotspot311.user", JSON.stringify(body.user || {}));
        loginModal.hidden = true;
        if (loginPortal === "citizen") location.assign("/citizen.html");
        else location.assign("/unified-government.html");
      } catch (error) {
        status.textContent = error.message || "We could not sign you in.";
      } finally {
        submit.disabled = false;
      }
    });
    $("login-portal-switch")?.addEventListener("click", () => {
      openLogin(loginPortal === "citizen" ? "government" : "citizen");
    });
  }
  if ($("demo-track-form")) {
    $("demo-track-form").addEventListener("submit", async event => {
      event.preventDefault();
      const ref = $("demo-track-input").value.trim();
      const box = $("demo-track-result");
      if (!ref || !box) return;
      box.hidden = false;
      box.textContent = "Checking complaint status…";
      let data = null;
      try {
        const res = await fetch(`/api/track/${encodeURIComponent(ref)}`);
        if (res.ok) data = await res.json();
      } catch { /* fallback to in-memory cases */ }
      if (!data) {
        const match = (state.cases || []).find(c => String(c.key).toUpperCase() === ref.toUpperCase());
        if (match) {
          const isResolved = match.closed !== null || /closed|resolved/i.test(match.status || "");
          const work = (demoWorkItems.get(match.key) || []).slice(-1)[0];
          const hist = demoHistory.get(match.key) || [];
          data = {
            reference: match.key,
            category: match.problem,
            area: match.borough,
            status: isResolved ? "CLOSED" : (work ? work.state.toUpperCase() : (match.status || "OPEN")),
            isResolved,
            department: match.agency || "City Operations",
            daysSinceSubmission: match.opened ? Math.max(0, Math.floor((Date.now() - match.opened) / 86400000)) : 0,
            timeline: hist.length
              ? hist.map(h => ({status: h.new_state || h.action, message: h.note || h.action, at: h.at}))
              : [{status: "SUBMITTED", message: "Complaint recorded in register", at: match.opened ? new Date(match.opened).toISOString() : null}],
          };
        }
      }
      box.replaceChildren();
      if (!data) {
        const err = document.createElement("p");
        err.className = "submit-feedback is-error";
        err.textContent = "No complaint found with that reference ID.";
        box.append(err);
        return;
      }
      const badge = document.createElement("p");
      badge.className = "submit-feedback" + (data.isResolved ? "" : " is-error");
      badge.textContent = data.isResolved
        ? `Resolved (${data.status}) · ${data.category} in ${data.area}`
        : `Not yet resolved (${data.status}) · ${data.category} in ${data.area} · ${data.daysSinceSubmission} days since submission`;
      const meta = document.createElement("p");
      meta.className = "panel-hint";
      meta.textContent = `Reference: ${data.reference} · Department: ${data.department}`;
      const list = document.createElement("ol");
      list.className = "history-list";
      list.style.marginTop = "12px";
      for (const item of data.timeline || []) {
        const row = document.createElement("li");
        row.textContent = `${item.status} — ${item.message || "Update"}${item.at ? ` (${new Date(item.at).toLocaleString()})` : ""}`;
        list.append(row);
      }
      box.append(badge, meta, list);
    });
  }
  if ($("geo-city-form")) {
    $("geo-city-form").addEventListener("submit", async event => {
      event.preventDefault();
      const query = $("geo-city-input").value.trim();
      if (!query) {
        state.customCity = null;
        if (state.summary) paintMap(state.summary);
        return;
      }
      try {
        setNotice("Focusing map on " + query + "…");
        const city = await resolveCityByQuery(query);
        state.customCity = city;
        setNotice("");
        if (state.summary) paintMap(state.summary);
      } catch (error) {
        setNotice(error.message, true);
      }
    });
  }
  if ($("geo-back")) {
    $("geo-back").addEventListener("click", () => {
      state.filter.borough = "";
      refresh({drill: Boolean(state.drill) && !$("drill").hidden});
    });
  }
  if ($("geo-metric")) {
    $("geo-metric").addEventListener("change", event => {
      state.geoMetric = event.target.value;
      if (state.summary) paintMap(state.summary);
    });
  }
  for (const chip of document.querySelectorAll("[data-layer]")) {
    chip.addEventListener("click", () => {
      const layer = chip.dataset.layer;
      if (state.geoLayers.has(layer)) state.geoLayers.delete(layer);
      else state.geoLayers.add(layer);
      const active = state.geoLayers.has(layer);
      for (const peer of document.querySelectorAll(`[data-layer="${layer}"]`)) {
        peer.classList.toggle("is-active", active);
        peer.setAttribute("aria-pressed", String(active));
      }
      if (geoMap) geoMap.setLayers(state.geoLayers);
    });
  }
  if ($("geo-recenter")) {
    $("geo-recenter").addEventListener("click", () => {
      if (geoMap) geoMap.resetView();
    });
  }
  if ($("geo-locate")) {
    $("geo-locate").addEventListener("click", () => {
      if (!navigator.geolocation) {
        toast("Location is not available in this browser.");
        return;
      }
      navigator.geolocation.getCurrentPosition(pos => {
        if (geoMap) geoMap.centerOn([pos.coords.longitude, pos.coords.latitude]);
      }, () => {
        toast("Could not get your location.");
      });
    });
  }
  $("filter-priority").addEventListener("change", event => {
    state.filter.priority = event.target.value;
    refresh({drill: true});
  });
  $("export-csv").addEventListener("click", exportRows);
  $("case-sort").addEventListener("change", event => {
    state.caseSort = event.target.value;
    state.casesLimit = 50;
    paintCases(state.summary || buildSummary(state.cases, state.filter));
  });
  $("cases-more").addEventListener("click", () => {
    state.casesLimit += 100;
    paintCases(state.summary || buildSummary(state.cases, state.filter));
  });
  $("print-report").addEventListener("click", () => window.print());
  window.addEventListener("hashchange", () => {
    const route = parseHash(location.hash);
    const page = PAGES.includes(route.page) ? route.page : "overview";
    state.page = page;
    state.filter = cleanFilter(route.filter);
    state.casesLimit = 50;
    applyRoute();
    refresh({drill: false});
  });
  $("empty-clear").addEventListener("click", clearFilters);
  $("desk-close").addEventListener("click", closePanel);
  $("panel-scrim").addEventListener("click", closePanel);
  window.addEventListener("keydown", event => {
    if (event.key === "Escape" && !$("desk").hidden) closePanel();
  });
  $("theme-toggle").addEventListener("click", () => {
    applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
  });
  $("show-all-problems").addEventListener("click", () => {
    state.showAllProblems = !state.showAllProblems;
    if (state.summary) paintProblems(state.summary);
  });
  $("ask-chips").replaceChildren(...ASK_EXAMPLES.map(text => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "ask-chip";
    chip.textContent = text;
    chip.addEventListener("click", () => {
      $("ask-input").value = text;
      askQuestion(text);
    });
    return chip;
  }));
  $("ask-form").addEventListener("submit", event => {
    event.preventDefault();
    askQuestion($("ask-input").value);
  });
  $("ask-rows").addEventListener("click", () => {
    if (!state.askRows) return;
    state.filter = cleanFilter({...state.filter, ...state.askRows});
    refresh({drill: true});
  });
  $("drill-close").addEventListener("click", () => {
    hideDrill();
    $("desk").hidden = true;
    state.deskKey = null;
  });
  $("drill-more").addEventListener("click", () => openDrill(false));

  const kpiActions = {
    open: () => { state.drillSort = "opened_desc"; setScopeFilter({status: "open", age: "", owner: "", due: "", closedDay: ""}); },
    past: () => { if (state.summary.insights.pastDue !== null) setScopeFilter({status: "open", due: "past", age: "", owner: "", closedDay: ""}); },
    owner: () => { if (state.summary.insights.noOwner !== null) setScopeFilter({status: "open", owner: "none", age: "", due: "", closedDay: ""}); },
    closed: () => { state.drillSort = "opened_desc"; setScopeFilter({status: "closed", closedDay: state.summary.referenceDay, age: "", owner: "", due: ""}); },
    age: () => { state.drillSort = "opened_asc"; setScopeFilter({status: "open", age: "", owner: "", due: "", closedDay: ""}); },
  };
  for (const button of document.querySelectorAll("[data-kpi]")) {
    button.addEventListener("click", () => {
      const action = kpiActions[button.dataset.kpi];
      if (action) action();
    });
  }

  $("upload").addEventListener("change", async () => {
    const file = $("upload").files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const cases = readRequests(text)
        .map(row => normalizeCase(row, "upload"))
        .filter(item => item.key && item.opened !== null);
      if (!cases.length) throw new Error("No readable rows in this file.");
      state.server = false;
      setCases(cases, "upload", file.name);
      setNotice("Reading your file. Borough and problem options now come from it.");
    } catch (error) {
      setNotice(error.message + " The current view stays on screen.", true);
    } finally {
      $("upload").value = "";
    }
  });
}

async function boot() {
  document.querySelector("main")?.classList.add("is-loading");
  let savedTheme = "light";
  try { savedTheme = localStorage.getItem("hotspot-theme") || "light"; } catch { /* private mode */ }
  applyTheme(savedTheme);
  const route = parseHash(location.hash);
  state.page = PAGES.includes(route.page) ? route.page : "overview";
  state.filter = cleanFilter(route.filter);
  if (!location.hash) history.replaceState(null, "", location.pathname + "#/");
  wire();
  applyRoute();
  try {
    await loadSample({preserveFilter: true});
    applyRoute();
    writeUrl();
    await checkServer();
    pollSyncStatus();
    setInterval(pollSyncStatus, 30_000);
  } catch (error) {
    $("answer").textContent = "The sample file could not be opened.";
    $("answer-detail").textContent = "Open a CSV with the same columns to continue.";
    setNotice(error.message, true);
  }
}

boot();
