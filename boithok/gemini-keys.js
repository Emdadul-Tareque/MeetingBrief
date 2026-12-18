export const MAX_BACKUP_KEYS = 4;

export function geminiKeys({ apiKey, geminiBackupKeys = [] }) {
  const backupKeys = Array.isArray(geminiBackupKeys) ? geminiBackupKeys.slice(0, MAX_BACKUP_KEYS) : [];
  return [...new Set([apiKey, ...backupKeys].filter((key) => typeof key === "string" && key.trim()).map((key) => key.trim()))];
}

export function geminiCredentials(config) {
  return geminiKeys(config).map((key) => ({
    key,
    model: key === config.apiKey ? config.model : config.geminiBackupModels?.[key] || config.model,
  }));
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function geminiKeyRouter(credentials, onStep) {
  const stages = new Map();
  return async (stage, operation) => {
    if (!stages.has(stage)) stages.set(stage, { unavailable: new Map(), models: new Map() });
    const state = stages.get(stage);
    const first = state.preferred;
    const order = first ? [first, ...credentials.filter((entry) => entry !== first)] : credentials;
    let lastError;
    let attempts = 0;
    let pauseBeforeNext = false;
    for (const entry of order) {
      const blocked = state.models.get(entry.model);
      const error = state.unavailable.get(entry) ?? (blocked?.until > Date.now() ? blocked.error : undefined);
      if (error) {
        lastError ??= error;
        continue;
      }
      if (pauseBeforeNext) {
        await wait(800);
        pauseBeforeNext = false;
      }
      if (attempts++) onStep("Trying another Gemini key or model…");
      try {
        let result;
        try {
          result = await operation(entry);
        } catch (failure) {
          if (!failure.geminiTransient || failure.retryAfterMs > 5_000) throw failure;
          onStep("Gemini is busy. Retrying shortly…");
          await wait(Math.max(failure.retryAfterMs ?? 0, 1_400 + Math.random() * 600));
          result = await operation(entry);
        }
        state.preferred = entry;
        state.models.delete(entry.model);
        return result;
      } catch (failure) {
        lastError = failure;
        if (failure.geminiKeyUnavailable) state.unavailable.set(entry, failure);
        if (failure.geminiTransient || failure.tryAnotherGeminiKey === false) {
          pauseBeforeNext = failure.geminiTransient;
          state.models.set(entry.model, {
            until: failure.geminiTransient ? Date.now() + Math.max(30_000, failure.retryAfterMs ?? 0) : Infinity,
            error: failure,
          });
        }
      }
    }
    throw lastError ?? new Error("Add an authorized AI key in Settings.");
  };
}
