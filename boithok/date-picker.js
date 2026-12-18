import { deadlineDay, localDay } from "./meeting-content.js";
import { language, t } from "./i18n.js";

const shifted = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const fromDay = (day) => new Date(day + "T12:00:00");
const node = (tag, label) => Object.assign(document.createElement(tag), { textContent: label });

export function dateLabel(value) {
  const day = deadlineDay(value);
  if (!day) return value;
  const now = new Date();
  if (day === localDay(now)) return t("আজ");
  if (day === localDay(shifted(now, 1))) return t("আগামীকাল");
  return new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(fromDay(day));
}

const button = (label, action) => {
  const control = node("button", label);
  control.type = "button";
  control.addEventListener("click", action);
  return control;
};

function calendar(month, { from, to, select, onMove }) {
  const nav = document.createElement("div");
  nav.className = "date-picker-nav";
  const move = (offset, index) => onMove(new Date(month.getFullYear(), month.getMonth() + offset, 1), index);
  const prev = button("‹", () => move(-1, 0));
  prev.setAttribute("aria-label", t("আগের মাস"));
  const next = button("›", () => move(1, 1));
  next.setAttribute("aria-label", t("পরের মাস"));
  nav.append(prev, node("strong", new Intl.DateTimeFormat(language, { month: "long", year: "numeric" }).format(month)), next);
  const grid = document.createElement("div");
  grid.className = "date-picker-grid";
  const weekday = new Intl.DateTimeFormat(language, { weekday: "short" });
  for (let day = 0; day < 7; day++) grid.append(node("span", weekday.format(new Date(2024, 0, 7 + day))));
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  for (let index = 0; index < first.getDay(); index++) grid.append(node("span", ""));
  const length = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const numeral = new Intl.NumberFormat(language);
  const fullDate = new Intl.DateTimeFormat(language, { dateStyle: "full" });
  for (let day = 1; day <= length; day++) {
    const date = new Date(month.getFullYear(), month.getMonth(), day);
    const value = localDay(date);
    const cell = button(numeral.format(day), () => select(value));
    cell.setAttribute("aria-label", fullDate.format(date));
    cell.dataset.day = value;
    cell.setAttribute("aria-pressed", String(value === from || value === to));
    if (to && value > from && value < to) cell.classList.add("in-range");
    if (value === localDay()) cell.setAttribute("aria-current", "date");
    grid.append(cell);
  }
  return [nav, grid];
}

function dateSummary() {
  const trigger = node("summary", "");
  trigger.className = "date-trigger";
  trigger.append(node("span", ""));
  return trigger;
}

function bindEscape(picker, trigger) {
  picker.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !picker.open) return;
    event.preventDefault();
    event.stopPropagation();
    picker.open = false;
    trigger.focus();
  });
}

export function datePicker(input) {
  const picker = document.createElement("details");
  picker.className = "date-picker";
  const trigger = dateSummary();
  const panel = document.createElement("div");
  panel.className = "date-picker-panel";
  picker.append(trigger, panel);
  input.after(picker);
  input.hidden = true;
  let month;
  const sync = () => {
    trigger.firstElementChild.textContent = dateLabel(input.value) || (input.placeholder && input.placeholder !== "YYYY-MM-DD" ? input.placeholder : t("তারিখ বাছুন"));
    trigger.setAttribute("aria-label", [input.labels?.[0]?.firstChild?.textContent.trim(), trigger.textContent].filter(Boolean).join(" · "));
  };
  const select = (day) => {
    input.value = day;
    sync();
    picker.open = false;
    trigger.focus();
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  function render() {
    const cells = calendar(month, {
      from: deadlineDay(input.value), select,
      onMove: (next, index) => {
        month = next;
        render();
        panel.querySelectorAll(".date-picker-nav button")[index].focus();
      },
    });
    const actions = document.createElement("div");
    actions.className = "date-picker-actions";
    actions.append(button(t("আজ"), () => select(localDay())),
      button(t("আগামীকাল"), () => select(localDay(shifted(new Date(), 1)))),
      button(t("তারিখ সরান"), () => select("")));
    panel.replaceChildren(...cells, actions);
  }
  picker.addEventListener("toggle", () => {
    if (!picker.open) return;
    const day = deadlineDay(input.value);
    month = day ? fromDay(day) : new Date();
    render();
  });
  bindEscape(picker, trigger);
  sync();
  return sync;
}

export function dateRangePicker(picker, onApply) {
  const trigger = picker.querySelector("summary");
  const panel = picker.querySelector(".date-picker-panel");
  let applied = ["", ""];
  let from, to, month;

  function apply() {
    applied = [from, to || from];
    picker.open = false;
    trigger.focus();
    onApply(...applied);
  }

  function select(day) {
    if (!from || to) {
      from = day;
      to = "";
    } else {
      [from, to] = [from, day].sort();
    }
    render();
    panel.querySelector('[data-day="' + day + '"]')?.focus();
  }

  function render() {
    const presets = node("div", "");
    presets.className = "date-picker-presets";
    const shortcuts = [["আজ", 1], ["গত ৭ দিন", 7], ["গত ৩০ দিন", 30]];
    for (const [index, [label, days]] of shortcuts.entries()) {
      presets.append(button(t(label), () => {
        const now = new Date();
        from = localDay(shifted(now, 1 - days));
        to = localDay(now);
        month = now;
        render();
        panel.querySelectorAll(".date-picker-presets button")[index].focus();
      }));
    }
    const cells = calendar(month, {
      from, to, select,
      onMove: (next, index) => {
        month = next;
        render();
        panel.querySelectorAll(".date-picker-nav button")[index].focus();
      },
    });
    const status = node("div", from ? [dateLabel(from), to && to !== from ? dateLabel(to) : ""].filter(Boolean).join(" – ") : t("তারিখ বাছুন"));
    status.className = "date-picker-status";
    status.setAttribute("aria-live", "polite");
    const actions = node("div", "");
    actions.className = "date-picker-actions";
    const reset = button(t("রিসেট"), () => {
      from = to = "";
      month = new Date();
      render();
      panel.querySelector(".date-picker-actions button").focus();
    });
    const confirm = button(t("প্রয়োগ করুন"), apply);
    confirm.className = "date-apply";
    actions.append(reset, confirm);
    const title = node("strong", t("তারিখের পরিসর"));
    panel.replaceChildren(title, presets, ...cells, status, actions);
  }
  picker.addEventListener("toggle", () => {
    if (!picker.open) return;
    [from, to] = applied;
    month = from ? fromDay(from) : new Date();
    render();
  });
  bindEscape(picker, trigger);
  return () => { applied = ["", ""]; picker.open = false; };
}

document.addEventListener("click", (event) => {
  for (const picker of document.querySelectorAll(".date-picker[open]")) {
    if (!picker.contains(event.target)) picker.open = false;
  }
}, true);
