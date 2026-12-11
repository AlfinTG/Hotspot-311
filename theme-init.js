// Read the saved theme before the first paint. No flash of the wrong theme.
try {
  document.documentElement.dataset.theme =
    localStorage.getItem("hotspot-theme") === "light" ? "light" : "dark";
} catch (error) {
  document.documentElement.dataset.theme = "dark";
}
