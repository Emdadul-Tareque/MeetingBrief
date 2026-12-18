// Keep independent routing for transcription and notes.
export function providerRouter({ gemini, openrouter, groq }, onStep) {
  const enabled = [...(gemini ? ["gemini"] : []), ...(openrouter ? ["openrouter"] : []), ...(groq ? ["groq"] : [])];
  const preferred = new Map();
  const messages = { gemini: "Switching to Gemini…", openrouter: "Switching to OpenRouter…", groq: "Switching to Groq…" };
  return async (stage, operations, preferGroq = false) => {
    if (!enabled.length) throw new Error(stage === "audio"
      ? "No speech model is available. Enable Gemini, OpenRouter, or Groq."
      : "No notes model is available.");
    const first = preferred.get(stage) ?? (preferGroq && groq && !openrouter ? "groq" : undefined);
    const order = first ? [first, ...enabled.filter((name) => name !== first)] : enabled;
    const failures = [];
    for (const name of order) {
      if (failures.length) onStep(messages[name]);
      try {
        const result = await operations[name]();
        preferred.set(stage, name);
        return result;
      } catch (error) { failures.push(error); }
    }
    if (failures.length === 1) throw failures[0];
    if (stage === "notes") throw new Error("AI notes are temporarily unavailable. Your transcript is saved.", { cause: new AggregateError(failures) });
    throw new Error("AI transcription is unavailable. Your audio and progress are saved.", { cause: new AggregateError(failures) });
  };
}

export function routeGroqKeys(credentials, onStep) {
  const preferred = new Map();
  return async (stage, operation) => {
    const first = preferred.get(stage);
    const order = first ? [first, ...credentials.filter((item) => item !== first)] : credentials;
    let failure;
    for (const [index, item] of order.entries()) {
      if (index) onStep("Trying the Groq backup key…");
      try {
        const result = await operation(item);
        preferred.set(stage, item);
        return result;
      } catch (error) { failure = error; }
    }
    throw failure ?? new Error("No Groq API key is available.");
  };
}

// Rank actual transcript lines by shared vocabulary, then show them in meeting order.
export function transcriptHighlights(entries) {
  const candidates = entries.map(({ text }, index) => ({
    text: text.trim(),
    index,
    words: [...new Set(text.toLocaleLowerCase().match(/[\p{L}\p{M}\p{N}]{3,}/gu) ?? [])],
  })).filter(({ text, words }) => text && words.length >= 3);
  const frequencies = new Map();
  for (const { words } of candidates) for (const word of words) frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
  const unique = [...new Map(candidates.map((row) => [row.text, row])).values()];
  return unique.map((row) => ({
    ...row,
    score: row.words.reduce((sum, word) => sum + Math.min(frequencies.get(word), 8), 0) / Math.sqrt(row.words.length),
  })).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, 6)
    .sort((a, b) => a.index - b.index).map(({ text }) => text);
}
