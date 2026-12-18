import { geminiKeys } from "./gemini-keys.js";
import { localize, t } from "./i18n.js";
import { callWorker, clock, settings, sourceFor } from "./shared.js";

const $ = (id) => document.getElementById(id);
let state, platform, configured, pending = false;
let micReady = false;

function showError(message = "") {
  $("error").textContent = message;
  $("error").hidden = !message;
}

function render() {
  const ready = configured && micReady;
  const hasCall = Boolean(state || platform);
  document.body.classList.toggle("needs-call", !hasCall);
  $("status").textContent = state ? t("রেকর্ডিং চলছে") : platform ?? t("কলের ট্যাব বেছে নিন");
  document.body.classList.toggle("is-recording", Boolean(state));
  $("headline").textContent = state?.source ?? (platform ? t("কলের অডিও") : t("কল খুলুন"));
  $("status").hidden = !state && !platform;
  $("description").hidden = Boolean(state) || !platform;
  $("supported-platforms").hidden = hasCall;
  $("platform-badges").hidden = hasCall;
  $("elapsed").hidden = !state;
  $("audio-levels").hidden = !state;
  if (state) {
    $("elapsed").textContent = clock((Date.now() - state.start) / 1000);
    showLevels(state.levels);
  }
  $("consent-row").hidden = !platform || !ready || Boolean(state);
  $("setup").hidden = !hasCall || Boolean(state) || ready;
  $("setup").textContent = configured
    ? t("মিটিং নোট খুলে সেটিংসে মাইক্রোফোনের অনুমতি দিন।")
    : t("Set up an AI provider and microphone in Settings.");
  $("capture-label").textContent = pending ? t("একটু অপেক্ষা করুন…") : state ? t("শেষ করে নোট তৈরি করুন") : t("রেকর্ডিং শুরু করুন");
  $("capture").hidden = !hasCall;
  $("capture").disabled = pending || (!state && (!platform || !ready || !$("consent").checked));
}

function showLevels(levels) {
  const mic = levels?.[0] ?? 0;
  const tab = levels?.[1] ?? 0;
  $("mic-level").value = mic;
  $("tab-level").value = tab;
  const orbit = document.querySelector(".signal-orbit");
  orbit.style.setProperty("--mic-level", mic);
  orbit.style.setProperty("--tab-level", tab);
}

async function load() {
  const [recording, tabs, config, permission] = await Promise.all([
    callWorker("status"),
    chrome.tabs.query({ active: true, currentWindow: true }),
    settings(),
    navigator.permissions.query({ name: "microphone" }),
  ]);
  localize(config.language);
  $("dashboard").title = $("dashboard").getAttribute("aria-label");
  state = recording;
  platform = sourceFor(tabs[0]?.url);
  configured = Boolean(geminiKeys(config).length || (config.openRouterKey || config.groqKey || config.groqBackupKey));
  micReady = permission.state === "granted";
  render();
}

$("consent").addEventListener("change", render);
$("dashboard").addEventListener("click", async () => {
  try {
    await callWorker("dashboard", { id: state?.id });
    window.close();
  } catch (error) {
    showError(t(error.message));
  }
});

$("capture").addEventListener("click", async () => {
  if (pending) return;
  const wasRecording = Boolean(state);
  pending = true;
  showError();
  render();
  try {
    if (wasRecording) {
      await callWorker("stop");
      window.close();
    } else {
      state = await callWorker("start", { consent: $("consent").checked });
      $("consent").checked = false;
    }
  } catch (error) {
    showError(t(error.message));
    const current = await callWorker("status").catch(() => undefined);
    if (current !== undefined) state = current;
  } finally {
    pending = false;
    render();
  }
});

let polling = false;
setInterval(async () => {
  if (!state || pending || polling || document.hidden) return;
  $("elapsed").textContent = clock((Date.now() - state.start) / 1000);
  polling = true;
  try {
    const recording = await callWorker("status");
    if (pending) return;
    if (!recording) {
      state = null;
      render();
      return;
    }
    state = recording;
    showLevels(state.levels);
  } catch { /* The next status request will retry. */ }
  finally { polling = false; }
}, 400);
void load().catch((error) => showError(t(error.message)));
