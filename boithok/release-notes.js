const changes = document.getElementById("releases");
document.getElementById("release-version").textContent = chrome.runtime.getManifest().version;
const { theme, palette } = await chrome.storage.local.get({ theme: "dark", palette: "azure" });
document.documentElement.dataset.theme = theme === "light" ? "light" : "dark";
document.documentElement.dataset.palette = palette;
try {
  const response = await fetch("RELEASE-NOTES.md");
  if (!response.ok) throw new Error("Release notes unavailable");
  const markdown = await response.text();
  let list;
  for (const line of markdown.split("\n")) {
    if (line.startsWith("## ")) {
      const section = document.createElement("details");
      section.open = !list;
      const heading = document.createElement("summary");
      heading.textContent = line.slice(3);
      list = document.createElement("ul");
      section.append(heading, list);
      changes.append(section);
    } else if (line.startsWith("- ") && list) {
      const item = document.createElement("li");
      item.textContent = line.slice(2);
      list.append(item);
    }
  }
} catch {
  changes.textContent = "রিলিজ নোট খোলা যায়নি। নিচের ফাইলটি খুলে দেখুন।";
}
