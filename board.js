import {readRequests} from "./csv.js";
import {byBorough, daily, distinct, meanElapsed, prepare} from "./counts.js";
import {boroughChart, dayChart} from "./charts.js";

const byId = id => document.getElementById(id);
const numbers = new Intl.NumberFormat("en-US");
const pageSize = 12;
const borough = byId("borough");
const problem = byId("problem");
const upload = byId("upload");
let requests = [];
let currentPage = 0;
let loadVersion = 0;
let sortField = "createdStamp";
let sortDirection = -1;
const sortButtons = [...document.querySelectorAll("[data-sort]")];

function compareRows(left, right) {
  const a = left[sortField];
  const b = right[sortField];
  if (a === b) return left.id.localeCompare(right.id);
  if (a === null || a === "") return 1;
  if (b === null || b === "") return -1;
  const step = typeof a === "number" ? a - b : a.localeCompare(b);
  return step * sortDirection;
}

function updateSortLabels() {
  for (const button of sortButtons) {
    const header = button.closest("th");
    if (button.dataset.sort === sortField) {
      header.setAttribute("aria-sort", sortDirection === 1 ? "ascending" : "descending");
    } else {
      header.removeAttribute("aria-sort");
    }
  }
}

for (const button of sortButtons) {
  button.addEventListener("click", () => {
    const field = button.dataset.sort;
    if (field === sortField) {
      sortDirection *= -1;
    } else {
      sortField = field;
      sortDirection = 1;
    }
    updateSortLabels();
    newView();
  });
}

function selectOptions(select, values, placeholder) {
  select.replaceChildren(new Option(placeholder, ""));
  for (const value of values) select.add(new Option(value, value));
}

function hoursText(hours) {
  return Number.isFinite(hours) ? hours.toFixed(1) + " h" : "—";
}

function requestRow(request) {
  const row = document.createElement("tr");
  const cells = [
    request.id, request.created, request.problem, request.borough, request.agency,
    request.status, hoursText(request.elapsed),
  ];
  for (const value of cells) {
    const cell = document.createElement("td");
    cell.textContent = value || "—";
    row.append(cell);
  }
  return row;
}

function showTable(visible) {
  const pages = Math.max(1, Math.ceil(visible.length / pageSize));
  currentPage = Math.max(0, Math.min(currentPage, pages - 1));
  const first = currentPage * pageSize;
  const rows = [...visible].sort(compareRows).slice(first, first + pageSize).map(requestRow);
  if (!rows.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 7;
    cell.className = "no-data";
    cell.textContent = "No requests to show.";
    row.append(cell);
    rows.push(row);
  }
  byId("requests").replaceChildren(...rows);
  byId("page-label").textContent = visible.length
    ? (first + 1) + "–" + Math.min(visible.length, first + pageSize) + " of " + numbers.format(visible.length)
    : "0 requests";
  byId("prev").disabled = currentPage === 0;
  byId("next").disabled = currentPage === pages - 1;
}

function render() {
  const visible = requests.filter(row => (!borough.value || row.borough === borough.value) &&
    (!problem.value || row.problem === problem.value));
  byId("count").textContent = numbers.format(visible.length);
  byId("elapsed").textContent = hoursText(meanElapsed(visible));
  boroughChart(byId("borough-chart"), byBorough(visible));
  dayChart(byId("day-chart"), daily(visible));
  showTable(visible);
}

function showFile(text, title) {
  requests = prepare(readRequests(text));

  currentPage = 0;
  selectOptions(borough, distinct(requests, "borough"), "All boroughs");
  selectOptions(problem, distinct(requests, "problem"), "All problems");
  byId("source-name").textContent = title;
  byId("status").textContent = numbers.format(requests.length) + " requests loaded";
  render();
}

function newView() {
  currentPage = 0;
  render();
}

byId("filters").addEventListener("submit", event => event.preventDefault());
byId("filters").addEventListener("reset", event => {
  event.preventDefault();
  borough.value = "";
  problem.value = "";
  newView();
});
borough.addEventListener("change", newView);
problem.addEventListener("change", newView);
byId("prev").addEventListener("click", () => { currentPage--; render(); });
byId("next").addEventListener("click", () => { currentPage++; render(); });

upload.addEventListener("change", async () => {
  const file = upload.files[0];
  if (!file) return;
  const version = ++loadVersion;
  upload.value = "";
  try {
    const text = await file.text();
    if (version === loadVersion) showFile(text, file.name);
  } catch (error) {
    if (version === loadVersion) byId("status").textContent = error.message;
  }
});

async function openSample() {
  try {
    const response = await fetch("data/requests.csv");
    if (!response.ok) throw new Error("Could not open the sample CSV.");
    const text = await response.text();
    if (!loadVersion) showFile(text, "NYC Open Data · August request sample");
  } catch (error) {
    if (!loadVersion) byId("status").textContent = error.message + " Use Open CSV to choose a file.";
  }
}

render();
openSample();
