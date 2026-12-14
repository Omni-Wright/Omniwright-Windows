try {
  const state = JSON.parse(
    localStorage.getItem("prompt-router-desktop-ui") || "{}",
  ).state;
  const theme = ["system", "light", "dark"].includes(state?.theme)
    ? state.theme
    : typeof state?.dark === "boolean"
      ? state.dark
        ? "dark"
        : "light"
      : "system";
  const dark =
    theme === "dark" ||
    (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
} catch {}
