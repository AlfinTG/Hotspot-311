import {renderDonut, renderProblemBars, renderTrendChart} from "./visuals.js";
import {createGeoMap} from "./map/geospatial.js";
import {getCityProfile} from "./map/cities.js";
import {buildDepartmentFeatures, extractComplaintFeatures} from "./map/intelligence.js";

const $ = id => document.getElementById(id);
let csrf = sessionStorage.getItem("hotspot311.csrf") || "";
let context = "citizen_operations";
let user;
let requestId = 0;
let geoMap;
let currentRecords = [];
let latestReport = null;
const caseFilters = {q: "", category: "", area: "", status: "", priority: "", sort: "sla"};
const bulkSelected = new Set();
let bulkOptions = null;

const title = value => String(value || "").replace(/_/g, " ").replace(/\b\w/g, char => char.toUpperCase());
const notice = value => { $("unified-notice").textContent = value || ""; };
const daysText = days => (days == null ? "" : `${days}d since submitted`);

async function api(path, options = {}) {
  const headers = {...(options.headers || {})};
  if (options.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  if (options.method && !["GET", "HEAD"].includes(options.method)) headers["x-csrf-token"] = csrf;
  const response = await fetch(`/api/v2/${path}`, {...options, headers, credentials: "same-origin"});
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Request failed.");
  return body;
}

function renderRecord(target, record) {
  const row = document.createElement("button");
  row.type = "button";
  row.className = "unified-record";
  const left = document.createElement("span");
  const name = document.createElement("strong");
  const meta = document.createElement("small");
  name.textContent = `${record.reference} · ${record.category || "Uncategorised"}`;
  const assignee = record.contractorName
    ? `Contractor: ${record.contractorName}`
    : record.officer
      ? `Officer: ${record.officer}`
      : "Unassigned";
  meta.textContent = [
    record.area || "Area unspecified",
    record.department,
    record.canManage ? assignee : null,
    record.priority ? `${record.priority}${record.priorityScore == null ? "" : ` ${record.priorityScore}/100`}` : "Read-only analytics",
    record.canManage ? daysText(record.daysSinceSubmission) : null,
    record.canManage && record.progressPercent > 0 ? `${record.progressPercent}% progress` : null,
  ].filter(Boolean).join(" · ");
  left.append(name, meta);
  const right = document.createElement("span");
  right.className = record.canManage ? "unified-badge" : "unified-readonly";
  right.textContent = record.canManage ? title(record.operationalStatus) : title(record.sourceStatus);
  row.append(left, right);
  row.addEventListener("click", () => showDetail(record));
  target.append(row);
}

function renderQueueRecords(records, message) {
  const target = $("unified-queue");
  target.replaceChildren();
  if (!records.length) { target.textContent = message; return; }
  for (const record of records) {
    const wrapper = document.createElement("div");
    wrapper.className = "unified-queue-row";
    if (user?.role === "ADMIN") {
      const check = document.createElement("input");
      check.type = "checkbox";
      check.disabled = !["SUBMITTED", "UNDER_REVIEW", "ASSIGNED", "REOPENED", "DISPUTED"].includes(record.operationalStatus);
      check.checked = bulkSelected.has(record.reference);
      check.addEventListener("change", () => {
        check.checked ? bulkSelected.add(record.reference) : bulkSelected.delete(record.reference);
        prepareBulkControls().catch(error => notice(error.message));
      });
      wrapper.append(check);
    }
    renderRecord(wrapper, record);
    target.append(wrapper);
  }
  prepareBulkControls().catch(error => notice(error.message));
}

function renderRecords(id, records, message) {
  if (id === "unified-queue" && context === "citizen_operations") return renderQueueRecords(records, message);
  const target = $(id);
  target.replaceChildren();
  if (!records.length) { target.textContent = message; return; }
  records.forEach(record => renderRecord(target, record));
}

async function prepareBulkControls() {
  const form = $("unified-bulk-assignment");
  if (context !== "citizen_operations" || user?.role !== "ADMIN") { form.hidden = true; return; }
  bulkOptions ||= await api("government/assignment-options");
  const department = $("unified-bulk-department");
  const jurisdiction = $("unified-bulk-jurisdiction");
  const officer = $("unified-bulk-officer");
  const typeSelect = $("unified-bulk-assignee-type");
  const contractorInput = $("unified-bulk-contractor");
  const fill = (select, rows, label) => select.replaceChildren(...rows.map(row => Object.assign(document.createElement("option"), {value: row.id, textContent: row[label]})));
  fill(department, bulkOptions.departments, "name");
  fill(jurisdiction, bulkOptions.jurisdictions, "name");
  const fillOfficers = () => fill(officer, bulkOptions.officers.filter(row => row.department_id === department.value), "email");
  fillOfficers();
  department.onchange = fillOfficers;
  typeSelect.onchange = () => {
    const isContractor = typeSelect.value === "contractor";
    contractorInput.hidden = !isContractor;
    contractorInput.required = isContractor;
  };
  $("unified-bulk-count").textContent = `${bulkSelected.size} selected. Assign to department, staff officer, or contractor.`;
  form.hidden = false;
}

function updateFilterOptions(records) {
  const catSelect = $("unified-case-category");
  const areaSelect = $("unified-case-area");
  if (!catSelect || !areaSelect) return;
  const prevCat = caseFilters.category;
  const prevArea = caseFilters.area;
  const categories = [...new Set(records.map(r => r.category).filter(Boolean))].sort();
  const areas = [...new Set(records.map(r => r.area).filter(Boolean))].sort();
  catSelect.replaceChildren(new Option("All categories", ""), ...categories.map(c => new Option(c, c)));
  areaSelect.replaceChildren(new Option("All locations", ""), ...areas.map(a => new Option(a, a)));
  catSelect.value = categories.includes(prevCat) ? prevCat : "";
  areaSelect.value = areas.includes(prevArea) ? prevArea : "";
}

function updateCopy(source) {
  const operations = source === "citizen_operations";
  $("unified-title").textContent = operations ? "Citizen Operations" : "NYC Open Data — Analytics";
  $("unified-subtitle").textContent = operations ? "Authorized citizen complaints, scoped to your workspace and jurisdiction." : "Read-only external analytics. No operational actions are available.";
  $("context-jurisdiction").textContent = operations ? (user?.workspaceId ? "Authorized workspace" : "Authorized operations") : "New York City · read-only";
  $("cases-hint").textContent = operations ? "Organize by category, priority, location, and status. Click any complaint to assign, track progress, or verify completion proof." : "External records remain read-only.";
  $("queue-hint").textContent = operations ? "Prioritized by SLA deadline and submission age. Select cases to assign to a department, officer, or contractor." : "Queues are unavailable for external analytics records.";
  $("map-hint").textContent = operations ? "Individual complaint pins and affected areas from verified operational coordinates." : "NYC borough boundaries and concentrations from the selected NYC dataset.";
}

function renderReports(records) {
  const closed = row => row.source === "citizen_operations" ? ["RESOLVED", "RESOLVED_AWAITING_CONFIRMATION", "CLOSED"].includes(row.operationalStatus) : /closed/i.test(row.sourceStatus || "");
  const areas = new Map();
  const categories = new Map();
  const trend = new Map();
  for (const row of records) {
    const open = !closed(row);
    const area = row.area || "Unknown";
    const category = row.category || "Uncategorised";
    areas.set(area, (areas.get(area) || 0) + (open ? 1 : 0));
    categories.set(category, (categories.get(category) || 0) + (open ? 1 : 0));
    const day = String(row.createdAt || "").slice(0, 10);
    if (day) {
      const bucket = trend.get(day) || {day, created: 0, resolved: 0};
      bucket.created++;
      if (closed(row)) bucket.resolved++;
      trend.set(day, bucket);
    }
  }
  renderDonut($("unified-report-area"), [...areas].map(([borough, open]) => ({borough, open})).sort((a, b) => b.open - a.open), {selected: "", onPick: () => changeView("cases")});
  renderProblemBars($("unified-report-category"), [...categories].map(([problem, open]) => ({problem, open})).sort((a, b) => b.open - a.open).slice(0, 10), {selected: "", onPick: () => changeView("cases")});
  renderTrendChart($("unified-report-trend"), [...trend.values()].sort((a, b) => a.day.localeCompare(b.day)), {granularity: "daily", onGranularityChange: () => {}});
}

function renderResolutionReport(report) {
  latestReport = report;
  const totals = $("unified-resolution-summary");
  const breakdown = $("unified-resolution-breakdown");
  const resolvedBox = $("unified-resolved-records");
  totals.replaceChildren();
  breakdown.replaceChildren();
  if (resolvedBox) resolvedBox.replaceChildren();
  if (!report) {
    totals.hidden = true;
    breakdown.hidden = true;
    if (resolvedBox) resolvedBox.textContent = "Resolved operational records apply only to Citizen Operations.";
    return;
  }
  totals.hidden = false;
  breakdown.hidden = false;
  const summary = report.summary;
  const metrics = [
    ["Resolution rate", `${summary.resolution_rate}%`],
    ["Resolved / closed", summary.resolved_total ?? summary.closed],
    ["Open", summary.open],
    ["Overdue", summary.overdue],
    ["Avg response time", summary.average_response_hours == null ? "—" : `${summary.average_response_hours}h`],
    ["Avg resolution time", summary.average_resolution_hours == null ? "—" : `${summary.average_resolution_hours}h`],
    ["SLA compliance", summary.sla_compliance_rate == null ? "—" : `${summary.sla_compliance_rate}%`],
  ];
  for (const [name, value] of metrics) {
    const card = document.createElement("div");
    card.className = "unified-kpi";
    const labelEl = document.createElement("span");
    labelEl.textContent = name;
    const strong = document.createElement("strong");
    strong.textContent = value;
    card.append(labelEl, strong);
    totals.append(card);
  }
  for (const row of report.byCategory) {
    const line = document.createElement("div");
    line.className = "unified-record";
    const rate = row.total ? Math.round(row.closed * 100 / row.total) : 0;
    const left = document.createElement("span");
    const s = document.createElement("strong");
    s.textContent = row.category;
    const sm = document.createElement("small");
    sm.textContent = `${row.closed} resolved of ${row.total} · ${row.average_resolution_hours == null ? "No completed cases yet" : `${row.average_resolution_hours}h average`}`;
    left.append(s, sm);
    const badge = document.createElement("span");
    badge.className = "unified-badge";
    badge.textContent = `${rate}%`;
    line.append(left, badge);
    breakdown.append(line);
  }
  if (resolvedBox) {
    const records = report.resolvedRecords || [];
    if (!records.length) {
      resolvedBox.textContent = "No resolved complaints recorded yet.";
    } else {
      const wrap = document.createElement("div");
      wrap.className = "unified-table-wrap";
      const table = document.createElement("table");
      table.className = "unified-table";
      table.innerHTML = "<thead><tr><th>Reference</th><th>Category</th><th>Area</th><th>Department</th><th>Assignee</th><th>Response</th><th>Resolution</th><th>Status</th></tr></thead>";
      const tbody = document.createElement("tbody");
      for (const rec of records) {
        const tr = document.createElement("tr");
        const cells = [
          rec.reference,
          rec.category,
          rec.area || "—",
          rec.department || "Unassigned",
          rec.contractor_name ? `Contractor: ${rec.contractor_name}` : (rec.officer_email || "—"),
          rec.response_hours == null ? "—" : `${rec.response_hours}h`,
          rec.resolution_hours == null ? "—" : `${rec.resolution_hours}h`,
          title(rec.status),
        ];
        for (const text of cells) {
          const td = document.createElement("td");
          td.textContent = text;
          tr.append(td);
        }
        tr.style.cursor = "pointer";
        tr.addEventListener("click", () => showDetail({source: "citizen_operations", reference: rec.reference}));
        tbody.append(tr);
      }
      table.append(tbody);
      wrap.append(table);
      resolvedBox.append(wrap);
    }
  }
}

function renderWorkload(workload) {
  const summaryBox = $("unified-workload-summary");
  const target = $("unified-workload");
  summaryBox.replaceChildren();
  target.replaceChildren();
  if (!workload) {
    target.textContent = "Workload metrics apply only to Citizen Operations.";
    return;
  }
  const rows = workload.workloads || [];
  const contractors = workload.contractors || [];
  const totals = rows.reduce((acc, r) => ({
    assigned: acc.assigned + r.assigned,
    completed: acc.completed + r.completed,
    pending: acc.pending + r.pending,
    overdue: acc.overdue + r.overdue,
  }), {assigned: 0, completed: 0, pending: 0, overdue: 0});
  for (const [label, val] of [["Active workers", rows.length], ["Assigned", totals.assigned], ["Completed", totals.completed], ["Pending", totals.pending], ["Overdue", totals.overdue], ["Contractors", contractors.length]]) {
    const card = document.createElement("div");
    card.className = "unified-kpi";
    const sp = document.createElement("span");
    sp.textContent = label;
    const st = document.createElement("strong");
    st.textContent = val;
    card.append(sp, st);
    summaryBox.append(card);
  }
  if (!rows.length && !contractors.length) {
    target.textContent = "No officers or contractors found in this scope.";
    return;
  }
  const wrap = document.createElement("div");
  wrap.className = "unified-table-wrap";
  const table = document.createElement("table");
  table.className = "unified-table";
  table.innerHTML = "<thead><tr><th>Worker / Contractor</th><th>Type</th><th>Department</th><th>Assigned</th><th>Completed</th><th>Pending</th><th>Overdue</th><th>Avg time</th><th>Rate</th></tr></thead>";
  const tbody = document.createElement("tbody");
  const addRow = (name, kind, dept, row) => {
    const tr = document.createElement("tr");
    for (const val of [name, kind, dept || "Unassigned", row.assigned, row.completed, row.pending, row.overdue, row.average_resolution_hours == null ? "—" : `${row.average_resolution_hours}h`, `${row.resolution_rate}%`]) {
      const td = document.createElement("td");
      td.textContent = String(val);
      tr.append(td);
    }
    tbody.append(tr);
  };
  for (const r of rows) addRow(r.email, "Staff officer", r.department, r);
  for (const c of contractors) addRow(c.name, "Contractor", c.department, c);
  table.append(tbody);
  wrap.append(table);
  target.append(wrap);
}

function mapRows(records) {
  return records.map(row => ({
    key: row.reference,
    opened: Date.parse(row.createdAt),
    closed: row.source === "citizen_operations" && ["RESOLVED", "RESOLVED_AWAITING_CONFIRMATION", "CLOSED"].includes(row.operationalStatus)
      ? Date.parse(row.closedAt || row.resolvedAt || row.updatedAt)
      : (/closed/i.test(row.sourceStatus || "") ? Date.parse(row.updatedAt) : null),
    problem: row.category,
    borough: row.area || "Unknown",
    status: row.operationalStatus || row.sourceStatus,
    agency: row.department || "Not stated",
    latitude: row.latitude,
    longitude: row.longitude,
    pastDue: row.sla?.state === "OVERDUE",
    priority: row.priority,
  }));
}

function operationalProfile(records) {
  const points = records.filter(row => Number.isFinite(Number(row.latitude)) && Number.isFinite(Number(row.longitude)));
  if (!points.length) return null;
  const lats = points.map(row => Number(row.latitude));
  const lons = points.map(row => Number(row.longitude));
  const west = Math.min(...lons), east = Math.max(...lons), south = Math.min(...lats), north = Math.max(...lats);
  const pad = 0.02;
  return {
    id: "authorized-service-area",
    name: "Authorized service area",
    bounds: [[west - pad, south - pad], [east + pad, north + pad]],
    center: [(west + east) / 2, (south + north) / 2],
    zoom: 12,
    zoneStrategy: "custom-city-view",
    divisionLabel: "Area",
    divisionPlural: "Areas",
    departments: [],
    supportedLayers: ["complaints", "zones"],
  };
}

function renderAffectedAreas(records) {
  const box = $("unified-map-areas");
  if (!box) return;
  box.replaceChildren();
  const byArea = new Map();
  for (const r of records) {
    const name = r.area || "Area unspecified";
    const entry = byArea.get(name) || {area: name, total: 0, open: 0, critical: 0};
    entry.total++;
    const isClosed = r.source === "citizen_operations" ? r.operationalStatus === "CLOSED" : /closed/i.test(r.sourceStatus || "");
    if (!isClosed) entry.open++;
    if (r.priority === "Critical" || r.sla?.state === "OVERDUE") entry.critical++;
    byArea.set(name, entry);
  }
  const sorted = [...byArea.values()].sort((a, b) => b.open - a.open || b.total - a.total);
  if (!sorted.length) {
    box.textContent = "No area data available.";
    return;
  }
  for (const item of sorted) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "unified-record";
    const left = document.createElement("span");
    const st = document.createElement("strong");
    st.textContent = item.area;
    const sm = document.createElement("small");
    sm.textContent = `${item.open} open · ${item.total} total${item.critical ? ` · ${item.critical} urgent` : ""}`;
    left.append(st, sm);
    const badge = document.createElement("span");
    badge.className = "unified-badge";
    badge.textContent = `${item.open}`;
    btn.append(left, badge);
    btn.addEventListener("click", () => {
      if (context === "citizen_operations") {
        caseFilters.area = item.area === "Area unspecified" ? "" : item.area;
        if ($("unified-case-area")) $("unified-case-area").value = caseFilters.area;
        changeView("cases");
        refresh();
      }
    });
    box.append(btn);
  }
}

function renderMap(records) {
  const mapStatus = $("unified-map-status");
  const legacy = mapRows(records);
  const operations = context === "citizen_operations";
  const profile = operations ? operationalProfile(records) : getCityProfile("nyc");
  renderAffectedAreas(records);
  if (!profile) {
    $("unified-map").replaceChildren();
    mapStatus.textContent = "No verified complaint coordinates are available for this operational context. Affected areas are listed beside the map.";
    return;
  }
  if (!geoMap) {
    geoMap = createGeoMap($("unified-map"), {
      onPickComplaint: key => {
        const row = currentRecords.find(item => item.reference === key);
        if (row) showDetail(row);
      },
    });
  }
  const metric = $("unified-map-metric")?.value || "open";
  const byArea = new Map();
  for (const row of legacy) {
    const item = byArea.get(row.borough) || {borough: row.borough, total: 0, open: 0, closed: 0};
    item.total++;
    if (row.closed) item.closed++;
    else item.open++;
    byArea.set(row.borough, item);
  }
  const complaintFeatures = extractComplaintFeatures(legacy, Date.now(), true);
  geoMap.update({
    cityProfile: profile,
    summary: {byBorough: [...byArea.values()], asOf: new Date().toISOString()},
    cases: legacy,
    metric,
    layers: new Set(operations ? ["complaints", "zones"] : ["zones", "concentration", "departments", "complaints"]),
    departmentsGeoJson: buildDepartmentFeatures(profile, legacy),
    complaintsGeoJson: complaintFeatures.geojson,
    theme: document.documentElement.dataset.theme || "light",
  });
  requestAnimationFrame(() => { try { geoMap.resize(); } catch {} });
  mapStatus.textContent = operations
    ? `${complaintFeatures.exactCount} individual complaint dots mapped · ${complaintFeatures.unmappedCount} records without GPS coordinates.`
    : "NYC borough boundaries and complaint concentrations shown.";
}

async function refresh() {
  const current = ++requestId;
  try {
    const search = new URLSearchParams({source: context, limit: "100"});
    for (const [key, value] of Object.entries(caseFilters)) if (value) search.set(key, value);
    const data = await api(`unified-government/records?${search}`);
    if (current !== requestId) return;
    const records = data.records;
    currentRecords = records;
    updateCopy(context);
    updateFilterOptions(records);
    renderReports(records);
    renderRecords("unified-recent", records.slice(0, 8), "No records in this context.");
    renderRecords("unified-cases", records, "No cases match the current filters.");
    renderRecords("unified-queue", context === "citizen_operations" ? records.filter(row => row.operationalStatus !== "CLOSED") : [], context === "citizen_operations" ? "No active operational cases." : "NYC Analytics is read-only and has no operational queue.");

    const totals = context === "citizen_operations"
      ? [
          ["Pending intake", records.filter(x => ["SUBMITTED", "UNDER_REVIEW"].includes(x.operationalStatus)).length],
          ["Ongoing work", records.filter(x => ["ASSIGNED", "IN_PROGRESS", "REOPENED", "DISPUTED"].includes(x.operationalStatus)).length],
          ["Awaiting verify", records.filter(x => x.operationalStatus === "RESOLUTION_SUBMITTED").length],
          ["Resolved / closed", records.filter(x => ["RESOLVED", "RESOLVED_AWAITING_CONFIRMATION", "CLOSED"].includes(x.operationalStatus)).length],
          ["Critical", records.filter(x => x.priority === "Critical" && x.operationalStatus !== "CLOSED").length],
          ["Overdue", records.filter(x => x.sla?.state === "OVERDUE" && x.operationalStatus !== "CLOSED").length],
        ]
      : [
          ["Records", records.length],
          ["Open", records.filter(x => !x.sourceStatus?.toLowerCase().includes("closed")).length],
          ["Source", "NYC"],
          ["Actions", "Read-only"],
        ];
    const kpis = $("unified-kpis");
    kpis.replaceChildren();
    for (const [name, value] of totals) {
      const card = document.createElement("div");
      card.className = "unified-kpi";
      const sp = document.createElement("span");
      sp.textContent = name;
      const st = document.createElement("strong");
      st.textContent = value;
      card.append(sp, st);
      kpis.append(card);
    }

    if (context === "citizen_operations") {
      const [workload, briefing, report] = await Promise.all([api("government/workload"), api("government/briefing"), api("government/reports")]);
      if (current !== requestId) return;
      renderResolutionReport(report);
      renderWorkload(workload);
      renderRecords("unified-briefing", briefing.escalations.map(row => ({reference: row.reference, category: row.body, area: row.severity, canManage: true, operationalStatus: "Alert"})), "No active escalations.");
    } else {
      renderResolutionReport(null);
      renderWorkload(null);
      renderRecords("unified-briefing", [], "Daily briefing applies only to Citizen Operations.");
    }
    if (!document.querySelector('[data-panel="map"]').hidden) renderMap(records);
  } catch (error) {
    if (current === requestId) notice(error.message);
  }
}

function changeView(view) {
  document.querySelectorAll("[data-panel]").forEach(panel => panel.hidden = panel.dataset.panel !== view);
  document.querySelectorAll("[data-view]").forEach(button => button.classList.toggle("is-current", button.dataset.view === view));
  location.hash = view;
  if (view === "map") {
    api(`unified-government/records?source=${encodeURIComponent(context)}&limit=100`)
      .then(data => { currentRecords = data.records; renderMap(data.records); })
      .catch(error => notice(error.message));
  }
}

const photoData = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(new Error("Photo could not be read."));
  reader.readAsDataURL(file);
});

function buildSelect(rows, current, labelKey = "name") {
  const s = document.createElement("select");
  for (const r of rows) {
    const o = document.createElement("option");
    o.value = r.id;
    o.textContent = r[labelKey] || r.email;
    o.selected = r.id === current;
    s.append(o);
  }
  return s;
}

async function showDetail(record) {
  try {
    const data = await api(`unified-government/records/${encodeURIComponent(record.source)}/${encodeURIComponent(record.reference)}`);
    changeView("cases");
    const panel = $("unified-detail");
    const item = data.record;
    panel.hidden = false;
    panel.replaceChildren();

    const heading = document.createElement("h2");
    heading.textContent = `${item.reference} · ${title(item.operationalStatus || item.sourceStatus)}`;
    const description = document.createElement("p");
    description.textContent = item.description || "This external analytics record is read-only and has no private complaint description.";
    const assignee = item.contractorName
      ? `Contractor: ${item.contractorName}`
      : item.officer
        ? `Assigned officer: ${item.officer}`
        : "Unassigned";
    const facts = document.createElement("p");
    facts.className = "panel-hint";
    facts.textContent = [
      item.area,
      item.department,
      item.canManage ? assignee : null,
      item.priority ? `${item.priority} ${item.priorityScore || ""}/100` : "Read-only source",
      item.canManage ? daysText(item.daysSinceSubmission) : null,
      item.slaDueAt ? `SLA: ${new Date(item.slaDueAt).toLocaleString()}` : "",
    ].filter(Boolean).join(" · ");
    panel.append(heading, description, facts);

    if (!data.readOnly) {
      const progWrap = document.createElement("div");
      progWrap.className = "unified-progress-bar";
      const progFill = document.createElement("div");
      progFill.className = "unified-progress-fill";
      progFill.style.width = `${item.operationalStatus === "CLOSED" ? 100 : (item.progressPercent || 0)}%`;
      progWrap.append(progFill);
      const progLabel = document.createElement("p");
      progLabel.className = "panel-hint";
      progLabel.textContent = `Work progress: ${item.operationalStatus === "CLOSED" ? 100 : (item.progressPercent || 0)}%${item.lastProgressNote ? ` — ${item.lastProgressNote}` : ""}`;
      panel.append(progWrap, progLabel);

      // Evidence viewer (Citizen report photos + Worker completion proof)
      if (data.evidence?.length) {
        const evSec = document.createElement("div");
        evSec.className = "unified-detail-section";
        const evHead = document.createElement("h3");
        evHead.textContent = "Submitted photos & completion proof";
        const grid = document.createElement("div");
        grid.className = "unified-evidence-grid";
        for (const ev of data.evidence) {
          const card = document.createElement("div");
          card.className = "unified-evidence-card";
          const img = document.createElement("img");
          img.src = `/api/v2/government/evidence/${encodeURIComponent(ev.id)}`;
          img.alt = ev.kind === "resolution" ? "Completion proof photo" : "Citizen report photo";
          const cap = document.createElement("small");
          cap.textContent = `${ev.kind === "resolution" ? "Completion proof" : "Citizen report"} · ${new Date(ev.created_at).toLocaleString()}`;
          card.append(img, cap);
          grid.append(card);
        }
        evSec.append(evHead, grid);
        panel.append(evSec);
      }

      const status = item.operationalStatus;

      // Work Assignment (Department, Officer or Contractor)
      if (["SUBMITTED", "UNDER_REVIEW", "ASSIGNED", "REOPENED", "DISPUTED"].includes(status)) {
        bulkOptions ||= await api("government/assignment-options");
        if (bulkOptions.departments.length && bulkOptions.jurisdictions.length && bulkOptions.officers.length) {
          const assignSec = document.createElement("div");
          assignSec.className = "unified-detail-section";
          const assignHead = document.createElement("h3");
          assignHead.textContent = "Work assignment (department, officer or contractor)";
          const assignForm = document.createElement("form");
          assignForm.className = "unified-status-form";
          const dep = buildSelect(bulkOptions.departments, item.departmentId);
          const jur = buildSelect(bulkOptions.jurisdictions, item.jurisdictionId);
          const typeSel = buildSelect([{id: "officer", name: "Staff officer"}, {id: "contractor", name: "Contractor / crew"}], item.assigneeType || "officer");
          const off = buildSelect(bulkOptions.officers.filter(o => o.department_id === dep.value), item.officerId, "email");
          dep.onchange = () => {
            off.replaceChildren(...bulkOptions.officers.filter(o => o.department_id === dep.value).map(o => Object.assign(document.createElement("option"), {value: o.id, textContent: o.email})));
          };
          const contractor = document.createElement("input");
          contractor.placeholder = "Contractor / crew name";
          contractor.maxLength = 120;
          contractor.value = item.contractorName || "";
          contractor.hidden = typeSel.value !== "contractor";
          typeSel.onchange = () => {
            contractor.hidden = typeSel.value !== "contractor";
            contractor.required = typeSel.value === "contractor";
          };
          const due = document.createElement("input");
          due.type = "date";
          if (item.assignmentDueAt) due.value = String(item.assignmentDueAt).slice(0, 10);
          const btn = document.createElement("button");
          btn.type = "submit";
          btn.className = "button button-solid";
          btn.textContent = item.officer ? "Reassign work" : "Assign work";
          assignForm.append(dep, jur, typeSel, off, contractor, due, btn);
          assignForm.addEventListener("submit", async event => {
            event.preventDefault();
            try {
              await api(`government/complaints/${encodeURIComponent(item.reference)}/assignments`, {
                method: "POST",
                body: JSON.stringify({
                  departmentId: dep.value,
                  jurisdictionId: jur.value,
                  officerId: off.value,
                  assigneeType: typeSel.value,
                  contractorName: typeSel.value === "contractor" ? contractor.value.trim() : "",
                  dueAt: due.value || undefined,
                }),
              });
              notice("Work assignment saved.");
              await refresh();
              await showDetail(item);
            } catch (error) { notice(error.message); }
          });
          assignSec.append(assignHead, assignForm);
          panel.append(assignSec);
        }
      }

      // Ongoing Work Progress Tracking
      if (["ASSIGNED", "IN_PROGRESS", "REOPENED", "DISPUTED"].includes(status)) {
        const progSec = document.createElement("div");
        progSec.className = "unified-detail-section";
        const progHead = document.createElement("h3");
        progHead.textContent = "Update work progress";
        const progForm = document.createElement("form");
        progForm.className = "unified-status-form";
        const pct = document.createElement("input");
        pct.type = "number";
        pct.min = "0";
        pct.max = "100";
        pct.value = String(item.progressPercent || 50);
        pct.placeholder = "%";
        const pnote = document.createElement("input");
        pnote.required = true;
        pnote.minLength = 3;
        pnote.maxLength = 500;
        pnote.placeholder = "Field progress update (e.g. Crew dispatched, materials ordered)";
        const pbtn = document.createElement("button");
        pbtn.type = "submit";
        pbtn.className = "button button-ghost";
        pbtn.textContent = "Save progress";
        progForm.append(pct, pnote, pbtn);
        progForm.addEventListener("submit", async event => {
          event.preventDefault();
          try {
            await api(`government/complaints/${encodeURIComponent(item.reference)}/progress`, {
              method: "POST",
              body: JSON.stringify({progressPercent: Number(pct.value), note: pnote.value}),
            });
            notice("Progress update recorded.");
            await refresh();
            await showDetail(item);
          } catch (error) { notice(error.message); }
        });
        progSec.append(progHead, progForm);
        panel.append(progSec);
      }

      // Upload completion proof
      if (["ASSIGNED", "RESOLUTION_SUBMITTED", "RESOLVED"].includes(status)) {
        const evFormSec = document.createElement("div");
        evFormSec.className = "unified-detail-section";
        const evFormHead = document.createElement("h3");
        evFormHead.textContent = "Upload completion proof";
        const evidence = document.createElement("form");
        evidence.className = "unified-status-form";
        const file = document.createElement("input");
        file.type = "file";
        file.accept = "image/jpeg,image/png,image/webp";
        file.required = true;
        const share = document.createElement("input");
        share.type = "checkbox";
        share.checked = true;
        const submit = document.createElement("button");
        submit.type = "submit";
        submit.className = "button button-ghost";
        submit.textContent = "Upload completion proof";
        evidence.append(file, share, document.createTextNode(" Share proof with citizen"), submit);
        evidence.addEventListener("submit", async event => {
          event.preventDefault();
          try {
            await api(`government/complaints/${encodeURIComponent(item.reference)}/evidence`, {
              method: "POST",
              body: JSON.stringify({photo: await photoData(file.files[0]), shareWithCitizen: share.checked}),
            });
            notice("Completion proof uploaded.");
            await showDetail(item);
          } catch (error) { notice(error.message); }
        });
        evFormSec.append(evFormHead, evidence);
        panel.append(evFormSec);
      }

      // Lifecycle / Resolution Verification
      const next = {SUBMITTED: "UNDER_REVIEW", ASSIGNED: "RESOLUTION_SUBMITTED", RESOLUTION_SUBMITTED: "RESOLVED_AWAITING_CONFIRMATION", DISPUTED: "UNDER_REVIEW", REOPENED: "UNDER_REVIEW"}[status];
      if (status === "RESOLUTION_SUBMITTED" && user.role === "ADMIN") {
        const verSec = document.createElement("div");
        verSec.className = "unified-detail-section";
        const verHead = document.createElement("h3");
        verHead.textContent = "Resolution verification";
        const verForm = document.createElement("form");
        verForm.className = "unified-status-form";
        const resNote = document.createElement("textarea");
        resNote.required = true;
        resNote.minLength = 8;
        resNote.placeholder = "Verified resolution summary (8+ characters)";
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "button button-solid";
        closeBtn.textContent = "Verify & close case";
        const notifyBtn = document.createElement("button");
        notifyBtn.type = "button";
        notifyBtn.className = "button button-ghost";
        notifyBtn.textContent = "Verify & request citizen confirmation";
        const reworkBtn = document.createElement("button");
        reworkBtn.type = "button";
        reworkBtn.className = "button button-ghost";
        reworkBtn.textContent = "Return for rework";

        const submitVerify = async awaitCitizen => {
          try {
            await api(`government/complaints/${encodeURIComponent(item.reference)}/verify-close`, {
              method: "POST",
              body: JSON.stringify({resolutionNote: resNote.value, awaitCitizenConfirmation: awaitCitizen, version: item.version}),
            });
            notice(awaitCitizen ? "Resolution verified and citizen notified." : "Resolution verified and case closed.");
            await refresh();
            await showDetail(item);
          } catch (error) { notice(error.message); }
        };
        closeBtn.addEventListener("click", () => submitVerify(false));
        notifyBtn.addEventListener("click", () => submitVerify(true));
        reworkBtn.addEventListener("click", async () => {
          try {
            await api(`government/complaints/${encodeURIComponent(item.reference)}/rework`, {
              method: "POST",
              body: JSON.stringify({note: resNote.value || "Additional work required.", version: item.version}),
            });
            notice("Returned to worker for rework.");
            await refresh();
            await showDetail(item);
          } catch (error) { notice(error.message); }
        });
        verForm.append(resNote, closeBtn, notifyBtn, reworkBtn);
        verSec.append(verHead, verForm);
        panel.append(verSec);
      } else if (next && (next !== "RESOLVED_AWAITING_CONFIRMATION" || user.role === "ADMIN")) {
        const form = document.createElement("form");
        form.className = "unified-status-form";
        const message = document.createElement("input");
        message.required = true;
        message.maxLength = 500;
        message.placeholder = "Public progress update";
        const submit = document.createElement("button");
        submit.className = "button button-solid";
        submit.textContent = next === "RESOLUTION_SUBMITTED" ? "Submit completion proof for verification" : `Move to ${title(next)}`;
        form.append(message, submit);
        form.addEventListener("submit", async event => {
          event.preventDefault();
          try {
            await api(`government/complaints/${encodeURIComponent(item.reference)}/status`, {
              method: "POST",
              body: JSON.stringify({status: next, publicMessage: message.value, version: item.version}),
            });
            notice("Case status updated.");
            await refresh();
            await showDetail(item);
          } catch (error) { notice(error.message); }
        });
        panel.append(form);
      } else if (status === "RESOLUTION_SUBMITTED" && user.role !== "ADMIN") {
        const review = document.createElement("p");
        review.className = "panel-hint";
        review.textContent = "Completion proof is awaiting authorized officer verification.";
        panel.append(review);
      }
    }

    const history = document.createElement("ol");
    history.className = "unified-history";
    for (const event of data.history || []) {
      const entry = document.createElement("li");
      entry.textContent = `${title(event.new_status)} — ${event.public_message || "No public update"} (${new Date(event.created_at).toLocaleString()})`;
      history.append(entry);
    }
    if (history.children.length) panel.append(history);
    panel.scrollIntoView({behavior: "smooth", block: "nearest"});
  } catch (error) {
    notice(error.message);
  }
}

async function boot() {
  const me = await fetch("/api/v2/auth/me", {credentials: "same-origin"});
  if (!me.ok) return location.replace("/#/");
  const account = await me.json();
  if (!["OFFICER", "ADMIN"].includes(account.user.role)) return location.replace("/#/");
  const token = csrf ? {csrfToken: csrf} : await fetch("/api/v2/auth/csrf", {credentials: "same-origin"}).then(response => response.json());
  csrf = token.csrfToken || csrf;
  sessionStorage.setItem("hotspot311.csrf", csrf);
  const contexts = await api("unified-government/contexts");
  user = contexts.user;
  context = contexts.defaultContext;
  const select = $("context-select");
  contexts.contexts.forEach(item => {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = item.label;
    select.append(option);
  });
  select.value = context;
  select.addEventListener("change", () => {
    context = select.value;
    requestId += 1;
    refresh();
  });
  document.querySelectorAll("[data-view]").forEach(button => button.addEventListener("click", () => changeView(button.dataset.view)));
  const initial = location.hash.slice(1);
  if (initial && document.querySelector(`[data-panel="${initial}"]`)) changeView(initial);
  await refresh();
}

$("unified-theme").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("hotspot-theme", next);
  if (!document.querySelector('[data-panel="map"]').hidden && currentRecords.length) renderMap(currentRecords);
});
$("unified-logout").addEventListener("click", async () => {
  try { await fetch("/api/v2/auth/logout", {method: "POST", headers: {"x-csrf-token": csrf}, credentials: "same-origin"}); }
  finally { sessionStorage.clear(); location.assign("/#/"); }
});
$("unified-case-filters").addEventListener("submit", event => {
  event.preventDefault();
  caseFilters.q = $("unified-case-search").value.trim();
  caseFilters.category = $("unified-case-category").value;
  caseFilters.area = $("unified-case-area").value;
  caseFilters.status = $("unified-case-status").value;
  caseFilters.priority = $("unified-case-priority").value;
  caseFilters.sort = $("unified-case-sort").value;
  refresh();
});
$("unified-bulk-assignment").addEventListener("submit", async event => {
  event.preventDefault();
  if (!bulkSelected.size) return notice("Select one or more eligible complaints first.");
  if (!confirm(`Assign ${bulkSelected.size} selected complaint${bulkSelected.size === 1 ? "" : "s"}?`)) return;
  try {
    const assigneeType = $("unified-bulk-assignee-type").value;
    const result = await api("government/bulk-assign", {
      method: "POST",
      body: JSON.stringify({
        references: [...bulkSelected],
        departmentId: $("unified-bulk-department").value,
        jurisdictionId: $("unified-bulk-jurisdiction").value,
        officerId: $("unified-bulk-officer").value,
        assigneeType,
        contractorName: assigneeType === "contractor" ? $("unified-bulk-contractor").value.trim() : "",
        note: $("unified-bulk-note").value,
      }),
    });
    bulkSelected.clear();
    notice(`${result.successful.length} assigned; ${result.failed.length} unavailable.`);
    await refresh();
  } catch (error) { notice(error.message); }
});
$("unified-map-metric")?.addEventListener("change", () => { if (currentRecords.length) renderMap(currentRecords); });
$("unified-export-report")?.addEventListener("click", () => {
  const rows = latestReport?.resolvedRecords || [];
  if (!rows.length) return notice("No resolved records to export yet.");
  const csvCell = v => {
    const s = String(v ?? "");
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ["Reference", "Category", "Area", "Department", "Officer", "Contractor", "Response Hours", "Resolution Hours", "Status", "Created At", "Resolved At", "Closed At"];
  const lines = [header.join(","), ...rows.map(r => [r.reference, r.category, r.area, r.department, r.officer_email, r.contractor_name, r.response_hours, r.resolution_hours, r.status, r.created_at, r.resolved_at, r.closed_at].map(csvCell).join(","))];
  const blob = new Blob([lines.join("\n")], {type: "text/csv;charset=utf-8"});
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "hotspot-311-resolved-report.csv";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$("context-select").addEventListener("change", () => {
  if (!document.querySelector('[data-panel="map"]').hidden) {
    setTimeout(() => api(`unified-government/records?source=${encodeURIComponent(context)}&limit=100`).then(data => {
      currentRecords = data.records;
      renderMap(data.records);
    }).catch(error => notice(error.message)), 0);
  }
});
boot().catch(error => notice(error.message));
