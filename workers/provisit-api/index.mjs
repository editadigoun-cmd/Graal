import bcrypt from "bcryptjs";

const REQUIRED_TABLES = [
  "profiles", "auth_users", "auth_identities", "clients",
  "portefeuille", "programmes_hebdomadaires", "programme_lignes",
  "visites", "notifications"
];
const SESSION_DAYS = 14;
const LOGIN_WINDOW_MINUTES = 15;
const MAX_LOGIN_ATTEMPTS = 6;

function json(data, status = 200, origin = "") {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "vary": "Origin"
  };
  if (origin) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
    headers["access-control-allow-headers"] = "Authorization, Content-Type, X-Request-ID";
    headers["access-control-max-age"] = "86400";
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = String(env.APP_ORIGINS || "").split(",").map(v => v.trim()).filter(Boolean);
  return !origin ? "" : (allowed.includes(origin) ? origin : null);
}

function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function requestJson(request) {
  const type = request.headers.get("content-type") || "";
  if (!type.toLowerCase().includes("application/json")) return null;
  try { return await request.json(); } catch { return null; }
}

function safeProfile(row) {
  if (!row) return null;
  return {
    id: row.id, full_name: row.full_name, role: row.role,
    secteur: row.secteur, equipe_id: row.equipe_id, phone: row.phone,
    avatar_url: row.avatar_url, actif: Boolean(row.actif),
    created_at: row.created_at, updated_at: row.updated_at,
    email: row.email, zone_id: row.zone_id,
    date_anniversaire: row.date_anniversaire
  };
}

async function login(request, env, origin) {
  const body = await requestJson(request);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!email || email.length > 254 || !password || password.length > 1024) {
    return json({ error: "invalid_credentials" }, 400, origin);
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const throttleKey = await sha256(`${email}| ${ip}`);
  const now = new Date();
  const windowStart = new Date(now.getTime() - LOGIN_WINDOW_MINUTES * 60_000).toISOString();
  const throttle = await env.PROVISIT_DB.prepare(
    "SELECT attempts, window_started_at FROM auth_login_attempts WHERE throttle_key = ?"
  ).bind(throttleKey).first();

  if (throttle && throttle.window_started_at > windowStart && throttle.attempts >= MAX_LOGIN_ATTEMPTS) {
    return json({ error: "too_many_attempts", retry_after_seconds: 900 }, 429, origin);
  }

  const user = await env.PROVISIT_DB.prepare(
    "SELECT id, email, encrypted_password, banned_until, deleted_at FROM auth_users WHERE lower(email) = ? LIMIT 1"
  ).bind(email).first();

  let valid = false;
  if (user?.encrypted_password && !user.deleted_at &&
      (!user.banned_until || new Date(user.banned_until).getTime() <= now.getTime())) {
    try { valid = await bcrypt.compare(password, user.encrypted_password); } catch { valid = false; }
  }

  if (!valid) {
    await env.PROVISIT_DB.prepare(
      `INSERT INTO auth_login_attempts (throttle_key, attempts, window_started_at, updated_at)
       VALUES (?, 1, ?, ?)
       ON CONFLICT(throttle_key) DO UPDATE SET
         attempts = CASE WHEN auth_login_attempts.window_started_at <= ? THEN 1 ELSE auth_login_attempts.attempts + 1 END,
         window_started_at = CASE WHEN auth_login_attempts.window_started_at <= ? THEN excluded.window_started_at ELSE auth_login_attempts.window_started_at END,
         updated_at = excluded.updated_at`
    ).bind(throttleKey, now.toISOString(), now.toISOString(), windowStart, windowStart).run();
    return json({ error: "invalid_credentials", message: "Email ou mot de passe incorrect." }, 401, origin);
  }

  const profile = await env.PROVISIT_DB.prepare(
    "SELECT * FROM profiles WHERE id = ? LIMIT 1"
  ).bind(user.id).first();
  if (!profile || !profile.actif) {
    return json({ error: "account_unavailable", message: "Ce compte est désactivé. Contactez votre administrateur." }, 403, origin);
  }

  await env.PROVISIT_DB.prepare("DELETE FROM auth_login_attempts WHERE throttle_key = ?").bind(throttleKey).run();

  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = base64url(tokenBytes);
  const tokenHash = await sha256(token);
  const sessionId = crypto.randomUUID();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_DAYS * 86400_000).toISOString();

  await env.PROVISIT_DB.prepare(
    `INSERT INTO auth_sessions (id, user_id, token_hash, created_at, expires_at, last_seen_at, user_agent, ip_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    sessionId, user.id, tokenHash, createdAt, expiresAt, createdAt,
    (request.headers.get("User-Agent") || "").slice(0, 300), await sha256(ip)
  ).run();

  await env.PROVISIT_DB.prepare(
    "UPDATE auth_users SET last_sign_in_at = ?, updated_at = ? WHERE id = ?"
  ).bind(createdAt, createdAt, user.id).run();

  return json({
    access_token: token,
    token_type: "Bearer",
    expires_at: expiresAt,
    user: { id: user.id, email: user.email },
    profile: safeProfile(profile)
  }, 200, origin);
}

async function authenticatedSession(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]{40,60})$/i);
  if (!match) return null;
  const tokenHash = await sha256(match[1]);
  const now = new Date().toISOString();
  return env.PROVISIT_DB.prepare(
    `SELECT s.id AS session_id, u.id, u.email, p.*
     FROM auth_sessions s
     JOIN auth_users u ON u.id = s.user_id
     JOIN profiles p ON p.id = u.id
     WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?
       AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= ?)
     LIMIT 1`
  ).bind(tokenHash, now, now).first();
}

async function authMe(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  await env.PROVISIT_DB.prepare("UPDATE auth_sessions SET last_seen_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), session.session_id).run();
  return json({
    user: { id: session.id, email: session.email },
    profile: safeProfile(session)
  }, 200, origin);
}

async function authLogout(request, env, origin) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]{40,60})$/i);
  if (match) {
    const tokenHash = await sha256(match[1]);
    await env.PROVISIT_DB.prepare(
      "UPDATE auth_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL"
    ).bind(new Date().toISOString(), tokenHash).run();
  }
  return json({ ok: true }, 200, origin);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = allowedOrigin(request, env);
    if (origin === null) return json({ error: "origin_not_allowed" }, 403);

    if (request.method === "OPTIONS") {
      if (!origin) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: {
        "access-control-allow-origin": origin,
        "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "access-control-allow-headers": "Authorization, Content-Type, X-Request-ID",
        "access-control-max-age": "86400", "vary": "Origin"
      }});
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, service: "provisit-api", runtime: "cloudflare-workers", timestamp: new Date().toISOString() }, 200, origin || "");
    }

    if (url.pathname === "/ready" && request.method === "GET") {
      if (!env.PROVISIT_DB) return json({ ok: false, checks: { d1: false } }, 503, origin || "");
      try {
        const rows = await env.PROVISIT_DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
        const existing = new Set((rows.results || []).map(row => row.name));
        const missing = REQUIRED_TABLES.filter(name => !existing.has(name));
        return json({ ok: missing.length === 0, checks: {
          d1: true, requiredTables: REQUIRED_TABLES.length,
          presentTables: REQUIRED_TABLES.length - missing.length, missingTables: missing
        }}, missing.length ? 503 : 200, origin || "");
      } catch {
        return json({ ok: false, checks: { d1: false }, error: "database_unavailable" }, 503, origin || "");
      }
    }

    if (url.pathname === "/api/auth/login" && request.method === "POST") return login(request, env, origin || "");
    if (url.pathname === "/api/auth/me" && request.method === "GET") return authMe(request, env, origin || "");
    if (url.pathname === "/api/auth/logout" && request.method === "POST") return authLogout(request, env, origin || "");
    if (url.pathname === "/api/auth/first-login" || url.pathname === "/api/auth/recovery") {
      return json({ error: "email_delivery_not_configured", message: "La récupération par e-mail sera activée après configuration du fournisseur d'envoi sécurisé." }, 503, origin || "");
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "migration_in_progress", message: "Les routes métier restent désactivées jusqu'à migration et validation des autorisations et workflows." }, 503, origin || "");
    }
    return json({ error: "not_found" }, 404, origin || "");
  }
};
