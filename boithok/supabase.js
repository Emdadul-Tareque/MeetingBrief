export const cloudLock = (callback) => navigator.locks.request("meetingbrief-supabase", callback);
const PAGE_SIZE = 100;

export function projectConfig(input, key) {
  let url;
  try { url = new URL(input.trim()); } catch { /* show a single actionable message below */ }
  if (!url || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url.origin) ||
      url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error("Enter a Supabase project URL ending in .supabase.co.");
  }
  const publishableKey = key.trim();
  if (!publishableKey.startsWith("sb_publishable_")) {
    let claims;
    try {
      const payload = publishableKey.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      claims = JSON.parse(atob(payload));
    } catch { /* neither a publishable key nor a legacy anon key */ }
    if (claims?.role !== "anon") throw new Error("Use the project's publishable or anon key.");
    if (typeof claims.ref === "string" && url.hostname !== claims.ref + ".supabase.co") {
      throw new Error("The Supabase project URL and API key are from different projects.");
    }
  }
  return { origin: url.origin, publishableKey };
}

export async function cloudSettings() {
  return chrome.storage.local.get({ supabaseConfig: null, supabaseSession: null, supabaseBinding: null, supabaseUsageCursor: null, supabaseLastSync: 0 });
}

const authMessages = new Map([
  ["invalid_credentials", "Supabase rejected the email or password. Use the user created in this project's Authentication → Users."],
  ["user_not_found", "Supabase rejected the email or password. Use the user created in this project's Authentication → Users."],
  ["email_not_confirmed", "This project's Auth user has an unconfirmed email. Confirm it in Supabase before signing in."],
  ["email_provider_disabled", "Email sign-in is disabled in this Supabase project. Enable the Email provider in Authentication."],
  ["user_banned", "This project's Auth user is blocked. Check the user in Authentication → Users."],
  ["validation_failed", "Supabase could not validate the sign-in fields. Check the email format and password."],
]);

function responseError(path, status, data) {
  const passwordSignIn = path === "/auth/v1/token?grant_type=password";
  const code = data?.error_code ?? data?.code;
  const message = String(data?.msg ?? data?.message ?? data?.error_description ?? "");
  if (status === 429) return new Error("Supabase rate limit reached. Local data was kept.");
  if (["PGRST205", "PGRST202", "42P01"].includes(code)) {
    return new Error("Run supabase-schema.sql in the project's SQL Editor first.");
  }
  if ((status === 401 || status === 403) && /^(?:invalid|no|missing) (?:api[- ]?key|apikey)/i.test(message)) {
    return new Error("Supabase rejected the API key. Use the publishable or anon key from the same project as the URL.");
  }
  if (passwordSignIn) {
    if (authMessages.has(code)) return new Error(authMessages.get(code));
    // Older GoTrue releases may return only a message.
    if (/email not confirmed/i.test(message)) return new Error(authMessages.get("email_not_confirmed"));
    if (/invalid login credentials/i.test(message)) return new Error(authMessages.get("invalid_credentials"));
    if (/email .*disabled/i.test(message)) return new Error(authMessages.get("email_provider_disabled"));
    if (status === 400 || status === 422) {
      return new Error("Supabase rejected the sign-in request. Check Logs Explorer → Auth in this project.");
    }
  }
  if (status === 401 || status === 403) {
    return new Error("Supabase authorization failed. Check the account and publishable key.");
  }
  return new Error("Supabase could not complete the request. Try again.");
}

async function request(config, path, { method = "GET", token, body, prefer } = {}) {
  const headers = { apikey: config.publishableKey };
  if (token) headers.Authorization = "Bearer " + token;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (prefer) headers.Prefer = prefer;
  let response;
  try {
    response = await fetch(config.origin + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error("Supabase is offline or unreachable. Local data was kept.");
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const error = responseError(path, response.status, data);
    error.http = response.status;
    throw error;
  }
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

function sessionFrom(data) {
  if (!data?.user?.id || !data.access_token || !data.refresh_token) throw new Error("Supabase did not return a sign-in session.");
  return {
    userId: data.user.id, email: data.user.email, access: data.access_token, refresh: data.refresh_token,
    expires: Number(data.expires_at) > 0 ? Number(data.expires_at) * 1000 : Date.now() + Number(data.expires_in || 3600) * 1000,
  };
}

export async function signIn(config, email, password) {
  return cloudLock(async () => {
    const { supabaseBinding } = await cloudSettings();
    if (supabaseBinding && supabaseBinding.origin !== config.origin) {
      throw new Error("This Chrome profile is linked to a different Supabase account or project.");
    }
    const session = sessionFrom(await request(config, "/auth/v1/token?grant_type=password", {
      method: "POST", body: { email, password },
    }));
    if (supabaseBinding && supabaseBinding.userId !== session.userId) {
      throw new Error("This Chrome profile is linked to a different Supabase account or project.");
    }
    // Check the schema and policy before linking this Chrome profile.
    await request(config, "/rest/v1/meetingbrief_meetings?select=id&limit=1", { token: session.access });
    await chrome.storage.local.set({
      supabaseConfig: config, supabaseSession: session,
      supabaseBinding: { origin: config.origin, userId: session.userId },
    });
    return session;
  });
}

export async function signOut() {
  await cloudLock(async () => {
    const { supabaseConfig, supabaseSession } = await cloudSettings();
    if (supabaseConfig && supabaseSession) {
      await request(supabaseConfig, "/auth/v1/logout?scope=local", { method: "POST", token: supabaseSession.access }).catch(() => {});
    }
    await chrome.storage.local.remove("supabaseSession");
  });
}

// Caller holds cloudLock, which serializes refresh-token rotation across dashboard tabs.
export async function syncSession(config, session) {
  if (Date.now() < session.expires - 60_000) return session;
  let next;
  try {
    next = sessionFrom(await request(config, "/auth/v1/token?grant_type=refresh_token", {
      method: "POST", body: { refresh_token: session.refresh },
    }));
  } catch (error) {
    if ([400, 401, 403].includes(error.http)) {
      await chrome.storage.local.remove("supabaseSession");
      throw new Error("Supabase session expired. Sign in again.");
    }
    throw error;
  }
  if (next.userId !== session.userId) throw new Error("Supabase session expired. Sign in again.");
  await chrome.storage.local.set({ supabaseSession: next });
  return next;
}

export function cloudApi(config, session) {
  const call = (path, options) => request(config, "/rest/v1/" + path, { ...options, token: session.access });
  return {
    async listMeetings() {
      const rows = [];
      let after;
      do {
        const params = new URLSearchParams({ select: "id,revision,write_id,deleted,updated_at", order: "id.asc", limit: String(PAGE_SIZE) });
        if (after !== undefined) params.set("id", "gt." + after);
        const batch = await call("meetingbrief_meetings?" + params);
        rows.push(...batch);
        after = batch.length === PAGE_SIZE ? batch.at(-1).id : undefined;
      } while (after !== undefined);
      return rows;
    },
    async readMeeting(id) {
      const params = new URLSearchParams({ select: "id,revision,write_id,deleted,updated_at,payload", id: "eq." + id, limit: "1" });
      return (await call("meetingbrief_meetings?" + params))[0] ?? null;
    },
    commit(body) {
      return call("rpc/meetingbrief_commit", { method: "POST", body });
    },
    uploadUsage(rows) {
      return call("meetingbrief_usage?on_conflict=owner_id,id", {
        method: "POST", body: rows, prefer: "resolution=ignore-duplicates,return=minimal",
      });
    },
    listUsage(after, offset) {
      const params = new URLSearchParams({ select: "id,kind,payload,created_at", order: "created_at.asc,id.asc", limit: String(PAGE_SIZE), offset: String(offset) });
      if (after) params.set("created_at", "gte." + after);
      return call("meetingbrief_usage?" + params);
    },
  };
}
