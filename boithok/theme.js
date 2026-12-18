export function bindTheme(storage) {
  const control = document.getElementById("theme");
  if (!control) return;
  const apply = (value) => {
    const theme = value === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    control.value = theme;
  };
  let changed = false;
  control.addEventListener("change", () => {
    changed = true;
    apply(control.value);
    void storage.write(control.value).catch((error) => console.error("Could not save theme", error));
  });
  storage.subscribe?.(apply);
  void storage.read().then((theme) => { if (!changed) apply(theme); })
    .catch((error) => console.error("Could not load theme", error));
}

export function bindPalette(storage) {
  const controls = [...document.querySelectorAll('input[name="palette"]')];
  const names = new Set(["azure", "jade", "orchid"]);
  const apply = (value) => {
    const palette = names.has(value) ? value : "azure";
    document.documentElement.dataset.palette = palette;
    controls.forEach((control) => { control.checked = control.value === palette; });
  };
  let changed = false;
  controls.forEach((control) => control.addEventListener("change", () => {
    changed = true;
    apply(control.value);
    void storage.write(control.value).catch((error) => console.error("Could not save color scheme", error));
  }));
  storage.subscribe?.(apply);
  void storage.read().then((value) => { if (!changed) apply(value); })
    .catch((error) => console.error("Could not load color scheme", error));

  for (const menu of document.querySelectorAll(".appearance-menu")) {
    document.addEventListener("click", (event) => {
      if (menu.open && !menu.contains(event.target)) menu.open = false;
    });
    menu.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !menu.open) return;
      menu.open = false;
      menu.querySelector("summary").focus();
    });
  }
}
