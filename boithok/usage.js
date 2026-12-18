import { listMeetings } from "./db.js";
import { localize, language, t } from "./i18n.js";
import { settings } from "./shared.js";
import { keyFingerprint, readUsage, onUsageChange } from "./usage-log.js";

const $ = (id) => document.getElementById(id);
const PAGE_SIZE = 12;
const labels = { gemini: "Gemini", openrouter: "OpenRouter", groq: "Groq", deepseek: "DeepSeek" };
const outcomes = { ok: "Successful", failed: "Failed", partial: "Highlights only", pending: "Pending" };
const stages = { verify: "Key verification", audio: "Transcription", notes: "AI notes" };
const kinds = { analysis: "Analysis", resume: "Resumed", reprocess: "Re-transcribed", "notes-retry": "Notes retry" };
const locale = () => language === "bn" ? "bn-BD" : "en";
const number = (value) => new Intl.NumberFormat(locale()).format(value);
const date = (value) => new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" }).format(value);
let generation = 0;
let page = 0;
let refreshTimer;
let runData = [];
let meetingsById = new Map();

function el(tag, value, className) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function midnight(daysAgo = 0) {
  const value = new Date();
  value.setHours(0, 0, 0, 0);
  value.setDate(value.getDate() - daysAgo);
  return Number(value);
}

const keyId = (row) => row.provider + ":" + row.fingerprint;
const suffix = (row) => row.fingerprint.slice(-8).toUpperCase();

async function configuredKeys(config) {
  const keys = [
    { provider: "gemini", key: config.apiKey, label: "Gemini primary" },
    ...config.geminiBackupKeys.map((key, index) => ({ provider: "gemini", key, label: "Gemini backup {number}", index })),
    { provider: "openrouter", key: config.openRouterKey, label: "OpenRouter API key" },
    { provider: "groq", key: config.groqKey, label: "Groq key" },
    { provider: "groq", key: config.groqBackupKey, label: "Groq backup key" },
  ];
  return Promise.all(keys.filter(({ key }) => key).map(async ({ provider, key, label, index }) => ({
    provider, fingerprint: await keyFingerprint(provider, key), label: t(label).replace("{number}", number(index + 1)),
  })));
}

function status(row) {
  const expired = row.outcome === "pending" && Date.now() - row.started > 180_000;
  return el("span", t(expired ? "Unconfirmed" : outcomes[row.outcome]), "usage-status " + row.outcome);
}

function table(headers, rows) {
  const wrap = el("div", undefined, "usage-table-wrap");
  const table = el("table", undefined, "usage-table");
  const head = el("thead");
  const titleRow = el("tr");
  for (const header of headers) {
    const th = el("th", t(header));
    th.scope = "col";
    titleRow.append(th);
  }
  head.append(titleRow);
  const body = el("tbody");
  for (const cells of rows) {
    const tr = el("tr");
    for (const value of cells) {
      const td = el("td");
      td.append(value);
      tr.append(td);
    }
    body.append(tr);
  }
  table.append(head, body);
  wrap.append(table);
  return wrap;
}

function renderKeys(requests, keys) {
  const records = new Map();
  for (const key of keys) {
    if (!records.has(keyId(key))) records.set(keyId(key), { ...key, total: 0, ok: 0, failed: 0, pending: 0 });
  }
  for (const request of requests) {
    const id = keyId(request);
    if (!records.has(id)) {
      records.set(id, { provider: request.provider, fingerprint: request.fingerprint,
        label: labels[request.provider] + " · " + t("Previous key"), total: 0, ok: 0, failed: 0, pending: 0 });
    }
    const count = records.get(id);
    count.total++;
    count[request.outcome]++;
  }
  const rows = [...records.values()].sort((a, b) => b.total - a.total).map((record) => {
    const name = el("span", record.label);
    name.append(el("code", "ID " + suffix(record), "usage-id"));
    return [name, number(record.total), number(record.ok), number(record.failed), number(record.pending)];
  });
  $("usage-keys").replaceChildren(rows.length
    ? table(["API key", "Requests", "Successful", "Failed", "Pending"], rows)
    : el("p", t("No keys or requests in this range."), "usage-empty"));
  return records;
}

function renderChart(requests) {
  const days = Array.from({ length: 7 }, (_, index) => ({ start: midnight(6 - index), gemini: 0, openrouter: 0, groq: 0, deepseek: 0 }));
  for (const row of requests) {
    const day = days.findLast(({ start }) => row.started >= start);
    if (day && row.provider in labels) day[row.provider]++;
  }
  const ceiling = Math.max(1, ...days.map((day) => day.gemini + day.openrouter + day.groq + day.deepseek));
  const short = new Intl.DateTimeFormat(locale(), { weekday: "short" });
  $("usage-chart").replaceChildren(...days.map((day) => {
    const dayLabel = short.format(day.start);
    const item = el("div", undefined, "chart-day");
    item.setAttribute("role", "listitem");
    const description = `${date(day.start)} · Gemini ${number(day.gemini)} · OpenRouter ${number(day.openrouter)} · Groq ${number(day.groq)}` +
      (day.deepseek ? ` · DeepSeek ${number(day.deepseek)}` : "");
    item.setAttribute("aria-label", description);
    item.title = description;
    const track = el("span", undefined, "chart-track");
    track.setAttribute("aria-hidden", "true");
    for (const provider of Object.keys(labels)) {
      const piece = el("span", undefined, "chart-piece " + provider);
      piece.style.height = (day[provider] * 100 / ceiling) + "%";
      track.append(piece);
    }
    item.append(el("strong", number(day.gemini + day.openrouter + day.groq + day.deepseek)), track, el("span", dayLabel));
    return item;
  }));
}

function renderRequest(request, keyRecords) {
  const key = keyRecords.get(keyId(request));
  const provider = el("span", key?.label ?? labels[request.provider]);
  provider.append(el("code", "ID " + suffix(request), "usage-id"));
  const step = request.stage === "audio"
    ? `${t(stages.audio)} · ${t(request.track === "mic" ? "Microphone" : "Call tab")} · ${number(request.part)}`
    : t(stages[request.stage]);
  const result = status(request);
  if (request.http) result.append(el("small", " · HTTP " + request.http));
  return [date(request.started), provider, request.model || "—", step, result];
}

let keyRecords = new Map();
function renderRuns() {
  const query = $("usage-search").value.trim().toLocaleLowerCase();
  const filtered = runData.filter(({ title, run }) => (title + " " + run.source).toLocaleLowerCase().includes(query));
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  page = Math.min(page, pages - 1);
  $("usage-pages").hidden = pages === 1;
  $("usage-prev").disabled = page === 0;
  $("usage-next").disabled = page === pages - 1;
  $("usage-page-number").textContent = `${number(page + 1)} / ${number(pages)}`;
  const open = new Set([...$("usage-runs").querySelectorAll("details[open]")].map((node) => node.dataset.run));
  const rows = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(({ run, title, requests }) => {
    const details = el("details", undefined, "run-record");
    details.dataset.run = run.id;
    const summary = el("summary");
    const main = el("span", undefined, "run-main");
    main.append(el("strong", title, "run-title"), status(run), el("span", `${t(kinds[run.kind])} · ${date(run.started)}`, "run-meta"));
    summary.append(main);
    const used = [...new Set(requests.map(({ provider }) => labels[provider]))];
    const services = el("p", used.length
      ? `${used.join(" · ")} · ${t("{count} requests").replace("{count}", number(requests.length))}`
      : t("No API calls in this run."), "run-services");
    const body = el("div", undefined, "run-detail");
    const show = () => {
      if (!details.open || body.childElementCount) return;
      if (meetingsById.has(run.meetingId)) {
        const link = el("a", t("Open meeting"));
        link.href = "dashboard.html?meeting=" + encodeURIComponent(run.meetingId);
        body.append(link);
      }
      if (requests.length) body.append(table(["Time", "API key", "Model", "Stage", "Result"],
        requests.map((row) => renderRequest(row, keyRecords))));
    };
    details.append(summary, services, body);
    details.open = open.has(run.id);
    show();
    details.addEventListener("toggle", show);
    return details;
  });
  $("usage-runs").replaceChildren(...(rows.length ? rows : [
    el("p", t(query ? "No matching meetings." : "No analyses in this range."), "usage-empty"),
  ]));
}

async function refresh() {
  const current = ++generation;
  const range = $("usage-range").value;
  const since = range === "all" ? 0 : midnight(Number(range) - 1);
  const provider = $("usage-provider").value;
  try {
    const [config, usage, meetings] = await Promise.all([settings(), readUsage(since), listMeetings()]);
    if (current !== generation) return;
    localize(config.language);
    const keys = await configuredKeys(config);
    if (current !== generation) return;
    $("usage-error").hidden = true;
    const legacy = usage.requests.some(({ provider }) => provider === "deepseek");
    $("usage-legacy-provider").hidden = !legacy && provider !== "deepseek";
    $("usage-legacy-legend").hidden = !legacy;
    const included = (row) => provider === "all" || row.provider === provider;
    const requests = usage.requests.filter(included);
    const byRun = new Map();
    for (const row of requests) {
      if (!row.runId) continue;
      if (!byRun.has(row.runId)) byRun.set(row.runId, []);
      byRun.get(row.runId).push(row);
    }
    meetingsById = new Map(meetings.map((row) => [row.id, row]));
    runData = usage.runs.filter((run) => byRun.has(run.id) || (provider === "all" && run.started >= since))
      .sort((a, b) => b.started - a.started)
      .map((run) => ({
        run, title: meetingsById.get(run.meetingId)?.title || run.source + " · " + date(run.meetingStart),
        requests: byRun.get(run.id) ?? [],
      }));
    $("kpi-total").textContent = number(requests.length);
    $("kpi-ok").textContent = number(requests.filter((row) => row.outcome === "ok").length);
    $("kpi-fail").textContent = number(requests.filter((row) => row.outcome === "failed").length);
    $("kpi-runs").textContent = number(runData.length);
    renderChart(requests);
    keyRecords = renderKeys(requests, keys.filter(included));
    renderRuns();
  } catch {
    if (current !== generation) return;
    $("usage-error").textContent = t("Could not load API usage.");
    $("usage-error").hidden = false;
  }
}

for (const id of ["usage-range", "usage-provider"]) $(id).addEventListener("change", () => { page = 0; void refresh(); });
$("usage-search").addEventListener("input", () => { page = 0; renderRuns(); });
$("usage-prev").addEventListener("click", () => { page--; renderRuns(); });
$("usage-next").addEventListener("click", () => { page++; renderRuns(); });
function refreshSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => void refresh(), 180);
}
onUsageChange(refreshSoon);
chrome.storage.onChanged?.addListener((_changes, area) => { if (area === "local") refreshSoon(); });
window.addEventListener("focus", refreshSoon);
void refresh();
