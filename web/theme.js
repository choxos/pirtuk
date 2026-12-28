try {
  const saved = JSON.parse(localStorage.getItem("pirtuk") || "{}").settings?.theme;
  if (saved === "light" || saved === "dark") document.documentElement.dataset.theme = saved;
} catch {
  // Follow the device when saved settings cannot be read.
}
