import { language } from "./i18n.js";
export const DEFAULT_MODEL = "gemini-3.5-flash-lite";
export const RATE = 16_000;
export const SOURCES = [
  { key: "mic", label: "আমি" },
  { key: "tab", label: "অপরপক্ষ (ট্যাব)" },
];

export const settings = async () => {
  const data = await chrome.storage.local.get({ apiKey: "", geminiBackupKeys: [], geminiBackupModels: {}, openRouterKey: "", groqKey: "", groqSpeechModel: "whisper-large-v3", groqBackupKey: "", groqBackupSpeechModel: "", model: DEFAULT_MODEL, micId: "", language: "en" });
  return data;
};

export const toBengali = (value) => String(value).replace(/\d/g, (digit) => "০১২৩৪৫৬৭৮৯"[digit]);

export function clock(totalSeconds, locale = language) {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60) % 60;
  const hours = Math.floor(seconds / 3_600);
  const value = [hours, minutes, seconds % 60].map((part) => String(part).padStart(2, "0")).join(":");
  return locale === "bn" ? toBengali(value) : value;
}

export function sourceFor(url) {
  try {
    const { hostname, protocol } = new URL(url);
    if (protocol !== "https:") return null;
    if (hostname === "meet.google.com") return "Google Meet";
    if (hostname === "web.whatsapp.com") return "WhatsApp Web";
  } catch {
    return null;
  }
  return null;
}

export async function callWorker(type, data = {}) {
  const result = await chrome.runtime.sendMessage({ target: "worker", type, ...data });
  if (!result?.ok) throw new Error(result?.error || "এক্সটেনশনের সঙ্গে যোগাযোগ করা যায়নি।");
  return result.value;
}
