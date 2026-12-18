# MeetingBrief

MeetingBrief is a Chrome extension that turns Google Meet and WhatsApp Web calls into searchable transcripts, meeting minutes, decisions, and action items. It captures your microphone and the call tab separately and supports English and Bangla meeting notes.


## Features

- **Two-source recording** with timestamps, local playback, and speaker labels for the microphone and call tab. In group calls, remote speakers share the tab label.
- **Meeting notes** with an editable summary, decisions, action items, and participant names. The transcript preserves the spoken language.
- **Meeting library** with title and transcript search, a date-range calendar, and platform filters.
- **Action tracker** for adding, editing, or deleting tasks and managing assignees, statuses, and deadlines. The deadline picker offers **Today** and **Tomorrow** shortcuts.
- **Sharing and export** via copyable notes, Markdown, plain text, and browser-generated PDF.
- **API usage dashboard** for inspecting provider, model, key identifier, and request outcome.
- **English and Bangla interface**, light and dark themes, and selectable color palettes.

## Quick start

1. Use desktop Chrome **116 or later**. From the GitHub repository page, choose **Code at ’ Download ZIP**, or clone the repository. Extract the ZIP if needed.
2. Open `chrome://extensions`, enable **Developer mode**, and select **Load unpacked**. Choose the directory containing `manifest.json` directly.
3. Pin MeetingBrief in Chrome. Open **Meeting notes â†’ Settings**, add and verify an API key, then grant microphone access. [Get a Gemini API key](https://aistudio.google.com/apikey)
4. Open a Google Meet or WhatsApp Web call in Chrome. Get participantsâ€™ consent, select the call tab, then click **Start recording** in the extension popup.
5. Click **Stop and generate notes** after the call. Keep the notes tab open while processing completes.

To update an unpacked installation, update the files in the existing extension directory and click **Reload** on `chrome://extensions`.

## AI providers

| Provider | Configuration |
| --- | --- |
| Gemini | Primary provider. Set a model and API key. You can configure up to four backup keys with model overrides. |
| OpenRouter | Optional fallback for transcription and notes using configured free routes. |
| Groq | Optional fallback with a primary and backup key. Choose Whisper Large V3 or V3 Turbo for transcription. Notes use GPT OSS 120B. |

Gemini retries transient failures before fallback. Enabled and approved providers can receive the audio or transcript needed for their processing stage. Model availability, quotas, and billing vary by provider and account. API keys from the same Gemini project share that projectâ€™s quota.

## Storage and optional integrations

Meetings and recorded audio are stored locally in IndexedDB. API keys and preferences are stored in the Chrome profile. Use your own keys and keep them out of version control.

- **Supabase sync.** Run the [schema](supabase-schema.sql) in your projectâ€™s SQL Editor and create a confirmed email user under **Authentication â†’ Users**. In **Cloud sync**, enter the project URL, the publishable or legacy anon key, and the credentials for that Auth user. Sync includes meeting metadata, transcripts, notes, action items, and completed usage records. Audio and API keys stay on the device.
- **Backup and restore.** Export a JSON backup and choose whether to include audio. Direct Google Drive backup requires a Chrome Extension OAuth client.
- **Google Calendar.** Open a prefilled all-day event from a dated action. Automatic calendar updates require an OAuth client and the Google Calendar API. The action trackerâ€™s built-in date picker works independently of Google Calendar. [OAuth and calendar setup](README.bn.md#google-calendar-deadlines)

## Development

MeetingBrief uses Chrome Manifest V3 and JavaScript ES modules. Load the extension directly from source.

| File | Purpose |
| --- | --- |
| `manifest.json` | Extension configuration and permissions |
| `popup.js`, `background.js`, `recorder.js` | Recording controls, service worker, and audio capture |
| `dashboard.js`, `tasks.js`, `date-picker.js` | Meeting library, action tracker, and calendar controls |
| `gemini.js`, `openrouter.js`, `groq.js` | AI processing |
| `db.js`, `cloud-sync.js` | Local storage and optional sync |

After changing the code, reload the extension and reopen the affected page. A short, consented browser call is a useful smoke test for both audio sources, note generation, and export.

## Troubleshooting

- **Could not load manifest.** Select the extracted folder that directly contains `manifest.json`.
- **Missing call audio.** Start from the active call tab and check both audio meters. Calls made in the WhatsApp desktop or mobile app are outside Chrome tab capture.
- **AI processing stalled.** Check the failed stage in **API Usage**, verify the key and model in **Settings**, then retry from the meeting.
- **Supabase sign-in failed.** Confirm that email sign-in is enabled and that the email and password belong to a confirmed Auth user in the same Supabase project.
