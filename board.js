// The page controller. Plain browser JavaScript, no build step.
import {readRequests} from "./csv.js";
import {
  normalizeCase, dayKey, formatDay, formatDateTime, isOpen,
} from "./normalize.js";
import {
  answerFor, buildSummary, cleanFilter, describeFilter, filterCases,
} from "./summary.js";
import {
  formatCount, renderBoroughs, renderDays, renderMap, renderProblems,
} from "./visuals.js";
import {fetchLive, LIVE_TIMEOUT_MS} from "./live.js";

const $ = id => document.getElementById(id);
const PAGE = 200;

const state = {
  cases: [],
  sampleCases: null,
  sampleLabel: "Sample file",
  source: "sample",        // sample | upload | live
  server: false,           // the API answers and the database is up
  filter: cleanFilter({status: "all"}),
  summary: null,
  drill: null,             // {total, rows, offset, key}
  deskKey: null,
  deskNote: null,
  showAllProblems: false,
  loading: false,
};

const number = value => Number(value || 0).toLocaleString("en-US");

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

/* ---------- filter helpers ---------- */

function filterParams(extra = {}) {
  const params = new URLSearchParams();
  if (state.filter.borough) params.set("borough", state.filter.borough);
  if (state.filter.problem) params.set("problem", state.filter.problem);
  if (state.filter.status !== "all") params.set("status", state.filter.status);
  if (state.filter.day) params.set("day", state.filter.day);
  for (const [key, value] of Object.entries(extra)) params.set(key, String(value));
  return params;
}

function fillSelects() {
  const options = buildSummary(state.cases, {});
  const borough = $("filter-borough");
  const problem = $("filter-problem");
  borough.replaceChildren(new Option("All boroughs", ""));
  for (const entry of options.byBorough) borough.add(new Option(entry.borough, entry.borough));
  problem.replaceChildren(new Option("All problems", ""));
  for (const entry of options.byProblem) problem.add(new Option(entry.problem, entry.problem));
  borough.value = state.filter.borough;
  problem.value = state.filter.problem;
}

/* ---------- loading ---------- */

function setCases(cases, source, label) {
  state.cases = cases;
  state.source = source;
  state.filter = cleanFilter({status: state.filter.status});
  state.drill = null;
  state.deskKey = null;
  $("source-name").textContent = label + " · " + number(cases.length) + " requests";
  hideDrill();
  $("desk").hidden = true;
  fillSelects();
  state.summary = buildSummary(state.cases, state.filter);
  render();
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
  state.sampleLabel = "Sample file";
  setCases(cases, "sample", state.sampleLabel);
}

async function loadSummary() {
  const response = await fetch("/api/summary?" + filterParams(), {signal: abortAfter(8000)});
  if (!response.ok) throw new Error("The summary endpoint did not answer.");
  state.summary = await response.json();
}

async function checkServer() {
  try {
    const response = await fetch("/api/health", {signal: abortAfter(4000)});
    if (!response.ok) throw new Error("The server did not answer.");
    const health = await response.json();
    if (!health.db) {
      state.server = false;
      setNotice("Showing the sample file. The database is not connected.", true);
      return;
    }
    state.server = true;
    await loadSummary();
    render();
    setNotice("Counts come from the database. Every row opens the cases behind it.");
  } catch {
    state.server = false;
    setNotice("Showing the sample file. The server is not reachable.", true);
  }
}

async function refresh({drill = Boolean(state.drill) && !$("drill").hidden, reset = true} = {}) {
  if (reset) state.drill = null;
  if (state.server) {
    try {
      await loadSummary();
    } catch {
      state.server = false;
      state.summary = buildSummary(state.cases, state.filter);
      setNotice("Showing the sample file. The server is not reachable.", true);
    }
  } else {
    state.summary = buildSummary(state.cases, state.filter);
  }
  render();
  if (drill) await openDrill(false);
  else if (reset) hideDrill();
}

/* ---------- render ---------- */

function measureKey() {
  return state.filter.status === "closed" ? "closed" : "open";
}

function render() {
  const summary = state.summary || buildSummary(state.cases, state.filter);
  paintAnswer(summary);
  paintFigures(summary);
  paintBoroughs(summary);
  paintMap(summary);
  paintProblems(summary);
  paintDays(summary);
  paintControls(summary);
}

function paintAnswer(summary) {
  const answer = answerFor(summary, state.filter);
  $("answer-eyebrow").textContent = answer.eyebrow;
  $("answer").textContent = answer.lead;
  $("answer-detail").textContent = answer.detail;
}

function paintFigures(summary) {
  const {total, open, closed, medianCloseHours} = summary.totals;
  $("value-total").textContent = number(total);
  $("value-open").textContent = number(open);
  $("value-closed").textContent = number(closed);
  $("value-median").textContent = medianCloseHours === null
    ? "—"
    : medianCloseHours < 48
      ? medianCloseHours.toFixed(1) + " h"
      : (medianCloseHours / 24).toFixed(1) + " days";
  $("median-hint").textContent = "Over " + number(closed) + " closed rows";
}

function paintBoroughs(summary) {
  renderBoroughs($("borough-list"), summary.byBorough, {
    selected: state.filter.borough,
    measure: measureKey(),
    onPick: pickBorough,
  });
  $("borough-meta").textContent = summary.byBorough.length + " boroughs · " +
    number(summary.totals.total) + " rows";
}

function paintMap(summary) {
  const drawn = summary.byBorough.filter(entry => entry.borough !== "Unknown");
  renderMap($("map"), drawn, {
    selected: state.filter.borough,
    measure: measureKey(),
    onPick: pickBorough,
  });
  const unknown = summary.byBorough.find(entry => entry.borough === "Unknown");
  $("map-meta").textContent = drawn.length + " boroughs · " + number(summary.totals.total) + " rows";
  if (unknown) {
    $("map").setAttribute("aria-label",
      "Borough map. " + number(unknown.total) + " rows have no borough and are not drawn.");
  }
}

function paintProblems(summary) {
  const all = summary.byProblem;
  const shown = state.showAllProblems ? all : all.slice(0, 10);
  renderProblems($("problem-list"), shown, {
    selected: state.filter.problem,
    measure: measureKey(),
    onPick: pickProblem,
  });
  $("problem-meta").textContent = shown.length + " of " + all.length + " types · " +
    number(summary.totals.total) + " rows";
  const button = $("show-all-problems");
  button.hidden = all.length <= 10;
  button.textContent = state.showAllProblems
    ? "Show the top ten"
    : "Show all " + all.length + " problem types";
}

function paintDays(summary) {
  renderDays($("day-chart"), summary.byDay, {
    selected: state.filter.day,
    measure: measureKey(),
    onPick: pickDay,
  });
  $("day-meta").textContent = summary.byDay.length + " days · " +
    number(summary.totals.total) + " rows";
}

function paintControls(summary) {
  $("filter-borough").value = state.filter.borough;
  $("filter-problem").value = state.filter.problem;
  $("filter-status").value = state.filter.status;
  const chip = $("day-chip");
  chip.hidden = !state.filter.day;
  if (state.filter.day) {
    $("day-chip-label").textContent = "Day: " + formatDay(Date.parse(state.filter.day + "T00:00:00Z"));
  }
  $("answer-eyebrow").title = describeFilter(state.filter, summary.totals.total);
}

/* ---------- filter actions ---------- */

function pickBorough(name) {
  state.filter.borough = state.filter.borough === name ? "" : name;
  $("filter-borough").value = state.filter.borough;
  refresh({drill: true});
}

function pickProblem(name) {
  state.filter.problem = state.filter.problem === name ? "" : name;
  $("filter-problem").value = state.filter.problem;
  refresh({drill: true});
}

function pickDay(day) {
  state.filter.day = state.filter.day === day ? "" : day;
  refresh({drill: true});
}

/* ---------- drill ---------- */

function drillLabel() {
  const parts = [];
  if (state.filter.borough) parts.push(state.filter.borough);
  if (state.filter.problem) parts.push(state.filter.problem);
  if (state.filter.day) parts.push(formatDay(Date.parse(state.filter.day + "T00:00:00Z")));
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
  const keyCell = document.createElement("td");
  const keyButton = document.createElement("button");
  keyButton.type = "button";
  keyButton.className = "case-key";
  keyButton.textContent = item.key;
  keyButton.title = "Open " + item.key + " at the desk";
  keyButton.addEventListener("click", () => openCase(item.key));
  keyCell.append(keyButton);

  const problem = document.createElement("td");
  problem.textContent = item.problem || "Not stated";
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

  row.append(keyCell, problem, borough, opened, status);
  return row;
}

async function fetchDrillRows(offset) {
  if (state.server) {
    const params = filterParams({limit: PAGE, offset, sort: "opened_desc"});
    const response = await fetch("/api/cases?" + params, {signal: abortAfter(8000)});
    if (!response.ok) throw new Error("The case list did not answer.");
    return response.json();
  }
  const rows = filterCases(state.cases, state.filter)
    .sort((left, right) => (right.opened || 0) - (left.opened || 0));
  return {total: rows.length, rows: rows.slice(offset, offset + PAGE)};
}

async function openDrill(scroll = true) {
  const offset = state.drill ? state.drill.rows.length : 0;
  try {
    const payload = await fetchDrillRows(offset);
    const rows = state.drill ? state.drill.rows.concat(payload.rows) : payload.rows;
    state.drill = {total: payload.total, rows, key: state.drill ? state.drill.key : null};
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
    cell.colSpan = 5;
    cell.className = "no-data";
    cell.textContent = "No rows match this view.";
    row.append(cell);
    body.append(row);
  } else {
    for (const item of rows) {
      body.append(caseRow(item, {fromServer: state.server}));
    }
  }
  const more = $("drill-more");
  more.hidden = rows.length >= total;
  more.textContent = "Show " + Math.min(PAGE, total - rows.length) + " more of " + number(total);
  $("drill-sub").textContent = drillLabel() + ". Click a key to open that case at the desk.";
  $("drill-more").dataset.offset = String(rows.length);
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
  await loadDesk();
  $("desk").scrollIntoView({behavior: "smooth", block: "start"});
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
    showDeskEmpty("The desk needs the server and the database. " +
      "Set DATABASE_URL, run npm run seed, then reload. The lists above still work from the file.");
    return;
  }
  try {
    const response = await fetch("/api/cases/" + encodeURIComponent(key), {signal: abortAfter(8000)});
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "This case is not in the database.");
    paintDesk(payload);
  } catch (error) {
    showDeskEmpty(error.message);
  }
}

function paintDesk(payload) {
  const item = payload.case;
  const workItems = payload.workItems || [];
  const history = payload.history || [];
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
    ["Problem", item.problem],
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
  summary.append(id, dl);

  const main = document.createElement("div");
  main.className = "desk-main";

  if (state.deskNote) {
    main.append(deskMessage(state.deskNote.text, state.deskNote.good));
  }

  const workSection = document.createElement("section");
  workSection.className = "desk-section";
  const workTitle = document.createElement("h4");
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
    for (const work of workItems) {
      list.append(workCard(work, item.key));
    }
    workSection.append(list);
  }
  main.append(workSection);

  const takeSection = document.createElement("section");
  takeSection.className = "desk-section";
  const takeTitle = document.createElement("h4");
  takeTitle.textContent = "Take the case";
  const form = document.createElement("form");
  form.className = "desk-form";
  form.innerHTML = "";
  const owner = textInput("owner", {required: true, placeholder: "Desk officer name"});
  const due = textInput("due", {type: "date"});
  const openedBy = textInput("opened_by", {value: "Desk officer"});
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "button button-primary";
  submit.textContent = "Open work item";
  form.append(
    field("Owner", owner),
    field("Due date", due),
    field("Opened by", openedBy),
    submit,
  );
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

  const historySection = document.createElement("section");
  historySection.className = "desk-section";
  const historyTitle = document.createElement("h4");
  historyTitle.textContent = "History · newest first";
  historySection.append(historyTitle);
  if (!history.length) {
    const line = document.createElement("p");
    line.className = "desk-empty";
    line.textContent = "No history yet.";
    historySection.append(line);
  } else {
    const list = document.createElement("div");
    list.className = "history-list";
    for (const entry of history) {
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

function workCard(work, caseKey) {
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
    work.state,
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
  add.className = "button";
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
    close.className = "button button-primary";
    close.textContent = "Close this case";
    close.addEventListener("click", async () => {
      close.disabled = true;
      try {
        await api("/api/work-items/" + work.id + "/close", "POST", {
          by: by.value.trim() || "Desk officer",
        });
        state.deskNote = {text: "Case closed. A history row was written.", good: true};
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

/* ---------- live feed ---------- */

async function loadLive() {
  const button = $("live-button");
  if (state.source === "live") {
    if (state.sampleCases) {
      setCases(state.sampleCases, "sample", state.sampleLabel);
      setNotice("Back on the sample file.");
      await checkServer();
    }
    return;
  }
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "Loading live feed…";
  setNotice("Asking the live city feed for the newest requests. The sample stays on screen.");
  try {
    const rows = await fetchLive(fetch, LIVE_TIMEOUT_MS, 5000);
    state.server = false;
    setCases(rows, "live", "Live feed · NYC 311");
    setNotice("Live feed loaded at " + new Date().toLocaleTimeString("en-US") +
      ". The desk stays on the sample database.");
    button.textContent = "Back to sample file";
  } catch (error) {
    setNotice(error.message + " The sample file stays on screen.", true);
    button.textContent = label;
  } finally {
    button.disabled = false;
  }
}

/* ---------- wiring ---------- */

function wire() {
  $("filter-borough").addEventListener("change", event => {
    state.filter.borough = event.target.value;
    refresh();
  });
  $("filter-problem").addEventListener("change", event => {
    state.filter.problem = event.target.value;
    refresh();
  });
  $("filter-status").addEventListener("change", event => {
    state.filter.status = event.target.value;
    refresh();
  });
  $("clear-filters").addEventListener("click", () => {
    state.filter = cleanFilter({status: state.filter.status});
    hideDrill();
    refresh({drill: false});
  });
  $("clear-day").addEventListener("click", () => {
    state.filter.day = "";
    refresh({drill: true});
  });
  $("live-button").addEventListener("click", loadLive);
  $("show-all-problems").addEventListener("click", () => {
    state.showAllProblems = !state.showAllProblems;
    if (state.summary) paintProblems(state.summary);
  });
  $("drill-close").addEventListener("click", () => {
    hideDrill();
    $("desk").hidden = true;
    state.deskKey = null;
  });
  $("drill-more").addEventListener("click", () => openDrill(false));

  for (const button of document.querySelectorAll("[data-figure]")) {
    const status = button.dataset.figure;
    button.addEventListener("click", () => {
      state.filter.status = status;
      refresh({drill: true});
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
      setCases(cases, "upload", "Your file · " + file.name);
      setNotice("Reading your file. Borough and problem options now come from it.", false);
    } catch (error) {
      setNotice(error.message + " The current view stays on screen.", true);
    } finally {
      $("upload").value = "";
    }
  });
}

async function boot() {
  wire();
  try {
    await loadSample();
    await checkServer();
  } catch (error) {
    $("answer").textContent = "The sample file could not be opened.";
    $("answer-detail").textContent = "Open a CSV with the same columns to continue.";
    setNotice(error.message, true);
  }
}

boot();
