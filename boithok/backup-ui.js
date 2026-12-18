import { buildBackup, importBackup } from "./backup.js";
import { backupName, driveBackups, driveConfigured, readFromDrive, saveToDrive } from "./drive-backup.js";
import { t } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const dialog = $("backup-dialog");
const fileInput = $("restore-file");
let files = [];
let busy = false;

function status(text) {
  $("backup-status").textContent = text;
}

function selectState() {
  $("restore-drive").disabled = busy || !$("drive-files").value;
}

async function run(action) {
  if (busy) return;
  busy = true;
  status(t("Working…"));
  const controls = [...dialog.querySelectorAll("button[data-backup-action], input, select")];
  controls.forEach((control) => { control.disabled = true; });
  try {
    await action();
  } catch (error) {
    status(error instanceof SyntaxError ? t("Select a MeetingBrief backup file.") : t(error.message));
  } finally {
    busy = false;
    controls.forEach((control) => { control.disabled = false; });
    selectState();
  }
}

async function restore(blob) {
  const { restored, total } = await importBackup(blob);
  document.dispatchEvent(new Event("meetingbrief:restored"));
  status(t("Restored: {restored} · Already on this device: {skipped}")
    .replace("{restored}", restored).replace("{skipped}", total - restored));
}

$("open-backup").addEventListener("click", () => {
  $("backup-setup").hidden = driveConfigured();
  $("drive-actions").hidden = !driveConfigured();
  dialog.showModal();
});

$("download-backup").addEventListener("click", () => void run(async () => {
  const blob = await buildBackup($("include-audio").checked);
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement("a"), { href: url, download: backupName() }).click();
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
  status(t("Backup downloaded. You can upload it to your private Drive."));
}));

$("choose-backup").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  const file = fileInput.files[0];
  fileInput.value = "";
  if (file) void run(() => restore(file));
});

$("save-drive").addEventListener("click", () => void run(async () => {
  const result = await saveToDrive(() => buildBackup($("include-audio").checked));
  status(t("Saved to Google Drive: {name}").replace("{name}", result.name));
}));

$("list-drive").addEventListener("click", () => void run(async () => {
  files = await driveBackups();
  $("drive-files").replaceChildren(...files.map((file) => new Option(file.name, file.id)));
  $("drive-files-row").hidden = !files.length;
  status(t(files.length ? "Choose a Drive backup to restore." : "No MeetingBrief backups found on Drive."));
}));

$("drive-files").addEventListener("change", selectState);
$("restore-drive").addEventListener("click", () => {
  const file = files.find((item) => item.id === $("drive-files").value);
  if (file) void run(async () => restore(await readFromDrive(file)));
});
