// Read the saved theme and initial route state before the first paint.
try {
  document.documentElement.dataset.theme =
    localStorage.getItem("hotspot-theme") === "dark" ? "dark" : "light";
} catch (error) {
  document.documentElement.dataset.theme = "light";
}
if (!location.hash || location.hash === "#" || location.hash === "#/") {
  document.documentElement.classList.add("is-landing-boot");
}
