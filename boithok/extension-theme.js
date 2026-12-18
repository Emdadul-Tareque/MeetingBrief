import { bindTheme, bindPalette } from "./theme.js";

bindTheme({
  read: async () => (await chrome.storage.local.get({ theme: "dark" })).theme,
  write: (theme) => chrome.storage.local.set({ theme }),
  subscribe: (apply) => chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === "local" && changes.theme) apply(changes.theme.newValue);
  }),
});

bindPalette({
  read: async () => (await chrome.storage.local.get({ palette: "azure" })).palette,
  write: (palette) => chrome.storage.local.set({ palette }),
  subscribe: (apply) => chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === "local" && changes.palette) apply(changes.palette.newValue);
  }),
});
