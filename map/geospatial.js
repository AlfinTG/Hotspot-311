/**
 * MapLibre GL JS controller for Synapse Operations Map.
 * Falls back gracefully to SVG renderMap() if WebGL/MapLibre is unavailable.
 */
import { renderMap } from "../visuals.js";
import { padBounds } from "./cities.js";
import { buildZoneFeatures, computeBounds, polygonCentroid, PRIORITY_COLORS } from "./zones.js";

const BASEMAP_STYLES = {
  dark: {
    version: 8,
    sources: {
      osm: {
        type: "raster",
        tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
        tileSize: 256,
        attribution: "© OpenStreetMap contributors",
      },
    },
    layers: [{
      id: "osm-basemap",
      type: "raster",
      source: "osm",
      paint: {
        "raster-hue-rotate": 205,
        "raster-brightness-max": 0.30,
        "raster-brightness-min": 0.02,
        "raster-saturation": -0.68,
        "raster-contrast": 0.32,
      },
    }],
  },
  light: {
    version: 8,
    sources: {
      osm: {
        type: "raster",
        tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
        tileSize: 256,
        attribution: "© OpenStreetMap contributors",
      },
    },
    layers: [{
      id: "osm-basemap",
      type: "raster",
      source: "osm",
      paint: {
        "raster-saturation": -0.25,
      },
    }],
  },
};

function prefersReducedMotion() {
  return typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function makeIconImage(drawFn) {
  const size = 24;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.strokeStyle = "#FFFFFF";
  ctx.fillStyle = "#FFFFFF";
  ctx.lineWidth = 2.2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  drawFn(ctx, size);
  return ctx.getImageData(0, 0, size, size);
}

function registerMarkerIcons(map) {
  const icons = {
    "icon-critical": ctx => {
      ctx.beginPath();
      ctx.moveTo(12, 6);
      ctx.lineTo(12, 13.5);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(12, 17.5, 1.3, 0, Math.PI * 2);
      ctx.fill();
    },
    "icon-high": ctx => {
      ctx.beginPath();
      ctx.moveTo(7.5, 14.5);
      ctx.lineTo(12, 8.5);
      ctx.lineTo(16.5, 14.5);
      ctx.stroke();
    },
    "icon-medium": ctx => {
      ctx.beginPath();
      ctx.moveTo(8, 12);
      ctx.lineTo(16, 12);
      ctx.stroke();
    },
    "icon-low": ctx => {
      ctx.beginPath();
      ctx.arc(12, 12, 2.5, 0, Math.PI * 2);
      ctx.fill();
    },
    "icon-resolved": ctx => {
      ctx.beginPath();
      ctx.moveTo(7.5, 12.5);
      ctx.lineTo(10.5, 15.5);
      ctx.lineTo(16.5, 8.5);
      ctx.stroke();
    },
    "icon-department": ctx => {
      ctx.strokeRect(7, 8, 10, 9);
      ctx.beginPath();
      ctx.moveTo(10, 8);
      ctx.lineTo(10, 6);
      ctx.lineTo(14, 6);
      ctx.lineTo(14, 8);
      ctx.moveTo(10, 12);
      ctx.lineTo(14, 12);
      ctx.stroke();
    },
  };
  for (const [name, draw] of Object.entries(icons)) {
    if (!map.hasImage(name)) {
      map.addImage(name, makeIconImage(draw));
    }
  }
}

export function createGeoMap(container, callbacks = {}) {
  let map = null;
  let loaded = false;
  let fallbackMode = false;
  let currentTheme = "dark";
  let currentCity = null;
  let currentZones = null;
  let currentSelectedZone = "";
  let currentMetric = "open";
  let currentLayers = new Set(["zones", "concentration", "complaints", "departments"]);
  let currentComplaints = { type: "FeatureCollection", features: [] };
  let currentDepartments = { type: "FeatureCollection", features: [] };
  let hoverZoneId = null;
  let tooltipEl = null;
  let zoneMarkers = new Map();
  let pulseFrame = null;

  function ensureTooltip() {
    if (tooltipEl) return tooltipEl;
    tooltipEl = document.createElement("div");
    tooltipEl.className = "geo-tooltip";
    tooltipEl.hidden = true;
    container.append(tooltipEl);
    return tooltipEl;
  }

  function syncZoneCards() {
    if (!map || !loaded || !currentZones) return;
    const show = currentLayers.has("zones") && !currentSelectedZone && map.getZoom() < 11.8;
    const activeNames = new Set(show ? currentZones.features.map(f => f.properties.name) : []);

    for (const [name, marker] of zoneMarkers.entries()) {
      if (!activeNames.has(name)) {
        marker.remove();
        zoneMarkers.delete(name);
      }
    }
    if (!show) return;

    for (const f of currentZones.features) {
      const p = f.properties;
      const borderHex = p.importanceTier === "high"
        ? "#FF4545"
        : p.importanceTier === "mid"
          ? "#FACC15"
          : p.importanceTier === "low"
            ? "#4ADE80"
            : "#71717A";
      const countText = Number(p.metricValue ?? 0).toLocaleString("en-US") + " complaints";
      const rankText = p.importanceRank ? `#${p.importanceRank}` : "—";

      let marker = zoneMarkers.get(p.name);
      if (!marker) {
        const el = document.createElement("button");
        el.type = "button";
        el.className = "geo-zone-card";
        el.innerHTML = `<span class="geo-zone-name"></span><span class="geo-zone-count"></span><span class="geo-zone-rank"></span>`;
        el.addEventListener("click", event => {
          event.stopPropagation();
          if (callbacks.onPickZone) callbacks.onPickZone(p.name);
        });
        marker = new globalThis.maplibregl.Marker({ element: el, anchor: "center" })
          .setLngLat(polygonCentroid(f.geometry))
          .addTo(map);
        zoneMarkers.set(p.name, marker);
      }
      const el = marker.getElement();
      el.style.setProperty("--zone-accent", borderHex);
      el.querySelector(".geo-zone-name").textContent = p.name;
      el.querySelector(".geo-zone-count").textContent = countText;
      el.querySelector(".geo-zone-rank").textContent = rankText;
      marker.setLngLat(polygonCentroid(f.geometry));
    }
  }

  function hideTooltip() {
    if (tooltipEl) tooltipEl.hidden = true;
  }

  function showTooltip(point, props) {
    const tip = ensureTooltip();
    const badge = props.official ? "Official" : "Estimated";
    tip.replaceChildren();

    const head = document.createElement("div");
    head.className = "geo-tip-head";
    const title = document.createElement("strong");
    title.textContent = props.name;
    const tag = document.createElement("span");
    tag.className = "geo-tip-tag";
    tag.textContent = badge;
    head.append(title, tag);

    const grid = document.createElement("div");
    grid.className = "geo-tip-grid";
    const items = [
      ["Count", String(props.metricValue ?? props.total ?? 0)],
      ["Rank", props.importanceRank ? `#${props.importanceRank} of ${props.totalRanked}` : "—"],
      ["Level", props.tierLabel || "—"],
      ["Open", String(props.open ?? 0)],
    ];
    for (const [k, v] of items) {
      const row = document.createElement("span");
      row.textContent = `${k}: ${v}`;
      grid.append(row);
    }
    tip.append(head, grid);
    tip.style.left = Math.min(container.clientWidth - 210, Math.max(8, point.x + 12)) + "px";
    tip.style.top = Math.max(8, point.y - 12) + "px";
    tip.hidden = false;
  }

  function applyThemePaint() {
    if (!map || !loaded) return;
    const isDark = currentTheme === "dark";
    if (map.getLayer("osm-basemap")) {
      map.setPaintProperty("osm-basemap", "raster-hue-rotate", isDark ? 205 : 0);
      map.setPaintProperty("osm-basemap", "raster-brightness-max", isDark ? 0.30 : 1);
      map.setPaintProperty("osm-basemap", "raster-brightness-min", isDark ? 0.02 : 0);
      map.setPaintProperty("osm-basemap", "raster-saturation", isDark ? -0.68 : -0.20);
      map.setPaintProperty("osm-basemap", "raster-contrast", isDark ? 0.32 : 0.04);
    }
    if (map.getLayer("zones-label")) {
      map.setPaintProperty("zones-label", "text-color", isDark ? "#F4F4F5" : "#18181B");
      map.setPaintProperty("zones-label", "text-halo-color", isDark ? "#09090B" : "#FFFFFF");
    }
    if (map.getLayer("complaint-clusters")) {
      map.setPaintProperty("complaint-clusters", "circle-color", isDark ? "#27272A" : "#E4E4E7");
    }
    if (map.getLayer("complaint-cluster-count")) {
      map.setPaintProperty("complaint-cluster-count", "text-color", isDark ? "#FAFAFA" : "#18181B");
    }
    if (map.getLayer("complaint-points")) {
      map.setPaintProperty("complaint-points", "circle-stroke-color", isDark ? "#09090B" : "#FFFFFF");
    }
    if (map.getLayer("department-points")) {
      map.setPaintProperty("department-points", "circle-stroke-color", isDark ? "#09090B" : "#FFFFFF");
    }
  }

  function attachLayers() {
    if (!map || !loaded) return;
    registerMarkerIcons(map);

    if (!map.getSource("zones")) {
      map.addSource("zones", {
        type: "geojson",
        data: currentZones || { type: "FeatureCollection", features: [] },
      });
    }

    const dur = prefersReducedMotion() ? 0 : 450;

    if (!map.getLayer("zones-fill")) {
      map.addLayer({
        id: "zones-fill",
        type: "fill",
        source: "zones",
        paint: {
          "fill-color": [
            "match", ["get", "importanceTier"],
            "high", "#EF4444",
            "mid", "#EAB308",
            "low", "#22C55E",
            "#71717A",
          ],
          "fill-opacity": currentTheme === "dark" ? 0.16 : 0.13,
          "fill-color-transition": { duration: dur, delay: 0 },
          "fill-opacity-transition": { duration: dur, delay: 0 },
        },
      });
    }

    const borderColorExpr = [
      "match", ["get", "importanceTier"],
      "high", "#FF4545",
      "mid", "#FACC15",
      "low", "#4ADE80",
      "#71717A",
    ];

    if (!map.getLayer("zones-glow-outer")) {
      map.addLayer({
        id: "zones-glow-outer",
        type: "line",
        source: "zones",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": borderColorExpr,
          "line-width": 9,
          "line-opacity": 0.14,
          "line-blur": 5,
          "line-color-transition": { duration: dur, delay: 0 },
          "line-opacity-transition": { duration: dur, delay: 0 },
        },
      });
    }

    if (!map.getLayer("zones-glow-mid")) {
      map.addLayer({
        id: "zones-glow-mid",
        type: "line",
        source: "zones",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": borderColorExpr,
          "line-width": 4,
          "line-opacity": 0.30,
          "line-blur": 1.5,
          "line-color-transition": { duration: dur, delay: 0 },
          "line-opacity-transition": { duration: dur, delay: 0 },
        },
      });
    }

    if (!map.getLayer("zones-outline")) {
      map.addLayer({
        id: "zones-outline",
        type: "line",
        source: "zones",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": borderColorExpr,
          "line-width": 1.7,
          "line-opacity": 0.92,
          "line-color-transition": { duration: dur, delay: 0 },
          "line-opacity-transition": { duration: dur, delay: 0 },
        },
      });
    }

    if (!map.getSource("zone-labels")) {
      map.addSource("zone-labels", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }

    if (!map.getLayer("zones-label")) {
      map.addLayer({
        id: "zones-label",
        type: "symbol",
        source: "zone-labels",
        maxzoom: 11.8,
        layout: {
          "text-field": [
            "case",
            ["has", "importanceRank"],
            ["concat", ["get", "name"], "\n", ["to-string", ["get", "metricValue"]], " · #", ["to-string", ["get", "importanceRank"]]],
            ["concat", ["get", "name"], "\n", ["to-string", ["get", "metricValue"]]],
          ],
          "text-size": 11,
          "text-font": ["Open Sans Semibold", "Arial Unicode MS Bold"],
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": currentTheme === "dark" ? "#F4F4F5" : "#18181B",
          "text-halo-color": currentTheme === "dark" ? "#09090B" : "#FFFFFF",
          "text-halo-width": 1.4,
        },
      });
    }

    if (!map.getSource("complaints")) {
      map.addSource("complaints", {
        type: "geojson",
        data: currentComplaints,
        cluster: true,
        clusterMaxZoom: 14,
        clusterRadius: 42,
      });
    }

    if (!map.getLayer("complaint-clusters")) {
      map.addLayer({
        id: "complaint-clusters",
        type: "circle",
        source: "complaints",
        filter: ["has", "point_count"],
        paint: {
          "circle-color": currentTheme === "dark" ? "#27272A" : "#E4E4E7",
          "circle-stroke-color": "#57D98A",
          "circle-stroke-width": 1.5,
          "circle-radius": ["step", ["get", "point_count"], 14, 25, 19, 100, 24],
        },
      });
    }

    if (!map.getLayer("complaint-cluster-count")) {
      map.addLayer({
        id: "complaint-cluster-count",
        type: "symbol",
        source: "complaints",
        filter: ["has", "point_count"],
        layout: {
          "text-field": "{point_count_abbreviated}",
          "text-size": 11,
        },
        paint: {
          "text-color": currentTheme === "dark" ? "#FAFAFA" : "#18181B",
        },
      });
    }

    if (!map.getLayer("complaint-glow-outer")) {
      map.addLayer({
        id: "complaint-glow-outer",
        type: "circle",
        source: "complaints",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-color": ["get", "color"],
          "circle-radius": ["match", ["get", "priority"], "Critical", 14, "High", 12, 10],
          "circle-opacity": 0.16,
          "circle-blur": 0.7,
          "circle-radius-transition": { duration: dur, delay: 0 },
          "circle-opacity-transition": { duration: dur, delay: 0 },
        },
      });
    }

    if (!map.getLayer("complaint-halo")) {
      map.addLayer({
        id: "complaint-halo",
        type: "circle",
        source: "complaints",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-color": ["get", "color"],
          "circle-radius": ["match", ["get", "priority"], "Critical", 8.5, "High", 7.5, 7],
          "circle-opacity": 0.30,
          "circle-blur": 0.35,
          "circle-radius-transition": { duration: dur, delay: 0 },
          "circle-opacity-transition": { duration: dur, delay: 0 },
        },
      });
    }

    if (!map.getLayer("complaint-points")) {
      map.addLayer({
        id: "complaint-points",
        type: "circle",
        source: "complaints",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-color": ["get", "color"],
          "circle-radius": ["match", ["get", "priority"], "Critical", 4, "High", 3.6, 3.2],
          "circle-stroke-color": currentTheme === "dark" ? "#09090B" : "#FFFFFF",
          "circle-stroke-width": 1.2,
          "circle-opacity": 0.98,
          "circle-radius-transition": { duration: dur, delay: 0 },
        },
      });
    }

    if (!map.getSource("departments")) {
      map.addSource("departments", {
        type: "geojson",
        data: currentDepartments,
      });
    }

    if (!map.getLayer("department-halo")) {
      map.addLayer({
        id: "department-halo",
        type: "circle",
        source: "departments",
        paint: {
          "circle-color": "#38BDF8",
          "circle-radius": 15,
          "circle-opacity": 0.18,
          "circle-blur": 0.45,
        },
      });
    }

    if (!map.getLayer("department-points")) {
      map.addLayer({
        id: "department-points",
        type: "circle",
        source: "departments",
        paint: {
          "circle-color": "#0F172A",
          "circle-radius": 11,
          "circle-stroke-color": "#38BDF8",
          "circle-stroke-width": 1.5,
        },
      });
    }

    if (!map.getLayer("department-icons")) {
      map.addLayer({
        id: "department-icons",
        type: "symbol",
        source: "departments",
        layout: {
          "icon-image": "icon-department",
          "icon-size": 0.64,
          "icon-allow-overlap": true,
        },
      });
    }

    if (!prefersReducedMotion() && !pulseFrame) {
      const start = performance.now();
      const tick = now => {
        if (!map || !loaded) return;
        const phase = ((now - start) % 2600) / 2600;
        const wave = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
        if (map.getLayer("complaint-glow-outer")) {
          map.setPaintProperty("complaint-glow-outer", "circle-opacity", 0.12 + wave * 0.16);
        }
        pulseFrame = requestAnimationFrame(tick);
      };
      pulseFrame = requestAnimationFrame(tick);
    }

    syncDataAndVisibility();
  }

  function syncDataAndVisibility() {
    if (!map || !loaded) return;

    const zonesSrc = map.getSource("zones");
    if (zonesSrc && currentZones) zonesSrc.setData(currentZones);

    const labelsSrc = map.getSource("zone-labels");
    if (labelsSrc && currentZones) {
      labelsSrc.setData({
        type: "FeatureCollection",
        features: currentZones.features.map(f => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: polygonCentroid(f.geometry) },
          properties: f.properties,
        })),
      });
    }

    const compSrc = map.getSource("complaints");
    if (compSrc) compSrc.setData(currentComplaints);

    const deptSrc = map.getSource("departments");
    if (deptSrc) deptSrc.setData(currentDepartments);

    const showZones = currentLayers.has("zones");
    const showConc = currentLayers.has("concentration");
    const showComp = currentLayers.has("complaints");
    const showDept = currentLayers.has("departments");

    if (map.getLayer("zones-fill")) {
      map.setLayoutProperty("zones-fill", "visibility", showZones ? "visible" : "none");
      const baseOpacity = currentTheme === "dark" ? 0.16 : 0.13;
      const selectedOpacity = currentTheme === "dark" ? 0.24 : 0.20;
      const baseFill = currentSelectedZone
        ? ["case", ["==", ["get", "name"], currentSelectedZone], showConc ? selectedOpacity : 0.10, 0.05]
        : (showConc ? baseOpacity : 0.06);
      map.setPaintProperty("zones-fill", "fill-opacity", [
        "interpolate", ["linear"], ["zoom"],
        10.8, baseFill,
        12.2, 0,
      ]);
    }
    for (const [layerId, baseW, selW, baseOp, selOp] of [
      ["zones-glow-outer", 9, 12, 0.14, 0.24],
      ["zones-glow-mid", 4, 5.5, 0.30, 0.46],
      ["zones-outline", 1.7, 2.3, 0.92, 1.0],
    ]) {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, "visibility", showZones ? "visible" : "none");
        map.setPaintProperty(layerId, "line-width", currentSelectedZone
          ? ["case", ["==", ["get", "name"], currentSelectedZone], selW, baseW * 0.65]
          : baseW);
        const opExpr = currentSelectedZone
          ? ["case", ["==", ["get", "name"], currentSelectedZone], selOp, baseOp * 0.35]
          : baseOp;
        map.setPaintProperty(layerId, "line-opacity", [
          "interpolate", ["linear"], ["zoom"],
          10.8, opExpr,
          12.2, 0,
        ]);
      }
    }
    if (map.getLayer("zones-label")) {
      map.setLayoutProperty("zones-label", "visibility", "none");
    }
    syncZoneCards();
    for (const id of ["complaint-clusters", "complaint-cluster-count", "complaint-glow-outer", "complaint-halo", "complaint-points"]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", showComp ? "visible" : "none");
    }
    for (const id of ["department-halo", "department-points", "department-icons"]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", showDept ? "visible" : "none");
    }
  }

  function initMapLibre(cityProfile) {
    if (!globalThis.maplibregl) return false;
    try {
      let mapEl = container.querySelector(".geo-canvas");
      if (!mapEl) {
        mapEl = document.createElement("div");
        mapEl.className = "geo-canvas";
        container.prepend(mapEl);
      }
      ensureTooltip();

      map = new globalThis.maplibregl.Map({
        container: mapEl,
        style: BASEMAP_STYLES[currentTheme] || BASEMAP_STYLES.dark,
        center: cityProfile.center,
        zoom: cityProfile.zoom,
        minZoom: Math.max(8, (cityProfile.zoom || 10) - 1.2),
        maxZoom: 18,
        maxBounds: padBounds(cityProfile.bounds),
        attributionControl: true,
      });

      map.addControl(new globalThis.maplibregl.FullscreenControl(), "top-right");
      map.addControl(new globalThis.maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
      map.addControl(new globalThis.maplibregl.ScaleControl({ maxWidth: 90, unit: "metric" }), "bottom-left");

      map.on("load", () => {
        loaded = true;
        attachLayers();
        fitCity(cityProfile, true);
      });

      map.on("zoomend", () => {
        syncZoneCards();
      });

      map.on("error", event => {
        if (event && event.error && /webgl/i.test(String(event.error.message || ""))) {
          fallbackMode = true;
          if (callbacks.onFallback) callbacks.onFallback("WebGL unavailable; switched to SVG map.");
        }
      });

      map.on("mousemove", "zones-fill", event => {
        if (!event.features || !event.features.length) return;
        map.getCanvas().style.cursor = "pointer";
        const props = event.features[0].properties;
        hoverZoneId = props.name;
        showTooltip(event.point, props);
      });

      map.on("mouseleave", "zones-fill", () => {
        map.getCanvas().style.cursor = "";
        hoverZoneId = null;
        hideTooltip();
      });

      map.on("click", "zones-fill", event => {
        if (!event.features || !event.features.length) return;
        const name = event.features[0].properties.name;
        if (callbacks.onPickZone) callbacks.onPickZone(name);
      });

      map.on("click", "complaint-clusters", event => {
        const features = map.queryRenderedFeatures(event.point, { layers: ["complaint-clusters"] });
        if (!features.length) return;
        const clusterId = features[0].properties.cluster_id;
        map.getSource("complaints").getClusterExpansionZoom(clusterId, (err, zoom) => {
          if (err) return;
          map.easeTo({
            center: features[0].geometry.coordinates,
            zoom,
            duration: prefersReducedMotion() ? 0 : 750,
          });
        });
      });

      map.on("click", "complaint-points", event => {
        if (!event.features || !event.features.length) return;
        const key = event.features[0].properties.key;
        if (callbacks.onPickComplaint) callbacks.onPickComplaint(key);
      });

      map.on("click", "department-points", event => {
        if (!event.features || !event.features.length) return;
        const deptId = event.features[0].properties.id;
        if (callbacks.onPickDepartment) callbacks.onPickDepartment(deptId);
      });

      map.on("mousemove", "department-points", event => {
        if (!event.features || !event.features.length) return;
        map.getCanvas().style.cursor = "pointer";
        const p = event.features[0].properties;
        const tip = ensureTooltip();
        tip.replaceChildren();
        const head = document.createElement("div");
        head.className = "geo-tip-head";
        const title = document.createElement("strong");
        title.textContent = p.name;
        const tag = document.createElement("span");
        tag.className = "geo-tip-tag";
        tag.textContent = p.id;
        head.append(title, tag);
        const sub = document.createElement("div");
        sub.className = "geo-tip-grid";
        sub.textContent = `${p.category || "Department"} · ${p.unresolved ?? 0} open`;
        tip.append(head, sub);
        tip.style.left = Math.min(container.clientWidth - 220, Math.max(8, event.point.x + 12)) + "px";
        tip.style.top = Math.max(8, event.point.y - 12) + "px";
        tip.hidden = false;
      });

      map.on("mouseleave", "department-points", () => {
        map.getCanvas().style.cursor = "";
        hideTooltip();
      });

      return true;
    } catch {
      return false;
    }
  }

  function fitCity(cityProfile, instant = false) {
    if (!map || !cityProfile) return;
    map.stop();
    map.setMaxBounds(null);
    map.setMinZoom(Math.max(8, (cityProfile.zoom || 10) - 1.2));
    map.fitBounds(cityProfile.bounds, {
      padding: 24,
      duration: instant || prefersReducedMotion() ? 0 : 950,
      essential: true,
    });
    map.once("moveend", () => {
      if (map && currentCity && currentCity.id === cityProfile.id) {
        map.setMaxBounds(padBounds(cityProfile.bounds));
      }
    });
  }

  function flyToZone(zoneName) {
    if (!map || !currentZones) return;
    const feature = currentZones.features.find(f => f.properties.name === zoneName);
    if (!feature) return;
    const bounds = computeBounds(feature.geometry);
    if (!bounds) return;
    map.stop();
    map.fitBounds(bounds, {
      padding: 40,
      duration: prefersReducedMotion() ? 0 : 1050,
      essential: true,
    });
  }

  return {
    update({ cityProfile, summary, cases = [], selectedZone = "", metric = "open", layers, complaintsGeoJson, departmentsGeoJson, theme }) {
      const cityChanged = !currentCity || currentCity.id !== cityProfile.id;
      const zoneChanged = currentSelectedZone !== selectedZone;
      currentCity = cityProfile;
      currentSelectedZone = selectedZone;
      currentMetric = metric;
      if (layers) currentLayers = layers;
      if (complaintsGeoJson) currentComplaints = complaintsGeoJson;
      if (departmentsGeoJson) currentDepartments = departmentsGeoJson;
      if (theme && theme !== currentTheme) {
        currentTheme = theme;
        applyThemePaint();
      }

      currentZones = buildZoneFeatures(cityProfile, summary, cases, currentMetric);

      if (fallbackMode || (!map && !initMapLibre(cityProfile))) {
        fallbackMode = true;
        const drawn = (summary?.byBorough || []).filter(entry => entry.borough !== "Unknown");
        renderMap(container, drawn, {
          selected: selectedZone,
          measure: "open",
          onPick: name => callbacks.onPickZone && callbacks.onPickZone(name),
        });
        return;
      }

      if (loaded) {
        syncDataAndVisibility();
        if (cityChanged) {
          fitCity(cityProfile);
        } else if (zoneChanged) {
          if (selectedZone) flyToZone(selectedZone);
          else fitCity(cityProfile);
        }
      }
    },

    resetView() {
      if (currentCity) fitCity(currentCity);
    },

    setLayers(layers) {
      currentLayers = layers;
      syncDataAndVisibility();
    },

    resize() {
      if (map) map.resize();
    },
  };
}
