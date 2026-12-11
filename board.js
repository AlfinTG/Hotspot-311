// The page controller. Plain browser JavaScript, no build step.
import {readRequests} from "./csv.js";
import {normalizeCase, formatDay, formatDateTime, isOpen, median} from "./normalize.js";
import {answerFor, ageReference, buildSummary, cleanFilter, filterCases, ownerRows} from "./summary.js";
import {
  formatCount, prettyName, renderAgeBands, renderBoroughs, renderMap, renderProblems,
} from "./visuals.js";
import {fetchLive, fetchRelatedReports, LIVE_TIMEOUT_MS} from "./live.js";
import {readIndia} from "./india.js";
import {getCityProfile, resolveCityByQuery} from "./map/cities.js";
import {createGeoMap} from "./map/geospatial.js";
import {buildDepartmentFeatures} from "./map/intelligence.js";
import {repeatGroups, triageCases, explainCase} from "./triage.js";
import {buildBrief} from "./brief.js";
import {englishFor} from "./i18n.js";
import {ASK_EXAMPLES, answerQuestion} from "./ask.js";
import {rowsToCsv} from "./export.js";
import {PAGES, PAGE_LABELS, hashFor, parseHash} from "./router.js";

const $ = id => document.getElementById(id);
const PAGE = 200;
const ROSTER = ["Alfin Tom George", "Arijit", "Desk officer", "Field crew A", "Field crew B"];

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
  geoMetric: "total",
  geoLayers: new Set(["zones", "concentration", "departments"]),
  theme: "dark",
  customCity: null,
  askRows: null,
  page: "home",
  caseSort: "age",
  casesLimit: 50,
};
let geoMap = null;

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
  $("crumb-view").textContent = PAGE_LABELS[state.page];
  document.title = "Hotspot 311 — " + PAGE_LABELS[state.page];

  const view = $("view-" + state.page);
  const toolsSlot = view.querySelector('[data-slot="tools"]');
  (toolsSlot || $("tools-home")).append($("page-tools"));

  const mapSlot = view.querySelector('[data-slot="map"]');
  if (mapSlot) mapSlot.append($("map-panel"));

  const repeat = $("repeat-panel");
  const showRepeat = state.page === "overview" || state.page === "queue";
  repeat.hidden = !showRepeat;
  const slot = showRepeat ? view.querySelector('[data-slot="repeat"]') : null;
  if (slot) slot.append(repeat);

  if (state.page === "submit") {
    try { if (window.ensureSubmitMap) window.ensureSubmitMap(); } catch (e) {}
    try { populateSubmitAreas(); } catch (e) {}
  }
  paintPageBlocks();
}

function paintPageBlocks() {
  const summary = state.summary || buildSummary(state.cases, state.filter);
  paintCases(summary);
  paintSupervisorCases(summary);
  paintQueuePage(summary);
  paintMapNumbers(summary);
  paintSupervisor();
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
    cell.colSpan = 6;
    cell.className = "no-data";
    cell.textContent = "No cases match this view. Clear a filter to see the city again.";
    row.append(cell);
    body.append(row);
  }
  $("cases-meta").textContent = number(Math.min(state.casesLimit, rows.length)) + " of " + number(rows.length) + " cases";
  $("cases-more").hidden = rows.length <= state.casesLimit;
}

function paintSupervisorCases(summary) {
  const body = $("supervisor-cases-body");
  if (!body) return;
  let rows = filterCases(state.cases, state.filter);
  body.replaceChildren();
  for (const item of rows.slice(0, 40)) {
    const tr = document.createElement("tr");
    const key = document.createElement("td");
    const link = document.createElement("button");
    link.type = "button";
    link.className = "link-button";
    link.textContent = item.key;
    link.addEventListener("click", () => openCase(item.key));
    key.append(link);
    const prob = document.createElement("td");
    prob.textContent = item.problem;
    const ward = document.createElement("td");
    ward.textContent = item.borough;
    const status = document.createElement("td");
    status.textContent = item.status;
    const prio = document.createElement("td");
    prio.textContent = item.priority || "";
    tr.append(key, prob, ward, status, prio);
    body.append(tr);
  }
  if (!rows.length) {
    const tr = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 5;
    cell.className = "no-data";
    cell.textContent = "No cases match this view.";
    tr.append(cell);
    body.append(tr);
  }
  const meta = $("supervisor-cases-meta");
  if (meta) meta.textContent = number(Math.min(40, rows.length)) + " of " + number(rows.length) + " cases";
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

function paintSupervisor() {
  const headline = $("supervisor-headline");
  if (headline) {
    const open = state.cases.filter(isOpen).length;
    const past = state.cases.filter(item => !isOpen(item) ? false : true).length;
    const noOwner = state.queue.filter(row => !(row.owner || "").trim()).length;
    headline.textContent = number(open) + " open · " + number(state.queue.filter(r=>r.pastDue).length) + " past due · " + number(noOwner) + " need an owner";
  }
  const body = $("supervisor-body");
  const line = $("supervisor-line");
  const chart = $("supervisor-chart");
  if (!body) return;

  const openCases = state.cases.filter(isOpen);
  const asOf = state.summary && state.summary.asOf ? Date.parse(state.summary.asOf) : null;
  const rows = ownerRows(state.cases, state.queue, asOf);

  body.replaceChildren();
  for (const row of rows) {
    const tr = document.createElement("tr");
    const ownerCell = document.createElement("td");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "link-button";
    button.textContent = row.owner;
    button.addEventListener("click", () => {
      state.filter = cleanFilter({...state.filter, status: "open", owner: row.owner === "No owner" ? "none" : row.owner});
      state.page = "cases";
      location.hash = hashFor("cases", state.filter);
      applyRoute();
    });
    ownerCell.append(button);
    const openCell = document.createElement("td");
    openCell.textContent = number(row.open);
    const pastCell = document.createElement("td");
    pastCell.textContent = number(row.pastDue);
    if (row.pastDue) pastCell.className = "past-flag";
    const medianCell = document.createElement("td");
    medianCell.textContent = row.medianAge.toFixed(1) + " d";
    const oldestCell = document.createElement("td");
    oldestCell.textContent = row.oldestDays + " d";
    tr.append(ownerCell, openCell, pastCell, medianCell, oldestCell);
    body.append(tr);
  }
  if (!rows.length) {
    const tr = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 5;
    cell.className = "no-data";
    cell.textContent = "No open cases in this view.";
    tr.append(cell);
    body.append(tr);
  }

  const totalOpen = openCases.length;
  const behind = rows.filter(row => row.pastDue > 0).length;
  const totalPast = rows.reduce((sum, row) => sum + row.pastDue, 0);
  const oldestDays = rows.reduce((max, row) => Math.max(max, row.oldestDays), 0);
  if ($("supervisor-meta")) $("supervisor-meta").textContent = rows.length + " owners · " + number(totalOpen) + " open";
  if (line) line.textContent = behind + " owner" + (behind === 1 ? "" : "s") + " are behind, " + number(totalPast) + " cases past due, oldest " + oldestDays + " days.";
  if ($("supervisor-chart-meta")) $("supervisor-chart-meta").textContent = rows.length + " owners";

  if (chart) {
    const NS = "http://www.w3.org/2000/svg";
    const width = 420, height = 190, left = 8, right = 8, top = 28, floor = 140, gap = 12;
    const max = Math.max(1, ...rows.map(row => row.open));
    const slot = (width - left - right - gap * (rows.length - 1)) / Math.max(1, rows.length);
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.setAttribute("role", "group");
    svg.setAttribute("aria-label", "Open cases per owner");
    rows.forEach((row, index) => {
      const x = left + index * (slot + gap);
      const barHeight = Math.max(2, (floor - top) * row.open / max);
      const rect = document.createElementNS(NS, "rect");
      rect.setAttribute("x", x);
      rect.setAttribute("y", floor - barHeight);
      rect.setAttribute("width", slot);
      rect.setAttribute("height", barHeight);
      rect.setAttribute("rx", "3");
      rect.setAttribute("class", "age-bar");
      svg.appendChild(rect);
      const t1 = document.createElementNS(NS, "text");
      t1.setAttribute("x", x);
      t1.setAttribute("y", floor + 20);
      t1.setAttribute("class", "age-axis");
      t1.textContent = row.owner.length > 10 ? row.owner.slice(0, 9) + "…" : row.owner;
      svg.appendChild(t1);
      const t2 = document.createElementNS(NS, "text");
      t2.setAttribute("x", x);
      t2.setAttribute("y", floor + 38);
      t2.setAttribute("class", "age-count");
      t2.textContent = row.open + " open";
      svg.appendChild(t2);
    });
    const rule = document.createElementNS(NS, "line");
    rule.setAttribute("x1", left);
    rule.setAttribute("x2", width - right);
    rule.setAttribute("y1", floor);
    rule.setAttribute("y2", floor);
    rule.setAttribute("class", "age-rule");
    svg.appendChild(rule);
    chart.replaceChildren(svg);
  }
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
  const button = $("theme-toggle");
  if (button) button.textContent = next === "light" ? "Dark" : "Light";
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

function setCases(cases, source, label) {
  state.cases = cases;
  state.source = source;
  state.filter = cleanFilter({status: state.filter.status});
  state.drill = null;
  state.deskKey = null;
  state.showAllProblems = false;
  $("source-name")?.replaceChildren(label);
  $("crumb-view").textContent = source === "live" ? "Live feed" : "City Overview";
  $("dataset-note").hidden = source !== "india";
  $("india-button").textContent = source === "india" ? "Back to New York" : "Load Indian sample";
  const count = (state.cases || []).length;
  $("foot-source").textContent = source === "india"
    ? "Sample: " + count + " requests for the fictional city of Nagar. Not real city data."
    : source === "live"
      ? "Live: " + count + " requests from NYC Open Data."
      : source === "upload"
        ? "Your file: " + label + "."
        : "Sample: " + count + " requests from NYC Open Data, 4 to 30 August 2026.";
  if ($("live-button")) $("live-button").textContent = source === "live" ? "Back to sample" : "Live feed";
  hideDrill();
  $("desk").hidden = true;
  fillSelects();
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
    $("crumb-view").textContent = "Nagar · City Overview";
    setNotice("Sample data — fictional city of Nagar. 400 requests across 12 wards.");
  } catch (error) {
    setNotice(error.message, true);
  }
}

async function loadSample() {
  const response = await fetch("data/requests.csv", {signal: abortAfter(10000)});
  if (!response.ok) throw new Error("Could not open the sample file.");
  const text = await response.text();
  const cases = readRequests(text)
    .map(row => normalizeCase(row, "sample"))
    .filter(item => item.key && item.opened !== null);
  if (!cases.length) throw new Error("The sample file has no readable rows.");
  state.sampleCases = cases;
  setCases(cases, "sample", "Sample file");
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
    setNotice("Counts and the work queue come from the database.");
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
  paintRepeat(summary);
  paintControls(summary);
  paintShowing(summary);
  paintCases(summary);
  paintSupervisorCases(summary);
  paintQueuePage(summary);
  paintMapNumbers(summary);
  paintSupervisor();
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
  const {open, closedOnReference, medianAgeDays, pastDue, noOwner} = summary.insights;
  const reference = referenceShort(summary);
  $("value-open").textContent = number(open);
  $("hint-open").textContent = number(summary.totals.total) + " rows in view";

  $("value-past").textContent = pastDue === null ? "—" : number(pastDue);
  $("hint-past").textContent = pastDue === null ? "Desk offline" : "due before " + reference;
  $("kpi-past-due").classList.toggle("is-idle", pastDue === null);

  $("value-owner").textContent = noOwner === null ? "—" : number(noOwner);
  $("hint-owner").textContent = noOwner === null ? "Desk offline" : "of " + number(open) + " open cases";
  $("kpi-no-owner").classList.toggle("is-idle", noOwner === null);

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

  if (!geoMap) {
    geoMap = createGeoMap($("map"), {
      onPickZone: pickBorough,
      onPickDepartment: deptId => {
        state.filter.q = deptId;
        $("search").value = deptId;
        refresh({drill: true});
      },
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
  renderBoroughs($("borough-list"), summary.byBorough.filter(entry => entry.borough !== "Unknown"), {
    selected: state.filter.borough,
    measure: "open",
    onPick: pickBorough,
  });
  $("borough-meta").textContent = number(summary.totals.open) + " open";
  const named = summary.byBorough.filter(entry => entry.borough !== "Unknown");
  const lead = named[0];
  $("borough-hint").textContent = lead && summary.totals.open
    ? lead.borough + " holds " + Math.round(lead.open / summary.totals.open * 100) +
      "% of the open cases in this view."
    : "No open cases in this view.";
}

function paintProblems(summary) {
  const all = summary.byProblem;
  const shown = state.showAllProblems ? all : all.slice(0, 10);
  renderProblems($("problem-list"), shown, {
    selected: state.filter.problem,
    measure: "open",
    onPick: pickProblem,
  });
  $("problem-meta").textContent = shown.length + " of " + all.length + " · " + number(summary.totals.open) + " open";
  const button = $("show-all-problems");
  button.hidden = all.length <= 10;
  button.textContent = state.showAllProblems ? "Show the top ten" : "Show all " + all.length + " problem types";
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
  opened.textContent = formatDay(fromServer ? Date.parse(item.opened) : item.opened);
  const status = document.createElement("td");
  const tag = document.createElement("span");
  const openNow = fromServer ? item.closed === null : isOpen(item);
  tag.className = "status-tag " + (openNow ? "is-open" : "is-closed");
  tag.textContent = item.status || (openNow ? "Open" : "Closed");
  status.append(tag);

  row.append(keyCell, problem, agency, borough, opened, status);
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
    cell.colSpan = 6;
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
  $("desk-sub").textContent = state.server ? "Live record with history." : "Read-only from the loaded file.";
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

function paintReadOnly(key) {
  const item = state.cases.find(entry => entry.key === key);
  const body = deskBody();
  if (!item) {
    showDeskEmpty("That case is not in the loaded file.");
    return;
  }
  const entry = panelTriage(key);
  const peers = repeatPeers(item);
  const wrapper = document.createElement("div");
  wrapper.className = "desk-grid";
  const summary = document.createElement("div");
  summary.className = "case-summary";
  const id = document.createElement("p");
  id.className = "case-id";
  id.textContent = item.key;
  summary.append(id, factList([
    ["Case text", item.title
      ? item.title + (englishFor(item.title) ? "\n" + englishFor(item.title) : "")
      : "—"],
    ["Ward", item.borough],
    ["Type", prettyName(item.problem)],
    ["Created", formatDateTime(item.opened)],
    ["Age", entry ? Math.round(entry.ageDays) + " days" : "—"],
    ["Status", item.status],
    ["Priority", entry ? entry.reason : "—"],
    ["Repeat count", entry ? String(entry.repeat) : "—"],
    ["Owner", "Unassigned"],
    ["Due (set from the problem type)", entry ? new Date(entry.due).toISOString().slice(0, 10) : "—"],
  ]));

  const main = document.createElement("div");
  main.className = "desk-main";
  const offline = document.createElement("p");
  offline.className = "desk-empty";
  offline.textContent = "Read-only. Connect the database to change the owner, add a note or close the case.";
  main.append(offline);

  const explainBtnRo = document.createElement("button");
  explainBtnRo.type = "button";
  explainBtnRo.className = "button button-ghost explain-toggle";
  explainBtnRo.textContent = "Explain this case";
  const explainBoxRo = document.createElement("div");
  explainBoxRo.className = "case-explain";
  explainBoxRo.hidden = true;
  explainBtnRo.addEventListener("click", () => {
    if (explainBoxRo.hidden) {
      const lines = explainCase(item, entry, { owner: null, due: entry ? entry.due : null });
      explainBoxRo.replaceChildren();
      for (const line of lines) {
        const p = document.createElement("p");
        p.className = "explain-line";
        const mark = document.createElement("span");
        mark.className = "explain-mark";
        mark.textContent = "\u2022";
        p.append(mark, document.createTextNode(" " + line));
        explainBoxRo.append(p);
      }
      explainBoxRo.hidden = false;
      explainBtnRo.textContent = "Hide explanation";
    } else {
      explainBoxRo.hidden = true;
      explainBtnRo.textContent = "Explain this case";
    }
  });
  main.append(explainBtnRo, explainBoxRo);

  if (peers.length) {
    const section = document.createElement("section");
    section.className = "desk-section";
    const title = document.createElement("h3");
    title.textContent = "Other cases in this repeat group";
    section.append(title, factList(peers.map(peer => [
      peer.key, formatDay(peer.opened) + " · " + peer.status,
    ])));
    main.append(section);
  }

  const section = document.createElement("section");
  section.className = "desk-section";
  const title = document.createElement("h3");
  title.textContent = "History · oldest first";
  const timeline = [["Created", formatDateTime(item.opened)]];
  if (item.closed) timeline.push(["Closed", formatDateTime(item.closed)]);
  section.append(title, factList(timeline));
  main.append(section);

  wrapper.append(summary, main);
  body.append(wrapper);
  body.append(wrapper);
}

function deskBody() {
  return $("desk-body").replaceChildren();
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
    showDeskEmpty(error.message);
  }
}

function paintDesk(payload) {
  const item = payload.case;
  const workItems = payload.workItems || [];
  const history = payload.history || [];
  const entry = panelTriage(item.key);
  const latestWork = workItems[workItems.length - 1] || null;
  const body = $("desk-body");
  body.replaceChildren();

  const grid = document.createElement("div");
  grid.className = "desk-grid";

  const summary = document.createElement("div");
  summary.className = "case-summary";
  const id = document.createElement("p");
  id.className = "case-id";
  id.textContent = item.key;
  const dl = document.createElement("dl");
  const details = [
    ["Problem", prettyName(item.problem)],
    ["Borough", item.borough],
    ["Agency", item.agency],
    ["Opened", formatDateTime(item.opened ? Date.parse(item.opened) : null)],
    ["Closed", item.closed ? formatDateTime(Date.parse(item.closed)) : "Still open"],
    ["Status", item.status],
  ];
  for (const [label, value] of details) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value || "—";
    dl.append(dt, dd);
  }
  const extraFacts = [
    ["Age", entry ? Math.round(entry.ageDays) + " days" : "—"],
    ["Priority", entry ? entry.reason : "—"],
    ["Repeat count", entry ? String(entry.repeat) : "—"],
    ["Owner", latestWork?.owner || "Unassigned"],
    ["Due (set from the problem type)", latestWork?.due ? String(latestWork.due).slice(0, 10) : "—"],
  ];
  for (const [label, value] of extraFacts) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value || "—";
    dl.append(dt, dd);
  }
  if (item.title) {
    const dt = document.createElement("dt");
    dt.textContent = "Case text";
    const dd = document.createElement("dd");
    dd.textContent = item.title;
    const english = document.createElement("span");
    english.className = "case-title-en";
    english.textContent = englishFor(item.title);
    dd.append(english);
    dl.append(dt, dd);
  }
  summary.append(id, dl);

  const main = document.createElement("div");
  main.className = "desk-main";

  if (state.deskNote) main.append(deskMessage(state.deskNote.text, state.deskNote.good));

  const explainBtn = document.createElement("button");
  explainBtn.type = "button";
  explainBtn.className = "button button-ghost explain-toggle";
  explainBtn.textContent = "Explain this case";
  const explainBox = document.createElement("div");
  explainBox.className = "case-explain";
  explainBox.hidden = true;
  explainBtn.addEventListener("click", () => {
    if (explainBox.hidden) {
      const lines = explainCase(item, entry, { owner: latestWork?.owner || null, due: latestWork?.due || entry?.due || null });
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
  main.append(explainBtn, explainBox);

  const workSection = document.createElement("section");
  workSection.className = "desk-section";
  const workTitle = document.createElement("h3");
  workTitle.textContent = "Work items on this case";
  workSection.append(workTitle);

  if (!workItems.length) {
    const line = document.createElement("p");
    line.className = "desk-empty";
    line.textContent = "No work item yet. Take the case below to set an owner and a due date.";
    workSection.append(line);
  } else {
    const list = document.createElement("div");
    list.className = "work-list";
    for (const work of workItems) list.append(workCard(work));
    workSection.append(list);
  }
  main.append(workSection);

  const takeSection = document.createElement("section");
  takeSection.className = "desk-section";
  const takeTitle = document.createElement("h3");
  takeTitle.textContent = "Take the case";
  const form = document.createElement("form");
  form.className = "desk-form";
  const owner = textInput("owner", {required: true, placeholder: "Desk officer name"});
  const due = textInput("due", {type: "date"});
  const openedBy = textInput("opened_by", {value: "Desk officer"});
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "button button-solid";
  submit.textContent = "Open work item";
  form.append(field("Owner", owner), field("Due date", due), field("Opened by", openedBy), submit);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      await api("/api/work-items", "POST", {
        case_key: item.key,
        owner: owner.value.trim(),
        due: due.value || null,
        opened_by: openedBy.value.trim() || "Desk officer",
      });
      state.deskNote = {text: "Work item opened. Add a proof note when the work is done.", good: true};
      await loadDesk();
      await refresh({drill: false, reset: false});
    } catch (error) {
      state.deskNote = {text: error.message, good: false};
      await loadDesk();
    }
  });
  takeSection.append(takeTitle, form);
  main.append(takeSection);

  if (latestWork) {
    const manage = document.createElement("section");
    manage.className = "desk-section";
    const manageTitle = document.createElement("h3");
    manageTitle.textContent = "Change this case";

    const reassign = document.createElement("form");
    reassign.className = "desk-form";
    const roster = document.createElement("select");
    roster.name = "owner";
    for (const name of ROSTER) roster.add(new Option(name, name));
    roster.value = ROSTER.includes(latestWork.owner) ? latestWork.owner : ROSTER[0];
    const assign = document.createElement("button");
    assign.type = "submit";
    assign.className = "button button-ghost";
    assign.textContent = "Reassign owner";
    reassign.append(field("Owner", roster), assign);
    reassign.addEventListener("submit", async event => {
      event.preventDefault();
      assign.disabled = true;
      try {
        await api("/api/work-items/" + latestWork.id, "PATCH", {
          owner: roster.value,
          by: "Desk officer",
          note: "Reassigned to " + roster.value,
        });
        state.deskNote = {text: "Owner changed to " + roster.value + ".", good: true};
        toast("Owner changed");
        await loadDesk();
        await refresh({drill: false, reset: false});
      } catch (error) {
        state.deskNote = {text: error.message, good: false};
        await loadDesk();
      }
    });

    const noteForm = document.createElement("form");
    noteForm.className = "desk-form wide";
    const noteInput = textInput("note", {required: true, maxLength: 2000, placeholder: "A short note about this case"});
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
        await api("/api/cases/" + encodeURIComponent(item.key) + "/note", "POST", {
          note: noteInput.value.trim(),
          by: noteBy.value.trim() || "Desk officer",
        });
        state.deskNote = {text: "Note saved on " + item.key + ".", good: true};
        toast("Note saved");
        await loadDesk();
      } catch (error) {
        state.deskNote = {text: error.message, good: false};
        await loadDesk();
      }
    });

    manage.append(manageTitle, reassign, noteForm);
    main.append(manage);
  }

  const relatedSection = document.createElement("section");
  relatedSection.className = "desk-section";
  const relatedTitle = document.createElement("h3");
  relatedTitle.textContent = "Other reports in this area";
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
  relatedSection.append(relatedTitle, relatedBtn, relatedBox);
  main.append(relatedSection);

  const historySection = document.createElement("section");
  historySection.className = "desk-section";
  const historyTitle = document.createElement("h3");
  historyTitle.textContent = "History · oldest first";
  historySection.append(historyTitle);
  if (!history.length) {
    const line = document.createElement("p");
    line.className = "desk-empty";
    line.textContent = "No history yet.";
    historySection.append(line);
  } else {
    const list = document.createElement("div");
    list.className = "history-list";
    for (const entry of [...history].reverse()) {
      const row = document.createElement("div");
      row.className = "history-row";
      const time = document.createElement("time");
      time.textContent = entry.at ? formatDateTime(Date.parse(entry.at)) : "";
      const text = document.createElement("div");
      const action = document.createElement("span");
      action.className = "history-action";
      action.textContent = entry.action.replaceAll("_", " ");
      text.append(action);
      if (entry.old_state || entry.new_state) {
        text.append(" · " + (entry.old_state || "none") + " to " + (entry.new_state || "none"));
      }
      if (entry.note) text.append(" · " + entry.note);
      if (entry.by) text.append(" · " + entry.by);
      row.append(time, text);
      list.append(row);
    }
    historySection.append(list);
  }
  main.append(historySection);

  grid.append(summary, main);
  body.append(grid);
}

function workCard(work) {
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
  const note = textInput("note", {required: true, maxLength: 2000, placeholder: "What did you do? What did you find?"});
  const by = textInput("by", {value: "Desk officer"});
  const add = document.createElement("button");
  add.type = "submit";
  add.className = "button button-ghost";
  add.textContent = "Add proof note";
  proofForm.append(field("Proof note", note), field("By", by), add);
  proofForm.addEventListener("submit", async event => {
    event.preventDefault();
    add.disabled = true;
    try {
      await api("/api/work-items/" + work.id + "/proof", "POST", {
        note: note.value.trim(),
        by: by.value.trim() || "Desk officer",
      });
      state.deskNote = {text: "Proof note saved on work item " + work.id + ".", good: true};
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
    close.textContent = "Close this case";
    close.title = "Closing needs a proof note (a photo or what you did).";
    close.addEventListener("click", async () => {
      close.disabled = true;
      try {
        await api("/api/work-items/" + work.id + "/close", "POST", {
          by: by.value.trim() || "Desk officer",
        });
        state.deskNote = {text: "Case closed. A history row was written.", good: true};
        toast("Case closed");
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
    closed.textContent = "Closed" + (work.closed_at ? " on " + formatDateTime(Date.parse(work.closed_at)) : "");
    actions.append(closed);
  }

  card.append(actions);
  return card;
}

/* ---------- ask box ---------- */

function askQuestion(text) {
  const question = String(text || "").trim();
  if (!question) return;
  const answer = answerQuestion({
    cases: state.cases,
    summary: state.summary || buildSummary(state.cases, state.filter),
    question,
  });
  state.askRows = answer.rows;
  $("ask-lead").textContent = answer.lead;
  $("ask-detail").textContent = answer.detail || "";
  $("ask-answer").hidden = false;
  $("ask-rows").hidden = !answer.rows;
}

async function askSupervisor(text) {
  const question = String(text || "").trim();
  if (!question) return;
  const rows = filterCases(state.cases, state.filter).slice(0, 300).map(item => ({
    key: item.key, problem: item.problem, borough: item.borough,
    status: item.status, priority: item.priority || null,
  }));
  const box = $("supervisor-ask-answer");
  const lead = $("supervisor-ask-lead");
  const detail = $("supervisor-ask-detail");
  try {
    const response = await fetch("/api/ask", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({question, rows}),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "model unavailable");
    lead.textContent = data.answer;
    detail.textContent = "Rows used: " + (data.rowsUsed ?? rows.length);
    box.hidden = false;
    return;
  } catch (error) {
    const answer = answerQuestion({
      cases: state.cases,
      summary: state.summary || buildSummary(state.cases, state.filter),
      question,
    });
    lead.textContent = answer.lead;
    detail.textContent = (answer.detail || "") + " The model is not available.";
    box.hidden = false;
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
  let submitPhotoBase64 = null;
  let submitPhotoMime = null;
  let submitAnalyzed = null; // {type, severity, sentence}
  let submitPoint = null; // {lat, lon}
  let submitBorough = "";

  function boroughFromPoint(lat, lon) {
    // Rough NYC borough boxes.
    if (lat >= 40.78 && lat <= 40.92 && lon >= -73.94 && lon <= -73.75) return "Bronx";
    if (lat >= 40.57 && lat <= 40.74 && lon >= -74.05 && lon <= -73.83) return "Staten Island";
    if (lat >= 40.57 && lat <= 40.73 && lon >= -74.05 && lon <= -73.70) {
      if (lon > -73.90) return "Brooklyn";
    }
    if (lat >= 40.50 && lat <= 40.80 && lon >= -73.98 && lon <= -73.70) return "Queens";
    if (lat >= 40.70 && lat <= 40.88 && lon >= -74.02 && lon <= -73.90) return "Manhattan";
    return "Manhattan";
  }

  function updatePlaceText() {
    const el = $("submit-place-text");
    if (!submitPoint) {
      el.textContent = "Add the place so the crew can find it.";
      return;
    }
    const ward = submitBorough || "this area";
    el.textContent = ward + ", near " + submitPoint.lat.toFixed(2) + ", " + submitPoint.lon.toFixed(2);
  }

  function showTypeFallback(show) {
    const box = $("submit-type-fallback");
    if (box) box.hidden = !show;
  }

  function populateTypeButtons() {
    const container = $("submit-type-buttons");
    if (!container || container.children.length) return;
    // Use a short list of common types.
    const types = ["WATER LEAK", "Street Condition", "Noise", "Graffiti", "Illegal Dumping", "Rodent", "HEAT/HOT WATER", "PLUMBING", "Street Light Condition", "Dirty Condition", "other"];
    for (const t of types) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "button";
      btn.textContent = t;
      btn.addEventListener("click", () => {
        btn.parentElement.querySelectorAll(".button").forEach(b => b.classList.remove("is-selected"));
        btn.classList.add("is-selected");
        btn.dataset.chosen = t;
        container.dataset.chosen = t;
      });
      container.append(btn);
    }
  }

  if ($("submit-photo")) {
    $("submit-photo").addEventListener("change", async event => {
      const file = event.target.files && event.target.files[0];
      const err = $("submit-photo-error");
      const preview = $("submit-photo-preview");
      const remove = $("submit-photo-remove");
      submitPhotoBase64 = null;
      submitPhotoMime = null;
      submitAnalyzed = null;
      err.hidden = true;
      if (!file) {
        preview.hidden = true;
        remove.hidden = true;
        return;
      }
      if (!file.type.startsWith("image/")) {
        err.textContent = "That file is not an image.";
        err.hidden = false;
        event.target.value = "";
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        err.textContent = "The photo is over 5 MB.";
        err.hidden = false;
        event.target.value = "";
        return;
      }
      const reader = new FileReader();
      reader.onload = async () => {
        const dataUrl = String(reader.result);
        const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
        submitPhotoMime = match ? match[1] : file.type;
        submitPhotoBase64 = match ? match[2] : null;
        preview.src = dataUrl;
        preview.hidden = false;
        remove.hidden = false;
        // try to read photo
        try {
          const res = await api("/api/analyze-photo", "POST", {image: dataUrl});
          if (res.fallback) {
            showTypeFallback(true);
            populateTypeButtons();
          } else {
            submitAnalyzed = res;
            showTypeFallback(false);
          }
        } catch {
          showTypeFallback(true);
          populateTypeButtons();
        }
      };
      reader.readAsDataURL(file);
    });
    $("submit-photo-remove").addEventListener("click", () => {
      $("submit-photo").value = "";
      $("submit-photo-preview").hidden = true;
      $("submit-photo-remove").hidden = true;
      submitPhotoBase64 = null;
      submitAnalyzed = null;
      showTypeFallback(false);
    });
  }

  if ($("submit-locate")) {
    $("submit-locate").addEventListener("click", () => {
      if (!navigator.geolocation) {
        $("submit-place-error").textContent = "Location is not available in this browser.";
        $("submit-place-error").hidden = false;
        return;
      }
      navigator.geolocation.getCurrentPosition(pos => {
        submitPoint = {lat: pos.coords.latitude, lon: pos.coords.longitude};
        submitBorough = boroughFromPoint(submitPoint.lat, submitPoint.lon);
        updatePlaceText();
        if (submitMap) {
          submitMap.setCenter([submitPoint.lon, submitPoint.lat]);
          if (submitMarker) submitMarker.setLngLat([submitPoint.lon, submitPoint.lat]);
          else submitMarker = new maplibregl.Marker().setLngLat([submitPoint.lon, submitPoint.lat]).addTo(submitMap);
        }
      }, () => {
        $("submit-place-error").textContent = "Could not get your place.";
        $("submit-place-error").hidden = false;
      });
    });
  }

  // small map
  let submitMap = null;
  let submitMarker = null;
  function ensureSubmitMap() {
    if (submitMap) return;
    const el = $("submit-map");
    if (!el) return;
    if (typeof maplibregl === "undefined") {
      setTimeout(ensureSubmitMap, 250);
      return;
    }
    submitMap = new maplibregl.Map({
      container: el,
      style: "https://demotiles.maplibre.org/style.json",
      center: [-73.99, 40.73],
      zoom: 11,
    });
    submitMap.on("load", () => { try { submitMap.resize(); } catch (e) {} });
    submitMap.on("click", e => {
      submitPoint = {lat: e.lngLat.lat, lon: e.lngLat.lng};
      submitBorough = boroughFromPoint(submitPoint.lat, submitPoint.lon);
      updatePlaceText();
      if (submitMarker) submitMarker.setLngLat([submitPoint.lon, submitPoint.lat]);
      else submitMarker = new maplibregl.Marker().setLngLat([submitPoint.lon, submitPoint.lat]).addTo(submitMap);
    });
    window.ensureSubmitMap = ensureSubmitMap;
  }

  function populateSubmitAreas() {
    const list = $("submit-areas");
    if (!list || list.children.length) return;
    const areas = [...new Set((state.cases || []).map(item => item.borough).filter(Boolean))];
    for (const area of areas) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = area;
      button.addEventListener("click", () => {
        submitBorough = area;
        submitPoint = null;
        const text = $("submit-place-text");
        if (text) text.textContent = area;
      });
      item.append(button);
      list.append(item);
    }
  }

  if ($("submit-form")) {
    $("submit-form").addEventListener("submit", async event => {
      event.preventDefault();
      const feedback = $("submit-feedback");
      const topError = $("submit-top-error");
      const btn = $("submit-btn");
      const description = $("submit-description").value.trim();
      const name = ""; 
      const phone = "";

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

      if (!submitPhotoBase64) {
        showError("Add a photo so the crew can see the problem.");
        return;
      }
      if (!submitPoint && !submitBorough) {
        showError("Add the place so the crew can find it.");
        return;
      }

      let problem = submitAnalyzed ? submitAnalyzed.type : null;
      if (!problem) {
        const chosen = $("submit-type-buttons")?.dataset?.chosen;
        if (chosen) problem = chosen;
      }
      if (!problem) {
        showError("Pick the complaint type.");
        return;
      }
      const finalDescription = description || (submitAnalyzed ? submitAnalyzed.sentence : "");
      if (!finalDescription || finalDescription.length < 3) {
        showError("Write a few words, or let the photo speak.");
        return;
      }

      btn.disabled = true;
      try {
        const result = await api("/api/complaints", "POST", {
          borough: submitBorough,
          problem,
          description: finalDescription,
          name,
          phone,
          latitude: submitPoint ? submitPoint.lat : null,
          longitude: submitPoint ? submitPoint.lon : null,
        });
        if (result.case) {
          state.cases = [result.case, ...state.cases];
          if (state.sampleCases) state.sampleCases = [result.case, ...state.sampleCases];
        }
        $("submit-form").reset();
        $("submit-photo-preview").hidden = true;
        $("submit-photo-remove").hidden = true;
        submitPhotoBase64 = null;
        submitAnalyzed = null;
        submitPoint = null;
        updatePlaceText();
        showTypeFallback(false);
        await refresh({drill: false});
        // Show the new complaint in the queue at once.
        if (!state.queue.some(row => row.key === result.key)) {
          state.queue = [{key: result.key, problem: result.case.problem, agency: result.case.agency, borough: result.case.borough, opened: result.case.opened, closed: result.case.closed, status: result.case.status, owner: "", state: "open", due: null, pastDue: false}, ...state.queue];
        }
        render();
        showFeedback(`Thank you — complaint submitted. Case number: ${result.key}. The desk saw: ${submitAnalyzed ? submitAnalyzed.sentence : "your complaint."}`);
      } catch (error) {
        showError(error.message || "Could not submit complaint.");
      } finally {
        btn.disabled = false;
      }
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
  if ($("map-expand")) {
    $("map-expand").addEventListener("click", () => {
      const panel = $("map-panel");
      const expanded = panel.classList.toggle("map-expanded");
      $("map-expand").textContent = expanded ? "Shrink" : "Expand";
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
  $("brief-button").addEventListener("click", () => {
    $("brief-text").textContent = buildBrief({
      summary: state.summary,
      cases: state.cases,
      filter: state.filter,
    });
    $("brief").hidden = false;
    $("brief").scrollIntoView({behavior: "smooth", block: "start"});
  });
  $("brief-close").addEventListener("click", () => { $("brief").hidden = true; });
  $("brief-copy").addEventListener("click", async () => {
    const button = $("brief-copy");
    try {
      await navigator.clipboard.writeText($("brief-text").textContent);
      button.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents($("brief-text"));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = "Press Ctrl+C";
    }
    setTimeout(() => { button.textContent = "Copy"; }, 1800);
  });
  $("filter-priority").addEventListener("change", event => {
    state.filter.priority = event.target.value;
    refresh({drill: true});
  });
  $("copy-link").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      toast("Link copied.");
    } catch {
      toast("Copy the address bar link.");
    }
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
  if ($("supervisor-ask-form")) {
    $("supervisor-ask-form").addEventListener("submit", event => {
      event.preventDefault();
      askSupervisor($("supervisor-ask-input").value);
    });
  }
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
  let savedTheme = "dark";
  try { savedTheme = localStorage.getItem("hotspot-theme") || "dark"; } catch { /* private mode */ }
  applyTheme(savedTheme);
  const route = parseHash(location.hash);
  state.page = PAGES.includes(route.page) ? route.page : "overview";
  state.filter = cleanFilter(route.filter);
  if (!location.hash) history.replaceState(null, "", location.pathname + "#/");
  wire();
  try {
    await loadSample();
    await checkServer();
    await pollSyncStatus();
    setInterval(pollSyncStatus, 30_000);
    applyRoute();
    writeUrl();
  } catch (error) {
    $("answer").textContent = "The sample file could not be opened.";
    $("answer-detail").textContent = "Open a CSV with the same columns to continue.";
    setNotice(error.message, true);
  }
}

boot();
