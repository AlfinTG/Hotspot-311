const $ = id => document.getElementById(id);
let csrfToken = sessionStorage.getItem("hotspot311.csrf") || "";
let locationPoint = null;
let reportMap = null;
let locationMarker = null;
let categoryManuallyChosen = false;
let classificationRequest = 0;
let cachedComplaints = [];

async function api(path, options = {}) {
  const headers = {...(options.headers || {})};
  if (options.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  if (options.method && !["GET", "HEAD"].includes(options.method)) headers["x-csrf-token"] = csrfToken;
  const response = await fetch(`/api/v2/citizen${path}`, {...options, headers, credentials: "same-origin"});
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "The request could not be completed.");
  return body;
}
function notice(message) { $("citizen-notice").textContent = message || ""; }
function formatStatus(value) { return String(value || "").replace(/_/g, " ").replace(/\b\w/g, char => char.toUpperCase()); }
function empty(message) { const node = document.createElement("p"); node.className = "citizen-empty"; node.textContent = message; return node; }
function setAiAnalysis(message, {loading = false, suggested = false} = {}) {
  const analysis = $("report-ai-analysis");
  const badge = $("report-ai-suggested");
  analysis.textContent = loading ? "Analyzing your photo…" : message;
  analysis.hidden = !analysis.textContent;
  analysis.classList.toggle("is-loading", loading);
  badge.hidden = !suggested;
}
async function loadCategories() {
  const data = await api("/complaint-categories");
  const select = $("report-category");
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Choose a category";
  select.append(placeholder);
  for (const category of data.categories) {
    const option = document.createElement("option");
    option.value = category.label;
    option.textContent = category.label;
    select.append(option);
  }
}
async function classifySelectedPhoto(photo, request) {
  if (!photo || !$("report-ai-consent").checked || categoryManuallyChosen) return;
  setAiAnalysis("", {loading: true});
  try {
    const data = await api("/complaints/classify-image", {method: "POST", body: JSON.stringify({photo, consent: true})});
    if (request !== classificationRequest || categoryManuallyChosen) return;
    const suggestion = data.suggestion;
    if (!suggestion?.category_label) return setAiAnalysis("No confident category suggestion. Please choose one yourself.");
    $("report-category").value = suggestion.category_label;
    setAiAnalysis(`${suggestion.detected_issue}. ${suggestion.reason}`, {suggested: true});
  } catch (error) {
    if (request === classificationRequest) setAiAnalysis(error.message || "We could not suggest a category. Please choose one yourself.");
  }
}
function setLocation(latitude, longitude, message) {
  locationPoint = {latitude, longitude};
  $("report-location-status").textContent = message || `Pinned at ${latitude.toFixed(4)}, ${longitude.toFixed(4)}. You can still update the area.`;
  if (reportMap) {
    if (!locationMarker) locationMarker = new maplibregl.Marker({color: "#f97316"}).setLngLat([longitude, latitude]).addTo(reportMap);
    else locationMarker.setLngLat([longitude, latitude]);
    reportMap.flyTo({center: [longitude, latitude], zoom: Math.max(reportMap.getZoom(), 14), essential: true});
  }
}
function initialiseMap() {
  if (!window.maplibregl || reportMap) return;
  reportMap = new maplibregl.Map({
    container: "report-map",
    style: {
      version: 8,
      sources: {
        osm: {
          type: "raster",
          tiles: ["https://a.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png", "https://b.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png"],
          tileSize: 256,
          attribution: "© OpenStreetMap contributors",
        },
      },
      layers: [{id: "osm", type: "raster", source: "osm"}],
    },
    center: [-73.9857, 40.7484],
    zoom: 10,
  });
  reportMap.addControl(new maplibregl.NavigationControl(), "top-right");
  reportMap.on("click", event => setLocation(event.lngLat.lat, event.lngLat.lng, "Map pin added. You can still update the area."));
}

function switchView(view) {
  for (const panel of document.querySelectorAll("[data-panel]")) panel.hidden = panel.dataset.panel !== view;
  for (const button of document.querySelectorAll("[data-view]")) button.classList.toggle("is-active", button.dataset.view === view);
  if (view === "dashboard") loadDashboard();
  if (view === "report") setTimeout(() => { initialiseMap(); if (reportMap) reportMap.resize(); }, 0);
  if (view === "complaints") loadComplaints();
  if (view === "notifications") loadNotifications();
  if (view === "account") loadAccount();
}

async function loadDashboard() {
  const data = await api("/dashboard");
  const stats = $("citizen-stats");
  stats.replaceChildren();
  for (const [label, value] of [["Total complaints", data.stats.total], ["Submitted", data.stats.submitted], ["In progress", data.stats.in_progress], ["Resolved", data.stats.resolved]]) {
    const card = document.createElement("div");
    card.className = "citizen-stat";
    const span = document.createElement("span");
    span.textContent = label;
    const strong = document.createElement("strong");
    strong.textContent = value;
    card.append(span, strong);
    stats.append(card);
  }
  renderComplaints($("citizen-recent"), data.recent, "No complaints yet. Report an issue when you spot one.");
}

function renderComplaints(target, complaints, noResults) {
  target.replaceChildren();
  if (!complaints.length) return target.append(empty(noResults));
  for (const item of complaints) {
    const row = document.createElement("button");
    const left = document.createElement("span");
    const title = document.createElement("strong");
    const detail = document.createElement("small");
    const status = document.createElement("span");
    row.type = "button";
    row.className = "citizen-row";
    row.dataset.reference = item.reference;
    title.textContent = item.reference;
    const days = item.days_since_submission != null ? `${item.days_since_submission}d ago` : new Date(item.created_at).toLocaleDateString();
    detail.textContent = [item.category, item.area, item.department, days].filter(Boolean).join(" · ");
    status.className = "citizen-status";
    status.dataset.status = item.status;
    status.textContent = formatStatus(item.status);
    left.append(title, detail);
    row.append(left, status);
    row.addEventListener("click", () => {
      switchView("complaints");
      openComplaint(item.reference);
    });
    target.append(row);
  }
}

function applyComplaintFilters() {
  const needle = ($("citizen-search")?.value || "").trim().toLowerCase();
  const statusGroup = $("citizen-status-filter")?.value || "";
  const filtered = cachedComplaints.filter(item => {
    if (statusGroup === "pending" && !["SUBMITTED", "UNDER_REVIEW"].includes(item.status)) return false;
    if (statusGroup === "ongoing" && !["ASSIGNED", "IN_PROGRESS", "RESOLUTION_SUBMITTED", "DISPUTED", "REOPENED"].includes(item.status)) return false;
    if (statusGroup === "resolved" && !["RESOLVED", "RESOLVED_AWAITING_CONFIRMATION", "CLOSED"].includes(item.status)) return false;
    if (needle) {
      const hay = [item.reference, item.category, item.area, item.description, item.department].join(" ").toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
  renderComplaints($("citizen-complaints"), filtered, cachedComplaints.length ? "No complaints match your filter." : "You have not submitted any complaints.");
}

async function loadComplaints() {
  const data = await api("/complaints");
  cachedComplaints = data.complaints;
  applyComplaintFilters();
}

async function openComplaint(reference) {
  const data = await api(`/complaints/${encodeURIComponent(reference)}`);
  const c = data.complaint;
  const detail = $("citizen-detail");
  detail.hidden = false;
  detail.replaceChildren();

  const heading = document.createElement("h2");
  heading.textContent = `${c.reference} · ${formatStatus(c.status)}`;
  const banner = document.createElement("p");
  banner.className = "citizen-resolution-banner" + (c.is_resolved ? " is-resolved" : "");
  banner.textContent = c.status === "CLOSED"
    ? `Resolved & Closed${c.closed_at ? ` on ${new Date(c.closed_at).toLocaleDateString()}` : ""}.`
    : c.status === "RESOLVED_AWAITING_CONFIRMATION"
      ? "City team marked this issue resolved — please confirm or dispute below."
      : `Not yet resolved · ${formatStatus(c.status)} (${c.days_since_submission ?? 0} days since submission).`;

  const meta = document.createElement("p");
  meta.className = "field-help";
  meta.textContent = [c.category, c.area, c.department || "Intake team", c.contractor_name ? `Crew: ${c.contractor_name}` : null, c.priority ? `Priority: ${c.priority}` : null, c.progress_percent ? `Progress: ${c.progress_percent}%` : null].filter(Boolean).join(" · ");

  const description = document.createElement("p");
  description.textContent = c.description;
  detail.append(heading, banner, meta, description);

  if (c.resolution_note) {
    const resNote = document.createElement("p");
    resNote.className = "ai-analysis";
    resNote.textContent = `Verified resolution note: ${c.resolution_note}`;
    detail.append(resNote);
  }

  if (data.evidence?.length) {
    const evGrid = document.createElement("div");
    evGrid.className = "citizen-evidence-grid";
    for (const ev of data.evidence) {
      const card = document.createElement("figure");
      card.className = "citizen-evidence-card";
      const img = document.createElement("img");
      img.src = `/api/v2/citizen/evidence/${encodeURIComponent(ev.id)}`;
      img.alt = ev.kind === "resolution" ? "Completion proof photo" : "Submitted complaint photo";
      const cap = document.createElement("figcaption");
      cap.textContent = ev.kind === "resolution" ? "Completion proof" : "Your submitted photo";
      card.append(img, cap);
      evGrid.append(card);
    }
    detail.append(evGrid);
  }

  if (c.status === "RESOLVED_AWAITING_CONFIRMATION") {
    const response = document.createElement("form");
    response.className = "citizen-form";
    const noteField = document.createElement("textarea");
    noteField.placeholder = "Optional comment for the city";
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.className = "button button-solid";
    confirm.textContent = "Confirm resolution";
    const dispute = document.createElement("button");
    dispute.type = "button";
    dispute.className = "button button-ghost";
    dispute.textContent = "Dispute resolution";
    const send = async value => {
      try {
        await api(`/complaints/${encodeURIComponent(reference)}/resolution-response`, {method: "POST", body: JSON.stringify({response: value, note: noteField.value})});
        notice(value === "CONFIRMED" ? "Resolution confirmed. The complaint is closed." : "Resolution disputed. The complaint was routed for review.");
        await loadComplaints();
        openComplaint(reference);
      } catch (error) { notice(error.message); }
    };
    confirm.addEventListener("click", () => send("CONFIRMED"));
    dispute.addEventListener("click", () => send("DISPUTED"));
    response.append(noteField, confirm, dispute);
    detail.append(response);
  }

  const timeline = document.createElement("ol");
  timeline.className = "citizen-timeline";
  for (const event of data.history || []) {
    const li = document.createElement("li");
    li.textContent = `${formatStatus(event.new_status)} — ${event.public_message || "Status updated"} (${new Date(event.created_at).toLocaleString()})`;
    timeline.append(li);
  }
  detail.append(timeline);
  detail.scrollIntoView({behavior: "smooth", block: "nearest"});
}

async function loadNotifications() {
  const data = await api("/notifications");
  const target = $("citizen-notifications");
  target.replaceChildren();
  if (!data.notifications.length) return target.append(empty("No updates yet."));
  for (const item of data.notifications) {
    const row = document.createElement("div");
    const content = document.createElement("span");
    const when = document.createElement("small");
    row.className = "citizen-row";
    content.textContent = item.body;
    when.textContent = `${item.reference || ""} · ${new Date(item.created_at).toLocaleString()}`;
    content.append(when);
    row.append(content);
    target.append(row);
  }
}

async function loadAccount() {
  const data = await api("/account");
  const card = $("citizen-account");
  const heading = document.createElement("h2");
  const email = document.createElement("p");
  const verification = document.createElement("p");
  heading.textContent = "Account";
  email.textContent = data.user.email;
  verification.textContent = data.user.emailVerified ? "Email verified" : "Email verification pending";
  card.replaceChildren(heading, email, verification);
}

async function boot() {
  const me = await fetch("/api/v2/auth/me", {credentials: "same-origin"});
  if (!me.ok) return location.replace("/#/");
  const account = await me.json();
  if (account.user.role !== "CITIZEN") return location.replace("/#/");
  $("citizen-email").textContent = account.user.email;
  if (!csrfToken) {
    const token = await fetch("/api/v2/auth/csrf", {credentials: "same-origin"}).then(response => response.json());
    csrfToken = token.csrfToken || "";
    sessionStorage.setItem("hotspot311.csrf", csrfToken);
  }
  await loadCategories();
  await loadDashboard();
}

for (const button of document.querySelectorAll("[data-view]")) button.addEventListener("click", () => { notice(""); switchView(button.dataset.view); });
$("citizen-search")?.addEventListener("input", applyComplaintFilters);
$("citizen-status-filter")?.addEventListener("change", applyComplaintFilters);
$("citizen-track-form")?.addEventListener("submit", async event => {
  event.preventDefault();
  const ref = $("citizen-track-input").value.trim();
  const result = $("citizen-track-result");
  if (!ref) return;
  try {
    const res = await fetch(`/api/track/${encodeURIComponent(ref)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Complaint not found.");
    result.hidden = false;
    result.replaceChildren();
    const h2 = document.createElement("h2");
    h2.textContent = `${data.reference} · ${data.isResolved ? "Resolved" : "In Progress / Pending"}`;
    const p = document.createElement("p");
    p.className = "citizen-resolution-banner" + (data.isResolved ? " is-resolved" : "");
    p.textContent = `Status: ${formatStatus(data.status)} · ${data.category} · ${data.area} · ${data.daysSinceSubmission} days since submission`;
    const dept = document.createElement("p");
    dept.className = "field-help";
    dept.textContent = `Department: ${data.department}${data.resolvedAt ? ` · Resolved on ${new Date(data.resolvedAt).toLocaleDateString()}` : ""}`;
    const list = document.createElement("ol");
    list.className = "citizen-timeline";
    for (const ev of data.timeline || []) {
      const li = document.createElement("li");
      li.textContent = `${formatStatus(ev.status)} — ${ev.message || "Update"}${ev.at ? ` (${new Date(ev.at).toLocaleString()})` : ""}`;
      list.append(li);
    }
    result.append(h2, p, dept, list);
  } catch (error) {
    result.hidden = false;
    result.replaceChildren(empty(error.message));
  }
});
$("report-location").addEventListener("click", () => navigator.geolocation?.getCurrentPosition(position => setLocation(position.coords.latitude, position.coords.longitude), () => { $("report-location-status").textContent = "Location was unavailable. Click the map or enter an area manually."; }, {maximumAge: 300000, timeout: 10000}));
$("report-category").addEventListener("change", () => { categoryManuallyChosen = true; $("report-ai-suggested").hidden = true; });
$("report-ai-consent").addEventListener("change", () => {
  const preview = $("report-photo-preview");
  if ($("report-ai-consent").checked && !categoryManuallyChosen && !preview.hidden) classifySelectedPhoto(preview.src, classificationRequest);
  if (!$("report-ai-consent").checked) setAiAnalysis("");
});
$("report-photo").addEventListener("change", event => {
  const file = event.target.files?.[0]; const preview = $("report-photo-preview"); const removeBtn = $("report-photo-remove"); const request = ++classificationRequest;
  if (!file) { preview.hidden = true; if (removeBtn) removeBtn.hidden = true; return setAiAnalysis(""); }
  if (file.size > 5 * 1024 * 1024) { event.target.value = ""; preview.hidden = true; if (removeBtn) removeBtn.hidden = true; setAiAnalysis(""); return notice("Choose a photo under 5 MB."); }
  const reader = new FileReader();
  reader.onload = () => { if (request !== classificationRequest) return; preview.src = reader.result; preview.hidden = false; if (removeBtn) removeBtn.hidden = false; classifySelectedPhoto(reader.result, request); };
  reader.readAsDataURL(file);
});
$("report-photo-remove")?.addEventListener("click", () => {
  $("report-photo").value = "";
  $("report-photo-preview").hidden = true;
  $("report-photo-preview").removeAttribute("src");
  $("report-photo-remove").hidden = true;
  setAiAnalysis("");
});
$("citizen-report-form").addEventListener("submit", async event => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  submit.disabled = true;
  notice("Submitting your complaint…");
  try {
    const photo = $("report-photo-preview").hidden ? null : $("report-photo-preview").src;
    const data = await api("/complaints", {
      method: "POST",
      headers: {"idempotency-key": crypto.randomUUID()},
      body: JSON.stringify({category: $("report-category").value, area: $("report-area").value, description: $("report-description").value, latitude: locationPoint?.latitude, longitude: locationPoint?.longitude, photo}),
    });
    event.currentTarget.reset();
    $("report-photo-preview").hidden = true;
    if ($("report-photo-remove")) $("report-photo-remove").hidden = true;
    $("report-ai-consent").checked = false;
    categoryManuallyChosen = false;
    classificationRequest += 1;
    setAiAnalysis("");
    locationPoint = null;
    if (locationMarker) { locationMarker.remove(); locationMarker = null; }
    notice(`Complaint submitted. Your reference number is ${data.complaint.reference}.`);
    await loadComplaints();
    switchView("complaints");
    openComplaint(data.complaint.reference);
  } catch (error) {
    notice(error.message);
  } finally {
    submit.disabled = false;
  }
});
$("citizen-logout").addEventListener("click", async () => {
  try { await fetch("/api/v2/auth/logout", {method: "POST", headers: {"x-csrf-token": csrfToken}, credentials: "same-origin"}); }
  finally { sessionStorage.removeItem("hotspot311.csrf"); sessionStorage.removeItem("hotspot311.user"); location.replace("/#/"); }
});
function setPortalThemeIcon(theme) {
  const button = $("portal-theme-toggle");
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
$("portal-theme-toggle").addEventListener("click", () => {
  const light = document.documentElement.dataset.theme === "light";
  const next = light ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("hotspot-theme", next);
  setPortalThemeIcon(next);
});
setPortalThemeIcon(document.documentElement.dataset.theme);
boot().catch(error => notice(error.message));
setInterval(() => {
  const active = document.querySelector("[data-panel]:not([hidden])")?.dataset.panel;
  if (active === "dashboard") loadDashboard().catch(() => {});
  if (active === "notifications") loadNotifications().catch(() => {});
  if (active === "complaints") loadComplaints().catch(() => {});
}, 60_000);
