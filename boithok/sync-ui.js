import { cloudSettings, projectConfig, signIn, signOut } from "./supabase.js";
import { resolveConflict, syncCloud } from "./cloud-sync.js";
import { getMeeting, listCloudState, onChange, onLocalMeetingChange } from "./db.js";
import { onUsageChange } from "./usage-log.js";
import { language, t } from "./i18n.js";

const $ = (id) => document.getElementById(id);
let working = false;
let timer;
let uiGeneration = 0;
let savedConfig;
const status = (message = "", error = false) => {
  const node = $("sync-message");
  node.textContent = t(message);
  node.classList.toggle("sync-error", error);
};

function button(label, action) {
  const node = Object.assign(document.createElement("button"), {
    className: "button ghost small", type: "button", textContent: t(label), disabled: working,
  });
  node.addEventListener("click", action);
  return node;
}

function controls(disabled) {
  for (const id of ["sync-login", "sync-now", "sync-logout"]) $(id).disabled = disabled;
  for (const node of $("sync-conflict-list").querySelectorAll("button")) node.disabled = disabled;
}

async function render() {
  const generation = ++uiGeneration;
  const [config, states] = await Promise.all([cloudSettings(), listCloudState()]);
  if (generation !== uiGeneration) return;
  savedConfig = config.supabaseConfig;
  $("sync-form").hidden = Boolean(config.supabaseSession);
  $("sync-connected").hidden = !config.supabaseSession;
  $("sync-account").textContent = config.supabaseSession?.email || "";
  if (!$("supabase-url").value && config.supabaseConfig) $("supabase-url").value = config.supabaseConfig.origin;
  if (config.supabaseConfig) $("supabase-key").required = false;
  const conflicts = config.supabaseSession ? states.filter((row) => row.conflict) : [];
  const rows = await Promise.all(conflicts.map(async ({ id, conflict }) => {
    const local = await getMeeting(id);
    const row = document.createElement("article");
    const localName = local ? local.title || local.source : t("Deleted meeting");
    const remoteName = conflict.deleted ? t("Deleted meeting") : conflict.title || t("Untitled meeting");
    for (const line of [t("This device: {name}").replace("{name}", localName), t("Cloud: {name}").replace("{name}", remoteName)]) {
      row.append(Object.assign(document.createElement("p"), { textContent: line }));
    }
    const actions = Object.assign(document.createElement("div"), { className: "button-row" });
    actions.append(button("Keep this device", () => void resolve(id, conflict, true)),
      button("Use cloud copy", () => void resolve(id, conflict, false)));
    row.append(actions);
    return row;
  }));
  if (generation !== uiGeneration) return;
  $("sync-conflicts").hidden = !rows.length;
  $("sync-conflict-list").replaceChildren(...rows);
}

async function perform(task, message) {
  if (working) return;
  working = true;
  controls(true);
  status(message);
  try { await task(); }
  catch (error) { status(error.message, true); }
  finally {
    working = false;
    controls(false);
    await render();
  }
}

async function sync() {
  if (!(await cloudSettings()).supabaseSession) return;
  await perform(async () => {
    if (!(await syncCloud())) return;
    document.dispatchEvent(new Event("meetingbrief:synced"));
    const config = await cloudSettings();
    const time = new Intl.DateTimeFormat(language === "bn" ? "bn-BD" : "en",
      { dateStyle: "medium", timeStyle: "short" }).format(config.supabaseLastSync);
    status(t("Last synced: {time}").replace("{time}", time));
  }, "Syncing with Supabase…");
}

async function resolve(id, conflict, keepLocal) {
  if (!keepLocal && !confirm(t(conflict.deleted
    ? "Apply the cloud deletion and remove the local copy and audio?"
    : "Replace the local meeting with the cloud copy?"))) return;
  await perform(async () => {
    await resolveConflict(id, conflict.revision, keepLocal);
    document.dispatchEvent(new Event("meetingbrief:synced"));
    status();
  }, "Syncing with Supabase…");
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => void sync(), 1800);
}

$("open-sync").addEventListener("click", async () => {
  await render();
  $("sync-dialog").showModal();
});
$("sync-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (working || !$("sync-consent").checked) return;
  let config;
  try {
    const enteredUrl = $("supabase-url").value;
    const key = $("supabase-key").value || (savedConfig?.origin === enteredUrl.trim().replace(/\/$/, "")
      ? savedConfig.publishableKey : "");
    config = projectConfig(enteredUrl, key);
  } catch (error) { status(error.message, true); return; }
  // Permission prompts must start from the submit gesture in Chrome.
  await perform(async () => {
    const granted = await chrome.permissions.request({ origins: [config.origin + "/*"] });
    if (!granted) throw new Error("Supabase access was not granted.");
    const password = $("supabase-password").value;
    $("supabase-password").value = "";
    await signIn(config, $("supabase-email").value.trim(), password);
    $("supabase-key").value = "";
    schedule();
  }, "Signing in…");
});
$("sync-now").addEventListener("click", () => void sync());
$("sync-logout").addEventListener("click", () => void perform(async () => {
  await signOut();
  status("Signed out. Local meetings are still available.");
}, "…"));

onChange(({ data }) => { if (data?.local !== false) schedule(); });
onLocalMeetingChange(({ detail }) => { if (detail.local) schedule(); });
onUsageChange(schedule);
window.addEventListener("online", schedule);
window.addEventListener("focus", () => { void render(); schedule(); });
setInterval(() => void sync(), 60_000);
schedule();
