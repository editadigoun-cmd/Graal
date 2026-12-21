import bcrypt from "bcryptjs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { LOGO_PNG_BASE64 } from "./logo.js";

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
  // Capacitor Android WebView uses https://localhost as its trusted app origin.
  // Keep the configurable web allow-list and explicitly permit the native shell origin.
  const allowed = [...new Set([
    ...String(env.APP_ORIGINS || "").split(",").map(v => v.trim()).filter(Boolean),
    "https://localhost",
    "http://localhost",
    "capacitor://localhost",
    "ionic://localhost"
  ])];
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
    avatar_url: typeof row.avatar_url === "string" && row.avatar_url.startsWith(`avatars/${row.id}/`) ? `https://provisit-api.ccds22431.workers.dev/api/public/avatar/${row.id}` : row.avatar_url, actif: Boolean(row.actif),
    created_at: row.created_at, updated_at: row.updated_at,
    email: row.email, zone_id: row.zone_id,
    date_anniversaire: row.date_anniversaire
  };
}


function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[c]);
}

function passwordIsStrong(password) {
  return typeof password === "string" && password.length >= 10 && password.length <= 128 &&
    /[a-z]/.test(password) && /[A-Z]/.test(password) && /[0-9]/.test(password);
}

async function sendBrevoOtp(env, email, fullName, code, purpose) {
  if (!env.BREVO_API_KEY || !env.BREVO_FROM_EMAIL || !env.AUTH_TOKEN_PEPPER) {
    throw new Error("email_auth_secrets_missing");
  }
  const firstLogin = purpose === "first_login";
  const subject = firstLogin ? "Activation de votre compte Provisit" : "Code de récupération Provisit";
  const title = firstLogin ? "Activez votre compte" : "Réinitialisez votre mot de passe";
  const safeName = escapeHtml(fullName || "Collaborateur");
  const htmlContent = `<!doctype html><html lang="fr"><body style="margin:0;background:#f5f7fb;font-family:Arial,sans-serif;padding:28px 12px">
    <div style="max-width:480px;margin:auto;background:#fff;border-radius:18px;overflow:hidden">
      <div style="background:#123d83;padding:26px;color:white"><b style="font-size:21px">PROVISIT</b><div style="opacity:.8;font-size:12px;margin-top:4px">GRAAL Medical Solutions</div></div>
      <div style="padding:28px;color:#202938"><p>Bonjour ${safeName},</p><h2 style="font-size:20px">${title}</h2>
      <p>Voici votre code de vérification :</p><div style="font-size:32px;letter-spacing:8px;font-weight:700;text-align:center;padding:18px;background:#f1f5fb;border-radius:12px">${code}</div>
      <p>Ce code expire dans 10 minutes. Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.</p>
      </div></div></body></html>`;
  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      sender: { name: "Provisit — GRAAL Medical Solutions", email: env.BREVO_FROM_EMAIL },
      to: [{ email, name: fullName || "" }],
      subject,
      htmlContent
    })
  });
  if (!response.ok) {
    const detail = await response.text();
    console.error("BREVO_AUTH_EMAIL_FAILED", response.status, detail.slice(0, 500));
    throw new Error("email_delivery_failed");
  }
}

async function issueEmailOtp(request, env, origin, purpose) {
  const body = await requestJson(request);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !env.AUTH_TOKEN_PEPPER || !env.BREVO_API_KEY || !env.BREVO_FROM_EMAIL) {
    return json({ ok: true, message: "Si ce compte est éligible, un code sera envoyé par e-mail." }, 200, origin);
  }

  const user = await env.PROVISIT_DB.prepare(
    `SELECT u.id, u.email, u.invited_at, u.deleted_at, p.full_name, p.actif
     FROM auth_users u JOIN profiles p ON p.id = u.id
     WHERE lower(u.email) = ? AND u.deleted_at IS NULL AND p.actif = 1 LIMIT 1`
  ).bind(email).first();

  // Tout compte actif peut confirmer son adresse et définir/réinitialiser son mot de passe.
  const eligible = Boolean(user);
  if (!eligible) return json({ ok: true, message: "Si ce compte est éligible, un code sera envoyé par e-mail." }, 200, origin);

  const now = new Date();
  const recent = await env.PROVISIT_DB.prepare(
    "SELECT created_at FROM auth_email_otps WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1"
  ).bind(user.id, purpose).first();
  if (recent && now.getTime() - new Date(recent.created_at).getTime() < 60_000) {
    return json({ ok: true, message: "Si ce compte est éligible, un code sera envoyé par e-mail." }, 200, origin);
  }

  await env.PROVISIT_DB.prepare(
    "UPDATE auth_email_otps SET consumed_at = ? WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL"
  ).bind(now.toISOString(), user.id, purpose).run();

  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
  const otpId = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString();
  const codeHash = await sha256(`${env.AUTH_TOKEN_PEPPER}:${user.id}:${purpose}:${code}`);
  await env.PROVISIT_DB.prepare(
    "INSERT INTO auth_email_otps (id, user_id, email, code_hash, purpose, created_at, expires_at, attempts) VALUES (?, ?, ?, ?, ?, ?, ?, 0)"
  ).bind(otpId, user.id, email, codeHash, purpose, now.toISOString(), expiresAt).run();

  try {
    await sendBrevoOtp(env, email, user.full_name, code, purpose);
  } catch (error) {
    await env.PROVISIT_DB.prepare("UPDATE auth_email_otps SET consumed_at = ? WHERE id = ?")
      .bind(new Date().toISOString(), otpId).run();
    return json({ error: "email_delivery_unavailable", message: "L'envoi du code est momentanément indisponible." }, 503, origin);
  }
  return json({ ok: true, message: "Si ce compte est éligible, un code sera envoyé par e-mail." }, 200, origin);
}

async function verifyEmailOtp(request, env, origin, purpose) {
  const body = await requestJson(request);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  const password = body?.password;
  if (!email || !/^\d{6}$/.test(code) || !passwordIsStrong(password)) {
    return json({ error: "invalid_request", message: "Code invalide ou mot de passe trop faible (10 caractères minimum, avec majuscule, minuscule et chiffre)." }, 400, origin);
  }
  const user = await env.PROVISIT_DB.prepare(
    "SELECT u.id, u.email, u.invited_at FROM auth_users u JOIN profiles p ON p.id = u.id WHERE lower(u.email) = ? AND u.deleted_at IS NULL AND p.actif = 1 LIMIT 1"
  ).bind(email).first();
  if (!user) {
    return json({ error: "invalid_or_expired_code", message: "Code invalide ou expiré." }, 400, origin);
  }
  const otp = await env.PROVISIT_DB.prepare(
    "SELECT id, code_hash, expires_at, attempts FROM auth_email_otps WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1"
  ).bind(user.id, purpose).first();
  if (!otp || otp.attempts >= 5 || new Date(otp.expires_at).getTime() <= Date.now()) {
    return json({ error: "invalid_or_expired_code", message: "Code invalide ou expiré." }, 400, origin);
  }
  const expected = await sha256(`${env.AUTH_TOKEN_PEPPER}:${user.id}:${purpose}:${code}`);
  if (expected !== otp.code_hash) {
    await env.PROVISIT_DB.prepare("UPDATE auth_email_otps SET attempts = attempts + 1 WHERE id = ?").bind(otp.id).run();
    return json({ error: "invalid_or_expired_code", message: "Code invalide ou expiré." }, 400, origin);
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const now = new Date().toISOString();
  await env.PROVISIT_DB.batch([
    env.PROVISIT_DB.prepare(
      "UPDATE auth_users SET encrypted_password = ?, email_confirmed_at = COALESCE(email_confirmed_at, ?), confirmed_at = COALESCE(confirmed_at, ?), invited_at = NULL, updated_at = ? WHERE id = ?"
    ).bind(passwordHash, now, now, now, user.id),
    env.PROVISIT_DB.prepare("UPDATE auth_email_otps SET consumed_at = ? WHERE id = ?").bind(now, otp.id),
    env.PROVISIT_DB.prepare("UPDATE auth_email_otps SET consumed_at = ? WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL").bind(now, user.id, purpose),
    env.PROVISIT_DB.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").bind(now, user.id)
  ]);
  return json({ ok: true, message: "Mot de passe mis à jour. Vous pouvez maintenant vous connecter." }, 200, origin);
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

// Cache isolate-local très court : évite de relire les mêmes trois tables
// à chaque appel API pendant la navigation, sans prolonger sensiblement une révocation.
const SESSION_CACHE_TTL_MS = 15000;
const sessionCache = new Map();

async function authenticatedSession(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]{40,60})$/i);
  if (!match) return null;
  const tokenHash = await sha256(match[1]);
  const nowMs = Date.now();
  const cached = sessionCache.get(tokenHash);
  if (cached && cached.expiresAt > nowMs) return cached.session;
  if (cached) sessionCache.delete(tokenHash);
  const now = new Date(nowMs).toISOString();
  const session = await env.PROVISIT_DB.prepare(
    `SELECT s.id AS session_id, u.id, u.email, p.*
     FROM auth_sessions s
     JOIN auth_users u ON u.id = s.user_id
     JOIN profiles p ON p.id = u.id
     WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?
       AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= ?)
     LIMIT 1`
  ).bind(tokenHash, now, now).first();
  if (session) {
    if (sessionCache.size > 5000) {
      for (const [key, value] of sessionCache) if (value.expiresAt <= nowMs) sessionCache.delete(key);
      if (sessionCache.size > 5000) sessionCache.clear();
    }
    sessionCache.set(tokenHash, { session, expiresAt: nowMs + SESSION_CACHE_TTL_MS });
  }
  return session;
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


function validIsoDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value + "T00:00:00Z"));
}

async function requireVm(request, env) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return { error: json({ error: "session_invalid" }, 401) };
  if (session.role !== "vm") return { error: json({ error: "role_not_allowed" }, 403) };
  return { session };
}

async function vmProducts(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "unauthorized" }, 401, origin);
  if (!["vm", "superviseur"].includes(session.role)) return json({ error: "role_not_allowed" }, 403, origin);
  const profile = await env.PROVISIT_DB.prepare(
    "SELECT equipe_id, role FROM profiles WHERE id = ? AND actif = 1 LIMIT 1"
  ).bind(session.id).first();
  if (!profile) return json({ error: "account_unavailable" }, 403, origin);
  let teams = [];
  if (profile.role === "superviseur") {
    const result = await env.PROVISIT_DB.prepare(
      "SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id = ?"
    ).bind(session.id).all();
    teams = (result.results || []).map(row => row.equipe_id).filter(Boolean);
  } else if (profile.equipe_id) {
    teams = [profile.equipe_id];
  }
  if (!teams.length) return json({ data: [] }, 200, origin);
  const placeholders = teams.map(() => "?").join(",");
  const result = await env.PROVISIT_DB.prepare(
    `SELECT * FROM produits WHERE actif = 1 AND equipe_id IN (${placeholders}) ORDER BY nom`
  ).bind(...teams).all();
  return json({ data: result.results || [] }, 200, origin);
}

async function vmPortfolio(request, env, origin) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone:"Africa/Porto-Novo", year:"numeric", month:"2-digit", day:"2-digit" }).formatToParts(new Date());
  const part = key => parts.find(item => item.type === key)?.value || "";
  const today = part("year") + "-" + part("month") + "-" + part("day");
  const monthStart = today.slice(0,7) + "-01";
  const monthEndDate = new Date(monthStart + "T00:00:00Z");
  monthEndDate.setUTCMonth(monthEndDate.getUTCMonth() + 1);
  const monthEnd = monthEndDate.toISOString().slice(0,10);
  const [rows, assigned] = await Promise.all([
    env.PROVISIT_DB.prepare(
      `SELECT c.id AS id, c.id AS client_id, c.nom, c.centre, c.specialite, c.potentiel, c.secteur,
              c.frequence_visite_mensuelle, c.actif,
              COUNT(v.id) AS visites_mois_courant,
              CASE WHEN COUNT(v.id) >= c.frequence_visite_mensuelle THEN 1 ELSE 0 END AS frequence_respectee
       FROM portefeuille pf
       JOIN clients c ON c.id = pf.client_id
       LEFT JOIN visites v ON v.client_id = c.id AND v.vm_id = pf.vm_id
         AND v.statut = 'REALISEE' AND v.jour >= ? AND v.jour < ?
       WHERE pf.vm_id = ? AND c.actif = 1
       GROUP BY c.id,c.nom,c.centre,c.specialite,c.potentiel,c.secteur,c.frequence_visite_mensuelle,c.actif
       ORDER BY c.nom`
    ).bind(monthStart,monthEnd,auth.session.id).all(),
    env.PROVISIT_DB.prepare(
      "SELECT client_id FROM portefeuille WHERE vm_id = ?"
    ).bind(auth.session.id).all()
  ]);
  return json({
    data: (rows.results || []).map(row => ({
      ...row, visites_mois_courant:Number(row.visites_mois_courant || 0),
      frequence_respectee:Boolean(row.frequence_respectee)
    })),
    portefeuille_ids: (assigned.results || []).map(row => row.client_id)
  }, 200, origin);
}

async function createVmProgramme(request, env, origin) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  const body = await requestJson(request);
  const week = body?.semaine_debut;
  if (!validIsoDate(week) || new Date(week + "T00:00:00Z").getUTCDay() !== 1) {
    return json({ error: "invalid_week_start" }, 400, origin);
  }
  const requestedSector = body?.secteur;
  const alternatingSectorTeam = ["f2e94e91-40ee-4be5-b72b-0cee7cc1fd9c","929677bc-0a37-4fbd-bb27-074153aad709"].includes(auth.session.equipe_id || "");
  if (requestedSector !== null && requestedSector !== undefined &&
      !(alternatingSectorTeam ? ["A","B"].includes(requestedSector) : requestedSector === auth.session.secteur)) {
    return json({ error: "invalid_sector" }, 400, origin);
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.PROVISIT_DB.prepare(
    `INSERT OR IGNORE INTO programmes_hebdomadaires
      (id, vm_id, semaine_debut, statut, mode_pharmacie_uniquement, created_at, updated_at, secteur)
     VALUES (?, ?, ?, 'BROUILLON', 0, ?, ?, ?)`
  ).bind(id, auth.session.id, week, now, now,
    requestedSector === undefined ? (auth.session.secteur || null) : requestedSector).run();
  const programme = await env.PROVISIT_DB.prepare(
    "SELECT * FROM programmes_hebdomadaires WHERE vm_id = ? AND semaine_debut = ? LIMIT 1"
  ).bind(auth.session.id, week).first();
  if (!programme) return json({ error: "programme_creation_failed" }, 500, origin);
  return json({ data: programme }, 200, origin);
}

async function updateVmProgrammeSector(request, env, origin, programmeId) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  const body = await requestJson(request);
  const sector = body?.secteur;
  const alternatingSectorTeam = ["f2e94e91-40ee-4be5-b72b-0cee7cc1fd9c","929677bc-0a37-4fbd-bb27-074153aad709"].includes(auth.session.equipe_id || "");
  if (sector !== null && !(alternatingSectorTeam ? ["A","B"].includes(sector) : sector === auth.session.secteur)) {
    return json({ error: "invalid_sector" }, 400, origin);
  }
  const result = await env.PROVISIT_DB.prepare(
    `UPDATE programmes_hebdomadaires
     SET secteur = ?, updated_at = ?
     WHERE id = ? AND vm_id = ? AND statut = 'BROUILLON'
       AND NOT EXISTS (SELECT 1 FROM programme_lignes pl WHERE pl.programme_id = programmes_hebdomadaires.id)`
  ).bind(sector, new Date().toISOString(), programmeId, auth.session.id).run();
  const programme = await env.PROVISIT_DB.prepare(
    "SELECT * FROM programmes_hebdomadaires WHERE id = ? AND vm_id = ? LIMIT 1"
  ).bind(programmeId, auth.session.id).first();
  if (!programme) return json({ error: "programme_not_found" }, 404, origin);
  return json({ data: programme, changed: Number(result.meta?.changes || 0) > 0 }, 200, origin);
}

async function vmPlanningDerogations(request, env, origin, week) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  if (!validIsoDate(week) || new Date(week + "T00:00:00Z").getUTCDay() !== 1) {
    return json({ error: "invalid_week_start" }, 400, origin);
  }
  const row = await env.PROVISIT_DB.prepare(
    `SELECT
       EXISTS (
         SELECT 1 FROM derogations_planning d
         WHERE d.actif = 1 AND d.semaine_debut = ?
           AND (d.vm_id = ? OR (d.equipe_id IS NOT NULL AND d.equipe_id = ?))
           AND d.lever_zone = 1
       ) AS zone,
       EXISTS (
         SELECT 1 FROM derogations_planning d
         WHERE d.actif = 1 AND d.semaine_debut = ?
           AND (d.vm_id = ? OR (d.equipe_id IS NOT NULL AND d.equipe_id = ?))
           AND d.lever_potentiel = 1
       ) AS potentiel`
  ).bind(week, auth.session.id, auth.session.equipe_id || null,
         week, auth.session.id, auth.session.equipe_id || null).first();
  // La fonction SQL actuellement déployée ne reconnaît pas SPECIALITE:GENERALISTE :
  // conserver son résultat false jusqu'à une règle métier explicite et validée.
  return json({
    zone: Boolean(row?.zone),
    potentiel: Boolean(row?.potentiel),
    generaliste: false
  }, 200, origin);
}

async function vmProgrammes(request, env, origin, weeksParam) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  const weeks = [...new Set(String(weeksParam || "").split(",").map(value => value.trim()).filter(Boolean))];
  if (!weeks.length || weeks.length > 2 || weeks.some(value =>
    !validIsoDate(value) || new Date(value + "T00:00:00Z").getUTCDay() !== 1
  )) {
    return json({ error: "invalid_week_list" }, 400, origin);
  }
  const placeholders = weeks.map(() => "?").join(", ");
  const rows = await env.PROVISIT_DB.prepare(
    `SELECT pr.*,
       COALESCE(pr.secteur, (
         SELECT c.secteur FROM programme_lignes pl
         JOIN clients c ON c.id = pl.client_id
         WHERE pl.programme_id = pr.id AND c.secteur IN ('A','B')
         GROUP BY c.secteur ORDER BY COUNT(*) DESC, c.secteur LIMIT 1
       )) AS secteur_reference
     FROM programmes_hebdomadaires pr
     WHERE pr.vm_id = ? AND pr.semaine_debut IN (${placeholders})
     ORDER BY pr.semaine_debut`
  ).bind(auth.session.id, ...weeks).all();
  return json({ data: rows.results || [] }, 200, origin);
}

async function vmPlanningMetrics(request, env, origin, from, to) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  if (!validIsoDate(from) || !validIsoDate(to) || from >= to) {
    return json({ error: "invalid_date_range" }, 400, origin);
  }
  const [visites, secteurs] = await Promise.all([
    env.PROVISIT_DB.prepare(
      `SELECT client_id, jour
       FROM visites
       WHERE vm_id = ? AND statut IN ('REALISEE', 'HORS_PROGRAMME')
         AND jour >= ? AND jour < ?
       ORDER BY jour`
    ).bind(auth.session.id, from, to).all(),
    env.PROVISIT_DB.prepare(
      "SELECT secteur FROM vm_secteurs WHERE vm_id = ? ORDER BY secteur"
    ).bind(auth.session.id).all()
  ]);
  return json({
    visites: visites.results || [],
    secteurs: (secteurs.results || []).map(row => row.secteur)
  }, 200, origin);
}

async function vmPlanningConfig(request, env, origin, programmeId) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  const [params, individual, team] = await Promise.all([
    env.PROVISIT_DB.prepare(
      "SELECT key, value FROM parametres WHERE key IN ('visites_minimum_medical_jour','visites_minimum_pharmacie_jour','seuil_faible_jeudi_pourcentage_max','nb_max_moyen_lun_mar_mer_jour','poids_visite_moyen_reduit_pourcentage','max_visites_jour','max_gros_jeudi','max_gros_vendredi','max_faible_jeudi','max_faible_vendredi','heure_limite_soumission_programme','jour_limite_soumission_programme')"
    ).all(),
    env.PROVISIT_DB.prepare(
      "SELECT cible, libelle, quota_hebdomadaire, ordre FROM vm_quotas_cibles WHERE vm_id=? ORDER BY ordre"
    ).bind(auth.session.id).all(),
    auth.session.equipe_id ? env.PROVISIT_DB.prepare(
      "SELECT cible, libelle, quota_hebdomadaire, ordre FROM quotas_cibles WHERE equipe_id=? ORDER BY ordre"
    ).bind(auth.session.equipe_id).all() : Promise.resolve({ results: [] })
  ]);
  let jours = [];
  if (programmeId) {
    const programme = await env.PROVISIT_DB.prepare(
      "SELECT id FROM programmes_hebdomadaires WHERE id=? AND vm_id=? LIMIT 1"
    ).bind(programmeId, auth.session.id).first();
    if (!programme) return json({ error: "programme_not_found" }, 404, origin);
    const rows = await env.PROVISIT_DB.prepare(
      "SELECT jour, statut, date_limite, soumis_at FROM programme_jours_validation WHERE programme_id=?"
    ).bind(programmeId).all();
    jours = rows.results || [];
  }
  return json({
    parametres: (params.results || []).map(row => ({ key: row.key, value: row.value })),
    objectifs: (individual.results || []).length ? individual.results : (team.results || []),
    jours
  }, 200, origin);
}

async function addVmPlanningLines(request, env, origin) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  const body = await requestJson(request);
  const programmeId = typeof body?.programme_id === "string" ? body.programme_id : "";
  const jour = body?.jour;
  const type = body?.type_visite;
  const ids = Array.isArray(body?.client_ids) ? [...new Set(body.client_ids.filter(id => typeof id === "string"))] : [];
  const allowedDays = ["LUNDI","MARDI","MERCREDI","JEUDI","VENDREDI","SAMEDI"];
  if (!programmeId || !allowedDays.includes(jour) || !["MEDICAL","PHARMACIE"].includes(type) || !ids.length || ids.length > 22) {
    return json({ error: "invalid_planning_lines" }, 400, origin);
  }
  const programme = await env.PROVISIT_DB.prepare(
    "SELECT id, statut, mode_pharmacie_uniquement, secteur FROM programmes_hebdomadaires WHERE id=? AND vm_id=? LIMIT 1"
  ).bind(programmeId, auth.session.id).first();
  if (!programme) return json({ error: "programme_not_found" }, 404, origin);
  if (programme.statut !== "BROUILLON") return json({ error: "programme_locked" }, 409, origin);
  const validation = await env.PROVISIT_DB.prepare(
    "SELECT statut FROM programme_jours_validation WHERE programme_id=? AND jour=? LIMIT 1"
  ).bind(programmeId, jour).first();
  if (["SOUMIS","VALIDE"].includes(validation?.statut)) return json({ error: "planning_day_locked" }, 409, origin);
  const placeholders = ids.map(() => "?").join(",");
  const clients = await env.PROVISIT_DB.prepare(
    `SELECT id, specialite, secteur, potentiel FROM clients WHERE actif=1 AND id IN (${placeholders})`
  ).bind(...ids).all();
  if ((clients.results || []).length !== ids.length) return json({ error: "client_unavailable" }, 400, origin);
  const alternatingSectorTeam = ["f2e94e91-40ee-4be5-b72b-0cee7cc1fd9c","929677bc-0a37-4fbd-bb27-074153aad709"].includes(auth.session.equipe_id || "");
  if (alternatingSectorTeam && ["A","B"].includes(programme.secteur) &&
      (clients.results || []).some(client => client.secteur !== programme.secteur)) {
    return json({ error: "client_wrong_sector", message: "Ce client n’appartient pas au secteur prévu pour cette semaine." }, 400, origin);
  }
  if ((clients.results || []).some(client => type === "PHARMACIE" ? client.specialite !== "PHARMACIE" : client.specialite === "PHARMACIE")) {
    return json({ error: "visit_type_mismatch" }, 400, origin);
  }
  const isTilTeam = ["1674d861-cd10-428e-a430-cfb6790faf62","2aed270e-2542-4efc-a069-08644a23a74c"].includes(auth.session.equipe_id || "");
  if (isTilTeam && type === "MEDICAL" && ["LUNDI","MARDI","MERCREDI"].includes(jour)) {
    const existingLow = await env.PROVISIT_DB.prepare(
      "SELECT COUNT(*) AS n FROM programme_lignes pl JOIN clients c ON c.id=pl.client_id WHERE pl.programme_id=? AND pl.jour=? AND c.potentiel='FAIBLE'"
    ).bind(programmeId,jour).first();
    const incomingLow = (clients.results || []).filter(client => client.potentiel === "FAIBLE").length;
    if (Number(existingLow?.n || 0) + incomingLow > 5) {
      return json({ error: "til_daily_low_quota_exceeded", message: "Les équipes TIL Nord et TIL Sud peuvent programmer au maximum 5 clients FAIBLES par jour du lundi au mercredi." }, 400, origin);
    }
  }
  if (programme.mode_pharmacie_uniquement && type !== "PHARMACIE") return json({ error: "pharmacy_only_programme" }, 400, origin);
  const existing = await env.PROVISIT_DB.prepare(
    "SELECT COUNT(*) AS n, COALESCE(MAX(ordre),-1) AS max_ordre FROM programme_lignes WHERE programme_id=? AND jour=?"
  ).bind(programmeId, jour).first();
  if (Number(existing?.n || 0) + ids.length > 22) return json({ error: "daily_visit_limit" }, 400, origin);
  const now = new Date().toISOString();
  const statements = ids.map((clientId, i) => env.PROVISIT_DB.prepare(
    "INSERT INTO programme_lignes (id, programme_id, client_id, jour, type_visite, ordre, created_at) VALUES (?,?,?,?,?,?,?)"
  ).bind(crypto.randomUUID(), programmeId, clientId, jour, type, Number(existing?.max_ordre ?? -1) + i + 1, now));
  try {
    await env.PROVISIT_DB.batch(statements);
    return json({ ok: true, inserted: ids.length }, 201, origin);
  } catch (error) {
    console.error("VM_PLANNING_LINES_INSERT_FAILED", String(error));
    return json({ error: "planning_lines_insert_failed" }, 500, origin);
  }
}

async function submitVmPlanningDay(request, env, origin) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  const body = await requestJson(request);
  const programmeId = typeof body?.programme_id === "string" ? body.programme_id : "";
  const jour = body?.jour;
  if (!programmeId || !["LUNDI","MARDI","MERCREDI","JEUDI","VENDREDI","SAMEDI"].includes(jour)) {
    return json({ error: "invalid_planning_day" }, 400, origin);
  }
  const programme = await env.PROVISIT_DB.prepare(
    "SELECT id, statut FROM programmes_hebdomadaires WHERE id=? AND vm_id=? LIMIT 1"
  ).bind(programmeId, auth.session.id).first();
  if (!programme) return json({ error: "programme_not_found" }, 404, origin);
  if (programme.statut !== "BROUILLON") return json({ error: "programme_locked" }, 409, origin);
  const count = await env.PROVISIT_DB.prepare(
    "SELECT COUNT(*) AS n FROM programme_lignes WHERE programme_id=? AND jour=?"
  ).bind(programmeId, jour).first();
  if (!Number(count?.n || 0)) return json({ error: "empty_planning_day" }, 400, origin);
  const existing = await env.PROVISIT_DB.prepare(
    "SELECT id, statut FROM programme_jours_validation WHERE programme_id=? AND jour=? LIMIT 1"
  ).bind(programmeId, jour).first();
  if (existing?.statut === "VALIDE") return json({ error: "planning_day_already_validated" }, 409, origin);
  const now = new Date().toISOString();
  if (existing) {
    await env.PROVISIT_DB.prepare(
      "UPDATE programme_jours_validation SET statut='SOUMIS', soumis_at=?, updated_at=? WHERE id=?"
    ).bind(now, now, existing.id).run();
  } else {
    await env.PROVISIT_DB.prepare(
      "INSERT INTO programme_jours_validation (id, programme_id, jour, statut, soumis_at, updated_at) VALUES (?,?,?,'SOUMIS',?,?)"
    ).bind(crypto.randomUUID(), programmeId, jour, now, now).run();
  }
  return json({ data: { statut: "SOUMIS", message: "Journée soumise avec succès." } }, 200, origin);
}

async function submitVmPlanningWeek(request, env, origin) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  const body = await requestJson(request);
  const programmeId = typeof body?.programme_id === "string" ? body.programme_id : "";
  if (!programmeId) return json({ error: "invalid_programme_id" }, 400, origin);
  const programme = await env.PROVISIT_DB.prepare(
    "SELECT * FROM programmes_hebdomadaires WHERE id=? AND vm_id=? LIMIT 1"
  ).bind(programmeId, auth.session.id).first();
  if (!programme) return json({ error: "programme_not_found" }, 404, origin);
  if (programme.statut !== "BROUILLON") return json({ error: "programme_already_submitted" }, 409, origin);
  const [paramRows, profile, lines] = await Promise.all([
    env.PROVISIT_DB.prepare("SELECT key,value FROM parametres WHERE key IN ('heure_limite_soumission_programme','max_visites_jour','visites_minimum_medical_jour','visites_minimum_pharmacie_jour','poids_visite_moyen_reduit_pourcentage','seuil_faible_jeudi_pourcentage_max')").all(),
    env.PROVISIT_DB.prepare("SELECT p.equipe_id,e.nom AS equipe_nom FROM profiles p LEFT JOIN equipes e ON e.id=p.equipe_id WHERE p.id=?").bind(auth.session.id).first(),
    env.PROVISIT_DB.prepare(
      "SELECT pl.id,pl.jour,pl.type_visite,c.specialite,c.potentiel FROM programme_lignes pl JOIN clients c ON c.id=pl.client_id WHERE pl.programme_id=?"
    ).bind(programmeId).all()
  ]);
  const settings = Object.fromEntries((paramRows.results || []).map(row => [row.key, row.value]));
  const numberSetting = (key, fallback) => {
    const raw = settings[key];
    const parsed = Number(typeof raw === "string" ? raw.replace(/^"|"$/g, "") : raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  const hourRaw = settings.heure_limite_soumission_programme;
  const hour = typeof hourRaw === "string" ? hourRaw.replace(/^"|"$/g, "") : "14:00";
  const deadlineDate = new Date(programme.semaine_debut + "T00:00:00Z");
  deadlineDate.setUTCDate(deadlineDate.getUTCDate() - 2);
  const deadline = new Date(deadlineDate.toISOString().slice(0,10) + "T" + (/^([01]\d|2[0-3]):[0-5]\d$/.test(hour) ? hour : "14:00") + ":00+01:00");
  if (programme.delai_supplementaire_jusqu_a && new Date(programme.delai_supplementaire_jusqu_a) > deadline) deadline.setTime(new Date(programme.delai_supplementaire_jusqu_a).getTime());
  if (Date.now() > deadline.getTime()) {
    return json({ data: { statut: "REJETE_HORS_DELAI", message: "Délai de soumission dépassé." } }, 200, origin);
  }
  const rows = lines.results || [];
  if (!rows.length) return json({ error: "Le programme est vide." }, 400, origin);
  const dayCounts = new Map();
  for (const row of rows) dayCounts.set(row.jour, (dayCounts.get(row.jour) || 0) + 1);
  const maxPerDay = numberSetting("max_visites_jour", 22);
  if ([...dayCounts.values()].some(count => count > maxPerDay)) return json({ error: `Limite quotidienne dépassée : maximum ${maxPerDay} visites.` }, 400, origin);
  const fawaz = auth.session.id === "e86efe52-ed01-4d04-8eec-e539fd1e4b30";
  const equipeKey = String(profile?.equipe_nom || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const equipeOdypharm2 = equipeKey === "ODYPHARM2";
  const isTilTeam = ["1674d861-cd10-428e-a430-cfb6790faf62","2aed270e-2542-4efc-a069-08644a23a74c"].includes(profile?.equipe_id || "");
  if (isTilTeam) {
    for (const day of ["LUNDI","MARDI","MERCREDI"]) {
      const lowCount = rows.filter(row => row.jour === day && row.potentiel === "FAIBLE").length;
      if (lowCount > 5) return json({ error: "til_daily_low_quota_exceeded", message: "Les équipes TIL Nord et TIL Sud peuvent programmer au maximum 5 clients FAIBLES par jour du lundi au mercredi." }, 400, origin);
    }
  }
  if (!programme.mode_pharmacie_uniquement && !fawaz && auth.session.id !== "bb2519e6-04d8-4740-b878-a0b999ad7606") {
    const minMedical = numberSetting("visites_minimum_medical_jour", 15);
    const minPharmacy = numberSetting("visites_minimum_pharmacie_jour", 3);
    const reducedWeight = numberSetting("poids_visite_moyen_reduit_pourcentage", 2.5);
    if (new Set(rows.map(row => row.jour)).size < 5) return json({ error: "Le programme doit couvrir les 5 jours de la semaine." }, 400, origin);
    for (const day of ["LUNDI","MARDI","MERCREDI","JEUDI","VENDREDI"]) {
      const dayRows = rows.filter(row => row.jour === day);
      const medical = dayRows.filter(row => row.type_visite === "MEDICAL");
      const medium = ["LUNDI","MARDI","MERCREDI"].includes(day) ? medical.filter(row => row.potentiel === "MOYEN").length : 0;
      const weighted = (medical.length - medium) * (minMedical > 0 ? 100 / minMedical : 0) + medium * reducedWeight;
      const pharmacies = dayRows.filter(row => row.type_visite === "PHARMACIE").length;
      if ((!equipeOdypharm2 && weighted < 99.99) || pharmacies < minPharmacy) {
        const medicalMessage = equipeOdypharm2 ? "" : `${weighted.toFixed(1)}% de programmation médicale pondérée et `;
        return json({ error: `Minimum non atteint le ${day} : ${medicalMessage}${pharmacies} pharmacie(s) (minimum ${minPharmacy}).` }, 400, origin);
      }
    }
  }
  const thursday = rows.filter(row => row.jour === "JEUDI");
  const low = thursday.filter(row => row.potentiel === "FAIBLE").length;
  const lowRatio = thursday.length ? low / thursday.length : 0;
  if (lowRatio > numberSetting("seuil_faible_jeudi_pourcentage_max", 50) / 100) {
    return json({ error: "Part de clients FAIBLE le jeudi trop élevée." }, 400, origin);
  }
  const teamId = profile?.equipe_id || null;
  let targets = [];
  const individual = await env.PROVISIT_DB.prepare(
    "SELECT cible,quota_hebdomadaire FROM vm_quotas_cibles WHERE vm_id=?"
  ).bind(auth.session.id).all();
  if ((individual.results || []).length) targets = individual.results;
  else if (teamId) {
    const team = await env.PROVISIT_DB.prepare(
      "SELECT cible,quota_hebdomadaire FROM quotas_cibles WHERE equipe_id=?"
    ).bind(teamId).all();
    targets = team.results || [];
  }
  const targetCounts = new Map();
  if (teamId) {
    const mappings = await env.PROVISIT_DB.prepare(
      "SELECT cible,specialite FROM cible_specialite_map WHERE equipe_id=?"
    ).bind(teamId).all();
    const bySpecialty = new Map((mappings.results || []).map(row => [row.specialite,row.cible]));
    for (const row of rows) {
      const target = bySpecialty.get(row.specialite);
      if (target) targetCounts.set(target, (targetCounts.get(target) || 0) + 1);
    }
  }
  const now = new Date().toISOString();
  const statements = [
    env.PROVISIT_DB.prepare("DELETE FROM programme_conformite WHERE programme_id=?").bind(programmeId)
  ];
  for (const target of targets) {
    const count = targetCounts.get(target.cible) || 0;
    const quota = Number(target.quota_hebdomadaire) || 0;
    const status = count === quota ? "CONFORME" : count < quota ? "SOUS_COUVERT" : "SUR_COUVERT";
    statements.push(env.PROVISIT_DB.prepare(
      "INSERT INTO programme_conformite (id,programme_id,cible,quota_attendu,quantite_programmee,statut,created_at) VALUES (?,?,?,?,?,?,?)"
    ).bind(crypto.randomUUID(),programmeId,target.cible,quota,count,status,now));
  }
  statements.push(env.PROVISIT_DB.prepare(
    "UPDATE programmes_hebdomadaires SET statut='SOUMIS',soumis_at=?,updated_at=? WHERE id=? AND vm_id=? AND statut='BROUILLON'"
  ).bind(now,now,programmeId,auth.session.id));
  try {
    await env.PROVISIT_DB.batch(statements);
  } catch (error) {
    console.error("VM_PLANNING_WEEK_SUBMIT_FAILED",String(error));
    return json({ error: "planning_submission_failed" },500,origin);
  }
  const report = targets.map(target => {
    const count = targetCounts.get(target.cible) || 0;
    const quota = Number(target.quota_hebdomadaire) || 0;
    return { cible: target.cible, quota_attendu: quota, quantite_programmee: count, statut: count === quota ? "CONFORME" : count < quota ? "SOUS_COUVERT" : "SUR_COUVERT" };
  });
  return json({ data: { statut: "SOUMIS", conformite: report } },200,origin);
}

async function vmPlanning(request, env, origin, date) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  if (!validIsoDate(date)) return json({ error: "invalid_week_start" }, 400, origin);
  const programme = await env.PROVISIT_DB.prepare(
    "SELECT * FROM programmes_hebdomadaires WHERE vm_id = ? AND semaine_debut = ? LIMIT 1"
  ).bind(auth.session.id, date).first();
  if (!programme) return json({ programme: null, lignes: [] }, 200, origin);
  const rows = await env.PROVISIT_DB.prepare(
    `SELECT pl.id, pl.programme_id, pl.client_id, pl.jour, pl.type_visite, pl.ordre, pl.created_at,
            c.nom AS client_nom, c.centre, c.specialite, c.potentiel, c.secteur,
            v.id AS visite_id, v.statut AS visite_statut
     FROM programme_lignes pl
     JOIN clients c ON c.id = pl.client_id
     LEFT JOIN visites v ON v.programme_ligne_id = pl.id AND v.vm_id = ?
     WHERE pl.programme_id = ?
     ORDER BY pl.jour, pl.ordre`
  ).bind(auth.session.id, programme.id).all();
  return json({ programme, lignes: rows.results || [] }, 200, origin);
}


async function uploadOrderProof(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "unauthorized" }, 401, origin);
  if (!["vm","superviseur"].includes(session.role)) return json({ error: "role_not_allowed" }, 403, origin);
  if (session.role === "superviseur") {
    const team = await env.PROVISIT_DB.prepare("SELECT 1 ok FROM superviseur_equipes WHERE superviseur_id=? LIMIT 1").bind(session.id).first();
    if (!team) return json({ error: "no_supervised_team" }, 403, origin);
  }
  if (!env.PROVISIT_FILES) return json({ error: "file_storage_unavailable" }, 503, origin);
  const form = await request.formData();
  const file = form.get("file");
  if (!file || typeof file.arrayBuffer !== "function" || file.size > 8 * 1024 * 1024 ||
      !["image/jpeg","image/png","image/webp"].includes(file.type)) {
    return json({ error: "invalid_image_file" }, 400, origin);
  }
  const key = `order-proofs/${auth.session.id}/${crypto.randomUUID()}`;
  await env.PROVISIT_FILES.put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType: file.type },
    customMetadata: { vm_id: auth.session.id }
  });
  return json({ ok: true, path: key }, 201, origin);
}

async function saveVmVisit(request, env, origin) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  const body = await requestJson(request);
  const isOut = body?.hors_programme === true;
  const isGarde = typeof body?.garde_id === "string" && body.garde_id.length > 0;
  const gardeId = isGarde ? body.garde_id : null;
  const lineId = typeof body?.programme_ligne_id === "string" ? body.programme_ligne_id : "";
  const jour = body?.jour;
  const latitude = Number(body?.latitude), longitude = Number(body?.longitude);
  const products = Array.isArray(body?.produits_ids) ? [...new Set(body.produits_ids.filter(x => typeof x === "string"))] : [];
  const manual = isOut && !body?.client_id;
  if ((!isOut && !isGarde && !lineId) || !validIsoDate(jour) ||
      !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180 ||
      products.length > 100 || !["MEDICAL","PHARMACIE"].includes(body?.type_visite)) {
    return json({ error: "invalid_visit_payload" }, 400, origin);
  }
  let line = null, clientId = body?.client_id || null;
  if (isGarde) {
    const garde=await env.PROVISIT_DB.prepare("SELECT id,statut FROM gardes WHERE id=? AND vm_id=? AND jour=? LIMIT 1").bind(gardeId,auth.session.id,jour).first();
    if(!garde||garde.statut!=="EN_COURS")return json({error:"garde_not_active"},403,origin);
    const owned=await env.PROVISIT_DB.prepare("SELECT c.id FROM portefeuille pf JOIN clients c ON c.id=pf.client_id WHERE pf.vm_id=? AND c.id=? AND c.actif=1 LIMIT 1").bind(auth.session.id,clientId).first();
    if(!owned)return json({error:"client_not_in_portfolio"},403,origin);
  } else if (!isOut) {
    line = await env.PROVISIT_DB.prepare(
      `SELECT pl.id, pl.client_id, pl.type_visite, pl.jour, pl.programme_id,
              p.statut AS programme_statut, p.semaine_debut,
              jv.statut AS jour_statut, vr.jour_report AS date_report
       FROM programme_lignes pl
       JOIN programmes_hebdomadaires p ON p.id=pl.programme_id
       LEFT JOIN programme_jours_validation jv
         ON jv.programme_id=pl.programme_id AND jv.jour=pl.jour
       LEFT JOIN visites_reportees vr
         ON vr.programme_ligne_id=pl.id AND vr.vm_id=p.vm_id
       WHERE pl.id=? AND p.vm_id=? LIMIT 1`
    ).bind(lineId, auth.session.id).first();
    if (!line) return json({ error: "programme_line_not_found" }, 404, origin);
    if (line.type_visite !== body.type_visite) return json({ error: "visit_type_mismatch" }, 400, origin);
    if (!["VALIDE","VERROUILLE"].includes(line.programme_statut) && line.jour_statut !== "VALIDE") {
      return json({ error: "programme_not_validated" }, 403, origin);
    }
    const weekdayOffset={LUNDI:0,MARDI:1,MERCREDI:2,JEUDI:3,VENDREDI:4,SAMEDI:5};
    const sourceDate=new Date(line.semaine_debut+"T12:00:00Z");
    const offset=weekdayOffset[String(line.jour||"").trim().toUpperCase()];
    if(offset===undefined)return json({error:"invalid_programme_weekday"},400,origin);
    sourceDate.setUTCDate(sourceDate.getUTCDate()+offset);
    const expectedVisitDate=line.date_report||sourceDate.toISOString().slice(0,10);
    if(expectedVisitDate!==jour)return json({error:"visit_date_mismatch",message:"Cette visite est prévue à une autre date. Vérifiez le report de la visite."},400,origin);
    clientId=line.client_id;
  } else {
    if (!String(body.motif_hors_programme_commentaire||"").trim()) return json({error:"visit_reason_required"},400,origin);
    if (manual && (!String(body.client_nom_libre||"").trim() || !String(body.client_centre_libre||"").trim() ||
      (body.type_visite==="MEDICAL" && !String(body.client_specialite_libre||"").trim()))) {
      return json({error:"manual_client_fields_required"},400,origin);
    }
    if (!manual) {
      const owned=await env.PROVISIT_DB.prepare(
        "SELECT c.id FROM portefeuille pf JOIN clients c ON c.id=pf.client_id WHERE pf.vm_id=? AND c.id=? AND c.actif=1 LIMIT 1"
      ).bind(auth.session.id,clientId).first();
      if(!owned)return json({error:"client_not_in_portfolio"},403,origin);
    }
    const weekStart=(()=>{const d=new Date(jour+"T12:00:00Z");d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));return d.toISOString().slice(0,10)})();
    const stats=await env.PROVISIT_DB.prepare(
      "SELECT SUM(CASE WHEN jour=? THEN 1 ELSE 0 END) AS today_count, COUNT(*) AS week_count FROM visites WHERE vm_id=? AND hors_programme=1 AND jour>=? AND jour<=?"
    ).bind(jour,auth.session.id,weekStart,(()=>{const d=new Date(weekStart+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+6);return d.toISOString().slice(0,10)})()).first();
    if(Number(stats?.today_count||0)>=2)return json({error:"daily_occasionals_limit"},400,origin);
    if(Number(stats?.week_count||0)>=7)return json({error:"weekly_occasionals_limit"},400,origin);
  }
  const profile=await env.PROVISIT_DB.prepare("SELECT equipe_id FROM profiles WHERE id=? AND actif=1 LIMIT 1").bind(auth.session.id).first();
  if(!profile)return json({error:"account_unavailable"},403,origin);
  if(products.length){
    if(!profile.equipe_id)return json({error:"product_scope_unavailable"},403,origin);
    const placeholders=products.map(()=>"?").join(",");
    const owned=await env.PROVISIT_DB.prepare(`SELECT id FROM produits WHERE actif=1 AND equipe_id=? AND id IN (${placeholders})`).bind(profile.equipe_id,...products).all();
    if((owned.results||[]).length!==products.length)return json({error:"invalid_or_unassigned_product"},400,origin);
  }
  if(typeof body.commande_photo_path==="string"&&!body.commande_photo_path.startsWith(`order-proofs/${auth.session.id}/`))return json({error:"invalid_order_proof_path"},400,origin);
  const existing=!isOut && !isGarde
    ? await env.PROVISIT_DB.prepare("SELECT id FROM visites WHERE programme_ligne_id=? AND vm_id=? LIMIT 1").bind(lineId,auth.session.id).first()
    : (!isGarde && typeof body.id==="string" ? await env.PROVISIT_DB.prepare("SELECT id FROM visites WHERE id=? AND vm_id=? LIMIT 1").bind(body.id,auth.session.id).first() : null);
  const id=existing?.id||(typeof body.id==="string"&&/^[0-9a-f-]{36}$/i.test(body.id)?body.id:crypto.randomUUID()),now=new Date().toISOString();
  const allowed=["cachet_prospect","cachet_centre","promesses_obtenues","promesses_libre","prescriptions_constatees","stock_disponible","commande_obtenue","veille_concurrentielle","cachets_obtenus","engagements_prescription","produits_habituels_prescription","constats_prescription","resume_visite","stock_observe","commande_photo_path","activites_menees","horodatage"];
  const v={};for(const key of allowed)if(body[key]!==undefined)v[key]=body[key];
  const columns=["id","programme_ligne_id","client_id","vm_id","jour","type_visite","statut","hors_programme","motif_hors_programme_id","motif_hors_programme_commentaire","client_nom_libre","client_specialite_libre","client_centre_libre","cachet_prospect","cachet_centre","promesses_obtenues","promesses_libre","prescriptions_constatees","stock_disponible","commande_obtenue","veille_concurrentielle","horodatage","latitude","longitude","created_at","cachets_obtenus","engagements_prescription","produits_habituels_prescription","constats_prescription","resume_visite","stock_observe","commande_photo_path","activites_menees","garde_id"];
  const row=[id,(isOut||isGarde)?null:lineId,clientId,auth.session.id,jour,body.type_visite,"REALISEE",isOut?1:0,body.motif_hors_programme_id||null,body.motif_hors_programme_commentaire||null,body.client_nom_libre||null,body.client_specialite_libre||null,body.client_centre_libre||null,v.cachet_prospect===true?1:0,v.cachet_centre===true?1:0,v.promesses_obtenues??null,v.promesses_libre??null,Math.max(0,Number(v.prescriptions_constatees)||0),v.stock_disponible??null,v.commande_obtenue??null,v.veille_concurrentielle??null,v.horodatage||now,latitude,longitude,now,v.cachets_obtenus??null,v.engagements_prescription??null,v.produits_habituels_prescription??null,v.constats_prescription??null,v.resume_visite??null,v.stock_observe??null,v.commande_photo_path??null,v.activites_menees??null,gardeId];
  const statements=[];
  if(existing){
    statements.push(env.PROVISIT_DB.prepare(`UPDATE visites SET ${columns.slice(4).map(c=>c+" = ?").join(", ")} WHERE id=? AND vm_id=?`).bind(...row.slice(4),id,auth.session.id));
    statements.push(env.PROVISIT_DB.prepare("DELETE FROM visite_produits WHERE visite_id=?").bind(id));
  }else{
    statements.push(env.PROVISIT_DB.prepare(`INSERT INTO visites (${columns.join(",")}) VALUES (${columns.map(()=>"?").join(",")})`).bind(...row));
  }
  for(const productId of products)statements.push(env.PROVISIT_DB.prepare("INSERT OR IGNORE INTO visite_produits (visite_id,produit_id) VALUES (?,?)").bind(id,productId));
  try{await env.PROVISIT_DB.batch(statements);return json({ok:true,id},200,origin);}
  catch(error){console.error("VM_VISIT_SAVE_FAILED",String(error));return json({error:"visit_save_failed"},500,origin);}
}


function pdfText(value) {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7E]/g, "?");
}
async function buildDailySheetPdf({date,weekday,vmName,sector,medical,pharmacy}) {
  const pdf = await PDFDocument.create();
  pdf.setTitle("Fiche journaliere Provisit - " + date);
  pdf.setAuthor("Provisit");
  pdf.setSubject("Fiche de visites journalières");
  const W=841.89,H=595.28,margin=40,cw=W-80;
  const regular=await pdf.embedFont(StandardFonts.Helvetica);
  const bold=await pdf.embedFont(StandardFonts.HelveticaBold);
  let logo=null;
  try { logo=await pdf.embedPng(Uint8Array.from(atob(LOGO_PNG_BASE64),c=>c.charCodeAt(0))); } catch {}
  const color=(r,g,b)=>rgb(r/255,g/255,b/255);
  const navy=color(20,74,173), ink=color(21,51,88), muted=color(97,107,121), pale=color(245,248,253), grid=color(110,122,139);
  const wrap=(value,font,size,maxWidth)=>{
    const words=pdfText(value).split(/\\s+/).filter(Boolean), lines=[]; let line="";
    for(const word of words){
      const candidate=line?line+" "+word:word;
      if(font.widthOfTextAtSize(candidate,size)<=maxWidth){line=candidate;continue;}
      if(line)lines.push(line);
      if(font.widthOfTextAtSize(word,size)<=maxWidth){line=word;continue;}
      let part="";
      for(const ch of word){if(font.widthOfTextAtSize(part+ch,size)>maxWidth&&part){lines.push(part);part=ch;}else part+=ch;}
      line=part;
    }
    if(line)lines.push(line);
    return lines;
  };
  const sections=[
    {title:"VOLET MEDICAL",rows:medical||[],headers:["Nom du prospect","Cachet prospect","Cachet centre","Produits presentes","Promesses obtenues","Prescriptions constatees"],widths:[114,105,105,150,154,cw-628]},
    {title:"VOLET PHARMACIE",rows:pharmacy||[],headers:["Pharmacie programmee","Stocks disponibles","Negociations obtenues","Constat de prescription / veille concurrentielle"],widths:[150,180,180,cw-510]}
  ];
  for(const section of sections){
    const rows=section.rows.length?section.rows:Array.from({length:2},()=>({}));
    const chunks=Array.from({length:Math.ceil(rows.length/5)},(_,i)=>rows.slice(i*5,(i+1)*5));
    chunks.forEach((chunk,index)=>{
      const page=pdf.addPage([W,H]);
      page.drawRectangle({x:0,y:H-7,width:W,height:7,color:navy});
      if(logo) page.drawImage(logo,{x:40,y:510,width:82,height:82*logo.height/logo.width});
      page.drawText("FICHE JOURNALIERE",{x:270,y:550,size:15,font:bold,color:ink});
      page.drawText(pdfText(weekday+" - "+date),{x:270,y:531,size:9,font:regular,color:muted});
      page.drawRectangle({x:40,y:465,width:cw,height:42,color:pale});
      page.drawText("VISITEUR MEDICAL",{x:50,y:489,size:7,font:bold,color:muted});
      page.drawText(pdfText(vmName),{x:50,y:474,size:10,font:bold,color:ink});
      page.drawText("SECTEUR",{x:430,y:489,size:7,font:bold,color:muted});
      page.drawText(pdfText(sector),{x:430,y:474,size:10,font:bold,color:ink});
      page.drawText(section.title,{x:40,y:442,size:11,font:bold,color:ink});
      if(chunks.length>1) page.drawText("PAGE "+(index+1)+"/"+chunks.length,{x:690,y:442,size:8,font:regular,color:muted});
      const top=425,hh=34,rh=64; let x=margin;
      section.headers.forEach((header,i)=>{
        const width=section.widths[i];
        page.drawRectangle({x,y:top-hh,width,height:hh,color:navy,borderColor:navy,borderWidth:0.5});
        const lines=wrap(header,bold,7,width-10).slice(0,3);
        const lineHeight=8, firstY=top-hh/2+(lines.length-1)*lineHeight/2-2.5;
        lines.forEach((line,j)=>page.drawText(line,{x:x+5,y:firstY-j*lineHeight,size:7,font:bold,color:rgb(1,1,1)}));
        x+=width;
      });
      chunk.forEach((row,r)=>{
        const y=top-hh-(r+1)*rh; x=margin;
        section.widths.forEach((width,col)=>{
          page.drawRectangle({x,y,width,height:rh,color:rgb(1,1,1),borderColor:grid,borderWidth:0.6});
          if(col===0&&row.nom){
            const lines=wrap(String(row.nom).replace(/\\s*#1\\s*$/i,"").trim(),regular,8,width-12).slice(0,5);
            const lineHeight=10, base=y+rh/2+(lines.length-1)*lineHeight/2-2.8;
            lines.forEach((line,j)=>page.drawText(line,{x:x+6,y:base-j*lineHeight,size:8,font:regular,color:ink}));
          }
          x+=width;
        });
      });
      page.drawText(section.title+" - "+section.rows.length+" visite(s)"+(chunks.length>1?" - page "+(index+1)+"/"+chunks.length:""),{x:40,y:28,size:7,font:regular,color:muted});
    });
  }
  return await pdf.save({useObjectStreams:false,addDefaultPage:false});
}

async function vmOccasionals(request, env, origin, date) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  if (!validIsoDate(date)) return json({ error: "invalid_date" }, 400, origin);
  const d = new Date(date + "T12:00:00Z");
  const monday = new Date(d);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const sunday = new Date(monday);
  sunday.setUTCDate(sunday.getUTCDate() + 6);
  const weekStart = monday.toISOString().slice(0, 10);
  const weekEnd = sunday.toISOString().slice(0, 10);
  const row = await env.PROVISIT_DB.prepare(
    `SELECT
       SUM(CASE WHEN jour = ? THEN 1 ELSE 0 END) AS day_count,
       COUNT(*) AS week_count
     FROM visites
     WHERE vm_id = ? AND hors_programme = 1
       AND jour >= ? AND jour <= ? AND statut IN ('REALISEE','HORS_PROGRAMME')`
  ).bind(date, auth.session.id, weekStart, weekEnd).first();
  return json({ jour: Number(row?.day_count || 0), semaine: Number(row?.week_count || 0) }, 200, origin);
}

async function vmDailySheet(request, env, origin, date) {
  const auth=await requireVm(request,env);
  if(auth.error)return json({error:"unauthorized"},auth.error.status,origin);
  if(!validIsoDate(date))return json({error:"invalid_date"},400,origin);
  const day=new Date(date+"T12:00:00Z");
  const today=new Date(new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Porto-Novo"}).format(new Date())+"T12:00:00Z");
  const next=new Date(today); do{next.setUTCDate(next.getUTCDate()+1);}while([0,6].includes(next.getUTCDay()));
  const todayStr=today.toISOString().slice(0,10), nextStr=next.toISOString().slice(0,10);
  const beninHour=Number(new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Porto-Novo",hour:"2-digit",hourCycle:"h23"}).format(new Date()));
  if(date>todayStr && !(beninHour>=20 && date===nextStr))return json({error:"future_sheet_not_available"},403,origin);
  const weekday=["DIMANCHE","LUNDI","MARDI","MERCREDI","JEUDI","VENDREDI","SAMEDI"][day.getUTCDay()];
  if(!["LUNDI","MARDI","MERCREDI","JEUDI","VENDREDI","SAMEDI"].includes(weekday))return json({error:"invalid_weekday"},400,origin);
  const monday=new Date(day);monday.setUTCDate(monday.getUTCDate()-((day.getUTCDay()+6)%7));
  const week=monday.toISOString().slice(0,10);
  const programme=await env.PROVISIT_DB.prepare("SELECT id,statut FROM programmes_hebdomadaires WHERE vm_id=? AND semaine_debut=? LIMIT 1").bind(auth.session.id,week).first();
  if(!programme)return json({error:"programme_not_found"},404,origin);
  const validation=await env.PROVISIT_DB.prepare("SELECT statut FROM programme_jours_validation WHERE programme_id=? AND jour=? LIMIT 1").bind(programme.id,weekday).first();
  if(!["VALIDE","VERROUILLE"].includes(programme.statut)&&validation?.statut!=="VALIDE")return json({error:"day_not_validated"},403,origin);
  const [lines,reports,profile]=await Promise.all([
    env.PROVISIT_DB.prepare("SELECT pl.id,c.nom,pl.type_visite,pl.ordre FROM programme_lignes pl JOIN clients c ON c.id=pl.client_id WHERE pl.programme_id=? AND pl.jour=? ORDER BY pl.ordre").bind(programme.id,weekday).all(),
    env.PROVISIT_DB.prepare("SELECT programme_ligne_id FROM visites_reportees WHERE vm_id=? AND jour_report=?").bind(auth.session.id,date).all(),
    env.PROVISIT_DB.prepare("SELECT full_name,secteur FROM profiles WHERE id=? LIMIT 1").bind(auth.session.id).first()
  ]);
  const rows=lines.results||[];
  const known=new Set(rows.map(r=>r.id));
  const reportIds=(reports.results||[]).map(r=>r.programme_ligne_id).filter(id=>id&&!known.has(id));
  let reported=[];
  if(reportIds.length){const marks=reportIds.map(()=>"?").join(",");const extra=await env.PROVISIT_DB.prepare("SELECT pl.id,c.nom,pl.type_visite,pl.ordre FROM programme_lignes pl JOIN clients c ON c.id=pl.client_id WHERE pl.id IN ("+marks+") ORDER BY pl.ordre").bind(...reportIds).all();reported=(extra.results||[]).map(r=>({...r,ordre:100000+(r.ordre||0)}));}
  const allRows=[...rows,...reported];
  const medical=allRows.filter(r=>r.type_visite==="MEDICAL"),pharmacy=allRows.filter(r=>r.type_visite==="PHARMACIE");
  const bytes=await buildDailySheetPdf({date,weekday,vmName:profile?.full_name||"",sector:profile?.secteur||"",medical,pharmacy});
  return new Response(bytes,{status:200,headers:{"content-type":"application/pdf","content-disposition":`attachment; filename="fiche-${date}.pdf"`,"cache-control":"no-store","access-control-allow-origin":origin||"*","access-control-allow-headers":"Authorization, Content-Type","access-control-allow-methods":"GET, OPTIONS"}});
}


function beninDateTime() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Porto-Novo", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date());
  const get = key => parts.find(p => p.type === key)?.value || "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}


async function vmClosureConfig(request, env, origin) {
  const auth=await requireVm(request,env);
  if (auth.error) return json({error:"unauthorized"},auth.error.status,origin);
  const [profile,motifs]=await Promise.all([
    env.PROVISIT_DB.prepare("SELECT e.nom AS equipe_nom FROM profiles p LEFT JOIN equipes e ON e.id=p.equipe_id WHERE p.id=? LIMIT 1").bind(auth.session.id).first(),
    env.PROVISIT_DB.prepare("SELECT id,libelle,ordre,actif FROM motifs_non_visite WHERE actif=1 ORDER BY ordre").all()
  ]);
  return json({
    odypharm2:(profile?.equipe_nom||"").trim().toUpperCase()==="ODYPHARM2",
    motifs:(motifs.results||[]).filter(m=>!String(m.libelle||"").toLowerCase().includes("clôture forcée"))
  },200,origin);
}

async function uploadClosurePhoto(request, env, origin) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  if (!env.PROVISIT_FILES) return json({ error: "file_storage_unavailable" }, 503, origin);
  const form = await request.formData();
  const file = form.get("file");
  const jour = form.get("jour");
  if (!validIsoDate(jour) || !file || typeof file.arrayBuffer !== "function" ||
      file.size < 1 || file.size > 8 * 1024 * 1024 ||
      !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    return json({ error: "invalid_closure_photo" }, 400, origin);
  }
  const key = `daily-sheets/${auth.session.id}/${jour}/${crypto.randomUUID()}`;
  await env.PROVISIT_FILES.put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType: file.type },
    customMetadata: { vm_id: auth.session.id, jour }
  });
  return json({ ok: true, path: key }, 201, origin);
}

async function syncVmClosure(request, env, origin) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  const body = await requestJson(request);
  const { date: today, time: currentTime } = beninDateTime();
  const jour = body?.jour;
  const latitude = Number(body?.latitude), longitude = Number(body?.longitude);
  const paths = Array.isArray(body?.photo_paths) ? [...new Set(body.photo_paths.filter(p =>
    typeof p === "string" && p.startsWith(`daily-sheets/${auth.session.id}/${jour}/`)))] : [];
  const motifs = Array.isArray(body?.motifsLocaux) ? body.motifsLocaux : [];
  const reports = Array.isArray(body?.reports) ? body.reports : [];
  const rapport = body?.rapport;
  if (jour !== today || !validIsoDate(jour) || !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) || latitude < -90 || latitude > 90 ||
      longitude < -180 || longitude > 180 || paths.length === 0 || paths.length > 8 ||
      motifs.length > 100 || reports.length > 7 || !rapport ||
      !["MEDICAL_PHARMACIE", "PHARMACIE_ODY2"].includes(rapport.type_rapport) ||
      !String(rapport.points_forts || "").trim() || !String(rapport.constat_prescription || "").trim()) {
    return json({ error: "invalid_closure_payload" }, 400, origin);
  }
  if (rapport.type_rapport === "PHARMACIE_ODY2") {
    if (!String(rapport.commandes_obtenues || "").trim() || !String(rapport.ventes_obtenues || "").trim()) {
      return json({ error: "daily_report_incomplete" }, 400, origin);
    }
  } else if (!String(rapport.points_faibles || "").trim()) {
    return json({ error: "daily_report_incomplete" }, 400, origin);
  }

  const weekStartDate = new Date(jour + "T12:00:00Z");
  weekStartDate.setUTCDate(weekStartDate.getUTCDate() - ((weekStartDate.getUTCDay() + 6) % 7));
  const weekStart = weekStartDate.toISOString().slice(0, 10);
  const weekEndDate = new Date(weekStart + "T12:00:00Z");
  weekEndDate.setUTCDate(weekEndDate.getUTCDate() + 4);
  const weekEnd = weekEndDate.toISOString().slice(0, 10);

  for (const key of paths) {
    const object = await env.PROVISIT_FILES.head(key);
    if (!object || object.customMetadata?.vm_id !== auth.session.id || object.customMetadata?.jour !== jour) {
      return json({ error: "closure_photo_not_found_or_not_owned" }, 400, origin);
    }
  }

  const existingClosure = await env.PROVISIT_DB.prepare(
    "SELECT statut FROM clotures_journalieres WHERE vm_id = ? AND jour = ? LIMIT 1"
  ).bind(auth.session.id, jour).first();
  // Idempotence: if the first response was lost after D1 committed, a retry
  // must confirm the existing closure instead of reporting a false failure.
  if (existingClosure && existingClosure.statut === "CLOTUREE") {
    return json({ ok: true, statut: "CLOTUREE", already_closed: true }, 200, origin);
  }
  if (existingClosure && existingClosure.statut !== "EN_ATTENTE") {
    return json({ error: "day_already_closed" }, 409, origin);
  }

  const validatedLines = await env.PROVISIT_DB.prepare(
    `SELECT pl.id, pl.jour, ph.id AS programme_id, ph.semaine_debut
     FROM programme_lignes pl
     JOIN programmes_hebdomadaires ph ON ph.id = pl.programme_id
     LEFT JOIN programme_jours_validation jv ON jv.programme_id = ph.id AND jv.jour = pl.jour
     WHERE ph.vm_id = ? AND (
       date(ph.semaine_debut, CASE upper(pl.jour)
         WHEN 'LUNDI' THEN '+0 days' WHEN 'MONDAY' THEN '+0 days'
         WHEN 'MARDI' THEN '+1 days' WHEN 'TUESDAY' THEN '+1 days'
         WHEN 'MERCREDI' THEN '+2 days' WHEN 'WEDNESDAY' THEN '+2 days'
         WHEN 'JEUDI' THEN '+3 days' WHEN 'THURSDAY' THEN '+3 days'
         WHEN 'VENDREDI' THEN '+4 days' WHEN 'FRIDAY' THEN '+4 days'
         ELSE '+99 days' END) = ?
       OR EXISTS (
         SELECT 1 FROM visites_reportees vr
         WHERE vr.vm_id = ph.vm_id AND vr.programme_ligne_id = pl.id AND vr.jour_report = ?
       )
     )`
  ).bind(auth.session.id, jour, jour).all();
  const lineMap = new Map((validatedLines.results || []).map(row => [row.id, row]));

  const motifIds = [...new Set(motifs.map(m => m?.motifId).filter(x => typeof x === "string"))];
  if (motifIds.length) {
    const marks = motifIds.map(() => "?").join(",");
    const validMotifs = await env.PROVISIT_DB.prepare(
      `SELECT id FROM motifs_non_visite WHERE actif = 1 AND id IN (${marks})`
    ).bind(...motifIds).all();
    if ((validMotifs.results || []).length !== motifIds.length) return json({ error: "invalid_absence_reason" }, 400, origin);
  }

  const motifLineIds = [...new Set(motifs.map(m => m?.programmeLigneId).filter(id => typeof id === "string"))];
  for (const m of motifs) {
    if (!m || !lineMap.has(m.programmeLigneId) || typeof m.motifId !== "string") {
      return json({ error: "invalid_absence_reason_line" }, 400, origin);
    }
  }
  const existingMotifs = new Map();
  if (motifLineIds.length) {
    const marks = motifLineIds.map(() => "?").join(",");
    const rows = await env.PROVISIT_DB.prepare(
      `SELECT id, programme_ligne_id FROM visite_manquante_motifs WHERE programme_ligne_id IN (${marks})`
    ).bind(...motifLineIds).all();
    for (const row of rows.results || []) existingMotifs.set(row.programme_ligne_id, row.id);
  }
  const motifStatements = [];
  const closureNow = new Date().toISOString();
  for (const m of motifs) {
    const existingId = existingMotifs.get(m.programmeLigneId);
    if (existingId) {
      motifStatements.push(env.PROVISIT_DB.prepare(
        "UPDATE visite_manquante_motifs SET motif_id = ?, commentaire = ?, cree_par = ? WHERE id = ?"
      ).bind(m.motifId, m.commentaire || null, auth.session.id, existingId));
    } else {
      motifStatements.push(env.PROVISIT_DB.prepare(
        "INSERT INTO visite_manquante_motifs (id, programme_ligne_id, motif_id, commentaire, cree_par, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), m.programmeLigneId, m.motifId, m.commentaire || null, auth.session.id, closureNow));
    }
  }

  const normalizedReports = [];
  for (const item of reports) {
    const line = lineMap.get(item?.programme_ligne_id);
    const target = item?.jour_report;
    if (!line || !validIsoDate(target) || target <= jour || target > weekEnd ||
        target < weekStart || new Date(target + "T12:00:00Z").getUTCDay() === 0 ||
        new Date(target + "T12:00:00Z").getUTCDay() === 6) {
      return json({ error: "invalid_report_date" }, 400, origin);
    }
    normalizedReports.push({ line, target });
  }
  const reportLineIds = [...new Set(normalizedReports.map(x => x.line.id))];
  if (reportLineIds.length) {
    const marks = reportLineIds.map(() => "?").join(",");
    const [visitedRows, reportedRows] = await Promise.all([
      env.PROVISIT_DB.prepare(`SELECT programme_ligne_id FROM visites WHERE programme_ligne_id IN (${marks})`).bind(...reportLineIds).all(),
      env.PROVISIT_DB.prepare(`SELECT programme_ligne_id FROM visites_reportees WHERE programme_ligne_id IN (${marks})`).bind(...reportLineIds).all()
    ]);
    if ((visitedRows.results || []).length || (reportedRows.results || []).length) {
      return json({ error: "visit_already_completed_or_reported" }, 409, origin);
    }
  }
  const [weeklyCount, dailyCounts] = await Promise.all([
    env.PROVISIT_DB.prepare(
      "SELECT COUNT(*) AS n FROM visites_reportees WHERE vm_id = ? AND semaine_debut = ?"
    ).bind(auth.session.id, weekStart).first(),
    (async () => {
      const targets = [...new Set(normalizedReports.map(x => x.target))];
      if (!targets.length) return [];
      const marks = targets.map(() => "?").join(",");
      const rows = await env.PROVISIT_DB.prepare(
        `SELECT jour_report AS target, COUNT(*) AS n FROM visites_reportees
         WHERE vm_id = ? AND jour_report IN (${marks}) GROUP BY jour_report`
      ).bind(auth.session.id, ...targets).all();
      const counts = new Map((rows.results || []).map(row => [row.target, Number(row.n || 0)]));
      return targets.map(target => ({ target, row: { n: counts.get(target) || 0 } }));
    })()
  ]);
  if (Number(weeklyCount?.n || 0) + normalizedReports.length > 7) {
    return json({ error: "weekly_reports_limit", limit: 7 }, 400, origin);
  }
  for (const item of dailyCounts) {
    const proposed = normalizedReports.filter(x => x.target === item.target).length;
    if (Number(item.row?.n || 0) + proposed > 2) return json({ error: "daily_reports_limit", limit: 2, date: item.target }, 400, origin);
  }

  const reportedIds = new Set(normalizedReports.map(x => x.line.id));
  const existingMotifIds = new Set(motifs.map(m => m.programmeLigneId));
  const missing = await env.PROVISIT_DB.prepare(
    `SELECT pl.id FROM programme_lignes pl
     JOIN programmes_hebdomadaires ph ON ph.id = pl.programme_id
     LEFT JOIN programme_jours_validation jv ON jv.programme_id = ph.id AND jv.jour = pl.jour
     WHERE ph.vm_id = ? AND (
       date(ph.semaine_debut, CASE upper(pl.jour)
         WHEN 'LUNDI' THEN '+0 days' WHEN 'MONDAY' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'TUESDAY' THEN '+1 days'
         WHEN 'MERCREDI' THEN '+2 days' WHEN 'WEDNESDAY' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'THURSDAY' THEN '+3 days'
         WHEN 'VENDREDI' THEN '+4 days' WHEN 'FRIDAY' THEN '+4 days' ELSE '+99 days' END) = ?
       OR EXISTS (
         SELECT 1 FROM visites_reportees vr
         WHERE vr.vm_id = ph.vm_id AND vr.programme_ligne_id = pl.id AND vr.jour_report = ?
       )
     )
       AND NOT EXISTS (SELECT 1 FROM visites v WHERE v.programme_ligne_id = pl.id)
       AND NOT EXISTS (SELECT 1 FROM visite_manquante_motifs m WHERE m.programme_ligne_id = pl.id)
       AND NOT EXISTS (
         SELECT 1 FROM visites_reportees vr
         WHERE vr.vm_id = ph.vm_id AND vr.programme_ligne_id = pl.id AND vr.jour_report != ?
       )`
  ).bind(auth.session.id, jour, jour, jour).all();
  const missingIds = (missing.results || []).map(x => x.id).filter(id => !existingMotifIds.has(id) && !reportedIds.has(id));
  if (missingIds.length) return json({ error: "missing_visit_reason_required", count: missingIds.length }, 400, origin);

  const now = new Date().toISOString();
  const cutoff = await env.PROVISIT_DB.prepare(
    "SELECT value FROM parametres WHERE key = 'heure_cloture_journee' LIMIT 1"
  ).first();
  const deadline = String(cutoff?.value || "19:00").replace(/["']/g, "").slice(0,5);
  const late = currentTime > deadline ? 1 : 0;
  const reportId = await env.PROVISIT_DB.prepare(
    "SELECT id FROM rapports_journaliers_vm WHERE vm_id = ? AND jour = ? LIMIT 1"
  ).bind(auth.session.id, jour).first();
  const statements = [...motifStatements];
  for (const item of normalizedReports) {
    statements.push(env.PROVISIT_DB.prepare(
      "INSERT INTO visites_reportees (id, vm_id, programme_ligne_id, semaine_debut, jour_source, jour_report, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), auth.session.id, item.line.id, weekStart, jour, item.target, now));
  }
  if (reportId) {
    statements.push(env.PROVISIT_DB.prepare(
      "UPDATE rapports_journaliers_vm SET type_rapport = ?, points_forts = ?, constat_prescription = ?, points_faibles = ?, commandes_obtenues = ?, ventes_obtenues = ?, updated_at = ? WHERE id = ? AND vm_id = ?"
    ).bind(rapport.type_rapport, rapport.points_forts.trim(), rapport.constat_prescription.trim(), rapport.points_faibles || null, rapport.commandes_obtenues || null, rapport.ventes_obtenues || null, now, reportId.id, auth.session.id));
  } else {
    statements.push(env.PROVISIT_DB.prepare(
      "INSERT INTO rapports_journaliers_vm (id, vm_id, jour, type_rapport, points_forts, constat_prescription, points_faibles, commandes_obtenues, ventes_obtenues, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), auth.session.id, jour, rapport.type_rapport, rapport.points_forts.trim(), rapport.constat_prescription.trim(), rapport.points_faibles || null, rapport.commandes_obtenues || null, rapport.ventes_obtenues || null, now, now));
  }
  if (existingClosure) {
    statements.push(env.PROVISIT_DB.prepare(
      `UPDATE clotures_journalieres
       SET statut = 'CLOTUREE', heure_cloture = ?, photo_path = ?, photo_horodatage = ?,
           photo_latitude = ?, photo_longitude = ?, en_retard = ?, photo_paths = ?
       WHERE vm_id = ? AND jour = ? AND statut = 'EN_ATTENTE'`
    ).bind(now, paths[0], now, latitude, longitude, late, JSON.stringify(paths), auth.session.id, jour));
  } else {
    statements.push(env.PROVISIT_DB.prepare(
      `INSERT INTO clotures_journalieres
       (id, vm_id, jour, statut, heure_cloture, photo_path, photo_horodatage, photo_latitude, photo_longitude, en_retard, created_at, photo_paths)
       VALUES (?, ?, ?, 'CLOTUREE', ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(crypto.randomUUID(), auth.session.id, jour, now, paths[0], now, latitude, longitude, late, now, JSON.stringify(paths)));
  }
  try {
    await env.PROVISIT_DB.batch(statements);
  } catch (error) {
    console.error("VM_CLOSURE_SYNC_FAILED", String(error));
    return json({ error: "closure_sync_failed" }, 500, origin);
  }
  return json({ ok: true, statut: "CLOTUREE", en_retard: Boolean(late), photo_paths: paths }, 200, origin);
}

async function vmGarde(request, env, origin, date) {
  const auth=await requireVm(request,env);if(auth.error)return json({error:"unauthorized"},auth.error.status,origin);
  if(!validIsoDate(date))return json({error:"invalid_date"},400,origin);
  const closure=await env.PROVISIT_DB.prepare("SELECT statut FROM clotures_journalieres WHERE vm_id=? AND jour=? LIMIT 1").bind(auth.session.id,date).first();
  if(!["CLOTUREE","CLOTUREE_FORCEE"].includes(closure?.statut))return json({available:false,garde:null,visites:[],clients:[]},200,origin);
  let garde=await env.PROVISIT_DB.prepare("SELECT * FROM gardes WHERE vm_id=? AND jour=? ORDER BY created_at DESC LIMIT 1").bind(auth.session.id,date).first();
  if(!garde){const id=crypto.randomUUID(),now=new Date().toISOString();await env.PROVISIT_DB.prepare("INSERT INTO gardes (id,vm_id,jour,statut,demarree_at,created_at,photo_paths) VALUES (?,?,?,'EN_COURS',?,?, '[]')").bind(id,auth.session.id,date,now,now).run();garde=await env.PROVISIT_DB.prepare("SELECT * FROM gardes WHERE id=?").bind(id).first();}
  const [clients,visites]=await Promise.all([
    env.PROVISIT_DB.prepare("SELECT c.* FROM portefeuille pf JOIN clients c ON c.id=pf.client_id WHERE pf.vm_id=? AND c.actif=1 ORDER BY c.nom").bind(auth.session.id).all(),
    env.PROVISIT_DB.prepare("SELECT v.*,c.nom AS client_nom,c.centre AS client_centre,c.potentiel AS client_potentiel FROM visites v LEFT JOIN clients c ON c.id=v.client_id WHERE v.vm_id=? AND v.garde_id=? ORDER BY v.horodatage DESC").bind(auth.session.id,garde.id).all()
  ]);
  return json({available:true,garde,clients:clients.results||[],visites:visites.results||[]},200,origin);
}
async function uploadGardePhoto(request,env,origin){
  const auth=await requireVm(request,env);if(auth.error)return json({error:"unauthorized"},auth.error.status,origin);
  if(!env.PROVISIT_FILES)return json({error:"file_storage_unavailable"},503,origin);
  const form=await request.formData(),file=form.get("file"),jour=form.get("jour");
  if(!validIsoDate(jour)||!file||typeof file.arrayBuffer!=="function"||file.size<1||file.size>8*1024*1024||!["image/jpeg","image/png","image/webp"].includes(file.type))return json({error:"invalid_garde_photo"},400,origin);
  const key=`garde-sheets/${auth.session.id}/${jour}/${crypto.randomUUID()}`;
  await env.PROVISIT_FILES.put(key,await file.arrayBuffer(),{httpMetadata:{contentType:file.type},customMetadata:{vm_id:auth.session.id,jour}});
  return json({ok:true,path:key},201,origin);
}
async function finishVmGarde(request,env,origin){
  const auth=await requireVm(request,env);if(auth.error)return json({error:"unauthorized"},auth.error.status,origin);
  const body=await requestJson(request),jour=body?.jour,lat=Number(body?.latitude),lon=Number(body?.longitude);
  const paths=Array.isArray(body?.photo_paths)?[...new Set(body.photo_paths.filter(p=>typeof p==="string"&&p.startsWith(`garde-sheets/${auth.session.id}/${jour}/`)))]:[];
  if(!validIsoDate(jour)||!Number.isFinite(lat)||!Number.isFinite(lon)||lat < -90||lat>90||lon < -180||lon>180||paths.length<1||paths.length>8)return json({error:"invalid_garde_finish"},400,origin);
  const garde=await env.PROVISIT_DB.prepare("SELECT id,statut FROM gardes WHERE vm_id=? AND jour=? ORDER BY created_at DESC LIMIT 1").bind(auth.session.id,jour).first();
  if(!garde)return json({error:"garde_not_found"},404,origin);if(garde.statut==="TERMINEE")return json({error:"garde_already_finished"},409,origin);
  for(const key of paths){const obj=await env.PROVISIT_FILES.head(key);if(!obj||obj.customMetadata?.vm_id!==auth.session.id||obj.customMetadata?.jour!==jour)return json({error:"garde_photo_not_found_or_not_owned"},400,origin);}
  const now=new Date().toISOString();
  await env.PROVISIT_DB.prepare("UPDATE gardes SET statut='TERMINEE',terminee_at=?,photo_path=?,photo_paths=?,photo_latitude=?,photo_longitude=? WHERE id=? AND vm_id=?").bind(now,paths[0],JSON.stringify(paths),lat,lon,garde.id,auth.session.id).run();
  const vm=await env.PROVISIT_DB.prepare("SELECT full_name,equipe_id FROM profiles WHERE id=?").bind(auth.session.id).first();
  const recipients=await env.PROVISIT_DB.prepare(
    "SELECT superviseur_id AS profile_id FROM superviseur_equipes WHERE equipe_id=? AND superviseur_id IS NOT NULL UNION SELECT id AS profile_id FROM profiles WHERE role='admin' AND NOT EXISTS (SELECT 1 FROM superviseur_equipes WHERE equipe_id=? AND superviseur_id IS NOT NULL)"
  ).bind(vm?.equipe_id||"",vm?.equipe_id||"").all();
  const notificationStatements=(recipients.results||[]).map(r=>env.PROVISIT_DB.prepare(
    "INSERT INTO notifications (id,profile_id,type,titre,corps,lue,metadata,created_at) VALUES (?,?,'GARDE_TERMINEE','Garde terminée',?,0,?,?)"
  ).bind(crypto.randomUUID(),r.profile_id,(vm?.full_name||"Un VM")+" a terminé sa garde du "+jour+".",JSON.stringify({vm_id:auth.session.id,jour}),now));
  if(notificationStatements.length)await env.PROVISIT_DB.batch(notificationStatements);
  return json({ok:true,statut:"TERMINEE",terminee_at:now},200,origin);
}

async function vmClosureProgress(request, env, origin) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  const { date: today } = beninDateTime();
  const db = env.PROVISIT_DB;
  if (request.method === "GET") {
    const [motifs, reports] = await Promise.all([
      db.prepare(`SELECT m.programme_ligne_id, m.motif_id, m.commentaire FROM visite_manquante_motifs m
        JOIN programme_lignes pl ON pl.id=m.programme_ligne_id JOIN programmes_hebdomadaires ph ON ph.id=pl.programme_id
        WHERE ph.vm_id=? AND (date(ph.semaine_debut, CASE upper(pl.jour)
          WHEN 'LUNDI' THEN '+0 days' WHEN 'MONDAY' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'TUESDAY' THEN '+1 days'
          WHEN 'MERCREDI' THEN '+2 days' WHEN 'WEDNESDAY' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'THURSDAY' THEN '+3 days'
          WHEN 'VENDREDI' THEN '+4 days' WHEN 'FRIDAY' THEN '+4 days' ELSE '+99 days' END)=? OR EXISTS (SELECT 1 FROM visites_reportees vr WHERE vr.vm_id=ph.vm_id AND vr.programme_ligne_id=pl.id AND vr.jour_report=?))`).bind(auth.session.id,today,today).all(),
      db.prepare("SELECT programme_ligne_id, jour_report FROM visites_reportees WHERE vm_id=? AND jour_source=?").bind(auth.session.id,today).all()
    ]);
    return json({motifs:motifs.results||[],reports:reports.results||[]},200,origin);
  }
  if (request.method !== "POST" && request.method !== "DELETE") return json({error:"method_not_allowed"},405,origin);
  const body=await requestJson(request), lineId=typeof body?.programme_ligne_id==="string"?body.programme_ligne_id:"";
  if(!lineId)return json({error:"invalid_programme_line"},400,origin);
  const line=await db.prepare("SELECT pl.id,ph.semaine_debut,pl.jour FROM programme_lignes pl JOIN programmes_hebdomadaires ph ON ph.id=pl.programme_id WHERE pl.id=? AND ph.vm_id=? LIMIT 1").bind(lineId,auth.session.id).first();
  if(!line)return json({error:"programme_line_not_found"},404,origin);
  const offsets={LUNDI:0,MONDAY:0,MARDI:1,TUESDAY:1,MERCREDI:2,WEDNESDAY:2,JEUDI:3,THURSDAY:3,VENDREDI:4,FRIDAY:4};
  const sourceDate=new Date(line.semaine_debut+"T12:00:00Z");
  const sourceOffset=offsets[String(line.jour||"").trim().toUpperCase()];
  if(sourceOffset===undefined)return json({error:"programme_line_not_found"},404,origin);
  sourceDate.setUTCDate(sourceDate.getUTCDate()+sourceOffset);
  const sourceDay=sourceDate.toISOString().slice(0,10);
  const reportDue=await db.prepare("SELECT id FROM visites_reportees WHERE vm_id=? AND programme_ligne_id=? AND jour_report=? LIMIT 1").bind(auth.session.id,lineId,today).first();
  if(sourceDay!==today&&!reportDue)return json({error:"programme_line_not_found"},404,origin);
  if(request.method==="DELETE"||body?.type==="clear_report"){
    await db.prepare("DELETE FROM visites_reportees WHERE vm_id=? AND programme_ligne_id=? AND (jour_source=? OR jour_report=?)").bind(auth.session.id,lineId,today,today).run();
    return json({ok:true},200,origin);
  }
  if(body?.type==="motif"){
    const motifId=typeof body.motif_id==="string"?body.motif_id:"";
    const comment=typeof body.commentaire==="string"?body.commentaire.trim().slice(0,1000):"";
    const valid=await db.prepare("SELECT id FROM motifs_non_visite WHERE id=? AND actif=1 LIMIT 1").bind(motifId).first();
    if(!valid)return json({error:"invalid_absence_reason"},400,origin);
    const existing=await db.prepare("SELECT id,motif_id,commentaire FROM visite_manquante_motifs WHERE programme_ligne_id=? LIMIT 1").bind(lineId).first();
    if(existing){
      if(existing.motif_id!==motifId||(existing.commentaire||"")!==comment)await db.prepare("UPDATE visite_manquante_motifs SET motif_id=?,commentaire=?,cree_par=? WHERE id=?").bind(motifId,comment||null,auth.session.id,existing.id).run();
    }else await db.prepare("INSERT INTO visite_manquante_motifs (id,programme_ligne_id,motif_id,commentaire,cree_par,created_at) VALUES (?,?,?,?,?,?)").bind(crypto.randomUUID(),lineId,motifId,comment||null,auth.session.id,new Date().toISOString()).run();
    return json({ok:true},200,origin);
  }
  if(body?.type==="report"){
    const target=body.jour_report, end=new Date(line.semaine_debut+"T12:00:00Z");end.setUTCDate(end.getUTCDate()+4);
    if(!validIsoDate(target)||target<=today||target<line.semaine_debut||target>end.toISOString().slice(0,10)||[0,6].includes(new Date(target+"T12:00:00Z").getUTCDay()))return json({error:"invalid_report_date"},400,origin);
    const existing=await db.prepare("SELECT id,jour_report FROM visites_reportees WHERE vm_id=? AND programme_ligne_id=? ORDER BY created_at DESC LIMIT 1").bind(auth.session.id,lineId).first();
    if(existing?.jour_report===target)return json({ok:true},200,origin);
    const weekly=await db.prepare("SELECT COUNT(*) AS n FROM visites_reportees WHERE vm_id=? AND semaine_debut=? AND NOT (programme_ligne_id=? AND jour_source=?)").bind(auth.session.id,line.semaine_debut,lineId,today).first();
    if(Number(weekly?.n||0)>=7)return json({error:"weekly_reports_limit",limit:7},400,origin);
    const daily=await db.prepare("SELECT COUNT(*) AS n FROM visites_reportees WHERE vm_id=? AND jour_report=? AND NOT (programme_ligne_id=? AND jour_source=?)").bind(auth.session.id,target,lineId,today).first();
    if(Number(daily?.n||0)>=2)return json({error:"daily_reports_limit",limit:2,date:target},400,origin);
    const visited=await db.prepare("SELECT id FROM visites WHERE programme_ligne_id=? LIMIT 1").bind(lineId).first();
    if(visited)return json({error:"visit_already_completed"},409,origin);
    if(existing)await db.prepare("UPDATE visites_reportees SET jour_report=? WHERE id=?").bind(target,existing.id).run();
    else await db.prepare("INSERT INTO visites_reportees (id,vm_id,programme_ligne_id,semaine_debut,jour_source,jour_report,created_at) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),auth.session.id,lineId,line.semaine_debut,today,target,new Date().toISOString()).run();
    return json({ok:true},200,origin);
  }
  return json({error:"unknown_progress_type"},400,origin);
}

async function vmDailyClosure(request, env, origin, date) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  if (!validIsoDate(date)) return json({ error: "invalid_date" }, 400, origin);
  const row = await env.PROVISIT_DB.prepare(
    "SELECT statut, heure_cloture FROM clotures_journalieres WHERE vm_id = ? AND jour = ? LIMIT 1"
  ).bind(auth.session.id, date).first();
  return json({ data: row || null }, 200, origin);
}

async function deleteVmPlanningLine(request, env, origin, lineId) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  if (!lineId || lineId.length > 128) return json({ error: "invalid_line_id" }, 400, origin);
  const line = await env.PROVISIT_DB.prepare(
    `SELECT pl.id, pl.programme_id FROM programme_lignes pl
     JOIN programmes_hebdomadaires ph ON ph.id = pl.programme_id
     WHERE pl.id = ? AND ph.vm_id = ? AND ph.statut = 'BROUILLON' LIMIT 1`
  ).bind(lineId, auth.session.id).first();
  if (!line) return json({ error: "planning_line_not_found_or_locked" }, 404, origin);
  try {
    // Conserver les visites historiques en les détachant ; supprimer motifs et reports liés.
    await env.PROVISIT_DB.batch([
      env.PROVISIT_DB.prepare("UPDATE visites SET programme_ligne_id = NULL WHERE programme_ligne_id = ? AND vm_id = ?").bind(lineId, auth.session.id),
      env.PROVISIT_DB.prepare("DELETE FROM visite_manquante_motifs WHERE programme_ligne_id = ?").bind(lineId),
      env.PROVISIT_DB.prepare("DELETE FROM visites_reportees WHERE programme_ligne_id = ? AND vm_id = ?").bind(lineId, auth.session.id),
      env.PROVISIT_DB.prepare("DELETE FROM programme_lignes WHERE id = ? AND programme_id = ?").bind(lineId, line.programme_id)
    ]);
    return json({ ok: true, id: lineId }, 200, origin);
  } catch (error) {
    console.error("VM_PLANNING_LINE_DELETE_FAILED", String(error));
    return json({ error: "planning_line_delete_failed" }, 500, origin);
  }
}

async function vmLineDetail(request, env, origin, lineId) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  if (!lineId || lineId.length > 128) return json({ error: "invalid_line_id" }, 400, origin);
  const row = await env.PROVISIT_DB.prepare(
    `SELECT pl.id, pl.programme_id, pl.client_id, pl.jour, pl.type_visite, pl.ordre, pl.created_at,
            c.id AS c_id, c.nom AS c_nom, c.centre AS c_centre, c.specialite AS c_specialite,
            c.potentiel AS c_potentiel, c.categorie AS c_categorie, c.secteur AS c_secteur,
            c.jour_heure_habituel AS c_jour_heure_habituel, c.contacts AS c_contacts,
            c.observations AS c_observations, c.frequence_visite_mensuelle AS c_frequence_visite_mensuelle,
            c.actif AS c_actif, c.created_at AS c_created_at, c.updated_at AS c_updated_at
     FROM programme_lignes pl
     JOIN programmes_hebdomadaires ph ON ph.id = pl.programme_id
     JOIN clients c ON c.id = pl.client_id
     WHERE pl.id = ? AND ph.vm_id = ? LIMIT 1`
  ).bind(lineId, auth.session.id).first();
  if (!row) return json({ error: "programme_line_not_found" }, 404, origin);
  const { c_id, c_nom, c_centre, c_specialite, c_potentiel, c_categorie, c_secteur,
    c_jour_heure_habituel, c_contacts, c_observations, c_frequence_visite_mensuelle,
    c_actif, c_created_at, c_updated_at, ...line } = row;
  return json({ data: {
    ...line,
    clients: {
      id: c_id, nom: c_nom, centre: c_centre, specialite: c_specialite,
      potentiel: c_potentiel, categorie: c_categorie, secteur: c_secteur,
      jour_heure_habituel: c_jour_heure_habituel, contacts: c_contacts,
      observations: c_observations, frequence_visite_mensuelle: c_frequence_visite_mensuelle,
      actif: c_actif, created_at: c_created_at, updated_at: c_updated_at
    }
  }}, 200, origin);
}

async function vmToday(request, env, origin, date) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  if (!validIsoDate(date)) return json({ error: "invalid_date" }, 400, origin);

  // Calculer la semaine et le jour côté serveur, dans le fuseau métier du Bénin.
  // La date reçue par l'application est déjà une date civile YYYY-MM-DD.
  const target = new Date(date + "T12:00:00Z");
  const weekdayNames = ["DIMANCHE", "LUNDI", "MARDI", "MERCREDI", "JEUDI", "VENDREDI", "SAMEDI"];
  const weekday = weekdayNames[target.getUTCDay()];
  const monday = new Date(target);
  monday.setUTCDate(monday.getUTCDate() - ((target.getUTCDay() + 6) % 7));
  const weekStart = monday.toISOString().slice(0, 10);

  const offsets = {
    LUNDI: 0, MONDAY: 0, MARDI: 1, TUESDAY: 1,
    MERCREDI: 2, WEDNESDAY: 2, JEUDI: 3, THURSDAY: 3,
    VENDREDI: 4, FRIDAY: 4, SAMEDI: 5, SATURDAY: 5,
    DIMANCHE: 6, SUNDAY: 6
  };
  const result = await env.PROVISIT_DB.prepare(
    `SELECT pl.id AS programme_ligne_id, pl.programme_id, pl.client_id,
            pl.jour, pl.type_visite, pl.ordre,
            ph.vm_id, ph.semaine_debut, ph.statut AS programme_statut,
            c.nom AS client_nom, c.centre, c.specialite, c.potentiel,
            v.id AS visite_id, v.statut AS visite_statut, v.horodatage,
            mvm.id AS motif_manquant_id,
            vr.id AS report_id, vr.jour_report AS date_report
     FROM programme_lignes pl
     JOIN programmes_hebdomadaires ph ON ph.id = pl.programme_id
     JOIN clients c ON c.id = pl.client_id
     LEFT JOIN visites v ON v.programme_ligne_id = pl.id AND v.vm_id = ph.vm_id
     LEFT JOIN visite_manquante_motifs mvm ON mvm.programme_ligne_id = pl.id
     LEFT JOIN visites_reportees vr ON vr.programme_ligne_id = pl.id AND vr.vm_id = ph.vm_id
     WHERE ph.vm_id = ? AND ph.semaine_debut = ?
     ORDER BY pl.ordre`
  ).bind(auth.session.id, weekStart).all();

  const lignes = (result.results || []).flatMap(row => {
    const dayName = String(row.jour || "").trim().toUpperCase();
    const offset = offsets[dayName];
    if (offset === undefined) return [];
    const sourceDate = new Date(weekStart + "T12:00:00Z");
    sourceDate.setUTCDate(sourceDate.getUTCDate() + offset);
    const dateSource = sourceDate.toISOString().slice(0, 10);
    const dateVisite = row.date_report || dateSource;
    if (dateVisite !== date) return [];
    const statutReel = row.visite_statut ||
      (row.motif_manquant_id && !row.report_id ? "NON_FAITE" : "EN_ATTENTE");
    return [{
      programme_ligne_id: row.programme_ligne_id,
      programme_id: row.programme_id,
      vm_id: row.vm_id,
      semaine_debut: row.semaine_debut,
      jour: row.jour,
      date_visite: dateVisite,
      client_id: row.client_id,
      client_nom: row.client_nom,
      potentiel: row.potentiel,
      specialite: row.specialite,
      type_visite: row.type_visite,
      programme_statut: row.programme_statut,
      visite_id: row.visite_id,
      statut_reel: statutReel,
      reportee: Boolean(row.report_id),
      date_report: row.date_report,
      centre: row.centre,
      visite_statut: row.visite_statut,
      horodatage: row.horodatage
    }];
  });
  return json({ date, jour: weekday, semaine_debut: weekStart, total: lignes.length, lignes }, 200, origin);
}


async function vmUnreadNotifications(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  const row = await env.PROVISIT_DB.prepare(
    "SELECT COUNT(*) AS count FROM notifications WHERE profile_id = ? AND lue = 0"
  ).bind(session.id).first();
  return json({ count: Number(row?.count || 0) }, 200, origin);
}

async function pushDevice(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  if (request.method === "GET") {
    const row = await env.PROVISIT_DB.prepare(
      "SELECT id FROM push_devices WHERE profile_id = ? AND platform = 'android' LIMIT 1"
    ).bind(session.id).first();
    return json({ subscribed: Boolean(row) }, 200, origin);
  }
  if (request.method === "POST") {
    const body = await requestJson(request);
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    if (token.length < 20 || token.length > 4096) return json({ error: "invalid_push_token" }, 400, origin);
    const now = new Date().toISOString();
    await env.PROVISIT_DB.prepare(
      "DELETE FROM push_devices WHERE token = ? AND profile_id <> ?"
    ).bind(token, session.id).run();
    const existing = await env.PROVISIT_DB.prepare(
      "SELECT id FROM push_devices WHERE token = ? LIMIT 1"
    ).bind(token).first();
    if (existing) {
      await env.PROVISIT_DB.prepare(
        "UPDATE push_devices SET profile_id = ?, platform = 'android', updated_at = ? WHERE id = ?"
      ).bind(session.id, now, existing.id).run();
    } else {
      await env.PROVISIT_DB.prepare(
        "INSERT INTO push_devices (id, profile_id, token, platform, created_at, updated_at) VALUES (?, ?, ?, 'android', ?, ?)"
      ).bind(crypto.randomUUID(), session.id, token, now, now).run();
    }
    return json({ ok: true }, 200, origin);
  }
  if (request.method === "DELETE") {
    await env.PROVISIT_DB.prepare(
      "DELETE FROM push_devices WHERE profile_id = ? AND platform = 'android'"
    ).bind(session.id).run();
    return json({ ok: true }, 200, origin);
  }
  return json({ error: "method_not_allowed" }, 405, origin);
}

async function pushConfig(request, env, origin) {
  const row = await env.PROVISIT_DB.prepare(
    "SELECT value FROM parametres WHERE key = 'vapid_public_key' LIMIT 1"
  ).first();
  if (!row?.value) return json({ publicKey: null }, 200, origin);
  let publicKey = row.value;
  try { publicKey = JSON.parse(row.value); } catch {}
  return json({ publicKey: typeof publicKey === "string" ? publicKey : null }, 200, origin);
}


async function sendFcmNotification(request,env,origin){
  const session=await authenticatedSession(request,env);
  if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
  if(session.role!=="admin")return json({error:"role_not_allowed"},403,origin);
  const serviceAccountRaw=env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if(!serviceAccountRaw)return json({error:"push_provider_not_configured",message:"La clé de service Firebase doit être ajoutée aux secrets du Worker Cloudflare."},503,origin);
  const body=await requestJson(request);
  const title=typeof body?.title==="string"?body.title.trim().slice(0,120):"";
  const message=typeof body?.body==="string"?body.body.trim().slice(0,1000):"";
  if(!title||!message)return json({error:"invalid_notification_payload"},400,origin);
  let targetId=typeof body?.profile_id==="string"?body.profile_id:"";
  if(!targetId&&typeof body?.target_name==="string"){
    const name=body.target_name.trim().toLowerCase();
    if(!name||name.length>100)return json({error:"invalid_target"},400,origin);
    const matches=await env.PROVISIT_DB.prepare("SELECT id,full_name FROM profiles WHERE role='vm' AND actif=1 AND lower(full_name) LIKE ? ORDER BY full_name LIMIT 3").bind("%"+name+"%").all();
    const rows=matches.results||[];
    if(!rows.length)return json({error:"target_not_found"},404,origin);
    if(rows.length>1)return json({error:"target_ambiguous",message:"Plusieurs VM correspondent au nom fourni. Utilisez l'identifiant du compte."},409,origin);
    targetId=rows[0].id;
  }
  if(!targetId)return json({error:"target_required"},400,origin);
  const devices=await env.PROVISIT_DB.prepare("SELECT id,token FROM push_devices WHERE profile_id=?").bind(targetId).all();
  const deviceRows=devices.results||[];
  if(!deviceRows.length)return json({sent:0,total:0,message:"Aucun appareil Android enregistré pour ce compte."},200,origin);
  let account;
  try{account=JSON.parse(serviceAccountRaw);}catch{return json({error:"invalid_firebase_service_account"},500,origin);}
  if(!account.project_id||!account.client_email||!account.private_key)return json({error:"invalid_firebase_service_account"},500,origin);
  let keyBytes;
  try{
    const pem=String(account.private_key).replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\\s/g,"");
    const binary=atob(pem);keyBytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
  }catch{return json({error:"invalid_firebase_private_key"},500,origin);}
  let signingKey;
  try{signingKey=await crypto.subtle.importKey("pkcs8",keyBytes,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);}catch{return json({error:"firebase_private_key_import_failed"},500,origin);}
  const now=Math.floor(Date.now()/1000);
  const unsigned=base64url(new TextEncoder().encode(JSON.stringify({alg:"RS256",typ:"JWT"})))+"."+base64url(new TextEncoder().encode(JSON.stringify({iss:account.client_email,scope:"https://www.googleapis.com/auth/firebase.messaging",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+3600})));
  const signature=await crypto.subtle.sign("RSASSA-PKCS1-v1_5",signingKey,new TextEncoder().encode(unsigned));
  const assertion=unsigned+"."+base64url(new Uint8Array(signature));
  const tokenResponse=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion})});
  const tokenData=await tokenResponse.json().catch(()=>({}));
  if(!tokenResponse.ok||!tokenData.access_token)return json({error:"firebase_oauth_failed"},502,origin);
  let sent=0;const invalid=[];
  for(const device of deviceRows){
    const response=await fetch("https://fcm.googleapis.com/v1/projects/"+encodeURIComponent(account.project_id)+"/messages:send",{method:"POST",headers:{authorization:"Bearer "+tokenData.access_token,"content-type":"application/json"},body:JSON.stringify({message:{token:device.token,notification:{title,body:message},data:Object.fromEntries(Object.entries(body?.data||{}).filter(([k,v])=>typeof k==="string"&&typeof v==="string")),android:{priority:"high",notification:{channel_id:"provisit-general"}}}})});
    if(response.ok){sent++;continue;}
    const error=await response.json().catch(()=>({}));
    if(error?.error?.details?.some?.(item=>["UNREGISTERED","INVALID_ARGUMENT"].includes(item.errorCode)))invalid.push(device.id);
    console.error("PROVISIT_FCM_REJECTED",response.status);
  }
  if(invalid.length)await env.PROVISIT_DB.prepare("DELETE FROM push_devices WHERE id IN ("+invalid.map(()=>"?").join(",")+")").bind(...invalid).run();
  return json({sent,total:deviceRows.length,removed_invalid_tokens:invalid.length},200,origin);
}

async function pushSubscription(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  if (request.method === "GET") {
    const row = await env.PROVISIT_DB.prepare(
      "SELECT id FROM push_subscriptions WHERE profile_id = ? LIMIT 1"
    ).bind(session.id).first();
    return json({ subscribed: Boolean(row) }, 200, origin);
  }
  if (request.method === "POST") {
    const body = await requestJson(request);
    const endpoint = typeof body?.endpoint === "string" ? body.endpoint.trim() : "";
    const p256dh = typeof body?.p256dh === "string" ? body.p256dh : "";
    const auth = typeof body?.auth === "string" ? body.auth : "";
    if (!endpoint.startsWith("https://") || endpoint.length > 4096 || !p256dh || !auth) {
      return json({ error: "invalid_push_subscription" }, 400, origin);
    }
    const now = new Date().toISOString();
    const existing = await env.PROVISIT_DB.prepare(
      "SELECT id FROM push_subscriptions WHERE endpoint = ? LIMIT 1"
    ).bind(endpoint).first();
    if (existing) {
      await env.PROVISIT_DB.prepare(
        "UPDATE push_subscriptions SET profile_id = ?, p256dh = ?, auth = ? WHERE id = ?"
      ).bind(session.id, p256dh, auth, existing.id).run();
    } else {
      await env.PROVISIT_DB.prepare(
        "INSERT INTO push_subscriptions (id, profile_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), session.id, endpoint, p256dh, auth, now).run();
    }
    return json({ ok: true }, 200, origin);
  }
  if (request.method === "DELETE") {
    const body = await requestJson(request);
    const endpoint = typeof body?.endpoint === "string" ? body.endpoint : "";
    if (endpoint) {
      await env.PROVISIT_DB.prepare(
        "DELETE FROM push_subscriptions WHERE profile_id = ? AND endpoint = ?"
      ).bind(session.id, endpoint).run();
    } else {
      await env.PROVISIT_DB.prepare(
        "DELETE FROM push_subscriptions WHERE profile_id = ?"
      ).bind(session.id).run();
    }
    return json({ ok: true }, 200, origin);
  }
  return json({ error: "method_not_allowed" }, 405, origin);
}

async function vmNotifications(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  if (!["vm", "superviseur", "admin"].includes(session.role)) {
    return json({ error: "role_not_allowed" }, 403, origin);
  }
  if (request.method === "GET") {
    const rows = await env.PROVISIT_DB.prepare(
      "SELECT id, type, titre, corps, lue, metadata, created_at FROM notifications WHERE profile_id = ? ORDER BY created_at DESC LIMIT 50"
    ).bind(session.id).all();
    return json({ data: rows.results || [] }, 200, origin);
  }
  if (request.method === "PATCH") {
    const body = await requestJson(request);
    const ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === "string" && id.length <= 128) : [];
    if (body?.all === true) {
      await env.PROVISIT_DB.prepare(
        "UPDATE notifications SET lue = 1 WHERE profile_id = ? AND lue = 0"
      ).bind(session.id).run();
    } else if (ids.length) {
      const marks = ids.map(() => "?").join(",");
      await env.PROVISIT_DB.prepare(
        "UPDATE notifications SET lue = 1 WHERE profile_id = ? AND id IN (" + marks + ")"
      ).bind(session.id, ...ids).run();
    } else {
      return json({ error: "notification_ids_required" }, 400, origin);
    }
    return json({ ok: true }, 200, origin);
  }
  return json({ error: "method_not_allowed" }, 405, origin);
}

async function vmDashboard(request, env, origin) {
  const auth = await requireVm(request, env);
  if (auth.error) return json({ error: "unauthorized" }, auth.error.status, origin);
  const vmId = auth.session.id;
  const now = new Date();
  const beninParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Porto-Novo", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(now);
  const part = key => beninParts.find(item => item.type === key)?.value || "";
  const today = part("year") + "-" + part("month") + "-" + part("day");
  const monthStart = today.slice(0, 7) + "-01";
  const weekStart = new Date(today + "T00:00:00Z");
  weekStart.setUTCDate(weekStart.getUTCDate() - 6);
  const weekFrom = weekStart.toISOString().slice(0, 10);
  const [daily, dailyVisits, coverage, frequency, punctuality, closure, monthlyDaily, thresholdRow] = await Promise.all([
    env.PROVISIT_DB.prepare(
      `SELECT date(ph.semaine_debut, CASE pl.jour
         WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days'
         WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days'
         WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days'
         ELSE '+0 days' END) AS jour,
       COUNT(*) AS visites_prevues,
       SUM(CASE WHEN v.statut = 'REALISEE' THEN 1 ELSE 0 END) AS visites_realisees
       FROM programme_lignes pl
       JOIN programmes_hebdomadaires ph ON ph.id = pl.programme_id
       LEFT JOIN visites v ON v.programme_ligne_id = pl.id
       WHERE ph.vm_id = ? AND (ph.statut IN ('VALIDE','VERROUILLE') OR EXISTS (
           SELECT 1 FROM programme_jours_validation pj
           WHERE pj.programme_id = ph.id AND pj.jour = pl.jour AND pj.statut = 'VALIDE'
         ))
         AND date(ph.semaine_debut, CASE pl.jour
           WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days'
           WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days'
           WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days'
           ELSE '+0 days' END) BETWEEN ? AND ?
       GROUP BY 1 ORDER BY 1`
    ).bind(vmId, weekFrom, today).all(),
    env.PROVISIT_DB.prepare(
      "SELECT jour,SUM(CASE WHEN programme_ligne_id IS NOT NULL THEN 1 ELSE 0 END) AS realisees, SUM(CASE WHEN programme_ligne_id IS NULL THEN 1 ELSE 0 END) AS hors_programme FROM visites WHERE vm_id=? AND statut='REALISEE' AND jour>=? AND jour<=? GROUP BY jour"
    ).bind(vmId, weekFrom, today).all(),
    env.PROVISIT_DB.prepare(
      `WITH visits AS (
         SELECT c.potentiel, COUNT(*) AS n
         FROM visites v JOIN clients c ON c.id = v.client_id
         WHERE v.vm_id = ? AND v.statut = 'REALISEE' GROUP BY c.potentiel
       ), gross AS (
         SELECT COUNT(*) AS n FROM portefeuille p JOIN clients c ON c.id = p.client_id
         WHERE p.vm_id = ? AND c.potentiel = 'GROS' AND c.actif = 1
       )
       SELECT COALESCE((SELECT n FROM visits WHERE potentiel='GROS'),0) AS nb_gros_visites,
         COALESCE((SELECT n FROM gross),0) AS nb_gros_portefeuille,
         COALESCE((SELECT n*4.0 FROM visits WHERE potentiel='GROS'),0)
         + COALESCE((SELECT n*1.5 FROM visits WHERE potentiel='MOYEN'),0)
         + COALESCE((SELECT n*0.5 FROM visits WHERE potentiel='FAIBLE'),0) AS score_brut,
         COALESCE((SELECT n*1.5 FROM visits WHERE potentiel='MOYEN'),0)
         + COALESCE((SELECT n*0.5 FROM visits WHERE potentiel='FAIBLE'),0) AS points_moyen_faible,
         COALESCE((SELECT n*4.0 FROM visits WHERE potentiel='GROS'),0) AS points_gros`
    ).bind(vmId, vmId).first(),
    env.PROVISIT_DB.prepare(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN COALESCE(v.n,0) >= MAX(COALESCE(c.frequence_visite_mensuelle,1),1) THEN 1 ELSE 0 END) AS conformes
       FROM portefeuille p JOIN clients c ON c.id = p.client_id AND c.actif = 1
       LEFT JOIN (SELECT client_id, COUNT(*) AS n FROM visites
         WHERE vm_id = ? AND statut = 'REALISEE' AND jour >= ? AND jour < date(?, '+1 month')
         GROUP BY client_id) v ON v.client_id = c.id
       WHERE p.vm_id = ?`
    ).bind(vmId, monthStart, monthStart, vmId).first(),
    env.PROVISIT_DB.prepare(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN soumis_at IS NOT NULL AND julianday(soumis_at) <= julianday(semaine_debut, '-4 days', '+20 hours') THEN 1 ELSE 0 END) AS a_temps
       FROM programmes_hebdomadaires
       WHERE vm_id = ? AND semaine_debut >= ? AND semaine_debut < date(?, '+1 month')`
    ).bind(vmId, monthStart, monthStart).first(),
    env.PROVISIT_DB.prepare(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN statut = 'CLOTUREE' AND en_retard = 0 THEN 1 ELSE 0 END) AS conformes
       FROM clotures_journalieres WHERE vm_id = ? AND jour >= ? AND jour < date(?, '+1 month')`
    ).bind(vmId, monthStart, monthStart).first(),
    env.PROVISIT_DB.prepare(
      `SELECT date(ph.semaine_debut, CASE pl.jour
         WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days'
         WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days'
         WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days'
         ELSE '+0 days' END) AS jour,
       COUNT(*) AS prevues,
       SUM(CASE WHEN v.statut = 'REALISEE' THEN 1 ELSE 0 END) AS realisees
       FROM programme_lignes pl JOIN programmes_hebdomadaires ph ON ph.id = pl.programme_id
       LEFT JOIN visites v ON v.programme_ligne_id = pl.id
       WHERE ph.vm_id = ? AND (ph.statut IN ('VALIDE','VERROUILLE') OR EXISTS (
           SELECT 1 FROM programme_jours_validation pj
           WHERE pj.programme_id = ph.id AND pj.jour = pl.jour AND pj.statut = 'VALIDE'
         ))
         AND date(ph.semaine_debut, CASE pl.jour
           WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days'
           WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days'
           WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days'
           ELSE '+0 days' END) >= ? AND date(ph.semaine_debut, CASE pl.jour
           WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days'
           WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days'
           WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days'
           ELSE '+0 days' END) < date(?, '+1 month')
       GROUP BY 1`
    ).bind(vmId, monthStart, monthStart).all(),
    env.PROVISIT_DB.prepare("SELECT value FROM parametres WHERE key = 'score_mensuel_minimal' LIMIT 1").first()
  ]);
  const realisedByDay = new Map((dailyVisits.results || []).map(row => [row.jour, Number(row.realisees || 0)]));
  const extraByDay = new Map((dailyVisits.results || []).map(row => [row.jour, Number(row.hors_programme || 0)]));
  const plannedByDay = new Map((daily.results || []).map(row => [row.jour, row]));
  // Unionner les jours planifiés et les jours avec des visites réellement saisies.
  const dailyDates = new Set([...plannedByDay.keys(), ...realisedByDay.keys()]);
  const dailyRows = [...dailyDates].sort().map(day => ({
    ...(plannedByDay.get(day) || { jour: day, visites_prevues: 0 }),
    visites_realisees: realisedByDay.get(day) || 0
  }));
  const todayRow = dailyRows.find(row => row.jour === today) || {
    jour: today, visites_prevues: 0, visites_realisees: 0
  };
  const pct = (a, b) => b ? (Number(a || 0) / Number(b)) : 1;
  const tauxCouverture = pct(frequency?.conformes, frequency?.total) * 100;
  const ponctualite = pct(punctuality?.a_temps, punctuality?.total) * 100;
  const monthlyRows = monthlyDaily.results || [];
  const execution = monthlyRows.length
    ? monthlyRows.reduce((sum, row) => sum + pct(row.realisees, row.prevues), 0) / monthlyRows.length * 100
    : 100;
  const discipline = pct(closure?.conformes, closure?.total) * 100;
  const scoreMensuel = tauxCouverture * .30 + ponctualite * .15 + execution * .30 + discipline * .25;
  const grossCount = Number(coverage?.nb_gros_portefeuille || 0);
  const grossVisits = Number(coverage?.nb_gros_visites || 0);
  const grossRatio = grossCount ? grossVisits / grossCount : null;
  const penaltyRow = await env.PROVISIT_DB.prepare(
    "SELECT key, value FROM parametres WHERE key IN ('ratio_gros_minimum','penalite_desequilibre_pourcentage')"
  ).all();
  const settings = Object.fromEntries((penaltyRow.results || []).map(row => {
    let value = row.value; try { value = JSON.parse(value); } catch {}
    return [row.key, Number(value)];
  }));
  const ratioMinimum = Number.isFinite(settings.ratio_gros_minimum) ? settings.ratio_gros_minimum : .5;
  const penalty = Number.isFinite(settings.penalite_desequilibre_pourcentage) ? settings.penalite_desequilibre_pourcentage : 20;
  let scoreCouverture = Number(coverage?.score_brut || 0);
  if (grossCount > 0 && grossRatio < ratioMinimum &&
      Number(coverage?.points_moyen_faible || 0) > Number(coverage?.points_gros || 0)) {
    scoreCouverture = Math.round(scoreCouverture * (1 - penalty / 100) * 100) / 100;
  }
  let threshold = thresholdRow?.value ?? 90;
  try { threshold = JSON.parse(threshold); } catch {}
  return json({
    visitesPrevues: Number(todayRow?.visites_prevues || 0),
    visitesRealisees: Number(todayRow?.visites_realisees || 0),
    visitesHorsProgramme: extraByDay.get(today) || 0,
    tauxRealisation: todayRow ? Math.round(pct(todayRow.visites_realisees, todayRow.visites_prevues) * 100) : 0,
    scoreCouverture,
    scoreMensuel: Math.round(scoreMensuel * 100) / 100,
    scoreDetail: {
      taux_couverture: Math.round(tauxCouverture * 100) / 100,
      ponctualite: Math.round(ponctualite * 100) / 100,
      execution_planning: Math.round(execution * 100) / 100,
      discipline_clotures: Math.round(discipline * 100) / 100
    },
    tendance: dailyRows.map(row => ({ jour: row.jour, taux: Math.round(pct(row.visites_realisees, row.visites_prevues) * 100) })),
    seuilMinimal: Number(threshold) || 90
  }, 200, origin);
}

async function saveManagementClient(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  const isAdmin = session.role === "admin";
  const isSupervisor = session.role === "superviseur";
  if (!isAdmin && !isSupervisor) return json({ error: "role_not_allowed" }, 403, origin);

  const body = await requestJson(request);
  if (body?.action === "assign") {
    if (!isAdmin) return json({ error: "role_not_allowed" }, 403, origin);
    const ids = Array.isArray(body.ids) ? [...new Set(body.ids.filter(v => typeof v === "string"))] : [];
    const vmId = typeof body.vm_id === "string" ? body.vm_id : "";
    if (!ids.length || ids.length > 500 || !vmId) return json({ error: "invalid_assignment" }, 400, origin);
    const vm = await env.PROVISIT_DB.prepare("SELECT id FROM profiles WHERE id = ? AND role = 'vm' AND actif = 1").bind(vmId).first();
    if (!vm) return json({ error: "vm_not_found" }, 400, origin);
    const placeholders = ids.map(() => "?").join(",");
    const found = await env.PROVISIT_DB.prepare("SELECT id FROM clients WHERE id IN (" + placeholders + ")").bind(...ids).all();
    if ((found.results || []).length !== ids.length) return json({ error: "client_not_found" }, 404, origin);
    const statements = [
      env.PROVISIT_DB.prepare("DELETE FROM portefeuille WHERE client_id IN (" + placeholders + ")").bind(...ids),
      ...ids.map(id => env.PROVISIT_DB.prepare("INSERT INTO portefeuille (client_id, vm_id) VALUES (?, ?)").bind(id, vmId))
    ];
    await env.PROVISIT_DB.batch(statements);
    return json({ ok: true, count: ids.length }, 200, origin);
  }

  const editing = typeof body?.id === "string" && !!body.id;
  if (isSupervisor && editing) return json({ error: "supervisor_create_only" }, 403, origin);

  const id = editing ? body.id : crypto.randomUUID();
  const p = body?.client || {};
  const nom = typeof p.nom === "string" ? p.nom.trim() : "";
  const specialite = typeof p.specialite === "string" ? p.specialite : "";
  const potentiel = typeof p.potentiel === "string" ? p.potentiel : "";
  const secteur = typeof p.secteur === "string" ? p.secteur : "";
  const frequency = Number(p.frequence_visite_mensuelle);
  if (!nom || nom.length > 200 || !specialite || !potentiel || !secteur || !Number.isFinite(frequency) || frequency < 1 || frequency > 31) {
    return json({ error: "invalid_client_data", message: "Vérifiez le nom, la spécialité, le potentiel, le secteur et la fréquence mensuelle." }, 400, origin);
  }
  const nullable = value => typeof value === "string" && value.trim() ? value.trim() : null;
  const values = [nom, nullable(p.centre), specialite, potentiel, nullable(p.categorie), secteur,
    nullable(p.jour_heure_habituel), nullable(p.contacts), nullable(p.observations), frequency];

  const selectedVmIds = isSupervisor
    ? [...new Set((Array.isArray(body?.vm_ids) ? body.vm_ids : (typeof body?.vm_id === "string" && body.vm_id ? [body.vm_id] : [])).filter(v => typeof v === "string" && v))]
    : (typeof body?.vm_id === "string" && body.vm_id ? [body.vm_id] : []);
  if (selectedVmIds.length > 30) return json({ error: "too_many_vms" }, 400, origin);

  if (isSupervisor) {
    const teamRows = await env.PROVISIT_DB.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(session.id).all();
    const teamIds = (teamRows.results || []).map(row => row.equipe_id).filter(Boolean);
    if (!teamIds.length) return json({ error: "supervisor_no_team", message: "Aucune équipe n'est rattachée à votre compte superviseur." }, 403, origin);
    if (!selectedVmIds.length) return json({ error: "vm_required", message: "Sélectionnez au moins un VM à associer à ce client." }, 400, origin);
    const vmRows = await env.PROVISIT_DB.prepare(
      "SELECT id FROM profiles WHERE role='vm' AND actif=1 AND id IN (" + selectedVmIds.map(() => "?").join(",") + ") AND equipe_id IN (" + teamIds.map(() => "?").join(",") + ")"
    ).bind(...selectedVmIds, ...teamIds).all();
    if ((vmRows.results || []).length !== selectedVmIds.length) {
      return json({ error: "vm_outside_supervisor_team", message: "Un VM sélectionné ne fait pas partie de vos équipes ou n'est plus actif." }, 403, origin);
    }
  } else if (selectedVmIds.length) {
    const vmRows = await env.PROVISIT_DB.prepare(
      "SELECT id FROM profiles WHERE role='vm' AND actif=1 AND id IN (" + selectedVmIds.map(() => "?").join(",") + ")"
    ).bind(...selectedVmIds).all();
    if ((vmRows.results || []).length !== selectedVmIds.length) return json({ error: "vm_not_found" }, 400, origin);
  }

  if (isSupervisor) {
    const statements = [
      env.PROVISIT_DB.prepare(
        "INSERT INTO clients (id,nom,centre,specialite,potentiel,categorie,secteur,jour_heure_habituel,contacts,observations,frequence_visite_mensuelle,actif,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,?)"
      ).bind(id, ...values, new Date().toISOString(), new Date().toISOString()),
      env.PROVISIT_DB.prepare("INSERT INTO portefeuille_superviseurs (id,client_id,superviseur_id,created_at) VALUES (?,?,?,?)").bind(crypto.randomUUID(), id, session.id, new Date().toISOString()),
      ...selectedVmIds.map(vmId => env.PROVISIT_DB.prepare("INSERT INTO portefeuille (id,client_id,vm_id,created_at) VALUES (?,?,?,?)").bind(crypto.randomUUID(), id, vmId, new Date().toISOString()))
    ];
    try {
      await env.PROVISIT_DB.batch(statements);
    } catch (error) {
      console.error("SUPERVISOR_CLIENT_CREATE_FAILED", JSON.stringify({
        reference: request.headers.get("X-Request-ID") || null,
        supervisor_id: session.id,
        vm_count: selectedVmIds.length,
        message: String(error),
        name: error?.name || "Error"
      }));
      return json({ error: "client_creation_failed", message: "La création du client ou son affectation a échoué. Aucune confirmation d'enregistrement n'a été envoyée." }, 500, origin);
    }
    return json({ ok: true, id, vm_count: selectedVmIds.length }, 201, origin);
  }

  const exists = editing ? await env.PROVISIT_DB.prepare("SELECT id FROM clients WHERE id = ?").bind(id).first() : null;
  if (editing && !exists) return json({ error: "client_not_found" }, 404, origin);
  const statements = [editing
    ? env.PROVISIT_DB.prepare("UPDATE clients SET nom=?,centre=?,specialite=?,potentiel=?,categorie=?,secteur=?,jour_heure_habituel=?,contacts=?,observations=?,frequence_visite_mensuelle=? WHERE id=?").bind(...values, id)
    : env.PROVISIT_DB.prepare("INSERT INTO clients (id,nom,centre,specialite,potentiel,categorie,secteur,jour_heure_habituel,contacts,observations,frequence_visite_mensuelle,actif) VALUES (?,?,?,?,?,?,?,?,?,?,?,1)").bind(id, ...values)];
  const supervisorId = typeof body?.superviseur_id === "string" ? body.superviseur_id : "";
  if (supervisorId) {
    const supervisor = await env.PROVISIT_DB.prepare("SELECT id FROM profiles WHERE id=? AND role='superviseur' AND actif=1").bind(supervisorId).first();
    if (!supervisor) return json({ error: "supervisor_not_found" }, 400, origin);
  }
  statements.push(env.PROVISIT_DB.prepare("DELETE FROM portefeuille WHERE client_id=?").bind(id));
  for (const vmId of selectedVmIds) statements.push(env.PROVISIT_DB.prepare("INSERT INTO portefeuille (client_id,vm_id) VALUES (?,?)").bind(id, vmId));
  statements.push(env.PROVISIT_DB.prepare("DELETE FROM portefeuille_superviseurs WHERE client_id=?").bind(id));
  if (supervisorId) statements.push(env.PROVISIT_DB.prepare("INSERT INTO portefeuille_superviseurs (client_id,superviseur_id) VALUES (?,?)").bind(id, supervisorId));
  await env.PROVISIT_DB.batch(statements);
  return json({ ok: true, id }, 200, origin);
}
async function updateManagementClient(request,env,origin){
 const session=await authenticatedSession(request,env);
 if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
 const isAdmin=session.role==="admin",isSupervisor=session.role==="superviseur";
 if(!isAdmin&&!isSupervisor)return json({error:"role_not_allowed"},403,origin);
 const body=await requestJson(request),id=typeof body?.id==="string"?body.id:"";
 if(!id)return json({error:"invalid_client_update"},400,origin);
 if(isSupervisor){
  const teamIds=((await env.PROVISIT_DB.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(session.id).all()).results||[]).map(x=>x.equipe_id);
  if(!teamIds.length)return json({error:"supervisor_no_team"},403,origin);
  const vmRows=await env.PROVISIT_DB.prepare(
   "SELECT 1 ok FROM portefeuille pf JOIN profiles p ON p.id=pf.vm_id WHERE pf.client_id=? AND p.equipe_id IN ("+teamIds.map(()=>"?").join(",")+") LIMIT 1"
  ).bind(id,...teamIds).first();
  if(!vmRows)return json({error:"client_outside_supervisor_teams"},403,origin);
 }
 const allowed=isSupervisor
  ?["nom","centre","specialite","potentiel","categorie","secteur","jour_heure_habituel","contacts","observations","frequence_visite_mensuelle"]
  :["nom","centre","specialite","potentiel","categorie","secteur","jour_heure_habituel","contacts","observations","frequence_visite_mensuelle","actif"];
 const entries=Object.entries(body).filter(([k])=>allowed.includes(k));
 if(!entries.length)return json({error:"no_valid_fields"},400,origin);
 const sets=[],values=[];
 for(const [key,value] of entries){
  if(key==="nom"&&(!String(value||"").trim()||String(value).length>200))return json({error:"invalid_client_name"},400,origin);
  if(key==="frequence_visite_mensuelle"&&(!Number.isFinite(Number(value))||Number(value)<1||Number(value)>31))return json({error:"invalid_frequency"},400,origin);
  if(key==="actif"&&typeof value!=="boolean")return json({error:"invalid_active_flag"},400,origin);
  sets.push(key+"=?");values.push(key==="actif"?(value?1:0):value===""?null:value);
 }
 values.push(id);
 const result=await env.PROVISIT_DB.prepare("UPDATE clients SET "+sets.join(",")+",updated_at=? WHERE id=?").bind(...values,new Date().toISOString()).run();
 return result.meta?.changes?json({ok:true},200,origin):json({error:"client_not_found"},404,origin);
}
async function managementClients(request,env,origin){
 const session=await authenticatedSession(request,env);
 if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
 if(!["admin","superviseur","superviseur_obs"].includes(session.role))return json({error:"role_not_allowed"},403,origin);
 const db=env.PROVISIT_DB,isAdmin=session.role==="admin";
 const teamIds=isAdmin?[]:((await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(session.id).all()).results||[]).map(x=>x.equipe_id);
 const [clients,assignments,supervisorAssignments,vms,supervisors]=await Promise.all([
  db.prepare("SELECT * FROM clients ORDER BY nom,id").all(),
  db.prepare("SELECT p.client_id,p.vm_id,pr.equipe_id FROM portefeuille p JOIN profiles pr ON pr.id=p.vm_id ORDER BY p.client_id").all(),
  db.prepare("SELECT client_id,superviseur_id FROM portefeuille_superviseurs ORDER BY client_id").all(),
  db.prepare("SELECT id,full_name,role,secteur,equipe_id,phone,avatar_url,actif,created_at,updated_at,email,zone_id,date_anniversaire FROM profiles WHERE role='vm' ORDER BY full_name").all(),
  db.prepare("SELECT id,full_name,role,secteur,equipe_id,phone,avatar_url,actif,created_at,updated_at,email,zone_id,date_anniversaire FROM profiles WHERE role='superviseur' ORDER BY full_name").all()
 ]);
 const visibleVmIds=new Set((vms.results||[]).filter(v=>isAdmin||teamIds.includes(v.equipe_id)).map(v=>v.id));
 const visibleAssignments=(assignments.results||[]).filter(x=>isAdmin||visibleVmIds.has(x.vm_id));
 const visibleSupervisorAssignments=(supervisorAssignments.results||[]).filter(x=>isAdmin||x.superviseur_id===session.id);
 const visibleClientIds=new Set([...visibleAssignments.map(x=>x.client_id),...visibleSupervisorAssignments.map(x=>x.client_id)]);
 return json({
  clients:(clients.results||[]).filter(c=>isAdmin||visibleClientIds.has(c.id)),
  portefeuille:visibleAssignments.map(({client_id,vm_id})=>({client_id,vm_id})),
  superviseurAssignments:visibleSupervisorAssignments,
  vms:(vms.results||[]).filter(v=>isAdmin||visibleVmIds.has(v.id)).map(safeProfile),
  superviseurs:(supervisors.results||[]).filter(v=>isAdmin||v.id===session.id).map(safeProfile),
  allowedVmIds:isAdmin?null:[...visibleVmIds]
 },200,origin);
}
async function managementDashboardOverview(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  if (!["admin","superviseur","superviseur_obs"].includes(session.role)) return json({ error: "role_not_allowed" }, 403, origin);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone:"Africa/Porto-Novo", year:"numeric", month:"2-digit", day:"2-digit" }).format(new Date());
  const next = new Date(today + "T00:00:00Z");
  next.setUTCDate(next.getUTCDate() + ((8 - next.getUTCDay()) % 7 || 7));
  const nextWeek = next.toISOString().slice(0,10);
  const teamRows = await env.PROVISIT_DB.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(session.id).all();
  const teamIds = (teamRows.results || []).map(r => r.equipe_id);
  const scope = session.role === "admin" ? "" : teamIds.length ? " AND p.equipe_id IN (" + teamIds.map(()=>"?").join(",") + ")" : " AND 1=0";
  const bindScope = session.role === "admin" ? [] : teamIds;
  const [notifications, closures, programmes, birthdays, ownVisits] = await Promise.all([
    env.PROVISIT_DB.prepare("SELECT id,titre,corps,created_at FROM notifications WHERE profile_id IS NULL OR profile_id=? ORDER BY created_at DESC LIMIT 8").bind(session.id).all(),
    env.PROVISIT_DB.prepare("SELECT c.id,c.vm_id,c.statut,c.heure_cloture,c.photo_path,c.en_retard,p.full_name AS vm_name FROM clotures_journalieres c JOIN profiles p ON p.id=c.vm_id WHERE c.jour=?"+(scope ? " AND p.equipe_id IN ("+teamIds.map(()=>"?").join(",")+")" : "")+" ORDER BY p.full_name").bind(today,...(session.role === "admin" ? [] : teamIds)).all(),
    env.PROVISIT_DB.prepare("SELECT vm_id FROM programmes_hebdomadaires WHERE semaine_debut=?").bind(nextWeek).all(),
    env.PROVISIT_DB.prepare("SELECT a.id,a.nom AS full_name,a.date_anniversaire,'vm' AS role FROM anniversaires_collaborateurs a ORDER BY a.date_anniversaire").all(),
    session.role === "superviseur" ? env.PROVISIT_DB.prepare("SELECT COUNT(*) AS count FROM visites WHERE vm_id=? AND jour=? AND statut='REALISEE'").bind(session.id,today).first() : Promise.resolve({count:0})
  ]);
  const closureRows = (closures.results || []);
  return json({
    date:today, semaine_prochaine:nextWeek,
    alertes:notifications.results || [], clotures:closureRows,
    programmes_semaine_prochaine:(programmes.results || []).map(r=>r.vm_id),
    anniversaires:birthdays.results || [],
    superviseur_visites:Number(ownVisits?.count || 0)
  },200,origin);
}

async function managementDashboardMetrics(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  if (!["admin","superviseur","superviseur_obs"].includes(session.role)) return json({ error: "role_not_allowed" }, 403, origin);
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone:"Africa/Porto-Novo", year:"numeric", month:"2-digit", day:"2-digit" }).format(now);
  const monthStart = today.slice(0,7) + "-01";
  const monday = new Date(today + "T00:00:00Z");
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const weekStart = monday.toISOString().slice(0,10);
  const links = ["superviseur","superviseur_obs"].includes(session.role)
    ? await env.PROVISIT_DB.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(session.id).all()
    : { results: [] };
  const teamIds = (links.results || []).map(row => row.equipe_id).filter(Boolean);
  if (session.role !== "admin" && !teamIds.length) return json({ sous_visites: [], scores_ponderes: [] }, 200, origin);
  const scopeSql = session.role === "admin" ? "" : " AND p.equipe_id IN (" + teamIds.map(() => "?").join(",") + ")";
  const scopeParams = session.role === "admin" ? [] : teamIds;
  const [frequency, justifications, weighted] = await Promise.all([
    env.PROVISIT_DB.prepare(
      `SELECT c.id AS client_id,c.nom,c.potentiel,c.frequence_visite_mensuelle,p.id AS vm_id,
              p.full_name AS vm_nom,p.equipe_id,
              SUM(CASE WHEN v.id IS NOT NULL THEN 1 ELSE 0 END) AS visites_mois_courant
       FROM clients c
       JOIN portefeuille pf ON pf.client_id=c.id
       JOIN profiles p ON p.id=pf.vm_id AND p.role='vm' AND p.actif=1
       LEFT JOIN visites v ON v.client_id=c.id AND v.vm_id=p.id AND v.statut='REALISEE' AND v.jour>=? AND v.jour<?
       WHERE c.actif=1 AND c.frequence_visite_mensuelle>0 ${scopeSql}
       GROUP BY c.id,c.nom,c.potentiel,c.frequence_visite_mensuelle,p.id,p.full_name,p.equipe_id
       HAVING SUM(CASE WHEN v.id IS NOT NULL THEN 1 ELSE 0 END)<c.frequence_visite_mensuelle
       ORDER BY p.full_name,c.nom`
    ).bind(monthStart,new Date(new Date(monthStart + 'T00:00:00Z').setUTCMonth(new Date(monthStart + 'T00:00:00Z').getUTCMonth()+1)).toISOString().slice(0,10),...scopeParams).all(),
    env.PROVISIT_DB.prepare(
      `SELECT jf.client_id,jf.vm_id FROM justifications_frequence jf
       JOIN profiles p ON p.id=jf.vm_id WHERE jf.mois=? ${scopeSql.replaceAll("p.equipe_id","p.equipe_id")}`
    ).bind(monthStart,...scopeParams).all(),
    env.PROVISIT_DB.prepare(
      `SELECT ph.vm_id, p.full_name AS vm_nom, p.equipe_id,
              SUM(COALESCE(ps.poids,1)) AS points_prevus,
              SUM(CASE WHEN v.statut='REALISEE' THEN COALESCE(ps.poids,1) ELSE 0 END) AS points_realises
       FROM programme_lignes pl
       JOIN programmes_hebdomadaires ph ON ph.id=pl.programme_id
       JOIN profiles p ON p.id=ph.vm_id AND p.role='vm'
       JOIN clients c ON c.id=pl.client_id
       LEFT JOIN poids_specialite_visite ps ON ps.equipe_id=p.equipe_id AND ps.specialite=c.specialite
       LEFT JOIN visites v ON v.programme_ligne_id=pl.id AND v.vm_id=ph.vm_id
       LEFT JOIN programme_jours_validation pj ON pj.programme_id=ph.id AND pj.jour=pl.jour
       WHERE ph.semaine_debut=? AND pl.type_visite='MEDICAL'
         AND (ph.statut IN ('VALIDE','VERROUILLE') OR pj.statut='VALIDE') ${scopeSql}
       GROUP BY ph.vm_id,p.full_name,p.equipe_id
       ORDER BY p.full_name`
    ).bind(weekStart,...scopeParams).all()
  ]);
  const justified = new Set((justifications.results || []).map(row => row.client_id + ":" + row.vm_id));
  const sousVisites = (frequency.results || []).map(row => ({
    client_id: row.client_id, nom: row.nom, potentiel: row.potentiel, vm_id: row.vm_id,
    vm_nom: row.vm_nom, equipe_id: row.equipe_id,
    visites_mois_courant: Number(row.visites_mois_courant || 0),
    frequence_visite_mensuelle: Number(row.frequence_visite_mensuelle || 0),
    justifie: justified.has(row.client_id + ":" + row.vm_id)
  }));
  const scoresPonderes = (weighted.results || []).map(row => ({
    vm_id: row.vm_id, vm_nom: row.vm_nom, equipe_id: row.equipe_id,
    score: Number(row.points_prevus) > 0 ? Math.round(1000 * Number(row.points_realises || 0) / Number(row.points_prevus)) / 10 : 0
  }));
  return json({ sous_visites: sousVisites, scores_ponderes: scoresPonderes, mois: monthStart, semaine_debut: weekStart }, 200, origin);
}

async function managementClosurePhoto(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  if (!["admin","superviseur","superviseur_obs"].includes(session.role)) return json({ error: "role_not_allowed" }, 403, origin);
  if (!env.PROVISIT_FILES) return json({ error: "file_storage_unavailable" }, 503, origin);
  const path = new URL(request.url).searchParams.get("path") || "";
  const match = path.match(/^daily-sheets\/([0-9a-f-]{36})\/(\d{4}-\d{2}-\d{2})\/([0-9a-f-]{36})$/i);
  if (!match) return json({ error: "invalid_photo_path" }, 400, origin);
  const [, vmId, day] = match;
  const [vm, closure] = await Promise.all([
    env.PROVISIT_DB.prepare("SELECT equipe_id FROM profiles WHERE id=? AND role='vm' AND actif=1").bind(vmId).first(),
    env.PROVISIT_DB.prepare("SELECT id FROM clotures_journalieres WHERE vm_id=? AND jour=? AND (photo_path=? OR photo_paths LIKE ?) LIMIT 1").bind(vmId,day,path,"%"+path+"%").first()
  ]);
  if (!vm || !closure) return json({ error: "photo_not_found" }, 404, origin);
  if (session.role !== "admin") {
    const assignment = await env.PROVISIT_DB.prepare("SELECT 1 AS ok FROM superviseur_equipes WHERE superviseur_id=? AND equipe_id=? LIMIT 1").bind(session.id,vm.equipe_id || "").first();
    if (!assignment) return json({ error: "forbidden" }, 403, origin);
  }
  const object = await env.PROVISIT_FILES.get(path);
  if (!object || object.customMetadata?.vm_id !== vmId || object.customMetadata?.jour !== day) {
    return json({ error: "photo_not_found" }, 404, origin);
  }
  return new Response(object.body, { status:200, headers:{
    "content-type":object.httpMetadata?.contentType || "application/octet-stream",
    "content-length":String(object.size || 0),
    "cache-control":"private, no-store",
    "x-content-type-options":"nosniff",
    ...(origin ? {"access-control-allow-origin":origin,"access-control-allow-headers":"Authorization, Content-Type","access-control-allow-methods":"GET, OPTIONS","vary":"Origin"} : {})
  }});
}

async function managementMonthlyEvaluations(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  if (session.role !== "admin") return json({ error: "role_not_allowed" }, 403, origin);
  const month = new URL(request.url).searchParams.get("month");
  if (!/^\d{4}-\d{2}-01$/.test(month || "")) return json({ error: "invalid_month" }, 400, origin);
  const start = month;
  const endDate = new Date(month + "T00:00:00Z");
  endDate.setUTCMonth(endDate.getUTCMonth() + 1);
  const end = endDate.toISOString().slice(0,10);
  const [vms, rows] = await Promise.all([
    env.PROVISIT_DB.prepare("SELECT id,full_name FROM profiles WHERE role='vm' AND actif=1 ORDER BY full_name").all(),
    env.PROVISIT_DB.prepare(
      `SELECT p.id AS vm_id,
        (SELECT COUNT(*) FROM portefeuille pf JOIN clients c ON c.id=pf.client_id WHERE pf.vm_id=p.id AND c.actif=1 AND c.frequence_visite_mensuelle>0) AS clients_frequence,
        (SELECT COUNT(*) FROM portefeuille pf JOIN clients c ON c.id=pf.client_id
          WHERE pf.vm_id=p.id AND c.actif=1 AND c.frequence_visite_mensuelle>0
          AND (SELECT COUNT(*) FROM visites v WHERE v.vm_id=p.id AND v.client_id=c.id AND v.statut='REALISEE' AND v.jour>=? AND v.jour<?) >= c.frequence_visite_mensuelle) AS clients_frequence_ok,
        (SELECT COUNT(*) FROM programmes_hebdomadaires ph WHERE ph.vm_id=p.id AND ph.semaine_debut>=? AND ph.semaine_debut<?) AS programmes,
        (SELECT COUNT(*) FROM programmes_hebdomadaires ph WHERE ph.vm_id=p.id AND ph.semaine_debut>=? AND ph.semaine_debut<?
          AND ph.soumis_at IS NOT NULL AND julianday(ph.soumis_at) <= julianday(ph.semaine_debut, '-4 days', '+20 hours')) AS programmes_a_temps,
        (SELECT COALESCE(AVG(taux),1) FROM (
          SELECT ph.id,pl.jour,
            SUM(CASE WHEN v.statut='REALISEE' THEN 1 ELSE 0 END)*1.0/COUNT(*) AS taux
          FROM programme_lignes pl JOIN programmes_hebdomadaires ph ON ph.id=pl.programme_id
          LEFT JOIN visites v ON v.programme_ligne_id=pl.id AND v.vm_id=ph.vm_id
          LEFT JOIN programme_jours_validation pj ON pj.programme_id=ph.id AND pj.jour=pl.jour
          WHERE ph.vm_id=p.id AND ph.semaine_debut>=? AND ph.semaine_debut<?
            AND (ph.statut IN ('VALIDE','VERROUILLE') OR pj.statut='VALIDE')
          GROUP BY ph.id,pl.jour
        )) AS execution,
        (SELECT COUNT(*) FROM clotures_journalieres cj WHERE cj.vm_id=p.id AND cj.jour>=? AND cj.jour<?) AS clotures,
        (SELECT COUNT(*) FROM clotures_journalieres cj WHERE cj.vm_id=p.id AND cj.jour>=? AND cj.jour<?
          AND cj.statut='CLOTUREE' AND cj.en_retard=0) AS clotures_a_temps
       FROM profiles p WHERE p.role='vm' AND p.actif=1 ORDER BY p.full_name`
    ).bind(start,end,start,end,start,end,start,end,start,end,start,end).all()
  ]);
  const byId = new Map((rows.results || []).map(row => [row.vm_id,row]));
  const evaluations = (vms.results || []).map(vm => {
    const row = byId.get(vm.id) || {};
    const coverage = Number(row.clients_frequence || 0) ? Number(row.clients_frequence_ok || 0)/Number(row.clients_frequence) : 1;
    const punctuality = Number(row.programmes || 0) ? Number(row.programmes_a_temps || 0)/Number(row.programmes) : 1;
    const execution = row.execution == null ? 1 : Number(row.execution);
    const discipline = Number(row.clotures || 0) ? Number(row.clotures_a_temps || 0)/Number(row.clotures) : 1;
    return { id:vm.id, full_name:vm.full_name, taux_couverture:Math.round(coverage*10000)/100,
      ponctualite:Math.round(punctuality*10000)/100, execution_planning:Math.round(execution*10000)/100,
      discipline_clotures:Math.round(discipline*10000)/100,
      score_global:Math.round((coverage*30+punctuality*15+execution*30+discipline*25)*100)/100 };
  });
  return json({ evaluations, mois:month },200,origin);
}


async function supervisorPlanningApi(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  const db = env.PROVISIT_DB, now = new Date().toISOString();
  const isAdmin = session.role === "admin";
  const isSupervisor = session.role === "superviseur";
  if (!isAdmin && !isSupervisor) return json({ error: "role_not_allowed" }, 403, origin);
  const body = request.method === "POST" ? await requestJson(request) : null;
  const fail = (message, status = 400) => json({ error: "planning_invalid", message }, status, origin);
  const canEdit = async (programmeId) => {
    if (!isSupervisor) return null;
    return db.prepare("SELECT * FROM programmes_visites_superviseurs WHERE id=? AND superviseur_id=? AND statut IN ('BROUILLON','REFUSE') LIMIT 1")
      .bind(programmeId, session.id).first();
  };
  if (request.method === "GET") {
    if (isAdmin) {
      const programmes = await db.prepare(
        "SELECT p.*, pr.full_name AS superviseur_nom FROM programmes_visites_superviseurs p LEFT JOIN profiles pr ON pr.id=p.superviseur_id WHERE p.statut IN ('SOUMIS','VALIDE','REFUSE') ORDER BY p.semaine_debut DESC LIMIT 100"
      ).all();
      const rows = programmes.results || [];
      const ids = rows.map(x => x.id);
      let lignes = [];
      if (ids.length) {
        const marks = ids.map(() => "?").join(",");
        lignes = (await db.prepare(
          "SELECT l.id,l.programme_id,l.client_id,l.jour,l.type_visite,l.ordre,c.id AS c_id,c.nom,c.centre,c.specialite,c.potentiel FROM programme_visites_superviseur_lignes l LEFT JOIN clients c ON c.id=l.client_id WHERE l.programme_id IN ("+marks+") ORDER BY l.ordre"
        ).bind(...ids).all()).results || [];
      }
      const grouped = new Map();
      for (const line of lignes) {
        const list = grouped.get(line.programme_id) || [];
        list.push({ id:line.id, client_id:line.client_id, jour:line.jour, type_visite:line.type_visite,
          clients:line.c_id ? { id:line.c_id, nom:line.nom, centre:line.centre, specialite:line.specialite, potentiel:line.potentiel } : null });
        grouped.set(line.programme_id,list);
      }
      return json({ programmes: rows.map(p => ({ ...p, profiles:{ full_name:p.superviseur_nom }, lignes:grouped.get(p.id)||[] })) },200,origin);
    }
    const week = new URL(request.url).searchParams.get("week");
    if (!validIsoDate(week)) return fail("Semaine invalide.");
    const teams = await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(session.id).all();
    if (!(teams.results || []).length) return json({ programme:null, clients:[], lignes:[], objectifs:[] },200,origin);
    let programme = await db.prepare("SELECT * FROM programmes_visites_superviseurs WHERE superviseur_id=? AND semaine_debut=? LIMIT 1").bind(session.id,week).first();
    if (!programme) {
      const id = crypto.randomUUID();
      await db.prepare("INSERT OR IGNORE INTO programmes_visites_superviseurs(id,superviseur_id,semaine_debut,statut,created_at,updated_at) VALUES(?,?,?,'BROUILLON',?,?)").bind(id,session.id,week,now,now).run();
      programme = await db.prepare("SELECT * FROM programmes_visites_superviseurs WHERE superviseur_id=? AND semaine_debut=? LIMIT 1").bind(session.id,week).first();
    }
    if (!programme) return fail("Impossible de créer le planning.",500);
    const [portfolio, lines, objectives] = await Promise.all([
      db.prepare("SELECT c.id,c.nom,c.centre,c.specialite,c.potentiel FROM portefeuille_superviseurs ps JOIN clients c ON c.id=ps.client_id WHERE ps.superviseur_id=? AND c.actif=1 ORDER BY c.nom").bind(session.id).all(),
      db.prepare("SELECT l.id,l.client_id,l.jour,l.type_visite,l.ordre,c.id AS c_id,c.nom,c.centre,c.specialite,c.potentiel FROM programme_visites_superviseur_lignes l LEFT JOIN clients c ON c.id=l.client_id WHERE l.programme_id=? ORDER BY l.ordre").bind(programme.id).all(),
      db.prepare("SELECT * FROM objectifs_semaine_superviseurs WHERE programme_id=? ORDER BY created_at").bind(programme.id).all()
    ]);
    const lignes = (lines.results||[]).map(l=>({id:l.id,client_id:l.client_id,jour:l.jour,type_visite:l.type_visite,clients:l.c_id?{id:l.c_id,nom:l.nom,centre:l.centre,specialite:l.specialite,potentiel:l.potentiel}:null}));
    return json({programme,clients:portfolio.results||[],lignes,objectifs:objectives.results||[]},200,origin);
  }
  if (request.method !== "POST") return json({error:"method_not_allowed"},405,origin);
  const action = body?.action;
  const notify = async (profileId,type,title,message,metadata={}) => db.prepare(
    "INSERT INTO notifications(id,profile_id,type,titre,corps,lue,metadata,created_at) VALUES(?,?,?,?,?,0,?,?)"
  ).bind(crypto.randomUUID(),profileId,type,title,message,JSON.stringify(metadata),now).run();
  try {
    if (action === "decision") {
      if (!isAdmin) return fail("Action réservée à l’administration.",403);
      const p = await db.prepare("SELECT * FROM programmes_visites_superviseurs WHERE id=? AND statut='SOUMIS'").bind(body.programme_id).first();
      if (!p) return fail("Ce planning n’est plus en attente de validation.");
      const status = body.statut;
      const motif = String(body.motif||"").trim();
      if (!["VALIDE","REFUSE"].includes(status) || (status==="REFUSE" && !motif)) return fail("Décision ou motif invalide.");
      await db.prepare("UPDATE programmes_visites_superviseurs SET statut=?,valide_at=?,valide_par=?,motif_rejet=?,updated_at=? WHERE id=? AND statut='SOUMIS'")
        .bind(status,now,session.id,status==="REFUSE"?motif:null,now,p.id).run();
      await notify(p.superviseur_id,status==="VALIDE"?"PLANNING_SUPERVISEUR_VALIDE":"PLANNING_SUPERVISEUR_REFUSE",
        status==="VALIDE"?"Planning hebdomadaire validé":"Planning hebdomadaire à corriger",
        status==="VALIDE"?"Votre planning hebdomadaire a été validé.":"Votre planning a été renvoyé. Motif : "+motif,
        {programme_id:p.id,semaine_debut:p.semaine_debut});
      return json({ok:true},200,origin);
    }
    const programmeId = String(body?.programme_id||"");
    const programme = await canEdit(programmeId);
    if (!programme) return fail("Planning non modifiable ou accès refusé.",403);
    if (action === "add_objective") {
      const label = String(body.libelle||"").trim();
      if (label.length < 2 || label.length > 500) return fail("L’objectif doit contenir entre 2 et 500 caractères.");
      const id = crypto.randomUUID();
      await db.prepare("INSERT INTO objectifs_semaine_superviseurs(id,programme_id,superviseur_id,semaine_debut,libelle,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
        .bind(id,programme.id,session.id,programme.semaine_debut,label,now,now).run();
      return json({ok:true,id},200,origin);
    }
    if (action === "delete_objective") {
      const result = await db.prepare("DELETE FROM objectifs_semaine_superviseurs WHERE id=? AND programme_id=? AND superviseur_id=?")
        .bind(body.id,programme.id,session.id).run();
      if (!result.meta?.changes) return fail("Objectif introuvable.");
      return json({ok:true},200,origin);
    }
    if (action === "delete_line") {
      const line = await db.prepare("SELECT id FROM programme_visites_superviseur_lignes WHERE id=? AND programme_id=?").bind(body.id,programme.id).first();
      if (!line) return fail("Ligne introuvable.");
      await db.prepare("DELETE FROM programme_visites_superviseur_lignes WHERE id=?").bind(line.id).run();
      return json({ok:true},200,origin);
    }
    if (action === "add_lines") {
      const day = String(body.jour||"");
      const type = String(body.type_visite||"");
      const ids = Array.isArray(body.client_ids) ? [...new Set(body.client_ids.map(String))] : [];
      if (!["LUNDI","MARDI","MERCREDI","JEUDI","VENDREDI"].includes(day) || !["MEDICAL","PHARMACIE"].includes(type) || !ids.length || ids.length>8) return fail("Sélection de clients invalide.");
      const current = await db.prepare("SELECT COUNT(*) AS n FROM programme_visites_superviseur_lignes WHERE programme_id=? AND jour=? AND type_visite=?").bind(programme.id,day,type).first();
      const cap = type==="MEDICAL"?8:2;
      if (Number(current?.n||0)+ids.length>cap) return fail("Le quota de cette journée est dépassé.");
      const existing = await db.prepare("SELECT client_id FROM programme_visites_superviseur_lignes WHERE programme_id=?").bind(programme.id).all();
      const used = new Set((existing.results||[]).map(x=>x.client_id));
      if (ids.some(id=>used.has(id))) return fail("Un client sélectionné est déjà programmé.");
      const allowed = await db.prepare("SELECT ps.client_id,c.specialite FROM portefeuille_superviseurs ps JOIN clients c ON c.id=ps.client_id WHERE ps.superviseur_id=? AND c.actif=1 AND ps.client_id IN ("+ids.map(()=>"?").join(",")+")").bind(session.id,...ids).all();
      if ((allowed.results||[]).length!==ids.length) return fail("Un ou plusieurs clients ne figurent pas dans votre portefeuille.",403);
      if ((allowed.results||[]).some(c=>type==="PHARMACIE" ? c.specialite!=="PHARMACIE" : c.specialite==="PHARMACIE")) return fail("Le type de visite ne correspond pas à la spécialité du client.");
      const order = await db.prepare("SELECT COALESCE(MAX(ordre),-1) AS n FROM programme_visites_superviseur_lignes WHERE programme_id=? AND jour=?").bind(programme.id,day).first();
      const stmts = ids.map((id,i)=>db.prepare("INSERT INTO programme_visites_superviseur_lignes(id,programme_id,client_id,jour,type_visite,ordre,created_at) VALUES(?,?,?,?,?,?,?)")
        .bind(crypto.randomUUID(),programme.id,id,day,type,Number(order?.n??-1)+1+i,now));
      await db.batch(stmts);
      return json({ok:true},200,origin);
    }
    if (action === "submit") {
      const rows = (await db.prepare("SELECT jour,type_visite,COUNT(*) AS n FROM programme_visites_superviseur_lignes WHERE programme_id=? GROUP BY jour,type_visite").bind(programme.id).all()).results||[];
      const counts = new Map(rows.map(r=>[r.jour+":"+r.type_visite,Number(r.n)]));
      const days = ["LUNDI","MARDI","MERCREDI","JEUDI","VENDREDI"];
      const incomplete = days.find(day=>counts.get(day+":MEDICAL")!==8 || counts.get(day+":PHARMACIE")!==2);
      if (incomplete) return fail("Planning incomplet pour "+incomplete+" : il faut exactement 8 visites médicales et 2 pharmacies.");
      await db.prepare("UPDATE programmes_visites_superviseurs SET statut='SOUMIS',soumis_at=?,motif_rejet=NULL,updated_at=? WHERE id=? AND superviseur_id=?")
        .bind(now,now,programme.id,session.id).run();
      return json({ok:true},200,origin);
    }
    return fail("Action inconnue.");
  } catch (error) {
    console.error("SUPERVISOR_PLANNING_API_ERROR",error);
    return fail("Une erreur est survenue lors de l’enregistrement.",500);
  }
}




async function managementVad(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  if (!["admin", "superviseur", "superviseur_obs"].includes(session.role)) return json({ error: "role_not_allowed" }, 403, origin);
  const db = env.PROVISIT_DB;
  const isAdmin = session.role === "admin";
  const isObserver = session.role === "superviseur_obs";
  const url = new URL(request.url);
  const body = request.method === "POST" ? await requestJson(request) : null;
  const month = request.method === "GET" ? url.searchParams.get("month") : body?.mois;
  if (typeof month !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(month)) return json({ error: "invalid_month" }, 400, origin);
  const start = month.slice(0, 7) + "-01";
  const endDate = new Date(Date.UTC(Number(start.slice(0,4)), Number(start.slice(5,7)), 1));
  const end = endDate.toISOString().slice(0,10);
  const teams = await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(session.id).all();
  const teamIds = (teams.results || []).map(x => x.equipe_id);
  if (!isAdmin && !teamIds.length) return json({ vms: [], quotas: [], currentRows: [], sessions: [], deadline: null }, 200, origin);
  const scopeSql = isAdmin ? "" : " AND p.equipe_id IN (" + teamIds.map(() => "?").join(",") + ")";
  const scopeArgs = isAdmin ? [] : teamIds;
  if (request.method === "GET") {
    const [vms, quotas, sessions, currentRows, deadline] = await Promise.all([
      db.prepare("SELECT p.id,p.full_name,p.equipe_id FROM profiles p WHERE p.role='vm' AND p.actif=1" + scopeSql + " ORDER BY p.full_name").bind(...scopeArgs).all(),
      db.prepare(`SELECT q.*,s.full_name AS superviseur_nom,v.full_name AS vm_nom FROM vad_duo_quotas_mensuels q LEFT JOIN profiles s ON s.id=q.superviseur_id LEFT JOIN profiles v ON v.id=q.vm_id WHERE q.mois=? ${isAdmin || isObserver ? "" : "AND q.superviseur_id=?"} ORDER BY q.created_at`).bind(...(isAdmin || isObserver ? [start] : [start, session.id])).all(),
      (isAdmin || isObserver) ? db.prepare("SELECT d.*,s.full_name AS superviseur_nom,v.full_name AS vm_nom FROM vad_duo_journaliers d LEFT JOIN profiles s ON s.id=d.superviseur_id LEFT JOIN profiles v ON v.id=d.vm_id WHERE d.jour>=? AND d.jour<? ORDER BY d.jour DESC").bind(start,end).all() : Promise.resolve({results:[]}),
      (isAdmin || isObserver) ? db.prepare(`SELECT q.*,s.full_name AS superviseur_nom,v.full_name AS vm_nom FROM vad_duo_quotas_mensuels q LEFT JOIN profiles s ON s.id=q.superviseur_id LEFT JOIN profiles v ON v.id=q.vm_id WHERE q.mois=? ORDER BY q.created_at`).bind(start).all() : Promise.resolve({results:[]}),
      session.role === "superviseur" ? db.prepare("SELECT nouvelle_limite FROM delais_supplementaires_mensuels WHERE type_plan='VAD' AND superviseur_id=? AND mois=? LIMIT 1").bind(session.id,start).first() : Promise.resolve(null)
    ]);
    const visibleVmIds = new Set((vms.results || []).map(v => v.id));
    const filteredQuotas = (quotas.results || []).filter(q => visibleVmIds.has(q.vm_id) && (isAdmin || isObserver || q.superviseur_id === session.id));
    const filteredCurrent = (currentRows.results || []).filter(q => visibleVmIds.has(q.vm_id));
    return json({ vms: vms.results || [], quotas: filteredQuotas, currentRows: filteredCurrent, sessions: (sessions.results || []).filter(s => visibleVmIds.has(s.vm_id)), deadline: deadline?.nouvelle_limite || null }, 200, origin);
  }
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, origin);
  const action = body?.action;
  const now = new Date().toISOString();
  if (action === "submit") {
    if (session.role !== "superviseur") return json({ error: "role_not_allowed" }, 403, origin);
    const items = Array.isArray(body?.items) ? body.items : [];
    if (!items.length || items.length > 200) return json({ error: "invalid_items" }, 400, origin);
    const deadline = await db.prepare("SELECT nouvelle_limite FROM delais_supplementaires_mensuels WHERE type_plan='VAD' AND superviseur_id=? AND mois=? LIMIT 1").bind(session.id,start).first();
    const normalDeadline = new Date(Date.UTC(Number(start.slice(0,4)),Number(start.slice(5,7))-1,25,20,0,0));
    const effectiveDeadline = deadline?.nouvelle_limite ? new Date(deadline.nouvelle_limite) : normalDeadline;
    const late = Date.now() > effectiveDeadline.getTime();
    const statements = [];
    for (const item of items) {
      const vmId = typeof item?.vm_id === "string" ? item.vm_id : "";
      const days = Number(item?.jours);
      if (!vmId || !Number.isInteger(days) || days < 0 || days > 31) return json({ error: "invalid_quota" }, 400, origin);
      const vm = await db.prepare("SELECT id FROM profiles WHERE id=? AND role='vm' AND actif=1 AND equipe_id IN (" + teamIds.map(() => "?").join(",") + ")").bind(vmId,...teamIds).first();
      if (!vm) return json({ error: "vm_out_of_scope" }, 403, origin);
      const existing = await db.prepare("SELECT id,statut FROM vad_duo_quotas_mensuels WHERE superviseur_id=? AND vm_id=? AND mois=? ORDER BY created_at DESC LIMIT 1").bind(session.id,vmId,start).first();
      if (existing && !["BROUILLON","REFUSE"].includes(existing.statut)) continue;
      if (late && existing?.statut !== "REFUSE") continue;
      if (existing) {
        statements.push(db.prepare("UPDATE vad_duo_quotas_mensuels SET jours=?,statut='SOUMIS',commentaire_superviseur=?,commentaire_admin=NULL,valide_par=NULL,valide_le=NULL,soumis_le=?,updated_at=? WHERE id=?").bind(days,typeof body.commentaire==="string"?body.commentaire.slice(0,2000):null,now,now,existing.id));
      } else {
        const id = crypto.randomUUID();
        statements.push(db.prepare("INSERT INTO vad_duo_quotas_mensuels(id,superviseur_id,vm_id,mois,jours,statut,commentaire_superviseur,commentaire_admin,soumis_le,valide_par,valide_le,created_at,updated_at) VALUES(?,?,?,?,?,'SOUMIS',?,NULL,?,NULL,NULL,?,?)").bind(id,session.id,vmId,start,days,typeof body.commentaire==="string"?body.commentaire.slice(0,2000):null,now,now,now));
      }
    }
    if (!statements.length) return json({ error: "nothing_to_submit", message: "Aucune proposition admissible à soumettre. Vérifiez les délais et les statuts." }, 409, origin);
    await db.batch(statements);
    return json({ ok: true, submitted: statements.length }, 200, origin);
  }
  if (action === "decision") {
    if (!isAdmin) return json({ error: "role_not_allowed" }, 403, origin);
    const id = typeof body?.id === "string" ? body.id : "";
    const status = body?.statut;
    const reason = typeof body?.commentaire_admin === "string" ? body.commentaire_admin.trim().slice(0,2000) : "";
    if (!id || !["VALIDE","REFUSE"].includes(status) || (status === "REFUSE" && !reason)) return json({ error: "invalid_decision" }, 400, origin);
    const result = await db.prepare("UPDATE vad_duo_quotas_mensuels SET statut=?,commentaire_admin=?,valide_par=?,valide_le=?,updated_at=? WHERE id=? AND statut='SOUMIS'").bind(status,status==="REFUSE"?reason:null,session.id,now,now,id).run();
    if (!result.meta?.changes) return json({ error: "quota_not_pending" }, 409, origin);
    return json({ ok: true }, 200, origin);
  }
  return json({ error: "unknown_action" }, 400, origin);
}



async function managementMonthlyDeadlines(request,env,origin){
  const session=await authenticatedSession(request,env);
  if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
  if(session.role!=="admin")return json({error:"admin_required"},403,origin);
  const db=env.PROVISIT_DB,now=new Date().toISOString();
  if(request.method==="GET"){
    const [people,rows]=await Promise.all([
      db.prepare("SELECT id,full_name FROM profiles WHERE role='superviseur' AND actif=1 ORDER BY full_name").all(),
      db.prepare("SELECT d.*,s.full_name AS superviseur_nom,a.full_name AS admin_nom FROM delais_supplementaires_mensuels d LEFT JOIN profiles s ON s.id=d.superviseur_id LEFT JOIN profiles a ON a.id=d.accorde_par ORDER BY d.mois DESC,d.created_at DESC").all()
    ]);
    return json({supervisors:people.results||[],extensions:rows.results||[]},200,origin);
  }
  const body=await requestJson(request);
  if(body?.action==="grant"){
    const supervisorId=typeof body.superviseur_id==="string"?body.superviseur_id:"";
    const type=body.type_plan,month=typeof body.mois==="string"?body.mois:"",until=typeof body.nouvelle_limite==="string"?new Date(body.nouvelle_limite):null,reason=typeof body.motif==="string"?body.motif.trim().slice(0,2000):"";
    if(!supervisorId||!["VAD","ACTIVITE"].includes(type)||!/^\d{4}-\d{2}-01$/.test(month)||!until||!Number.isFinite(until.getTime())||until.getTime()<=Date.now()||!reason)return json({error:"invalid_deadline",message:"Complétez les informations et choisissez une échéance future."},400,origin);
    const supervisor=await db.prepare("SELECT id FROM profiles WHERE id=? AND role='superviseur' AND actif=1").bind(supervisorId).first();
    if(!supervisor)return json({error:"supervisor_not_found"},404,origin);
    const existing=await db.prepare("SELECT id FROM delais_supplementaires_mensuels WHERE type_plan=? AND superviseur_id=? AND mois=? ORDER BY created_at DESC LIMIT 1").bind(type,supervisorId,month).first();
    if(existing)await db.prepare("UPDATE delais_supplementaires_mensuels SET nouvelle_limite=?,motif=?,accorde_par=?,updated_at=? WHERE id=?").bind(until.toISOString(),reason,session.id,now,existing.id).run();
    else await db.prepare("INSERT INTO delais_supplementaires_mensuels(id,type_plan,superviseur_id,mois,nouvelle_limite,motif,accorde_par,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),type,supervisorId,month,until.toISOString(),reason,session.id,now,now).run();
    return json({ok:true},200,origin);
  }
  if(body?.action==="revoke"){
    const id=typeof body.id==="string"?body.id:"";
    if(!id)return json({error:"id_required"},400,origin);
    const result=await db.prepare("DELETE FROM delais_supplementaires_mensuels WHERE id=?").bind(id).run();
    if(!result.meta?.changes)return json({error:"deadline_not_found"},404,origin);
    return json({ok:true},200,origin);
  }
  return json({error:"unknown_action"},400,origin);
}

async function managementActivityPlans(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({error:"session_invalid"},401,origin);
  if (!["admin","superviseur","superviseur_obs"].includes(session.role)) return json({error:"role_not_allowed"},403,origin);
  const db=env.PROVISIT_DB, isAdmin=session.role==="admin";
  const teams=(await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(session.id).all()).results||[];
  const teamIds=teams.map(x=>x.equipe_id);
  const url=new URL(request.url);
  if(request.method==="GET"){
    const month=url.searchParams.get("month");
    if(month&&!/^\d{4}-\d{2}-01$/.test(month))return json({error:"invalid_month"},400,origin);
    if(!isAdmin&&!teamIds.length)return json({equipes:[],supervisedIds:[],plans:[],deadline:null},200,origin);
    const marks=teamIds.map(()=>"?").join(",");
    const [equipes,plans,deadline]=await Promise.all([
      isAdmin?db.prepare("SELECT id,nom,actif,created_at FROM equipes ORDER BY nom").all():
        db.prepare("SELECT id,nom,actif,created_at FROM equipes WHERE id IN ("+marks+") ORDER BY nom").bind(...teamIds).all(),
      db.prepare(`SELECT p.*,pr.full_name AS superviseur_nom FROM plans_activites_mensuels p LEFT JOIN profiles pr ON pr.id=p.superviseur_id ${isAdmin?"":"WHERE p.equipe_id IN ("+marks+")"} ORDER BY p.mois DESC,p.created_at DESC LIMIT 300`).bind(...(isAdmin?[]:teamIds)).all(),
      session.role==="superviseur"&&month?db.prepare("SELECT nouvelle_limite FROM delais_supplementaires_mensuels WHERE type_plan='ACTIVITE' AND superviseur_id=? AND mois=? LIMIT 1").bind(session.id,month).first():Promise.resolve(null)
    ]);
    return json({equipes:equipes.results||[],supervisedIds:teamIds,plans:(plans.results||[]).map(p=>({...p,contenu:(()=>{try{return JSON.parse(p.contenu||"{}")}catch{return {}}})()})),deadline:deadline?.nouvelle_limite||null},200,origin);
  }
  if(request.method!=="POST")return json({error:"method_not_allowed"},405,origin);
  const body=await requestJson(request),action=body?.action,now=new Date().toISOString();
  if(action==="submit"){
    if(session.role!=="superviseur")return json({error:"role_not_allowed"},403,origin);
    const teamId=typeof body.equipe_id==="string"?body.equipe_id:"",month=typeof body.mois==="string"?body.mois:"";
    const content=body.contenu&&typeof body.contenu==="object"?body.contenu:{};
    const textValue=typeof content.texte==="string"?content.texte.trim().slice(0,20000):"";
    const files=Array.isArray(content.fichiers)?content.fichiers.filter(f=>f&&typeof f.path==="string"&&typeof f.name==="string").slice(0,5):[];
    if(!teamId||!teamIds.includes(teamId)||!/^\d{4}-\d{2}-01$/.test(month)||!textValue||files.length>5)return json({error:"invalid_plan",message:"Vérifiez l’équipe, le mois et le contenu du plan."},400,origin);
    const ext=await db.prepare("SELECT nouvelle_limite FROM delais_supplementaires_mensuels WHERE type_plan='ACTIVITE' AND superviseur_id=? AND mois=? LIMIT 1").bind(session.id,month).first();
    const deadline=ext?.nouvelle_limite?new Date(ext.nouvelle_limite):new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7))-2,25,22,59,59));
    if(Date.now()>deadline.getTime())return json({error:"deadline_passed",message:"Le délai de soumission est dépassé."},403,origin);
    for(const file of files){
      if(!file.path.startsWith("activity-plans/"+session.id+"/"+month+"/"))return json({error:"invalid_attachment_path"},400,origin);
      const obj=await env.PROVISIT_FILES?.head(file.path);
      if(!obj||obj.customMetadata?.superviseur_id!==session.id||obj.customMetadata?.equipe_id!==teamId)return json({error:"attachment_not_found"},400,origin);
    }
    const existing=await db.prepare("SELECT id,statut FROM plans_activites_mensuels WHERE equipe_id=? AND mois=? ORDER BY created_at DESC LIMIT 1").bind(teamId,month).first();
    if(existing&&!["BROUILLON","REFUSE"].includes(existing.statut||"SOUMIS"))return json({error:"plan_locked",message:"Ce plan est déjà soumis ou validé."},409,origin);
    const id=existing?.id||crypto.randomUUID(),serialized=JSON.stringify({texte:textValue,fichiers:files});
    if(existing)await db.prepare("UPDATE plans_activites_mensuels SET superviseur_id=?,contenu=?,statut='SOUMIS',motif_rejet=NULL,soumis_at=?,valide_at=NULL,valide_par=NULL WHERE id=?").bind(session.id,serialized,now,id).run();
    else await db.prepare("INSERT INTO plans_activites_mensuels(id,equipe_id,superviseur_id,mois,contenu,soumis_at,created_at,statut,motif_rejet,valide_at,valide_par) VALUES(?,?,?,?,?,?,?,'SOUMIS',NULL,NULL,NULL)").bind(id,teamId,session.id,month,serialized,now,now).run();
    return json({ok:true,id},existing?200:201,origin);
  }
  if(action==="decision"){
    if(!isAdmin)return json({error:"admin_required"},403,origin);
    const id=typeof body.id==="string"?body.id:"",status=body.statut,reason=typeof body.motif_rejet==="string"?body.motif_rejet.trim().slice(0,2000):"";
    if(!id||!["VALIDE","REFUSE"].includes(status)||(status==="REFUSE"&&!reason))return json({error:"invalid_decision"},400,origin);
    const result=await db.prepare("UPDATE plans_activites_mensuels SET statut=?,motif_rejet=?,valide_at=?,valide_par=? WHERE id=? AND statut='SOUMIS'").bind(status,status==="REFUSE"?reason:null,now,session.id,id).run();
    if(!result.meta?.changes)return json({error:"plan_not_pending"},409,origin);
    return json({ok:true},200,origin);
  }
  return json({error:"unknown_action"},400,origin);
}

async function uploadActivityPlanFile(request,env,origin){
  const session=await authenticatedSession(request,env);
  if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
  if(session.role!=="superviseur")return json({error:"role_not_allowed"},403,origin);
  if(!env.PROVISIT_FILES)return json({error:"file_storage_unavailable"},503,origin);
  const form=await request.formData(),file=form.get("file"),teamId=String(form.get("equipe_id")||""),month=String(form.get("mois")||"");
  const assigned=await env.PROVISIT_DB.prepare("SELECT 1 AS ok FROM superviseur_equipes WHERE superviseur_id=? AND equipe_id=?").bind(session.id,teamId).first();
  if(!assigned||!/^\d{4}-\d{2}-01$/.test(month)||!file||typeof file.arrayBuffer!=="function"||file.size<1||file.size>20*1024*1024)return json({error:"invalid_activity_attachment"},400,origin);
  const allowed=new Set(["application/pdf","application/msword","application/vnd.openxmlformats-officedocument.wordprocessingml.document","application/vnd.ms-excel","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","application/vnd.ms-powerpoint","application/vnd.openxmlformats-officedocument.presentationml.presentation","image/jpeg","image/png","image/webp"]);
  if(!allowed.has(file.type))return json({error:"invalid_activity_attachment_type"},400,origin);
  const ext=(String(file.name||"fichier").split(".").pop()||"bin").toLowerCase().replace(/[^a-z0-9]/g,"").slice(0,8);
  const key="activity-plans/"+session.id+"/"+month+"/"+crypto.randomUUID()+"."+ext;
  await env.PROVISIT_FILES.put(key,file.stream(),{httpMetadata:{contentType:file.type},customMetadata:{superviseur_id:session.id,equipe_id:teamId,mois:month,name:String(file.name||"Fichier").slice(0,180)}});
  return json({ok:true,file:{path:key,name:String(file.name||"Fichier").slice(0,180),type:file.type,size:file.size}},201,origin);
}

async function downloadActivityPlanFile(request,env,origin){
  const session=await authenticatedSession(request,env);
  if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
  if(!["admin","superviseur","superviseur_obs"].includes(session.role))return json({error:"role_not_allowed"},403,origin);
  if(!env.PROVISIT_FILES)return json({error:"file_storage_unavailable"},503,origin);
  const path=new URL(request.url).searchParams.get("path")||"";
  const match=path.match(/^activity-plans\/([0-9a-f-]{36})\/(\d{4}-\d{2}-01)\/([0-9a-f-]{36})\.([a-z0-9]{1,8})$/i);
  if(!match)return json({error:"invalid_file_path"},400,origin);
  const [,supervisorId,month]=match;
  const plan=await env.PROVISIT_DB.prepare("SELECT equipe_id,contenu FROM plans_activites_mensuels WHERE superviseur_id=? AND mois=? ORDER BY created_at DESC LIMIT 1").bind(supervisorId,month).first();
  let parsed={};try{parsed=JSON.parse(plan?.contenu||"{}")}catch{}
  const allowedFiles=Array.isArray(parsed?.fichiers)?parsed.fichiers:[];
  if(!plan||!allowedFiles.some(f=>f.path===path))return json({error:"file_not_found"},404,origin);
  if(session.role!=="admin"){
    const assignment=await env.PROVISIT_DB.prepare("SELECT 1 AS ok FROM superviseur_equipes WHERE superviseur_id=? AND equipe_id=?").bind(session.id,plan.equipe_id).first();
    if(!assignment&&session.id!==supervisorId)return json({error:"forbidden"},403,origin);
  }
  const object=await env.PROVISIT_FILES.get(path);
  if(!object||object.customMetadata?.superviseur_id!==supervisorId||object.customMetadata?.equipe_id!==plan.equipe_id)return json({error:"file_not_found"},404,origin);
  return new Response(object.body,{status:200,headers:{"content-type":object.httpMetadata?.contentType||"application/octet-stream","content-disposition":"attachment; filename*=UTF-8''"+encodeURIComponent(object.customMetadata?.name||"document"),"cache-control":"private, no-store","x-content-type-options":"nosniff",...(origin?{"access-control-allow-origin":origin,"access-control-allow-headers":"Authorization, Content-Type","vary":"Origin"}:{})}});
}

async function managementProgrammes(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({error:"session_invalid"},401,origin);
  if (!["admin","superviseur","superviseur_obs"].includes(session.role)) return json({error:"role_not_allowed"},403,origin);
  const db=env.PROVISIT_DB, isAdmin=session.role==="admin";
  const isSupervisor=["superviseur","superviseur_obs"].includes(session.role);
  const now=new Date().toISOString();
  const beninNow=new Date(new Date().toLocaleString("en-US",{timeZone:"Africa/Porto-Novo"}));
  const body=request.method==="GET"?{}:await requestJson(request);
  const action=body?.action;
  async function scopedProgramme(id, statuses=[]) {
    const p=await db.prepare("SELECT ph.*,pr.full_name,pr.equipe_id,pr.secteur AS vm_secteur FROM programmes_hebdomadaires ph JOIN profiles pr ON pr.id=ph.vm_id WHERE ph.id=?").bind(id).first();
    if(!p)return {error:json({error:"programme_not_found"},404,origin)};
    if(isSupervisor && !await db.prepare("SELECT 1 AS ok FROM superviseur_equipes WHERE superviseur_id=? AND equipe_id=?").bind(session.id,p.equipe_id).first())return {error:json({error:"programme_out_of_scope"},403,origin)};
    if(statuses.length&&!statuses.includes(p.statut))return {error:json({error:"programme_status_invalid",message:"Le programme n’est pas dans un statut autorisant cette action."},409,origin)};
    return {p};
  }
  if(request.method==="POST") {
    if(action==="grant_deadline"||action==="revoke_deadline"||action==="toggle_pharmacy_only"||action==="reject"||action==="approve"||action==="validate_day"||action==="invalidate_day"||action==="add_saturday"||action==="grant_duplicate"||action==="force_submit") {
      const id=typeof body.programme_id==="string"?body.programme_id:"";
      if(!id)return json({error:"programme_id_required"},400,origin);
      const statuses=action==="approve"||action==="reject"?["SOUMIS"]:action==="force_submit"?["BROUILLON"]:action==="validate_day"?["BROUILLON","SOUMIS"]:action==="invalidate_day"?["BROUILLON","SOUMIS","VALIDE","VERROUILLE"]:["BROUILLON"];
      const scoped=await scopedProgramme(id,statuses);if(scoped.error)return scoped.error;
      const p=scoped.p;
      if(["invalidate_day","add_saturday","grant_duplicate","force_submit"].includes(action)&&!isAdmin)return json({error:"admin_required"},403,origin);
      if(action==="validate_day"&&!["admin", "superviseur"].includes(session.role))return json({error:"role_not_allowed"},403,origin);
      if(action==="approve"&&!isAdmin&&!isSupervisor)return json({error:"role_not_allowed"},403,origin);
      if(action==="grant_deadline") {
        const until=typeof body.until==="string"?new Date(body.until):null;
        if(!until||!Number.isFinite(until.getTime())||until.getTime()<=Date.now())return json({error:"invalid_deadline",message:"Le délai supplémentaire doit être fixé dans le futur."},400,origin);
        await db.prepare("UPDATE programmes_hebdomadaires SET delai_supplementaire_jusqu_a=?,updated_at=? WHERE id=? AND statut='BROUILLON'").bind(until.toISOString(),now,id).run();
        return json({ok:true},200,origin);
      }
      if(action==="revoke_deadline") {
        await db.prepare("UPDATE programmes_hebdomadaires SET delai_supplementaire_jusqu_a=NULL,updated_at=? WHERE id=? AND statut='BROUILLON'").bind(now,id).run();
        return json({ok:true},200,origin);
      }
      if(action==="toggle_pharmacy_only") {
        await db.prepare("UPDATE programmes_hebdomadaires SET mode_pharmacie_uniquement=?,updated_at=? WHERE id=? AND statut='BROUILLON'").bind(body.active?1:0,now,id).run();
        return json({ok:true},200,origin);
      }
      if(action==="add_saturday") {
        const clientId=typeof body.client_id==="string"?body.client_id:"";
        if(!clientId)return json({error:"client_id_required"},400,origin);
        const client=await db.prepare("SELECT id,specialite,actif FROM clients WHERE id=?").bind(clientId).first();
        if(!client||!client.actif)return json({error:"client_unavailable"},404,origin);
        if(!await db.prepare("SELECT 1 AS ok FROM portefeuille WHERE vm_id=? AND client_id=?").bind(p.vm_id,clientId).first())return json({error:"client_not_in_portfolio"},403,origin);
        const existing=await db.prepare("SELECT id FROM programme_lignes WHERE programme_id=? AND client_id=?").bind(id,clientId).first();
        if(existing&&!await db.prepare("SELECT id FROM derogations_doublon_client WHERE programme_id=? AND client_id=?").bind(id,clientId).first())return json({error:"duplicate_client",message:"Ce client est déjà programmé cette semaine."},409,origin);
        const ord=await db.prepare("SELECT COALESCE(MAX(ordre),-1)+1 AS n FROM programme_lignes WHERE programme_id=? AND jour='SAMEDI'").bind(id).first();
        await db.prepare("INSERT INTO programme_lignes (id,programme_id,client_id,jour,type_visite,ordre,created_at) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),id,clientId,"SAMEDI",client.specialite==="PHARMACIE"?"PHARMACIE":"MEDICAL",Number(ord?.n||0),now).run();
        return json({ok:true},201,origin);
      }
      if(action==="validate_day") {
        const jour=body.jour;
        if(!["LUNDI","MARDI","MERCREDI","JEUDI","VENDREDI","SAMEDI"].includes(jour))return json({error:"invalid_day"},400,origin);
        const count=await db.prepare("SELECT COUNT(*) AS n FROM programme_lignes WHERE programme_id=? AND jour=?").bind(id,jour).first();
        if(!Number(count?.n))return json({error:"empty_day",message:"Impossible de valider un jour sans visite programmée."},400,origin);
        const existingDay=await db.prepare("SELECT id FROM programme_jours_validation WHERE programme_id=? AND jour=? LIMIT 1").bind(id,jour).first();
        if(existingDay) {
          await db.prepare("UPDATE programme_jours_validation SET statut='VALIDE',valide_at=?,valide_par=?,updated_at=? WHERE id=?").bind(now,session.id,now,existingDay.id).run();
        } else {
          await db.prepare("INSERT INTO programme_jours_validation (id,programme_id,jour,statut,valide_at,valide_par,updated_at) VALUES (?,?,?,'VALIDE',?,?,?)").bind(crypto.randomUUID(),id,jour,now,session.id,now).run();
        }
        const v=await db.prepare("SELECT COUNT(*) AS n FROM programme_jours_validation WHERE programme_id=? AND statut='VALIDE' AND jour IN ('LUNDI','MARDI','MERCREDI','JEUDI','VENDREDI')").bind(id).first();
        const validated=Number(v?.n||0)===5;
        if(validated)await db.prepare("UPDATE programmes_hebdomadaires SET statut='VALIDE',soumis_at=COALESCE(soumis_at,?),valide_at=?,valide_par=?,updated_at=? WHERE id=? AND statut NOT IN ('VALIDE','VERROUILLE')").bind(now,now,session.id,now,id).run();
        return json({statut:"VALIDE",programme_valide:validated},200,origin);
      }
      if(action==="invalidate_day") {
        const jour=body.jour;
        if(!["LUNDI","MARDI","MERCREDI","JEUDI","VENDREDI","SAMEDI"].includes(jour))return json({error:"invalid_day"},400,origin);
        const state=await db.prepare("SELECT statut FROM programme_jours_validation WHERE programme_id=? AND jour=?").bind(id,jour).first();
        if(state?.statut!=="VALIDE")return json({error:"day_not_validated",message:"Cette journée n’est pas validée."},409,origin);
        await db.prepare("UPDATE programme_jours_validation SET statut='SOUMIS',valide_at=NULL,valide_par=NULL,soumis_at=COALESCE(soumis_at,?),updated_at=? WHERE programme_id=? AND jour=?").bind(now,now,id,jour).run();
        await db.prepare("UPDATE programmes_hebdomadaires SET statut='SOUMIS',valide_at=NULL,valide_par=NULL,updated_at=? WHERE id=? AND statut IN ('VALIDE','VERROUILLE')").bind(now,id).run();
        return json({ok:true},200,origin);
      }
      if(action==="grant_duplicate") {
        const clientId=typeof body.client_id==="string"?body.client_id:"";
        if(!clientId||!await db.prepare("SELECT id FROM clients WHERE id=? AND actif=1").bind(clientId).first())return json({error:"client_not_found"},404,origin);
        await db.prepare("INSERT OR IGNORE INTO derogations_doublon_client (id,programme_id,client_id,autorise_par,motif,created_at) VALUES (?,?,?,?,?,?)").bind(crypto.randomUUID(),id,clientId,session.id,typeof body.motif==="string"?body.motif.slice(0,500):null,now).run();
        return json({ok:true},200,origin);
      }
      if(action==="reject") {
        const motif=typeof body.motif==="string"&&body.motif.trim()?body.motif.trim().slice(0,1000):"À revoir avec votre superviseur.";
        await db.prepare("UPDATE programmes_hebdomadaires SET statut='BROUILLON',soumis_at=NULL,updated_at=? WHERE id=? AND statut='SOUMIS'").bind(now,id).run();
        await db.prepare("INSERT INTO notifications (id,profile_id,type,titre,corps,lue,metadata,created_at) VALUES (?,?, 'PROGRAMME_REJETE','Programme renvoyé pour correction',?,0,?,?)").bind(crypto.randomUUID(),p.vm_id,motif,JSON.stringify({programme_id:id}),now).run();
        return json({ok:true},200,origin);
      }
      if(action==="approve") {
        await db.prepare("UPDATE programmes_hebdomadaires SET statut='VALIDE',valide_at=?,valide_par=?,updated_at=? WHERE id=? AND statut='SOUMIS'").bind(now,session.id,now,id).run();
        return json({ok:true},200,origin);
      }
      if(action==="force_submit") {
        const lines=(await db.prepare("SELECT pl.jour,pl.type_visite,c.potentiel,c.specialite,c.secteur FROM programme_lignes pl JOIN clients c ON c.id=pl.client_id WHERE pl.programme_id=?").bind(id).all()).results||[];
        if(!lines.length)return json({error:"programme_empty",message:"Le programme est vide."},400,origin);
        if(!p.mode_pharmacie_uniquement) {
          const days=new Set(lines.filter(x=>["LUNDI","MARDI","MERCREDI","JEUDI","VENDREDI"].includes(x.jour)).map(x=>x.jour));
          if(days.size!==5)return json({error:"five_days_required",message:"Le programme doit couvrir les cinq jours ouvrables."},400,origin);
          const minMed=Number((await db.prepare("SELECT value FROM parametres WHERE key='visites_minimum_medical_jour'").first())?.value||15);
          const minPh=Number((await db.prepare("SELECT value FROM parametres WHERE key='visites_minimum_pharmacie_jour'").first())?.value||3);
          for(const day of ["LUNDI","MARDI","MERCREDI","JEUDI","VENDREDI"]){
            const med=lines.filter(x=>x.jour===day&&x.type_visite==="MEDICAL").length,ph=lines.filter(x=>x.jour===day&&x.type_visite==="PHARMACIE").length;
            if(med<minMed||ph<minPh)return json({error:"daily_minimum_not_met",message:"Minimum non atteint le "+day+" : "+med+" visites médicales (minimum "+minMed+"), "+ph+" pharmacies (minimum "+minPh+")."},400,origin);
          }
        }
        const derogations=(await db.prepare("SELECT lever_zone,lever_potentiel FROM derogations_planning WHERE semaine_debut=? AND actif=1 AND (vm_id=? OR equipe_id=?)").bind(p.semaine_debut,p.vm_id,p.equipe_id).all()).results||[];
        const derogZone=derogations.some(x=>Number(x.lever_zone)===1);
        const derogPotentiel=derogations.some(x=>Number(x.lever_potentiel)===1);
        const fawaz=String(p.full_name||"").toUpperCase().includes("FAWAZ")||p.vm_id==="2aada0be-9c4c-4e00-b366-cc3b7bc4ff7f";
        const thursday=lines.filter(x=>x.jour==="JEUDI");
        const weak=thursday.filter(x=>x.potentiel==="FAIBLE").length;
        const maxWeak=Number((await db.prepare("SELECT value FROM parametres WHERE key='seuil_faible_jeudi_pourcentage_max'").first())?.value||50);
        if(!p.mode_pharmacie_uniquement&&!fawaz&&!derogPotentiel&&thursday.length&&weak/thursday.length>maxWeak/100)return json({error:"thursday_weak_limit",message:"La part de clients FAIBLES le jeudi dépasse le seuil autorisé ("+maxWeak+" %)."},400,origin);
        if(p.mode_pharmacie_uniquement&&lines.some(x=>x.type_visite!=="PHARMACIE"))return json({error:"pharmacy_only_violation",message:"Ce programme est en mode pharmacie uniquement : seules les pharmacies sont autorisées."},400,origin);
        const quotas=(await db.prepare("SELECT cible,quota_hebdomadaire FROM quotas_cibles WHERE equipe_id=?").bind(p.equipe_id).all()).results||[];
        const mappings=(await db.prepare("SELECT cible,specialite FROM cible_specialite_map WHERE equipe_id=?").bind(p.equipe_id).all()).results||[];
        const map=new Map(mappings.map(x=>[x.specialite,x.cible]));
        const counts={};
        for(const line of lines){const key=map.get(line.specialite);if(key)counts[key]=(counts[key]||0)+1;}
        await db.prepare("DELETE FROM programme_conformite WHERE programme_id=?").bind(id).run();
        for(const q of quotas){const n=Number(counts[q.cible]||0);await db.prepare("INSERT INTO programme_conformite (id,programme_id,cible,quota_attendu,quantite_programmee,statut,created_at) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),id,q.cible,q.quota_hebdomadaire,n,n===q.quota_hebdomadaire?"CONFORME":n<q.quota_hebdomadaire?"SOUS_COUVERT":"SUR_COUVERT",now).run();}
        const sectorExempt=["2aada0be-9c4c-4e00-b366-cc3b7bc4ff7f","96388406-e88e-4146-a372-1df07481c8e4"].includes(p.vm_id)||String(p.full_name||"").toUpperCase().includes("FAWAZ");
        const programmeSector=p.secteur||p.vm_secteur;
        if(!programmeSector&&!derogZone)return json({error:"sector_missing",message:"Impossible de soumettre un programme sans secteur défini."},400,origin);
        if(programmeSector&&!sectorExempt&&!derogZone){
          const fusions=(await db.prepare("SELECT potentiels FROM fusions_secteurs WHERE semaine_debut=? AND actif=1").bind(p.semaine_debut).all()).results||[];
          const merged=new Set(fusions.flatMap(f=>{try{return JSON.parse(f.potentiels)}catch{return []}}));
          const invalid=lines.find(l=>!merged.has(l.potentiel)&&l.secteur&&l.secteur!==programmeSector);
          if(invalid)return json({error:"sector_mismatch",message:"Programme non conforme au secteur "+programmeSector+" : une dérogation de zone est nécessaire."},400,origin);
        }
        await db.prepare("UPDATE programmes_hebdomadaires SET statut='SOUMIS',soumis_at=?,updated_at=? WHERE id=? AND statut='BROUILLON'").bind(now,now,id).run();
        return json({statut:"SOUMIS",message:"Programme soumis."},200,origin);
      }
    }
    if(action==="activate_fusion") {
      if(!isAdmin)return json({error:"admin_required"},403,origin);
      const week=typeof body.semaine_debut==="string"?body.semaine_debut:"";
      const potentials=Array.isArray(body.potentiels)?body.potentiels:[];
      const d=new Date(week+"T00:00:00Z");
      if(!/^\d{4}-\d{2}-\d{2}$/.test(week)||!Number.isFinite(d.getTime())||d.getUTCDay()!==1||!potentials.length||potentials.some(x=>!["GROS","MOYEN","FAIBLE"].includes(x)))return json({error:"invalid_fusion",message:"Choisissez un lundi et au moins un potentiel valide."},400,origin);
      const id=crypto.randomUUID();
      await db.prepare("INSERT INTO fusions_secteurs (id,semaine_debut,potentiels,cree_par,actif,created_at) VALUES (?,?,?,?,1,?)").bind(id,week,JSON.stringify(potentials),session.id,now).run();
      return json({ok:true,id},201,origin);
    }
    if(action==="deactivate_fusion") {
      if(!isAdmin)return json({error:"admin_required"},403,origin);
      await db.prepare("UPDATE fusions_secteurs SET actif=0 WHERE id=?").bind(body.id).run();
      return json({ok:true},200,origin);
    }
    if(action==="save_planning_derogation") {
      if(!isAdmin)return json({error:"admin_required"},403,origin);
      const week=typeof body.semaine_debut==="string"?body.semaine_debut:"";
      const vmId=body.vm_id||null,teamId=body.equipe_id||null;
      const d=new Date(week+"T00:00:00Z");
      if(!/^\d{4}-\d{2}-\d{2}$/.test(week)||!Number.isFinite(d.getTime())||d.getUTCDay()!==1||(!!vmId===!!teamId)||(!body.lever_zone&&!body.lever_potentiel&&!(body.specialite_autorisee==="GENERALISTE"&&vmId)))return json({error:"invalid_derogation",message:"Sélectionnez un lundi, un seul VM ou une équipe, et au moins une contrainte à lever."},400,origin);
      const id=crypto.randomUUID();
      const specialiteAutorisee=body.specialite_autorisee==="GENERALISTE"&&vmId?"GENERALISTE":null;
      if(!body.lever_zone&&!body.lever_potentiel&&!specialiteAutorisee)return json({error:"invalid_derogation",message:"Sélectionnez au moins une contrainte à lever."},400,origin);
      await db.prepare("INSERT INTO derogations_planning (id,semaine_debut,vm_id,equipe_id,lever_zone,lever_potentiel,actif,cree_par,created_at,specialite_autorisee) VALUES (?,?,?,?,?,?,1,?,?,?)").bind(id,week,vmId,teamId,body.lever_zone?1:0,body.lever_potentiel?1:0,session.id,now,specialiteAutorisee).run();
      return json({ok:true,id},201,origin);
    }
    if(action==="deactivate_planning_derogation") {
      if(!isAdmin)return json({error:"admin_required"},403,origin);
      await db.prepare("UPDATE derogations_planning SET actif=0 WHERE id=?").bind(body.id).run();
      return json({ok:true},200,origin);
    }
    return json({error:"unknown_action"},400,origin);
  }
  if (request.method !== "GET") return json({error:"method_not_allowed"},405,origin);
  const teams=isAdmin
    ? await db.prepare("SELECT id,nom FROM equipes ORDER BY nom").all()
    : await db.prepare("SELECT e.id,e.nom FROM superviseur_equipes se JOIN equipes e ON e.id=se.equipe_id WHERE se.superviseur_id=? ORDER BY e.nom").bind(session.id).all();
  const teamIds=(teams.results||[]).map(x=>x.id);
  if(!isAdmin&&!teamIds.length)return json({programmes:[],brouillons:[],fusions:[],vms:[],equipes:[],derogations:[]},200,origin);
  const scope=isAdmin?"":" AND p.equipe_id IN ("+teamIds.map(()=>"?").join(",")+")";
  const params=isAdmin?[]:teamIds;
  const [rows,fusions,vmRows,derogations]=await Promise.all([
    db.prepare("SELECT ph.*,p.full_name,p.equipe_id FROM programmes_hebdomadaires ph JOIN profiles p ON p.id=ph.vm_id WHERE ph.statut IN ('BROUILLON','SOUMIS','VALIDE','VERROUILLE')"+scope+" ORDER BY ph.semaine_debut DESC LIMIT 100").bind(...params).all(),
    db.prepare("SELECT id,semaine_debut,potentiels,actif,created_at FROM fusions_secteurs ORDER BY created_at DESC LIMIT 10").all(),
    isAdmin?db.prepare("SELECT id,full_name FROM profiles WHERE role='vm' AND actif=1 ORDER BY full_name").all():Promise.resolve({results:[]}),
    isAdmin?db.prepare("SELECT * FROM derogations_planning ORDER BY semaine_debut DESC LIMIT 100").all():Promise.resolve({results:[]})
  ]);
  const programmeRows=rows.results||[], programmeIds=programmeRows.map(x=>x.id);
  let conformities=[];
  if(programmeIds.length){
    const marks=programmeIds.map(()=>"?").join(",");
    conformities=(await db.prepare("SELECT programme_id,cible,quota_attendu,quantite_programmee,statut FROM programme_conformite WHERE programme_id IN ("+marks+")").bind(...programmeIds).all()).results||[];
  }
  const programmes=programmeRows.map(p=>({
    ...p,mode_pharmacie_uniquement:Boolean(p.mode_pharmacie_uniquement),
    profiles:{full_name:p.full_name,equipe_id:p.equipe_id},
    programme_conformite:conformities.filter(c=>c.programme_id===p.id)
  }));
  const brouillons=programmes.filter(p=>p.statut==="BROUILLON").map(p=>({
    id:p.id,semaine_debut:p.semaine_debut,mode_pharmacie_uniquement:p.mode_pharmacie_uniquement,
    vm_id:p.vm_id,delai_supplementaire_jusqu_a:p.delai_supplementaire_jusqu_a,
    profiles:{full_name:p.profiles.full_name}
  }));
  const fusionsData=(fusions.results||[]).map(f=>({...f,potentiels:(()=>{try{return JSON.parse(f.potentiels)}catch{return []}})(),actif:Boolean(f.actif)}));
  const result={programmes,brouillons,fusions:fusionsData,vms:vmRows.results||[],equipes:teams.results||[],derogations:(derogations.results||[]).map(d=>({...d,lever_zone:Boolean(d.lever_zone),lever_potentiel:Boolean(d.lever_potentiel),actif:Boolean(d.actif)}))};
  const programmeId=new URL(request.url).searchParams.get("programme_id");
  const saturdayId=new URL(request.url).searchParams.get("saturday_programme_id");
  const derogationId=new URL(request.url).searchParams.get("derogation_programme_id");
  const selectedId=programmeId||saturdayId||derogationId;
  if(selectedId){
    const selected=programmeRows.find(p=>p.id===selectedId);
    if(!selected)return json({error:"programme_not_found"},404,origin);
    const [lines,validations,quotas,team]=await Promise.all([
      db.prepare("SELECT pl.id,pl.jour,pl.type_visite,c.id AS client_id,c.nom,c.potentiel,c.specialite,c.centre FROM programme_lignes pl LEFT JOIN clients c ON c.id=pl.client_id WHERE pl.programme_id=? ORDER BY pl.ordre").bind(selectedId).all(),
      db.prepare("SELECT jour,statut,soumis_at FROM programme_jours_validation WHERE programme_id=?").bind(selectedId).all(),
      selected.equipe_id?db.prepare("SELECT cible,libelle,quota_hebdomadaire FROM quotas_cibles WHERE equipe_id=? ORDER BY ordre").bind(selected.equipe_id).all():Promise.resolve({results:[]}),
      selected.equipe_id?db.prepare("SELECT nom FROM equipes WHERE id=?").bind(selected.equipe_id).first():Promise.resolve(null)
    ]);
    if(programmeId)result.detail={lignes:(lines.results||[]).map(l=>({id:l.id,jour:l.jour,type_visite:l.type_visite,clients:l.client_id?{id:l.client_id,nom:l.nom,potentiel:l.potentiel,specialite:l.specialite,centre:l.centre}:null})),validations:validations.results||[],quotas:quotas.results||[],equipe_nom:team?.nom||""};
    if(saturdayId){
      result.saturday_clients=(await db.prepare("SELECT c.id,c.nom,c.potentiel,c.specialite,c.centre FROM portefeuille pf JOIN clients c ON c.id=pf.client_id WHERE pf.vm_id=? AND c.actif=1 AND c.secteur='A' AND NOT EXISTS(SELECT 1 FROM programme_lignes pl WHERE pl.programme_id=? AND pl.client_id=c.id) ORDER BY c.nom").bind(selected.vm_id,selectedId).all()).results||[];
    }
    if(derogationId){
      result.derogation_clients=(await db.prepare("SELECT c.id,c.nom FROM portefeuille pf JOIN clients c ON c.id=pf.client_id WHERE pf.vm_id=? ORDER BY c.nom").bind(selected.vm_id).all()).results||[];
    }
  }
  return json(result,200,origin);
}




async function managementProducts(request,env,origin){
  const session=await authenticatedSession(request,env);
  if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
  if(session.role!=="admin")return json({error:"role_not_allowed"},403,origin);
  const db=env.PROVISIT_DB;
  if(request.method==="GET"){
    const [products,teams]=await Promise.all([
      db.prepare("SELECT * FROM produits ORDER BY nom").all(),
      db.prepare("SELECT * FROM equipes ORDER BY nom").all()
    ]);
    return json({produits:products.results||[],equipes:teams.results||[]},200,origin);
  }
  const body=await requestJson(request),action=body?.action;
  if(action==="save"){
    const nom=typeof body.nom==="string"?body.nom.trim():"",equipeId=String(body.equipe_id||""),id=typeof body.id==="string"?body.id:"";
    if(!nom||nom.length>160||!equipeId)return json({error:"invalid_product_payload"},400,origin);
    const team=await db.prepare("SELECT id FROM equipes WHERE id=? LIMIT 1").bind(equipeId).first();
    if(!team)return json({error:"team_not_found"},404,origin);
    const duplicate=await db.prepare("SELECT id FROM produits WHERE equipe_id=? AND lower(nom)=lower(?) AND id<>? LIMIT 1").bind(equipeId,nom,id).first();
    if(duplicate)return json({error:"product_already_exists"},409,origin);
    if(id){
      const result=await db.prepare("UPDATE produits SET nom=?,equipe_id=? WHERE id=?").bind(nom,equipeId,id).run();
      if(!Number(result.meta?.changes||0))return json({error:"product_not_found"},404,origin);
      return json({ok:true,id},200,origin);
    }
    const newId=crypto.randomUUID();
    await db.prepare("INSERT INTO produits(id,nom,actif,created_at,equipe_id) VALUES(?,?,1,?,?)").bind(newId,nom,new Date().toISOString(),equipeId).run();
    return json({ok:true,id:newId},201,origin);
  }
  if(action==="toggle"){
    const id=String(body.id||""),actif=body.actif===true?1:0;
    const result=await db.prepare("UPDATE produits SET actif=? WHERE id=?").bind(actif,id).run();
    if(!Number(result.meta?.changes||0))return json({error:"product_not_found"},404,origin);
    return json({ok:true},200,origin);
  }
  if(action==="import"){
    const equipeId=String(body.equipe_id||""),names=Array.isArray(body.noms)?body.noms:[];
    if(!equipeId||!names.length||names.length>500)return json({error:"invalid_product_import"},400,origin);
    const team=await db.prepare("SELECT id FROM equipes WHERE id=? LIMIT 1").bind(equipeId).first();
    if(!team)return json({error:"team_not_found"},404,origin);
    const clean=[...new Set(names.filter(n=>typeof n==="string").map(n=>n.trim()).filter(n=>n&&n.length<=160))];
    let inserted=0,ignored=names.length-clean.length;
    for(const nom of clean){
      const exists=await db.prepare("SELECT id FROM produits WHERE equipe_id=? AND lower(nom)=lower(?) LIMIT 1").bind(equipeId,nom).first();
      if(exists){ignored++;continue;}
      await db.prepare("INSERT INTO produits(id,nom,actif,created_at,equipe_id) VALUES(?,?,1,?,?)").bind(crypto.randomUUID(),nom,new Date().toISOString(),equipeId).run();
      inserted++;
    }
    return json({ok:true,inserted,ignored,total:names.length},200,origin);
  }
  return json({error:"unknown_product_action"},400,origin);
}

async function managementZones(request,env,origin){
  const session=await authenticatedSession(request,env);
  if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
  if(session.role!=="admin")return json({error:"role_not_allowed"},403,origin);
  const db=env.PROVISIT_DB;
  if(request.method==="GET"){
    const [zones,profiles,equipes]=await Promise.all([
      db.prepare("SELECT * FROM zones ORDER BY nom").all(),
      db.prepare("SELECT * FROM profiles WHERE role='vm' ORDER BY full_name").all(),
      db.prepare("SELECT * FROM equipes ORDER BY nom").all()
    ]);
    return json({zones:zones.results||[],profiles:profiles.results||[],equipes:equipes.results||[]},200,origin);
  }
  const body=await requestJson(request),action=body?.action;
  if(action==="create"){
    const nom=typeof body.nom==="string"?body.nom.trim():"";
    if(!nom||nom.length>120)return json({error:"invalid_zone_name"},400,origin);
    const existing=await db.prepare("SELECT id FROM zones WHERE lower(nom)=lower(?) LIMIT 1").bind(nom).first();
    if(existing)return json({error:"zone_already_exists"},409,origin);
    const id=crypto.randomUUID();
    await db.prepare("INSERT INTO zones(id,nom,actif,created_at) VALUES(?,?,1,?)").bind(id,nom,new Date().toISOString()).run();
    return json({ok:true,id},201,origin);
  }
  if(action==="assign"){
    const profileId=String(body.profile_id||""),zoneId=body.zone_id?String(body.zone_id):null;
    const profile=await db.prepare("SELECT id FROM profiles WHERE id=? AND role='vm' LIMIT 1").bind(profileId).first();
    if(!profile)return json({error:"vm_not_found"},404,origin);
    if(zoneId){const zone=await db.prepare("SELECT id FROM zones WHERE id=? LIMIT 1").bind(zoneId).first();if(!zone)return json({error:"zone_not_found"},404,origin);}
    await db.prepare("UPDATE profiles SET zone_id=?,updated_at=? WHERE id=? AND role='vm'").bind(zoneId,new Date().toISOString(),profileId).run();
    return json({ok:true},200,origin);
  }
  if(action==="delete"){
    const zoneId=String(body.zone_id||"");
    const zone=await db.prepare("SELECT id,nom FROM zones WHERE id=? LIMIT 1").bind(zoneId).first();
    if(!zone)return json({error:"zone_not_found"},404,origin);
    const assigned=await db.prepare("SELECT COUNT(*) AS n FROM profiles WHERE role='vm' AND zone_id=?").bind(zoneId).first();
    if(Number(assigned?.n||0)>0)return json({error:"zone_has_members",assigned:Number(assigned.n)},409,origin);
    await db.prepare("DELETE FROM zones WHERE id=?").bind(zoneId).run();
    return json({ok:true},200,origin);
  }
  return json({error:"unknown_zone_action"},400,origin);
}

async function managementSettings(request,env,origin){
  const session=await authenticatedSession(request,env);
  if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
  if(session.role!=="admin")return json({error:"role_not_allowed"},403,origin);
  const db=env.PROVISIT_DB;
  if(request.method==="GET"){
    const url=new URL(request.url),equipeId=url.searchParams.get("equipe_id")||"",vmId=url.searchParams.get("vm_id")||"";
    const [parametres,equipes,vms,quotas,poids,vmQuotas,vmPoids]=await Promise.all([
      db.prepare("SELECT key,value,description,updated_at FROM parametres ORDER BY key").all(),
      db.prepare("SELECT * FROM equipes ORDER BY nom").all(),
      db.prepare("SELECT id,full_name,equipe_id FROM profiles WHERE role='vm' AND actif=1 ORDER BY full_name").all(),
      equipeId?db.prepare("SELECT * FROM quotas_cibles WHERE equipe_id=? ORDER BY ordre").bind(equipeId).all():{results:[]},
      equipeId?db.prepare("SELECT * FROM poids_specialite_visite WHERE equipe_id=?").bind(equipeId).all():{results:[]},
      vmId?db.prepare("SELECT * FROM vm_quotas_cibles WHERE vm_id=? ORDER BY ordre").bind(vmId).all():{results:[]},
      vmId?db.prepare("SELECT * FROM vm_poids_specialite_visite WHERE vm_id=?").bind(vmId).all():{results:[]}
    ]);
    return json({parametres:parametres.results||[],equipes:equipes.results||[],vms:vms.results||[],quotas:quotas.results||[],poids:poids.results||[],vm_quotas:vmQuotas.results||[],vm_poids:vmPoids.results||[]},200,origin);
  }
  if(request.method!=="POST")return json({error:"method_not_allowed"},405,origin);
  const body=await requestJson(request),action=body?.action,now=new Date().toISOString();
  if(action==="save_parameters"){
    const updates=Array.isArray(body.updates)?body.updates:[];
    if(!updates.length||updates.length>40)return json({error:"invalid_parameter_updates"},400,origin);
    for(const item of updates){
      if(typeof item?.key!=="string"||item.key.length>120)return json({error:"invalid_parameter_key"},400,origin);
      const value=JSON.stringify(item.value);
      const result=await db.prepare("UPDATE parametres SET value=?,updated_at=?,updated_by=? WHERE key=?").bind(value,now,session.id,item.key).run();
      if(!Number(result.meta?.changes||0))return json({error:"parameter_not_found",key:item.key},404,origin);
    }
    return json({ok:true,updated:updates.length},200,origin);
  }
  if(action==="save_team_quotas"){
    const equipeId=String(body.equipe_id||""),rows=Array.isArray(body.quotas)?body.quotas:[];
    if(!equipeId||!rows.length||rows.length>40)return json({error:"invalid_team_quotas"},400,origin);
    for(const row of rows){
      const quota=Number(row.quota_hebdomadaire);
      if(typeof row.cible!=="string"||!Number.isFinite(quota)||quota<0||quota>1000)return json({error:"invalid_quota"},400,origin);
      await db.prepare("UPDATE quotas_cibles SET quota_hebdomadaire=? WHERE equipe_id=? AND cible=?").bind(quota,equipeId,row.cible).run();
    }
    return json({ok:true,updated:rows.length},200,origin);
  }
  if(action==="save_team_weights"){
    const equipeId=String(body.equipe_id||""),rows=Array.isArray(body.poids)?body.poids:[];
    if(!equipeId||rows.length>40)return json({error:"invalid_team_weights"},400,origin);
    for(const row of rows){
      const weight=Number(row.poids);
      if(typeof row.specialite!=="string"||!Number.isFinite(weight)||weight<0||weight>100)return json({error:"invalid_specialty_weight"},400,origin);
      await db.prepare("UPDATE poids_specialite_visite SET poids=? WHERE equipe_id=? AND specialite=?").bind(weight,equipeId,row.specialite).run();
    }
    return json({ok:true,updated:rows.length},200,origin);
  }
  if(action==="save_vm_overrides"){
    const vmId=String(body.vm_id||""),quotas=Array.isArray(body.quotas)?body.quotas:[],weights=Array.isArray(body.poids)?body.poids:[];
    const vm=await db.prepare("SELECT id FROM profiles WHERE id=? AND role='vm' AND actif=1 LIMIT 1").bind(vmId).first();
    if(!vm||quotas.length>40||weights.length>40)return json({error:"invalid_vm_overrides"},400,origin);
    const cleanQuotas=quotas.map(row=>({cible:row?.cible,libelle:row?.libelle,quota:Number(row?.quota_hebdomadaire),ordre:Number(row?.ordre)||0}));
    const cleanWeights=weights.map(row=>({specialite:row?.specialite,poids:Number(row?.poids)}));
    if(cleanQuotas.some(row=>typeof row.cible!=="string"||typeof row.libelle!=="string"||!Number.isFinite(row.quota)||row.quota<0||row.quota>1000||!Number.isFinite(row.ordre))||
       cleanWeights.some(row=>typeof row.specialite!=="string"||!Number.isFinite(row.poids)||row.poids<0||row.poids>100))return json({error:"invalid_vm_override_values"},400,origin);
    await db.batch([
      db.prepare("DELETE FROM vm_quotas_cibles WHERE vm_id=?").bind(vmId),
      db.prepare("DELETE FROM vm_poids_specialite_visite WHERE vm_id=?").bind(vmId)
    ]);
    for(const row of cleanQuotas)await db.prepare("INSERT INTO vm_quotas_cibles(vm_id,cible,libelle,quota_hebdomadaire,ordre) VALUES(?,?,?,?,?)").bind(vmId,row.cible,row.libelle,row.quota,row.ordre).run();
    for(const row of cleanWeights)await db.prepare("INSERT INTO vm_poids_specialite_visite(vm_id,specialite,poids) VALUES(?,?,?)").bind(vmId,row.specialite,row.poids).run();
    return json({ok:true,quotas:cleanQuotas.length,poids:cleanWeights.length},200,origin);
  }
  if(action==="reset_vm_overrides"){
    const vmId=String(body.vm_id||"");
    const vm=await db.prepare("SELECT id FROM profiles WHERE id=? AND role='vm' LIMIT 1").bind(vmId).first();
    if(!vm)return json({error:"vm_not_found"},404,origin);
    await db.batch([
      db.prepare("DELETE FROM vm_quotas_cibles WHERE vm_id=?").bind(vmId),
      db.prepare("DELETE FROM vm_poids_specialite_visite WHERE vm_id=?").bind(vmId)
    ]);
    return json({ok:true},200,origin);
  }
  return json({error:"unknown_settings_action"},400,origin);
}

async function managementActivity(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({error:"session_invalid"},401,origin);
  if (!["admin","superviseur","superviseur_obs"].includes(session.role)) return json({error:"role_not_allowed"},403,origin);
  const db=env.PROVISIT_DB;
  try {
    let rows=[];
    if(session.role==="admin") {
      rows=(await db.prepare("SELECT id,actor_id,actor_name,action,entity_type,entity_label,created_at FROM activity_log ORDER BY created_at DESC LIMIT 500").all()).results||[];
    } else {
      const teams=await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(session.id).all();
      const teamIds=(teams.results||[]).map(x=>x.equipe_id).filter(Boolean);
      if(teamIds.length) {
        const marks=teamIds.map(()=>"?").join(",");
        rows=(await db.prepare(
          "SELECT a.id,a.actor_id,a.actor_name,a.action,a.entity_type,a.entity_label,a.created_at FROM activity_log a JOIN profiles p ON p.id=a.actor_id WHERE p.role='vm' AND p.equipe_id IN ("+marks+") ORDER BY a.created_at DESC LIMIT 500"
        ).bind(...teamIds).all()).results||[];
      }
    }
    return json({data:rows},200,origin);
  } catch(error) {
    console.error("MANAGEMENT_ACTIVITY_ERROR",error);
    return json({error:"activity_unavailable"},500,origin);
  }
}

async function managementDashboardProgress(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  if (!["admin","superviseur","superviseur_obs"].includes(session.role)) return json({ error: "role_not_allowed" }, 403, origin);
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Porto-Novo", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(new Date());
  const monday = new Date(today + "T00:00:00Z");
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const nextMonday = new Date(monday);
  nextMonday.setUTCDate(nextMonday.getUTCDate() + 7);
  const weekStart = monday.toISOString().slice(0,10);
  const nextWeekStart = nextMonday.toISOString().slice(0,10);
  const dayOffsets = { LUNDI:0, MARDI:1, MERCREDI:2, JEUDI:3, VENDREDI:4, SAMEDI:5 };
  const dayIndex = (new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7;
  const weekday = Object.keys(dayOffsets).find(key => dayOffsets[key] === dayIndex) || "LUNDI";
  const [profiles, teams, links, rows, realisedRows, threshold] = await Promise.all([
    env.PROVISIT_DB.prepare("SELECT id,full_name,equipe_id FROM profiles WHERE role='vm' AND actif=1 ORDER BY full_name").all(),
    env.PROVISIT_DB.prepare("SELECT id,nom FROM equipes ORDER BY nom").all(),
    ["superviseur","superviseur_obs"].includes(session.role)
      ? env.PROVISIT_DB.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(session.id).all()
      : Promise.resolve({ results: [] }),
    env.PROVISIT_DB.prepare(
      `SELECT ph.vm_id, pl.id AS line_id
       FROM programme_lignes pl
       JOIN programmes_hebdomadaires ph ON ph.id=pl.programme_id
       LEFT JOIN programme_jours_validation pj ON pj.programme_id=ph.id AND pj.jour=pl.jour
       WHERE ph.semaine_debut=? AND pl.jour=?
         AND (ph.statut IN ('VALIDE','VERROUILLE') OR pj.statut='VALIDE')`
    ).bind(weekStart,weekday).all(),
    env.PROVISIT_DB.prepare(
      "SELECT vm_id,SUM(CASE WHEN programme_ligne_id IS NOT NULL THEN 1 ELSE 0 END) AS realisees, SUM(CASE WHEN programme_ligne_id IS NULL THEN 1 ELSE 0 END) AS hors_programme FROM visites WHERE jour=? AND statut='REALISEE' GROUP BY vm_id"
    ).bind(today).all(),
    env.PROVISIT_DB.prepare("SELECT value FROM parametres WHERE key='seuil_conformite_journaliere_pourcentage' LIMIT 1").first()
  ]);
  const visibleTeams = new Set((links.results || []).map(row => row.equipe_id));
  const visibleProfiles = (profiles.results || []).filter(row =>
    session.role === "admin" || (row.equipe_id && visibleTeams.has(row.equipe_id))
  );
  const teamNames = new Map((teams.results || []).map(row => [row.id,row.nom]));
  const counts = new Map();
  for (const row of rows.results || []) {
    const current = counts.get(row.vm_id) || { prevues:0, realisees:0 };
    current.prevues++;
    counts.set(row.vm_id,current);
  }
  // Les visites réalisées sont comptées depuis la table de vérité visites,
  // indépendamment du rattachement à une ligne de planning.
  const realisedByVm = new Map((realisedRows.results || []).map(row => [row.vm_id, { programme: Number(row.realisees || 0), horsProgramme: Number(row.hors_programme || 0) }]));
  let limit = threshold?.value ?? 80;
  try { limit = JSON.parse(limit); } catch {}
  const progress = visibleProfiles.map(profile => {
    const count = counts.get(profile.id) || { prevues:0, realisees:0 };
    const realised = realisedByVm.get(profile.id) || { programme: 0, horsProgramme: 0 };
    count.realisees = realised.programme;
    count.hors_programme = realised.horsProgramme;
    const fawaz = profile.id === "e86efe52-ed01-4d04-8eec-e539fd1e4b30";
    const rate = fawaz ? Math.min(count.realisees,12)/12 : (count.prevues ? count.realisees/count.prevues : null);
    return {
      vm_id: profile.id, full_name: profile.full_name,
      equipe: profile.equipe_id ? teamNames.get(profile.equipe_id) || null : null,
      equipe_id: profile.equipe_id,
      prevues: count.prevues, realisees: count.realisees, realisees_hors_programme: count.hors_programme,
      conforme: count.prevues ? rate >= Number(limit)/100 : null
    };
  });
  const visibleTeamsList = (teams.results || []).filter(row => session.role === "admin" || visibleTeams.has(row.id));
  return json({ date: today, semaine_debut: weekStart, prochaine_semaine: nextWeekStart, progress, equipes: visibleTeamsList },200,origin);
}

async function managementPortfolio(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  if (!["superviseur", "admin"].includes(session.role)) return json({ error: "role_not_allowed" }, 403, origin);
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Porto-Novo", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(new Date());
  const [clients, visits] = await Promise.all([
    env.PROVISIT_DB.prepare(
      `SELECT c.id, c.nom, c.centre, c.specialite, c.potentiel, c.secteur
       FROM portefeuille_superviseurs ps
       JOIN clients c ON c.id = ps.client_id
       WHERE ps.superviseur_id = ? AND c.actif = 1
       ORDER BY c.nom`
    ).bind(session.id).all(),
    env.PROVISIT_DB.prepare(
      "SELECT COUNT(*) AS count FROM visites WHERE vm_id = ? AND jour = ? AND statut = 'REALISEE'"
    ).bind(session.id, today).first()
  ]);
  return json({ data: clients.results || [], visites: Number(visits?.count || 0), date: today }, 200, origin);
}

async function vmEligibleClients(request, env, origin) {
  const auth = await requireVm(request, env);
  if (auth.error) return auth.error;
  const week = new URL(request.url).searchParams.get("week");
  if (!validIsoDate(week)) return json({ error: "invalid_week" }, 400, origin);
  const profile = auth.session;
  const [portfolio, derogation, programme] = await Promise.all([
    env.PROVISIT_DB.prepare("SELECT client_id FROM portefeuille WHERE vm_id = ?").bind(profile.id).all(),
    env.PROVISIT_DB.prepare(
      "SELECT lever_zone FROM derogations_planning WHERE semaine_debut = ? AND actif = 1 AND (vm_id = ? OR (vm_id IS NULL AND equipe_id = ?)) ORDER BY CASE WHEN vm_id = ? THEN 0 ELSE 1 END LIMIT 1"
    ).bind(week, profile.id, profile.equipe_id || "", profile.id).first(),
    env.PROVISIT_DB.prepare(
      "SELECT mode_pharmacie_uniquement FROM programmes_hebdomadaires WHERE vm_id = ? AND semaine_debut = ? LIMIT 1"
    ).bind(profile.id, week).first()
  ]);
  const portfolioIds = (portfolio.results || []).map(row => row.client_id);
  const idSet = new Set(portfolioIds);
  const zoneLibre = Boolean(derogation?.lever_zone);
  const pharmacyOnly = Boolean(programme?.mode_pharmacie_uniquement);
  const specialTeams = [
    "d8e7f5d2-0d77-4c0b-8a01-000000000002",
    "1674d861-cd10-428e-a430-cfb6790faf62",
    "2aed270e-2542-4efc-a069-08644a23a74c"
  ];
  const allSectors = specialTeams.includes(profile.equipe_id) ||
    profile.id === "e86efe52-ed01-4d04-8eec-e539fd1e4b30" ||
    profile.id === "96388406-e88e-4146-a372-1df07481c8e4";
  const clauses = ["actif = 1"];
  const params = [];
  if (!zoneLibre || pharmacyOnly) {
    if (!portfolioIds.length) return json({ data: [], portefeuille_ids: [] }, 200, origin);
    clauses.push("id IN (" + portfolioIds.map(() => "?").join(",") + ")");
    params.push(...portfolioIds);
  }
  if (pharmacyOnly) clauses.push("specialite = 'PHARMACIE'");
  else if (!allSectors && !zoneLibre && profile.secteur) {
    clauses.push("secteur = ?");
    params.push(profile.secteur);
  }
  const rows = await env.PROVISIT_DB.prepare(
    "SELECT id, nom, centre, specialite, potentiel, secteur, actif, frequence_visite_mensuelle FROM clients WHERE " + clauses.join(" AND ") + " ORDER BY nom"
  ).bind(...params).all();
  const data = (rows.results || []).filter(row => row.potentiel !== "G+" || idSet.has(row.id));
  return json({ data, portefeuille_ids: portfolioIds }, 200, origin);
}


async function vmClientDetail(request,env,origin,clientId){
 const session=await authenticatedSession(request,env);
 if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
 if(session.role!=="vm")return json({error:"role_not_allowed"},403,origin);
 if(!clientId||clientId.length>128)return json({error:"invalid_client_id"},400,origin);
 const db=env.PROVISIT_DB;
 const client=await db.prepare("SELECT c.* FROM clients c JOIN portefeuille pf ON pf.client_id=c.id WHERE c.id=? AND pf.vm_id=? AND c.actif=1 LIMIT 1").bind(clientId,session.id).first();
 if(!client)return json({error:"client_not_found"},404,origin);
 const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Porto-Novo",year:"numeric",month:"2-digit"}).formatToParts(new Date());
 const year=parts.find(x=>x.type==="year")?.value,month=parts.find(x=>x.type==="month")?.value;
 const monthStart=year+"-"+month+"-01";
 const [monthCount,lastVisit,visits,justification]=await Promise.all([
  db.prepare("SELECT COUNT(*) AS total FROM visites WHERE client_id=? AND vm_id=? AND statut='REALISEE' AND jour>=?").bind(clientId,session.id,monthStart).first(),
  db.prepare("SELECT MAX(jour) AS derniere FROM visites WHERE client_id=? AND vm_id=? AND statut='REALISEE'").bind(clientId,session.id).first(),
  db.prepare("SELECT * FROM visites WHERE client_id=? AND vm_id=? ORDER BY jour DESC,horodatage DESC LIMIT 20").bind(clientId,session.id).all(),
  db.prepare("SELECT * FROM justifications_frequence WHERE client_id=? AND vm_id=? AND mois=? LIMIT 1").bind(clientId,session.id,monthStart).first()
 ]);
 const count=Number(monthCount?.total||0),target=Number(client.frequence_visite_mensuelle||0);
 return json({client,freq:{client_id:clientId,visites_mois_courant:count,frequence_visite_mensuelle:target,frequence_respectee:target===0||count>=target,derniere_visite:lastVisit?.derniere||null,prochaine_visite_due:null},visites:visits.results||[],justification:justification||null,mois:monthStart},200,origin);
}
async function saveVmClientJustification(request,env,origin,clientId){
 const session=await authenticatedSession(request,env);
 if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
 if(session.role!=="vm")return json({error:"role_not_allowed"},403,origin);
 const body=await requestJson(request),value=typeof body?.justification==="string"?body.justification.trim().slice(0,5000):"";
 if(!clientId||!value)return json({error:"invalid_justification"},400,origin);
 const client=await env.PROVISIT_DB.prepare("SELECT c.id FROM clients c JOIN portefeuille pf ON pf.client_id=c.id WHERE c.id=? AND pf.vm_id=? AND c.actif=1 LIMIT 1").bind(clientId,session.id).first();
 if(!client)return json({error:"client_not_found"},404,origin);
 const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Porto-Novo",year:"numeric",month:"2-digit"}).formatToParts(new Date());
 const month=new Date(Date.UTC(Number(parts.find(x=>x.type==="year")?.value),Number(parts.find(x=>x.type==="month")?.value)-1,1)).toISOString().slice(0,10);
 const existing=await env.PROVISIT_DB.prepare("SELECT id FROM justifications_frequence WHERE client_id=? AND vm_id=? AND mois=? LIMIT 1").bind(clientId,session.id,month).first();
 const now=new Date().toISOString();
 if(existing)await env.PROVISIT_DB.prepare("UPDATE justifications_frequence SET justification=?,updated_at=? WHERE id=?").bind(value,now,existing.id).run();
 else await env.PROVISIT_DB.prepare("INSERT INTO justifications_frequence(id,client_id,vm_id,mois,justification,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").bind(crypto.randomUUID(),clientId,session.id,month,value,now,now).run();
 const saved=await env.PROVISIT_DB.prepare("SELECT * FROM justifications_frequence WHERE client_id=? AND vm_id=? AND mois=? LIMIT 1").bind(clientId,session.id,month).first();
 return json({justification:saved},200,origin);
}


async function managementAnimation(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 if(!["admin","superviseur","superviseur_obs"].includes(s.role))return json({error:"role_not_allowed"},403,origin);
 const db=env.PROVISIT_DB;
 const teams=s.role==="admin"?[]:(await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(s.id).all()).results||[];
 const teamIds=teams.map(x=>x.equipe_id);
 if(request.method==="GET"){
  const [eq,vm,act]=await Promise.all([
   db.prepare("SELECT id,nom,actif,created_at FROM equipes ORDER BY nom").all(),
   db.prepare("SELECT id,full_name,role,equipe_id,actif FROM profiles WHERE role='vm' ORDER BY full_name").all(),
   db.prepare("SELECT a.*,p.full_name AS vm_name FROM activites_animation a LEFT JOIN profiles p ON p.id=a.vm_id ORDER BY a.jour DESC,a.created_at DESC LIMIT 300").all()
  ]);
  const visible=(act.results||[]).filter(a=>s.role==="admin"||teamIds.includes(a.equipe_id));
  return json({equipes:(eq.results||[]).filter(e=>s.role==="admin"||teamIds.includes(e.id)),vms:(vm.results||[]).filter(v=>s.role==="admin"||teamIds.includes(v.equipe_id)),activites:visible,supervisedIds:teamIds},200,origin);
 }
 if(request.method==="POST"){
  const b=await requestJson(request),type=String(b?.type||""),team=String(b?.equipe_id||""),vmId=typeof b?.vm_id==="string"?b.vm_id:null;
  const types=["POINT_QUOTIDIEN","REUNION_LUNDI","REUNION_MERCREDI","CHALLENGE","FORMATION_CONTINUE","COACHING_TERRAIN","ARGUMENTAIRE_VM"];
  if(!types.includes(type)||!team)return json({error:"invalid_activity"},400,origin);
  if(s.role!=="admin"&&!teamIds.includes(team))return json({error:"team_forbidden"},403,origin);
  if(type==="COACHING_TERRAIN"||type==="ARGUMENTAIRE_VM"){
   if(!vmId)return json({error:"vm_required"},400,origin);
   const vm=await db.prepare("SELECT id FROM profiles WHERE id=? AND role='vm' AND equipe_id=? AND actif=1").bind(vmId,team).first();
   if(!vm)return json({error:"vm_not_in_team"},400,origin);
  }
  const day=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Porto-Novo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()),id=crypto.randomUUID(),now=new Date().toISOString();
  await db.prepare("INSERT INTO activites_animation(id,superviseur_id,equipe_id,vm_id,type,jour,notes,created_at) VALUES(?,?,?,?,?,?,?,?)").bind(id,s.id,team,vmId,type,day,typeof b.notes==="string"?b.notes.slice(0,5000):null,now).run();
  return json({ok:true,id},201,origin);
 }
 return json({error:"method_not_allowed"},405,origin);
}

async function managementForums(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 if(s.role!=="admin")return json({error:"role_not_allowed"},403,origin);
 const db=env.PROVISIT_DB;
 if(request.method==="GET"){
  const [forums,people,parts]=await Promise.all([
   db.prepare("SELECT id,nom,type,created_at FROM conversations WHERE type IN ('GROUPE','FORUM','EQUIPE','FORUM_MANAGER') ORDER BY created_at DESC").all(),
   db.prepare("SELECT id,full_name,role,avatar_url,actif FROM profiles WHERE actif=1 ORDER BY full_name").all(),
   db.prepare("SELECT conversation_id,profile_id FROM conversation_participants").all()
  ]);
  const members=new Map();for(const p of parts.results||[]){const a=members.get(p.conversation_id)||[];a.push({profile_id:p.profile_id});members.set(p.conversation_id,a);}
  return json({forums:(forums.results||[]).map(f=>({...f,conversation_participants:members.get(f.id)||[]})),people:people.results||[]},200,origin);
 }
 const b=await requestJson(request),action=String(b?.action||"");
 if(request.method==="POST"&&action==="create"){
  const name=String(b.nom||"").trim();if(!name||name.length>160)return json({error:"invalid_name"},400,origin);
  const id=crypto.randomUUID(),now=new Date().toISOString();
  await db.prepare("INSERT INTO conversations(id,nom,type,created_by,created_at) VALUES(?,?,'GROUPE',?,?)").bind(id,name,s.id,now).run();
  return json({id},201,origin);
 }
 if(request.method==="PATCH"&&action==="rename"){
  const id=String(b.id||""),name=String(b.nom||"").trim();if(!id||!name||name.length>160)return json({error:"invalid_forum"},400,origin);
  const r=await db.prepare("UPDATE conversations SET nom=? WHERE id=? AND type IN ('GROUPE','FORUM','EQUIPE','FORUM_MANAGER')").bind(name,id).run();
  return r.meta?.changes?json({ok:true},200,origin):json({error:"forum_not_found"},404,origin);
 }
 if(request.method==="POST"&&action==="member"){
  const id=String(b.conversation_id||""),person=String(b.profile_id||"");
  const conv=await db.prepare("SELECT id FROM conversations WHERE id=? AND type IN ('GROUPE','FORUM','EQUIPE','FORUM_MANAGER')").bind(id).first();
  const p=await db.prepare("SELECT id FROM profiles WHERE id=? AND actif=1").bind(person).first();
  if(!conv||!p)return json({error:"invalid_member"},400,origin);
  await db.prepare("INSERT OR IGNORE INTO conversation_participants(conversation_id,profile_id,joined_at) VALUES(?,?,?)").bind(id,person,new Date().toISOString()).run();
  return json({ok:true},200,origin);
 }
 if(request.method==="DELETE"&&action==="member"){
  await db.prepare("DELETE FROM conversation_participants WHERE conversation_id=? AND profile_id=?").bind(String(b.conversation_id||""),String(b.profile_id||"")).run();
  return json({ok:true},200,origin);
 }
 if(request.method==="DELETE"&&action==="delete"){
  const id=String(b.id||"");if(!id)return json({error:"invalid_forum"},400,origin);
  const conv=await db.prepare("SELECT id FROM conversations WHERE id=? AND type IN ('GROUPE','FORUM','EQUIPE','FORUM_MANAGER')").bind(id).first();
  if(!conv)return json({error:"forum_not_found"},404,origin);
  await db.batch([
   db.prepare("DELETE FROM message_lectures WHERE message_id IN (SELECT id FROM messages WHERE conversation_id=?)").bind(id),
   db.prepare("DELETE FROM messages WHERE conversation_id=?").bind(id),
   db.prepare("DELETE FROM conversation_participants WHERE conversation_id=?").bind(id),
   db.prepare("DELETE FROM appels_programmes WHERE conversation_id=?").bind(id),
   db.prepare("DELETE FROM conversations WHERE id=?").bind(id)
  ]);
  return json({ok:true},200,origin);
 }
 return json({error:"unknown_forum_action"},400,origin);
}

async function managementWeeklyActivityReports(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 if(!["admin","superviseur","superviseur_obs"].includes(s.role))return json({error:"role_not_allowed"},403,origin);
 const db=env.PROVISIT_DB;
 const teamIds=s.role==="admin"?[]:((await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(s.id).all()).results||[]).map(x=>x.equipe_id);
 if(request.method==="GET"){
  if(s.role==="superviseur")return json({vms:[],rapports:[],supervisedIds:teamIds},200,origin);
  const [vms,rows]=await Promise.all([
   db.prepare("SELECT id,full_name,equipe_id FROM profiles WHERE role='vm' AND actif=1 ORDER BY full_name").all(),
   db.prepare("SELECT * FROM rapports_activite_hebdomadaires ORDER BY semaine_debut DESC LIMIT 300").all()
  ]);
  const allowed=new Set((vms.results||[]).filter(v=>s.role==="admin"||teamIds.includes(v.equipe_id)).map(v=>v.id));
  return json({vms:(vms.results||[]).filter(v=>allowed.has(v.id)),rapports:(rows.results||[]).filter(r=>s.role==="admin"||allowed.has(r.vm_id)),supervisedIds:teamIds},200,origin);
 }
 if(request.method==="POST"){
  const b=await requestJson(request),vmId=String(b.vm_id||""),week=String(b.semaine_debut||"");
  if(!vmId||!/^\d{4}-\d{2}-\d{2}$/.test(week))return json({error:"invalid_report"},400,origin);
  const vm=await db.prepare("SELECT id,equipe_id FROM profiles WHERE id=? AND role='vm' AND actif=1").bind(vmId).first();
  if(!vm||(s.role!=="admin"&&!teamIds.includes(vm.equipe_id)))return json({error:"vm_forbidden"},403,origin);
  const existing=await db.prepare("SELECT id FROM rapports_activite_hebdomadaires WHERE vm_id=? AND semaine_debut=? LIMIT 1").bind(vmId,week).first();
  const now=new Date().toISOString(),fields=[String(b.points_forts||"").slice(0,8000),String(b.points_faibles||"").slice(0,8000),String(b.commandes_obtenues||"").slice(0,8000),String(b.commandes_negociation||"").slice(0,8000),String(b.objectifs_semaine_suivante||"").slice(0,8000),String(b.commentaires||"").slice(0,8000)];
  if(existing)await db.prepare("UPDATE rapports_activite_hebdomadaires SET points_forts=?,points_faibles=?,commandes_obtenues=?,commandes_negociation=?,objectifs_semaine_prochaine=?,commentaires=?,updated_at=? WHERE id=?").bind(...fields,now,existing.id).run();
  else await db.prepare("INSERT INTO rapports_activite_hebdomadaires(id,superviseur_id,equipe_id,semaine_debut,vm_id,points_forts,points_faibles,commandes_obtenues,commandes_negociation,objectifs_semaine_prochaine,commentaires,couverture_prevue,couverture_realisee,taux_couverture,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,0,0,0,?,?)").bind(crypto.randomUUID(),s.id,vm.equipe_id,week,vmId,...fields,now,now).run();
  return json({ok:true},200,origin);
 }
 return json({error:"method_not_allowed"},405,origin);
}


async function managementMonthlyCoverage(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 if(!["admin","superviseur","superviseur_obs"].includes(s.role))return json({error:"role_not_allowed"},403,origin);
 const month=String(new URL(request.url).searchParams.get("month")||"");
 if(!/^\d{4}-\d{2}$/.test(month))return json({error:"invalid_month"},400,origin);
 const start=month+"-01",end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10);
 const db=env.PROVISIT_DB;
 const teamRows=s.role==="admin"?{results:[]} : await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(s.id).all();
 const teamIds=(teamRows.results||[]).map(x=>x.equipe_id);
 const [vms,teams,daily,portfolio,visits,lines,approvals,guards]=await Promise.all([
  db.prepare("SELECT id,full_name,equipe_id FROM profiles WHERE role='vm' AND actif=1 ORDER BY full_name").all(),
  db.prepare("SELECT id,nom FROM equipes ORDER BY nom").all(),
  db.prepare(`SELECT ph.vm_id,date(ph.semaine_debut,CASE pl.jour WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days' ELSE '+0 days' END) AS jour,COUNT(*) AS visites_prevues,SUM(CASE WHEN v.statut='REALISEE' THEN 1 ELSE 0 END) AS visites_realisees,CASE WHEN COUNT(*)=0 THEN 0 ELSE SUM(CASE WHEN v.statut='REALISEE' THEN 1 ELSE 0 END)*1.0/COUNT(*) END AS taux_realisation FROM programme_lignes pl JOIN programmes_hebdomadaires ph ON ph.id=pl.programme_id LEFT JOIN visites v ON v.programme_ligne_id=pl.id AND v.vm_id=ph.vm_id LEFT JOIN programme_jours_validation pj ON pj.programme_id=ph.id AND pj.jour=pl.jour WHERE date(ph.semaine_debut,CASE pl.jour WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days' ELSE '+0 days' END) BETWEEN ? AND ? AND (ph.statut IN ('VALIDE','VERROUILLE') OR pj.statut='VALIDE') GROUP BY ph.vm_id,jour`).bind(start,end).all(),
  db.prepare("SELECT p.vm_id,p.client_id,c.actif,c.specialite,c.categorie FROM portefeuille p JOIN clients c ON c.id=p.client_id WHERE c.actif=1").all(),
  db.prepare("SELECT v.id,v.vm_id,v.client_id,v.jour,v.statut,v.hors_programme,v.programme_ligne_id,c.specialite,c.categorie FROM visites v LEFT JOIN clients c ON c.id=v.client_id WHERE v.jour BETWEEN ? AND ?").bind(start,end).all(),
  db.prepare(`SELECT ph.vm_id,pl.programme_id,pl.jour,date(ph.semaine_debut,CASE pl.jour WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days' ELSE '+0 days' END) AS date_visite,c.specialite,ph.statut AS programme_statut,v.statut AS statut_reel FROM programme_lignes pl JOIN programmes_hebdomadaires ph ON ph.id=pl.programme_id LEFT JOIN clients c ON c.id=pl.client_id LEFT JOIN visites v ON v.programme_ligne_id=pl.id AND v.vm_id=ph.vm_id WHERE date(ph.semaine_debut,CASE pl.jour WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days' ELSE '+0 days' END) BETWEEN ? AND ?`).bind(start,end).all(),
  db.prepare("SELECT programme_id,jour,statut FROM programme_jours_validation WHERE statut='VALIDE'").all(),
  db.prepare("SELECT vm_id,jour,statut FROM gardes WHERE jour BETWEEN ? AND ? AND statut='TERMINEE'").bind(start,end).all()
 ]);
 const visible=new Set((vms.results||[]).filter(v=>s.role==="admin"||teamIds.includes(v.equipe_id)).map(v=>v.id));
 const scope=a=>(a||[]).filter(x=>visible.has(x.vm_id));
 return json({
  teamRows:{data:teamRows.results||[]},
  vmsRes:{data:(vms.results||[]).filter(v=>visible.has(v.id))},
  teamsRes:{data:teams.results||[]},
  dailyRes:{data:scope(daily.results)},
  portfolioRes:{data:scope(portfolio.results).map(x=>({vm_id:x.vm_id,client_id:x.client_id,clients:{actif:!!x.actif,specialite:x.specialite,categorie:x.categorie}}))},
  visitsRes:{data:scope(visits.results).map(x=>({...x,clients:{specialite:x.specialite,categorie:x.categorie}}))},
  linesRes:{data:scope(lines.results)},
  approvalsRes:{data:approvals.results||[]},
  guardsRes:{data:scope(guards.results)}
 },200,origin);
}


async function managementClientFrequency(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 if(!["admin","superviseur","superviseur_obs"].includes(s.role))return json({error:"role_not_allowed"},403,origin);
 const db=env.PROVISIT_DB;
 const teamIds=s.role==="admin"?[]:((await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(s.id).all()).results||[]).map(x=>x.equipe_id);
 const now=new Date(),parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Porto-Novo",year:"numeric",month:"2-digit"}).formatToParts(now);
 const year=parts.find(x=>x.type==="year").value,month=parts.find(x=>x.type==="month").value,monthStart=year+"-"+month+"-01";
 const rows=await db.prepare(`SELECT pl.client_id,ph.vm_id,c.nom AS client_nom,p.full_name AS vm_nom,? AS mois,COUNT(*) AS nb_programmations_mois,c.frequence_visite_mensuelle,CASE WHEN COUNT(*)>c.frequence_visite_mensuelle THEN 'DÉPASSEMENT' ELSE 'À SURVEILLER' END AS niveau FROM programme_lignes pl JOIN programmes_hebdomadaires ph ON ph.id=pl.programme_id JOIN clients c ON c.id=pl.client_id JOIN profiles p ON p.id=ph.vm_id LEFT JOIN programme_jours_validation pj ON pj.programme_id=ph.id AND pj.jour=pl.jour WHERE date(ph.semaine_debut,CASE pl.jour WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days' ELSE '+0 days' END)>=? AND date(ph.semaine_debut,CASE pl.jour WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days' ELSE '+0 days' END)<date(?,'+1 month') AND (ph.statut IN ('VALIDE','VERROUILLE') OR pj.statut='VALIDE') AND c.frequence_visite_mensuelle>0 GROUP BY pl.client_id,ph.vm_id HAVING COUNT(*)>c.frequence_visite_mensuelle ORDER BY nb_programmations_mois DESC,c.nom`).bind(monthStart,monthStart,monthStart).all();
 const data=(rows.results||[]).filter(r=>s.role==="admin"||teamIds.includes((r.vm_id && (r.vm_equipe_id||""))));
 if(s.role==="admin")return json({data:rows.results||[]},200,origin);
 const scoped=await db.prepare("SELECT id FROM profiles WHERE role='vm' AND equipe_id IN ("+(teamIds.length?teamIds.map(()=>"?").join(","):"NULL")+")").bind(...teamIds).all();
 const ids=new Set((scoped.results||[]).map(x=>x.id));
 return json({data:(rows.results||[]).filter(r=>ids.has(r.vm_id))},200,origin);
}


async function managementAnimationIndicators(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 if(s.role!=="admin")return json({error:"role_not_allowed"},403,origin);
 const days=Math.min(90,Math.max(1,Number(new URL(request.url).searchParams.get("days")||30)));
 const now=new Date(),since=new Date(now.getTime()-days*86400000).toISOString();
 const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Porto-Novo",year:"numeric",month:"2-digit"}).formatToParts(now);
 const monthStart=parts.find(x=>x.type==="year").value+"-"+parts.find(x=>x.type==="month").value+"-01";
 const db=env.PROVISIT_DB;
 const [supers,teams,duo,duoMonth,reporting,plans,programmes,activities]=await Promise.all([
  db.prepare("SELECT id,full_name FROM profiles WHERE role='superviseur' AND actif=1 ORDER BY full_name").all(),
  db.prepare("SELECT se.superviseur_id,e.nom FROM superviseur_equipes se JOIN equipes e ON e.id=se.equipe_id").all(),
  db.prepare("SELECT superviseur_id,COUNT(*) AS n FROM rapports_duo WHERE created_at>=? GROUP BY superviseur_id").bind(since).all(),
  db.prepare("SELECT superviseur_id,COUNT(*) AS n FROM rapports_duo WHERE jour>=? GROUP BY superviseur_id").bind(monthStart).all(),
  db.prepare("SELECT visa_superviseur_id AS id,COUNT(*) AS n FROM reporting_hebdomadaire WHERE visa_horodatage>=? AND visa_superviseur_id IS NOT NULL GROUP BY visa_superviseur_id").bind(since).all(),
  db.prepare("SELECT superviseur_id,COUNT(*) AS n FROM plans_activites_mensuels WHERE soumis_at>=? GROUP BY superviseur_id").bind(since).all(),
  db.prepare("SELECT valide_par AS id,COUNT(*) AS n FROM programmes_hebdomadaires WHERE valide_at>=? AND valide_par IS NOT NULL GROUP BY valide_par").bind(since).all(),
  db.prepare("SELECT superviseur_id,type,COUNT(*) AS n FROM activites_animation WHERE created_at>=? GROUP BY superviseur_id,type").bind(since).all()
 ]);
 const map=rows=>new Map((rows.results||[]).map(x=>[x.id||x.superviseur_id,Number(x.n||0)]));
 const duoMap=map(duo),monthMap=map(duoMonth),reportMap=map(reporting),planMap=map(plans),programmeMap=map(programmes);
 const teamMap=new Map();for(const t of teams.results||[]){const a=teamMap.get(t.superviseur_id)||[];a.push(t.nom);teamMap.set(t.superviseur_id,a);}
 const activityMap=new Map();for(const a of activities.results||[]){const m=activityMap.get(a.superviseur_id)||{};m[a.type]=Number(a.n||0);activityMap.set(a.superviseur_id,m);}
 const rows=(supers.results||[]).map(p=>{const a=activityMap.get(p.id)||{};return{superviseur_id:p.id,full_name:p.full_name,equipes:teamMap.get(p.id)||[],nb_duo:duoMap.get(p.id)||0,nb_duo_mois:monthMap.get(p.id)||0,nb_reporting_vise:reportMap.get(p.id)||0,nb_plans_soumis:planMap.get(p.id)||0,nb_programmes_suivis:programmeMap.get(p.id)||0,nb_points_quotidiens:a.POINT_QUOTIDIEN||0,nb_reunions:(a.REUNION_LUNDI||0)+(a.REUNION_MERCREDI||0),nb_challenges:a.CHALLENGE||0,nb_formations:a.FORMATION_CONTINUE||0,nb_coaching:a.COACHING_TERRAIN||0,nb_argumentaires:a.ARGUMENTAIRE_VM||0};});
 return json({data:rows,days},200,origin);
}


async function managementMonthlyGoals(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 if(s.role!=="admin")return json({error:"role_not_allowed"},403,origin);
 const db=env.PROVISIT_DB,url=new URL(request.url);
 if(request.method==="GET"){
  const lab=url.searchParams.get("lab")||"",from=url.searchParams.get("from")||"",to=url.searchParams.get("to")||"";
  if(!/^\d{4}-\d{2}$/.test(from)||!/^\d{4}-\d{2}$/.test(to)||from>to)return json({error:"invalid_month_range"},400,origin);
  const start=from+"-01",end=new Date(Date.UTC(Number(to.slice(0,4)),Number(to.slice(5,7)),1));end.setUTCMonth(end.getUTCMonth()+1);
  const endDate=end.toISOString().slice(0,10);
  const [labs,products]=await Promise.all([
   db.prepare("SELECT id,nom FROM laboratoires ORDER BY nom").all(),
   db.prepare("SELECT pp.produit_id AS id,p.nom,pp.pght FROM produits_pilotage pp JOIN produits p ON p.id=pp.produit_id WHERE pp.laboratoire_id=? ORDER BY p.nom").bind(lab).all()
  ]);
  const ids=(products.results||[]).map(x=>x.id);if(!ids.length)return json({labs:labs.results||[],products:[],objectives:[],sales:[]},200,origin);
  const marks=ids.map(()=>"?").join(",");
  const [objectives,sales]=await Promise.all([
   db.prepare("SELECT produit_id,mois,objectif_quantite FROM objectifs_mensuels_produits WHERE produit_id IN ("+marks+") AND mois>=? AND mois<?").bind(...ids,start,endDate).all(),
   db.prepare("SELECT produit_id,semaine_debut,quantite FROM ventes_hebdomadaires WHERE produit_id IN ("+marks+") AND semaine_debut>=? AND semaine_debut<?").bind(...ids,start,endDate).all()
  ]);
  return json({labs:labs.results||[],products:products.results||[],objectives:objectives.results||[],sales:sales.results||[]},200,origin);
 }
 const b=await requestJson(request),productId=String(b?.produit_id||""),month=String(b?.mois||"");
 if(!productId||!/^\d{4}-\d{2}-01$/.test(month))return json({error:"invalid_goal"},400,origin);
 if(request.method==="DELETE"){
  await db.prepare("DELETE FROM objectifs_mensuels_produits WHERE produit_id=? AND mois=?").bind(productId,month).run();
  return json({ok:true},200,origin);
 }
 const value=Number(b.objectif_quantite);if(!Number.isFinite(value)||value<0||value>100000000)return json({error:"invalid_goal_value"},400,origin);
 const product=await db.prepare("SELECT produit_id FROM produits_pilotage WHERE produit_id=?").bind(productId).first();
 if(!product)return json({error:"product_not_found"},404,origin);
 const existing=await db.prepare("SELECT id FROM objectifs_mensuels_produits WHERE produit_id=? AND mois=? LIMIT 1").bind(productId,month).first();
 const now=new Date().toISOString();
 if(existing)await db.prepare("UPDATE objectifs_mensuels_produits SET objectif_quantite=?,updated_at=? WHERE id=?").bind(value,now,existing.id).run();
 else await db.prepare("INSERT INTO objectifs_mensuels_produits(id,produit_id,mois,objectif_quantite,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").bind(crypto.randomUUID(),productId,month,value,s.id,now,now).run();
 return json({ok:true},200,origin);
}


async function managementPortfolioImport(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 if(s.role!=="admin")return json({error:"role_not_allowed"},403,origin);
 const db=env.PROVISIT_DB;
 if(request.method==="GET"){
  const vms=await db.prepare("SELECT id,email,full_name FROM profiles WHERE role='vm' AND actif=1 ORDER BY full_name").all();
  return json({vms:vms.results||[]},200,origin);
 }
 const b=await requestJson(request),rows=Array.isArray(b?.rows)?b.rows:[];
 if(!rows.length||rows.length>2000)return json({error:"invalid_import_rows"},400,origin);
 const vmRows=(await db.prepare("SELECT id,email FROM profiles WHERE role='vm' AND actif=1 AND email IS NOT NULL").all()).results||[];
 const vmByEmail=new Map(vmRows.map(v=>[String(v.email).toLowerCase(),v.id]));
 const errors=Array.isArray(b.errors)?b.errors.slice(0,2000):[];
 const statements=[];let created=0;
 for(const row of rows){
  const nom=String(row?.nom||"").trim(),specialite=String(row?.specialite||"").trim(),potentiel=String(row?.potentiel||"").trim(),secteur=String(row?.secteur||"").trim();
  const frequency=row?.frequence===""||row?.frequence==null?0:Number(row.frequence);
  if(!nom||nom.length>200||!specialite||!potentiel||!secteur||!Number.isFinite(frequency)||frequency<0||frequency>31){errors.push(nom+": données client invalides");continue;}
  const id=crypto.randomUUID(),now=new Date().toISOString();
  const email=String(row.email_vm||"").trim().toLowerCase(),vmId=email?vmByEmail.get(email):null;
  statements.push(db.prepare("INSERT INTO clients(id,nom,centre,specialite,potentiel,categorie,secteur,jour_heure_habituel,contacts,observations,frequence_visite_mensuelle,actif,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?,?)").bind(id,nom,row.centre||null,specialite,potentiel,row.categorie||null,secteur,row.jour_heure||null,row.contacts||null,row.observations||null,frequency,now,now));
  if(email&&!vmId)errors.push(nom+": VM introuvable pour l'email "+email+" (client créé sans affectation)");
  if(vmId)statements.push(db.prepare("INSERT INTO portefeuille(client_id,vm_id) VALUES(?,?)").bind(id,vmId));
  created++;
 }
 if(statements.length)await db.batch(statements);
 const skipped=Array.isArray(b.skipped)?b.skipped.slice(0,2000):[];
 for(const row of skipped)errors.push(String(row.nom||"Ligne ignorée")+": "+(Array.isArray(row.erreurs)?row.erreurs.join(", "):"données invalides"));
 const now=new Date().toISOString();
 await db.prepare("INSERT INTO imports_portefeuille(id,uploaded_by,fichier_nom,nb_lignes,nb_erreurs,statut,details,created_at) VALUES(?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),s.id,String(b.fichier_nom||"Import").slice(0,255),rows.length+skipped.length,errors.length,errors.length?"TERMINE_AVEC_ERREURS":"TERMINE",JSON.stringify({erreurs:errors,lignes_ignorees:skipped}),now).run();
 return json({created,errors},200,origin);
}


async function managementSupervisorEvaluations(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 if(s.role!=="admin")return json({error:"role_not_allowed"},403,origin);
 const db=env.PROVISIT_DB,url=new URL(request.url),month=url.searchParams.get("month")||new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Porto-Novo",year:"numeric",month:"2-digit"}).format(new Date())+"-01";
 if(!/^\d{4}-\d{2}-01$/.test(month))return json({error:"invalid_month"},400,origin);
 const start=month,endDate=new Date(month+"T00:00:00Z");endDate.setUTCMonth(endDate.getUTCMonth()+1);const end=endDate.toISOString().slice(0,10);
 const weeks=new Set();for(let d=new Date(start+"T00:00:00Z");d<new Date(end+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+1)){const x=new Date(d);x.setUTCDate(x.getUTCDate()-((x.getUTCDay()+6)%7));weeks.add(x.toISOString().slice(0,10));}
 const [supers,vms,teamLinks,quotas,duos,quality,prospection,evaluations,sessions,weights]=await Promise.all([
  db.prepare("SELECT id,full_name FROM profiles WHERE role='superviseur' AND actif=1 ORDER BY full_name").all(),
  db.prepare("SELECT id,equipe_id FROM profiles WHERE role='vm' AND actif=1").all(),
  db.prepare("SELECT superviseur_id,equipe_id FROM superviseur_equipes").all(),
  db.prepare("SELECT superviseur_id,SUM(jours) AS vad_objectif FROM vad_duo_quotas_mensuels WHERE mois=? AND statut='VALIDE' GROUP BY superviseur_id").bind(start).all(),
  db.prepare("SELECT superviseur_id,COUNT(*) AS vad_realises FROM vad_duo_journaliers WHERE jour>=? AND jour<? AND statut='TERMINE' GROUP BY superviseur_id").bind(start,end).all(),
  db.prepare("SELECT superviseur_id,AVG((COALESCE(preparation_visite,0)+COALESCE(utilisation_argumentaire,0)+COALESCE(gestion_objections,0)+COALESCE(obtention_engagement,0)+COALESCE(posture_professionnelle,0)+COALESCE(presence_terrain,0))*100.0/30) AS qualite_duo_pct FROM rapports_duo WHERE jour>=? AND jour<? GROUP BY superviseur_id").bind(start,end).all(),
  db.prepare("SELECT se.superviseur_id,COUNT(DISTINCT pf.client_id) AS clients_total,COUNT(DISTINCT CASE WHEN c.updated_at>=? AND c.updated_at<? THEN pf.client_id END) AS clients_maj FROM superviseur_equipes se JOIN profiles vm ON vm.equipe_id=se.equipe_id AND vm.role='vm' AND vm.actif=1 JOIN portefeuille pf ON pf.vm_id=vm.id JOIN clients c ON c.id=pf.client_id AND c.actif=1 GROUP BY se.superviseur_id").bind(start,end).all(),
  db.prepare("SELECT * FROM evaluations_superviseurs_mensuelles WHERE mois=?").bind(start).all(),
  db.prepare("SELECT d.*,sp.full_name AS superviseur_nom,vm.full_name AS vm_nom FROM vad_duo_journaliers d LEFT JOIN profiles sp ON sp.id=d.superviseur_id LEFT JOIN profiles vm ON vm.id=d.vm_id WHERE d.jour>=? AND d.jour<? ORDER BY d.jour DESC").bind(start,end).all(),
  db.prepare("SELECT value FROM parametres WHERE key='evaluation_superviseurs_poids' LIMIT 1").first()
 ]);
 let w={vad:25,duo:25,prospection:20,staffs:15,reports:15};try{const v=JSON.parse(weights?.value||"{}");w={vad:Number(v.vad_quota??25),duo:Number(v.qualite_duo??25),prospection:Number(v.prospection??20),staffs:Number(v.staffs??15),reports:Number(v.rapports_mensuels??15)}}catch{}
 const map=rows=>new Map((rows.results||[]).map(x=>[x.superviseur_id,x]));
 const qMap=map(quotas),dMap=map(duos),qualMap=map(quality),prosMap=map(prospection),evalMap=map(evaluations);
 const teamsBySup=new Map();for(const t of teamLinks.results||[]){const a=teamsBySup.get(t.superviseur_id)||[];a.push(t.equipe_id);teamsBySup.set(t.superviseur_id,a);}
 const rows=(supers.results||[]).map(p=>{
  const teamIds=teamsBySup.get(p.id)||[],vmCount=(vms.results||[]).filter(v=>teamIds.includes(v.equipe_id)).length;
  const q=qMap.get(p.id)||{},d=dMap.get(p.id)||{},qu=qualMap.get(p.id)||{},pr=prosMap.get(p.id)||{},ev=evalMap.get(p.id)||{};
  const total=Number(pr.clients_total||0),updated=Number(pr.clients_maj||0),goal=Number(q.vad_objectif||0),done=Number(d.vad_realises||0);
  const vadPct=goal?Math.min(100,done/goal*100):0,duoPct=Number(qu.qualite_duo_pct||0),prosPct=total?updated/total*100:100;
  const staffs=Number(ev.staffs_realises||0),staffGoal=weeks.size*3,reportScore=Number(ev.rapport_mensuel_score||0);
  const score=vadPct*w.vad/100+duoPct*w.duo/100+prosPct*w.prospection/100+Math.min(100,staffs/Math.max(1,staffGoal)*100)*w.staffs/100+reportScore/5*100*w.reports/100;
  return{superviseur_id:p.id,full_name:p.full_name,mois:start,vm_count:vmCount,vad_objectif:goal,vad_realises:done,vad_quota_pct:vadPct,qualite_duo_pct:duoPct,clients_total:total,clients_maj:updated,prospection_pct:prosPct,staffs_realises:staffs,staffs_objectif:staffGoal,rapport_mensuel_score:reportScore,appreciation:ev.appreciation||null,recommandations:ev.recommandations||null,note_finale:Math.round(score*100)/100};
 });
 const sess=sessions.results||[],clientIds=[...new Set(sess.flatMap(x=>{try{return JSON.parse(x.medecins_vus_ids||"[]")}catch{return []}}))];
 let clients=[],visitRows=[];
 if(clientIds.length){
  const marks=clientIds.map(()=>"?").join(",");
  [clients,visitRows]=await Promise.all([
   db.prepare("SELECT id,nom,specialite,centre FROM clients WHERE id IN ("+marks+")").bind(...clientIds).all().then(x=>x.results||[]),
   db.prepare("SELECT v.id,v.vm_id,v.client_id,v.jour,v.latitude,v.longitude,v.horodatage,c.nom,c.centre FROM visites v LEFT JOIN clients c ON c.id=v.client_id WHERE v.jour>=? AND v.jour<? AND v.client_id IN ("+marks+") AND v.latitude IS NOT NULL AND v.longitude IS NOT NULL ORDER BY v.horodatage").bind(start,end,...clientIds).all().then(x=>x.results||[])
  ]);
 }
 const normalizedSessions=sess.map(x=>({...x,medecins_vus_ids:(()=>{try{return JSON.parse(x.medecins_vus_ids||"[]")}catch{return []}})(),supervisor:{full_name:x.superviseur_nom},vm:{full_name:x.vm_nom}}));
 if(request.method==="POST"){
  const b=await requestJson(request),supId=String(b.superviseur_id||"");
  if(!rows.some(x=>x.superviseur_id===supId))return json({error:"supervisor_not_found"},404,origin);
  const staffs=Math.max(0,Math.min(1000,Math.floor(Number(b.staffs_realises)||0))),score=Math.max(0,Math.min(5,Math.floor(Number(b.rapport_mensuel_score)||0)));
  const existing=await db.prepare("SELECT id FROM evaluations_superviseurs_mensuelles WHERE superviseur_id=? AND mois=? LIMIT 1").bind(supId,start).first();
  const now=new Date().toISOString(),app=String(b.appreciation||"").slice(0,5000)||null,reco=String(b.recommandations||"").slice(0,5000)||null;
  if(existing)await db.prepare("UPDATE evaluations_superviseurs_mensuelles SET staffs_realises=?,rapport_mensuel_score=?,appreciation=?,recommandations=?,evalue_par=?,evalue_at=?,updated_at=? WHERE id=?").bind(staffs,score,app,reco,s.id,now,now,existing.id).run();
  else await db.prepare("INSERT INTO evaluations_superviseurs_mensuelles(id,superviseur_id,mois,staffs_realises,rapport_mensuel_score,appreciation,recommandations,evalue_par,evalue_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),supId,start,staffs,score,app,reco,s.id,now,now,now).run();
  return json({ok:true},200,origin);
 }
 return json({evaluations:rows,sessions:normalizedSessions,clients,visitRows},200,origin);
}


async function managementSalesDashboard(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 if(s.role!=="admin")return json({error:"role_not_allowed"},403,origin);
 const db=env.PROVISIT_DB,url=new URL(request.url);
 if(request.method==="GET"){
  const lab=url.searchParams.get("lab")||"",week=url.searchParams.get("week")||"",month=url.searchParams.get("month")||"";
  if(!lab||!/^\d{4}-\d{2}-\d{2}$/.test(week)||!/^\d{4}-\d{2}-01$/.test(month))return json({error:"invalid_sales_dashboard_filter"},400,origin);
  const [labs,grossistes,equipes,products]=await Promise.all([
   db.prepare("SELECT id,nom FROM laboratoires ORDER BY nom").all(),
   db.prepare("SELECT id,nom FROM grossistes ORDER BY nom").all(),
   db.prepare("SELECT id,nom FROM equipes ORDER BY nom").all(),
   db.prepare("SELECT pp.produit_id AS produitId,p.nom,p.actif,pp.pght FROM produits_pilotage pp JOIN produits p ON p.id=pp.produit_id WHERE pp.laboratoire_id=? ORDER BY p.nom").bind(lab).all()
  ]);
  if(!lab)return json({laboratoires:labs.results||[],grossistes:grossistes.results||[],equipes:equipes.results||[],lignes:[]},200,origin);
  const ids=(products.results||[]).map(p=>p.produitId);if(!ids.length)return json({laboratoires:labs.results||[],grossistes:grossistes.results||[],equipes:equipes.results||[],lignes:[]},200,origin);
  const marks=ids.map(()=>"?").join(",");
  const [sales,goals,stock,cumulative]=await Promise.all([
   db.prepare("SELECT produit_id,grossiste_id,semaine_debut,quantite FROM ventes_hebdomadaires WHERE produit_id IN ("+marks+") AND semaine_debut>=? AND semaine_debut<=?").bind(...ids,month,week).all(),
   db.prepare("SELECT produit_id,objectif_quantite FROM objectifs_hebdomadaires_produits WHERE produit_id IN ("+marks+") AND semaine_debut=?").bind(...ids,week).all(),
   db.prepare("SELECT produit_id,SUM(stock_quantity) AS stock_total,SUM(order_quantity) AS commandes_en_cours_total FROM (SELECT produit_id,grossiste_id,stock_quantity,order_quantity,ROW_NUMBER() OVER(PARTITION BY produit_id,grossiste_id ORDER BY created_at DESC) AS rn FROM grossiste_sales_snapshots WHERE produit_id IN ("+marks+")) WHERE rn=1 GROUP BY produit_id").bind(...ids).all(),
   db.prepare("SELECT produit_id,SUM(cumulative_quantity) AS quantite_mois FROM (SELECT produit_id,grossiste_id,cumulative_quantity,ROW_NUMBER() OVER(PARTITION BY produit_id,grossiste_id ORDER BY created_at DESC) AS rn FROM grossiste_sales_snapshots WHERE produit_id IN ("+marks+") AND report_month=?) WHERE rn=1 GROUP BY produit_id").bind(...ids,month).all()
  ]);
  const goalMap=new Map((goals.results||[]).map(x=>[x.produit_id,Number(x.objectif_quantite)]));
  const stockMap=new Map((stock.results||[]).map(x=>[x.produit_id,x]));
  const cumMap=new Map((cumulative.results||[]).map(x=>[x.produit_id,Number(x.quantite_mois||0)]));
  const salesBy=new Map();for(const x of sales.results||[]){const a=salesBy.get(x.produit_id)||{};a[x.grossiste_id]=Number(x.quantite||0);salesBy.set(x.produit_id,a);}
  const rows=(products.results||[]).map(p=>{const own=(sales.results||[]).filter(x=>x.produit_id===p.produitId);const cum= cumMap.has(p.produitId)?cumMap.get(p.produitId):own.reduce((a,x)=>a+Number(x.quantite||0),0);const st=stockMap.get(p.produitId);return{produitId:p.produitId,nom:p.nom,actif:!!p.actif,pght:Number(p.pght||0),objectifSemaine:goalMap.has(p.produitId)?goalMap.get(p.produitId):null,ventesSemaine:salesBy.get(p.produitId)||{},cumulMensuel:cum,stockGlobal:st?Number(st.stock_total||0):null,approvisionnementEnCours:st?Number(st.commandes_en_cours_total||0):null};});
  return json({laboratoires:labs.results||[],grossistes:grossistes.results||[],equipes:equipes.results||[],lignes:rows},200,origin);
 }
 const b=await requestJson(request),action=String(b?.action||""),now=new Date().toISOString();
 if(action==="sale"){
  const product=String(b.produit_id||""),gross=String(b.grossiste_id||""),week=String(b.semaine_debut||""),qty=Number(b.quantite);
  if(!product||!gross||!/^\d{4}-\d{2}-\d{2}$/.test(week)||!Number.isFinite(qty)||qty<0)return json({error:"invalid_sale"},400,origin);
  const old=await db.prepare("SELECT id FROM ventes_hebdomadaires WHERE produit_id=? AND grossiste_id=? AND semaine_debut=? LIMIT 1").bind(product,gross,week).first();
  if(old)await db.prepare("UPDATE ventes_hebdomadaires SET quantite=?,updated_at=? WHERE id=?").bind(qty,now,old.id).run();
  else await db.prepare("INSERT INTO ventes_hebdomadaires(id,produit_id,grossiste_id,semaine_debut,quantite,created_by,updated_at) VALUES(?,?,?,?,?,?,?)").bind(crypto.randomUUID(),product,gross,week,qty,s.id,now).run();
  return json({ok:true},200,origin);
 }
 if(action==="goal"){
  const product=String(b.produit_id||""),week=String(b.semaine_debut||""),value=b.objectif_quantite===null?null:Number(b.objectif_quantite);
  if(!product||!/^\d{4}-\d{2}-\d{2}$/.test(week)||(value!==null&&(!Number.isFinite(value)||value<0)))return json({error:"invalid_weekly_goal"},400,origin);
  const old=await db.prepare("SELECT id FROM objectifs_hebdomadaires_produits WHERE produit_id=? AND semaine_debut=? LIMIT 1").bind(product,week).first();
  if(value===null){if(old)await db.prepare("DELETE FROM objectifs_hebdomadaires_produits WHERE id=?").bind(old.id).run();}
  else if(old)await db.prepare("UPDATE objectifs_hebdomadaires_produits SET objectif_quantite=?,updated_at=? WHERE id=?").bind(value,now,old.id).run();
  else await db.prepare("INSERT INTO objectifs_hebdomadaires_produits(id,produit_id,semaine_debut,objectif_quantite,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").bind(crypto.randomUUID(),product,week,value,s.id,now,now).run();
  return json({ok:true},200,origin);
 }
 if(action==="pght"){
  const product=String(b.produit_id||""),value=Number(b.pght);if(!product||!Number.isFinite(value)||value<=0)return json({error:"invalid_pght"},400,origin);
  const result=await db.prepare("UPDATE produits_pilotage SET pght=?,updated_at=? WHERE produit_id=?").bind(value,now,product).run();
  return result.meta?.changes?json({ok:true},200,origin):json({error:"product_not_found"},404,origin);
 }
 if(action==="create_product"){
  const name=String(b.nom||"").trim(),team=String(b.equipe_id||""),lab=String(b.laboratoire_id||""),pght=Number(b.pght);
  if(!name||name.length>180||!team||!lab||!Number.isFinite(pght)||pght<=0)return json({error:"invalid_product"},400,origin);
  const teamRow=await db.prepare("SELECT id FROM equipes WHERE id=?").bind(team).first(),labRow=await db.prepare("SELECT id FROM laboratoires WHERE id=?").bind(lab).first();
  if(!teamRow||!labRow)return json({error:"team_or_lab_not_found"},404,origin);
  const id=crypto.randomUUID();
  try{await db.batch([db.prepare("INSERT INTO produits(id,nom,actif,created_at,equipe_id) VALUES(?,?,1,?,?)").bind(id,name,now,team),db.prepare("INSERT INTO produits_pilotage(produit_id,laboratoire_id,pght,created_at,updated_at) VALUES(?,?,?,?,?)").bind(id,lab,pght,now,now)]);}
  catch{return json({error:"product_create_failed"},409,origin);}
  return json({id},201,origin);
 }
 return json({error:"unknown_sales_action"},400,origin);
}


async function messagingApi(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 const db=env.PROVISIT_DB,url=new URL(request.url);
 const canAccess=async id=>s.role==="admin"||!!(await db.prepare("SELECT 1 AS ok FROM conversation_participants WHERE conversation_id=? AND profile_id=?").bind(id,s.id).first());
 if(request.method==="GET"){
  const conversationId=url.searchParams.get("conversation_id")||"";
  if(!conversationId){
   if(["admin","superviseur"].includes(s.role)){
    let forum=await db.prepare("SELECT id FROM conversations WHERE type='FORUM_MANAGER' LIMIT 1").first();
    if(!forum){const id=crypto.randomUUID(),now=new Date().toISOString();await db.prepare("INSERT INTO conversations(id,nom,type,created_by,created_at) VALUES(?,?,'FORUM_MANAGER',?,?)").bind(id,"Superviseurs & Administration",s.id,now).run();forum={id};}
    await db.prepare("INSERT OR IGNORE INTO conversation_participants(conversation_id,profile_id,joined_at) SELECT ?,id,? FROM profiles WHERE role IN ('admin','superviseur') AND actif=1").bind(forum.id,new Date().toISOString()).run();
   }
   const parts=await db.prepare("SELECT conversation_id FROM conversation_participants WHERE profile_id=?").bind(s.id).all();
   const ids=(parts.results||[]).map(x=>x.conversation_id);if(!ids.length)return json({conversations:[]},200,origin);
   const marks=ids.map(()=>"?").join(",");
   const [convs,participants,messages,read]=await Promise.all([
    db.prepare("SELECT * FROM conversations WHERE id IN ("+marks+")").bind(...ids).all(),
    db.prepare("SELECT cp.conversation_id,cp.profile_id,p.full_name,p.avatar_url FROM conversation_participants cp LEFT JOIN profiles p ON p.id=cp.profile_id WHERE cp.conversation_id IN ("+marks+")").bind(...ids).all(),
    db.prepare("SELECT * FROM messages WHERE conversation_id IN ("+marks+") ORDER BY created_at DESC").bind(...ids).all(),
    db.prepare("SELECT message_id FROM message_lectures WHERE profile_id=?").bind(s.id).all()
   ]);
   const readSet=new Set((read.results||[]).map(x=>x.message_id));
   const result=(convs.results||[]).map(conv=>{
    const ps=(participants.results||[]).filter(p=>p.conversation_id===conv.id);
    const ms=(messages.results||[]).filter(m=>m.conversation_id===conv.id).slice(0,50);
    const last=ms[0]||null;
    const names=Object.fromEntries(ps.map(p=>[p.profile_id,p.full_name||"Utilisateur"]));
    const unread=ms.filter(m=>m.sender_id!==s.id&&!readSet.has(m.id)).length;
    const preview=!last?null:last.type==="image"?"📷 Photo":last.type==="audio"?"🎤 Message vocal":last.type==="fichier"?"📎 "+(last.contenu||"Fichier"):last.contenu||"";
    const lastText=last&&conv.type!=="DIRECT"?(last.sender_id===s.id?"Vous":names[last.sender_id]||"Quelqu'un")+" : "+preview:preview;
    const others=ps.filter(p=>p.profile_id!==s.id);
    return {...conv,autreNom:conv.type==="FORUM_MANAGER"?"Superviseurs & Administration":(conv.nom||others.map(p=>p.full_name).filter(Boolean).join(", ")||"Conversation"),dernierMessage:lastText,dernierAt:last?.created_at||conv.created_at,nonLus:unread,noms:names,conversation_participants:ps};
   });
   return json({conversations:result},200,origin);
  }
  if(!await canAccess(conversationId))return json({error:"conversation_not_found"},404,origin);
  const [conv,participants,messages,calls]=await Promise.all([
   db.prepare("SELECT * FROM conversations WHERE id=?").bind(conversationId).first(),
   db.prepare("SELECT cp.profile_id,p.full_name,p.avatar_url FROM conversation_participants cp LEFT JOIN profiles p ON p.id=cp.profile_id WHERE cp.conversation_id=?").bind(conversationId).all(),
   db.prepare("SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at ASC LIMIT 1000").bind(conversationId).all(),
   db.prepare("SELECT * FROM appels_programmes WHERE conversation_id=? ORDER BY date_heure").bind(conversationId).all()
  ]);
  if(!conv)return json({error:"conversation_not_found"},404,origin);
  const callIds=(calls.results||[]).map(x=>x.id);let recordings=[];
  if(callIds.length){const marks=callIds.map(()=>"?").join(",");recordings=(await db.prepare("SELECT * FROM appel_enregistrements WHERE appel_id IN ("+marks+") ORDER BY created_at").bind(...callIds).all()).results||[];}
  const ids=(messages.results||[]).filter(m=>m.sender_id!==s.id).map(m=>m.id);
  if(ids.length){const marks=ids.map(()=>"?").join(",");await db.batch(ids.map(id=>db.prepare("INSERT OR IGNORE INTO message_lectures(message_id,profile_id,lu_at) VALUES(?,?,?)").bind(id,s.id,new Date().toISOString())));}
  const supervisedIds=s.role==="superviseur"?(await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(s.id).all()).results.map(x=>x.equipe_id):[];
  return json({conversation:conv,participants:participants.results||[],messages:messages.results||[],calls:calls.results||[],recordings,supervisedIds},200,origin);
 }
 const b=await requestJson(request),action=String(b?.action||""),now=new Date().toISOString();
 if(action==="send_message"){
  const id=String(b.conversation_id||""),content=typeof b.contenu==="string"?b.contenu.slice(0,12000):"",type=String(b.type||"text"),file=typeof b.piece_jointe_path==="string"?b.piece_jointe_path:null;
  if(!id||!await canAccess(id)||!["text","image","audio","fichier"].includes(type)||(!content&&!file))return json({error:"invalid_message"},400,origin);
  const mid=crypto.randomUUID();await db.prepare("INSERT INTO messages(id,conversation_id,sender_id,contenu,type,piece_jointe_path,created_at) VALUES(?,?,?,?,?,?,?)").bind(mid,id,s.id,content||null,type,file,now).run();
  return json({id:mid,created_at:now},201,origin);
 }
 if(action==="mark_read"){
  const ids=Array.isArray(b.message_ids)?[...new Set(b.message_ids.filter(x=>typeof x==="string"))].slice(0,500):[];
  if(ids.length){const marks=ids.map(()=>"?").join(",");const rows=await db.prepare("SELECT DISTINCT conversation_id FROM messages WHERE id IN ("+marks+")").bind(...ids).all();for(const row of rows.results||[])if(!await canAccess(row.conversation_id))return json({error:"message_forbidden"},403,origin);await db.batch(ids.map(id=>db.prepare("INSERT OR IGNORE INTO message_lectures(message_id,profile_id,lu_at) VALUES(?,?,?)").bind(id,s.id,now)));}
  return json({ok:true},200,origin);
 }
 if(action==="schedule_call"){
  const id=String(b.conversation_id||""),title=String(b.titre||"").trim(),date=String(b.date_heure||"");
  if(!id||!await canAccess(id)||!title||title.length>160||!date||!Number.isFinite(Date.parse(date)))return json({error:"invalid_call"},400,origin);
  const callId=crypto.randomUUID();await db.prepare("INSERT INTO appels_programmes(id,conversation_id,titre,motif,programme_par,date_heure,statut,daily_room_name,daily_room_url,rappel_1h_envoye,rappel_30min_envoye,rappel_5min_envoye,created_at,recording_actif) VALUES(?,?,?,?,?,?,'PROGRAMME',NULL,NULL,0,0,0,?,NULL)").bind(callId,id,title,String(b.motif||"").slice(0,2000)||null,s.id,date,now).run();
  return json({id:callId},201,origin);
 }
 if(action==="join_call"){
  const callId=String(b.appel_id||"");const call=await db.prepare("SELECT a.* FROM appels_programmes a JOIN conversation_participants p ON p.conversation_id=a.conversation_id WHERE a.id=? AND p.profile_id=?").bind(callId,s.id).first();
  if(!call)return json({error:"call_not_found"},404,origin);
  if(call.statut==="ANNULE"||call.statut==="TERMINE")return json({error:"call_unavailable"},409,origin);
  if(call.daily_room_url)return json({url:call.daily_room_url,recording_actif:call.recording_actif},200,origin);
  const apiKey=env.DAILY_API_KEY,domain=env.DAILY_DOMAIN;if(!apiKey)return json({error:"video_provider_not_configured"},503,origin);
  const roomName="appel-"+callId,exp=Math.floor(Date.now()/1000)+21600;
  const create=async recording=>fetch("https://api.daily.co/v1/rooms",{method:"POST",headers:{Authorization:"Bearer "+apiKey,"Content-Type":"application/json"},body:JSON.stringify({name:roomName,properties:recording?{enable_recording:"cloud",exp,enable_chat:true}:{exp,enable_chat:true}})});
  let res=await create(true),recording=true;
  if(!res.ok){const body=await res.text();if(res.status===400&&body.includes("enable_recording")){recording=false;res=await create(false);}if(!res.ok)return json({error:"daily_room_creation_failed"},502,origin);}
  const room=await res.json(),roomUrl=room.url||("https://"+domain+"/"+room.name);
  await db.prepare("UPDATE appels_programmes SET daily_room_name=?,daily_room_url=?,statut='EN_COURS',recording_actif=? WHERE id=?").bind(room.name,roomUrl,recording?1:0,callId).run();
  return json({url:roomUrl,recording_actif:recording},200,origin);
 }
 if(action==="end_call"){
  const id=String(b.appel_id||"");const call=await db.prepare("SELECT a.id FROM appels_programmes a JOIN conversation_participants p ON p.conversation_id=a.conversation_id WHERE a.id=? AND p.profile_id=?").bind(id,s.id).first();
  if(!call)return json({error:"call_not_found"},404,origin);
  await db.prepare("UPDATE appels_programmes SET statut='TERMINE' WHERE id=?").bind(id).run();return json({ok:true},200,origin);
 }
 return json({error:"unknown_messaging_action"},400,origin);
}

async function messagingFiles(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 if(!env.PROVISIT_FILES)return json({error:"file_storage_unavailable"},503,origin);
 const url=new URL(request.url);
 if(request.method==="POST"){
  const form=await request.formData(),conversationId=String(form.get("conversation_id")||""),file=form.get("file");
  const member=s.role==="admin"||!!(await env.PROVISIT_DB.prepare("SELECT 1 ok FROM conversation_participants WHERE conversation_id=? AND profile_id=?").bind(conversationId,s.id).first());
  if(!member||!file||typeof file.arrayBuffer!=="function"||file.size<1||file.size>20*1024*1024)return json({error:"invalid_message_file"},400,origin);
  const key="messaging/"+conversationId+"/"+crypto.randomUUID(),type=String(file.type||"application/octet-stream");
  await env.PROVISIT_FILES.put(key,file.stream(),{httpMetadata:{contentType:type},customMetadata:{conversation_id:conversationId,owner_id:s.id,name:String(file.name||"fichier").slice(0,180)}});
  return json({path:key,name:String(file.name||"Fichier"),content_type:type},201,origin);
 }
 if(request.method==="GET"){
  const key=url.searchParams.get("path")||"",match=key.match(/^messaging\/([^/]+)\//);
  if(!match)return new Response("Not found",{status:404});
  const member=s.role==="admin"||!!(await env.PROVISIT_DB.prepare("SELECT 1 ok FROM conversation_participants WHERE conversation_id=? AND profile_id=?").bind(match[1],s.id).first());
  if(!member)return new Response("Not found",{status:404});
  const object=await env.PROVISIT_FILES.get(key);if(!object)return new Response("Not found",{status:404});
  const headers=new Headers();object.writeHttpMetadata(headers);
  const filename=String(object.customMetadata?.name||"document").replace(/[\\r\\n"]/g,"_").slice(0,180);
  headers.set("content-disposition","attachment; filename*=UTF-8''"+encodeURIComponent(filename));
  headers.set("cache-control","private, no-store");
  headers.set("x-content-type-options","nosniff");
  headers.set("access-control-allow-methods","GET, OPTIONS");
  headers.set("access-control-allow-headers","Authorization, Content-Type, X-Request-ID");
  headers.set("access-control-expose-headers","Content-Disposition, Content-Type");
  if(origin)headers.set("access-control-allow-origin",origin);
  headers.set("vary","Origin");
  return new Response(object.body,{headers});
 }
 return json({error:"method_not_allowed"},405,origin);
}


async function supervisorVadApi(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 if(!["admin","superviseur","superviseur_obs"].includes(s.role))return json({error:"role_not_allowed"},403,origin);
 const db=env.PROVISIT_DB,url=new URL(request.url),body=request.method==="POST"?await requestJson(request):null;
 const vmId=String(request.method==="GET"?url.searchParams.get("vm_id")||"":body?.vm_id||"");
 const jour=String(request.method==="GET"?url.searchParams.get("jour")||"":body?.jour||"");
 if(!/^\d{4}-\d{2}-\d{2}$/.test(jour))return json({error:"invalid_day"},400,origin);
 const monthStart=jour.slice(0,7)+"-01",end=new Date(Date.UTC(Number(jour.slice(0,4)),Number(jour.slice(5,7)),1));end.setUTCMonth(end.getUTCMonth()+1);const monthEnd=end.toISOString().slice(0,10);
 const teams=s.role==="admin"?[]:((await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(s.id).all()).results||[]).map(x=>x.equipe_id);
 const scope=async id=>{if(s.role==="admin")return true;const p=await db.prepare("SELECT id FROM profiles WHERE id=? AND role='vm' AND actif=1 AND equipe_id IN ("+(teams.length?teams.map(()=>"?").join(","):"NULL")+")").bind(id,...teams).first();return !!p;};
 if(request.method==="GET"){
  const vmRows=await db.prepare("SELECT id,full_name,equipe_id FROM profiles WHERE role='vm' AND actif=1 ORDER BY full_name").all();
  const visibleVms=(vmRows.results||[]).filter(v=>s.role==="admin"||teams.includes(v.equipe_id));
  if(!vmId)return json({vms:visibleVms},200,origin);
  if(!await scope(vmId))return json({error:"vm_forbidden"},403,origin);
  const [monthly,quotas]=await Promise.all([
   db.prepare("SELECT d.*,p.full_name AS supervisor_name FROM vad_duo_journaliers d LEFT JOIN profiles p ON p.id=d.superviseur_id WHERE d.vm_id=? AND d.jour>=? AND d.jour<? ORDER BY d.jour DESC").bind(vmId,monthStart,monthEnd).all(),
   db.prepare("SELECT q.*,p.full_name AS supervisor_name FROM vad_duo_quotas_mensuels q LEFT JOIN profiles p ON p.id=q.superviseur_id WHERE q.vm_id=? AND q.mois=? ORDER BY q.created_at").bind(vmId,monthStart).all()
  ]);
  if(s.role==="admin"||s.role==="superviseur_obs")return json({vms:visibleVms,sessions:(monthly.results||[]).map(x=>({...x,supervisor:{full_name:x.supervisor_name}})),quotas:(quotas.results||[]).map(x=>({...x,supervisor:{full_name:x.supervisor_name}})),current:null,lines:[],clients:[],approvedQuota:null},200,origin);
  const [lines,current,ownMonth,quotaRow]=await Promise.all([
   db.prepare(`SELECT pl.id AS programme_ligne_id,pl.client_id,date(ph.semaine_debut,CASE pl.jour WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days' ELSE '+0 days' END) AS date_visite,c.nom AS client_nom,c.potentiel,pl.type_visite FROM programme_lignes pl JOIN programmes_hebdomadaires ph ON ph.id=pl.programme_id LEFT JOIN programme_jours_validation pj ON pj.programme_id=ph.id AND pj.jour=pl.jour LEFT JOIN clients c ON c.id=pl.client_id WHERE ph.vm_id=? AND date(ph.semaine_debut,CASE pl.jour WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days' ELSE '+0 days' END)=? AND (ph.statut IN ('VALIDE','VERROUILLE') OR pj.statut='VALIDE') ORDER BY pl.type_visite,pl.ordre`).bind(vmId,jour).all(),
   db.prepare("SELECT * FROM vad_duo_journaliers WHERE superviseur_id=? AND vm_id=? AND jour=? LIMIT 1").bind(s.id,vmId,jour).first(),
   db.prepare("SELECT * FROM vad_duo_journaliers WHERE superviseur_id=? AND vm_id=? AND jour>=? AND jour<? ORDER BY jour DESC").bind(s.id,vmId,monthStart,monthEnd).all(),
   db.prepare("SELECT jours FROM vad_duo_quotas_mensuels WHERE superviseur_id=? AND vm_id=? AND mois=? AND statut='VALIDE' ORDER BY created_at DESC LIMIT 1").bind(s.id,vmId,monthStart).first()
  ]);
  const ids=[...new Set((lines.results||[]).filter(x=>x.type_visite==="MEDICAL").map(x=>x.client_id))];
  const clients=ids.length?(await db.prepare("SELECT id,nom,centre,specialite FROM clients WHERE id IN ("+ids.map(()=>"?").join(",")+")").bind(...ids).all()).results||[]:[];
  let parsedCurrent=current;if(current){try{parsedCurrent={...current,programme_ligne_ids:JSON.parse(current.programme_ligne_ids||"[]"),medecins_vus_ids:JSON.parse(current.medecins_vus_ids||"[]")}}catch{}}
  const sessions=(ownMonth.results||[]).map(x=>{try{return {...x,medecins_vus_ids:JSON.parse(x.medecins_vus_ids||"[]")}}catch{return x}});
  return json({vms:visibleVms,sessions,quotas:quotas.results||[],current:parsedCurrent,lines:lines.results||[],clients,approvedQuota:quotaRow?.jours??null},200,origin);
 }
 if(s.role!=="superviseur")return json({error:"role_not_allowed"},403,origin);
 if(!vmId||!await scope(vmId))return json({error:"vm_forbidden"},403,origin);
 const now=new Date().toISOString();
 if(body.action==="start"){
  const mode=body.mode==="HORS_COTONOU"?"HORS_COTONOU":"COTONOU";
  const quota=await db.prepare("SELECT jours FROM vad_duo_quotas_mensuels WHERE superviseur_id=? AND vm_id=? AND mois=? AND statut='VALIDE' ORDER BY created_at DESC LIMIT 1").bind(s.id,vmId,monthStart).first();
  const used=await db.prepare("SELECT COUNT(*) AS n FROM vad_duo_journaliers WHERE superviseur_id=? AND vm_id=? AND jour>=? AND jour<? AND statut IN ('PROGRAMME','TERMINE','EN_COURS')").bind(s.id,vmId,monthStart,monthEnd).first();
  if(quota&&Number(used?.n||0)>=Number(quota.jours))return json({error:"monthly_vad_quota_reached"},409,origin);
  const lineRows=mode==="COTONOU"?await db.prepare(`SELECT pl.id FROM programme_lignes pl JOIN programmes_hebdomadaires ph ON ph.id=pl.programme_id LEFT JOIN programme_jours_validation pj ON pj.programme_id=ph.id AND pj.jour=pl.jour WHERE ph.vm_id=? AND date(ph.semaine_debut,CASE pl.jour WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days' ELSE '+0 days' END)=? AND pl.type_visite='MEDICAL' AND (ph.statut IN ('VALIDE','VERROUILLE') OR pj.statut='VALIDE')`).bind(vmId,jour).all():{results:[]};
  const existing=await db.prepare("SELECT id,statut FROM vad_duo_journaliers WHERE superviseur_id=? AND vm_id=? AND jour=? LIMIT 1").bind(s.id,vmId,jour).first();
  if(existing&&existing.statut==="TERMINE")return json({error:"vad_already_completed"},409,origin);
  const id=existing?.id||crypto.randomUUID(),linesJson=JSON.stringify((lineRows.results||[]).map(x=>x.id));
  const values=[mode,"EN_COURS",linesJson,"[]",now,body.start_latitude??null,body.start_longitude??null,now,id];
  if(existing)await db.prepare("UPDATE vad_duo_journaliers SET mode=?,statut=?,programme_ligne_ids=?,medecins_vus_ids=?,started_at=?,start_latitude=?,start_longitude=?,updated_at=? WHERE id=?").bind(...values).run();
  else await db.prepare("INSERT INTO vad_duo_journaliers(id,superviseur_id,vm_id,jour,mode,statut,programme_ligne_ids,medecins_vus_ids,started_at,start_latitude,start_longitude,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,s.id,vmId,jour,mode,"EN_COURS",linesJson,"[]",now,body.start_latitude??null,body.start_longitude??null,now,now).run();
  return json({ok:true,id},200,origin);
 }
 if(body.action==="finish"){
  const id=String(body.id||"");const current=await db.prepare("SELECT id FROM vad_duo_journaliers WHERE id=? AND superviseur_id=? AND vm_id=? AND jour=? AND statut='EN_COURS'").bind(id,s.id,vmId,jour).first();
  if(!current)return json({error:"vad_not_active"},409,origin);
  const comments=["preparation_commentaire","argumentaire_commentaire","objections_commentaire","engagement_commentaire","posture_commentaire","presence_terrain_commentaire"];
  if(!String(body.compte_rendu||"").trim()||comments.some(k=>!String(body[k]||"").trim()))return json({error:"vad_report_incomplete"},400,origin);
  const ids=Array.isArray(body.medecins_vus_ids)?body.medecins_vus_ids.filter(x=>typeof x==="string"):[],now2=new Date().toISOString();
  await db.prepare("UPDATE vad_duo_journaliers SET statut='TERMINE',ended_at=?,medecins_vus_ids=?,observations=?,compte_rendu=?,preparation_commentaire=?,argumentaire_commentaire=?,objections_commentaire=?,engagement_commentaire=?,posture_commentaire=?,presence_terrain_commentaire=?,end_latitude=?,end_longitude=?,updated_at=? WHERE id=?").bind(now2,JSON.stringify(ids),String(body.observations||"").slice(0,8000)||null,String(body.compte_rendu).slice(0,12000),...comments.map(k=>String(body[k]).slice(0,8000)),body.end_latitude??null,body.end_longitude??null,now2,id).run();
  return json({ok:true},200,origin);
 }
 return json({error:"unknown_vad_action"},400,origin);
}


async function managementPortfolioAssignments(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 const db=env.PROVISIT_DB,now=new Date().toISOString(),body=await requestJson(request),action=String(body?.action||"");
 const teamIds=s.role==="admin"?[]:((await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(s.id).all()).results||[]).map(x=>x.equipe_id);
 const vmAllowed=async id=>{const p=await db.prepare("SELECT id FROM profiles WHERE id=? AND role='vm' AND actif=1").bind(id).first();if(!p)return false;if(s.role==="admin")return true;const row=await db.prepare("SELECT equipe_id FROM profiles WHERE id=?").bind(id).first();return teamIds.includes(row?.equipe_id);};
 if(request.method==="POST"&&action==="assignment"){
  const client=String(body.client_id||""),kind=body.kind==="superviseur"?"superviseur":"vm",value=String(body.value||"");
  if(!client||!value)return json({error:"invalid_assignment"},400,origin);
  if(kind==="vm"){
   if(!["admin","superviseur"].includes(s.role)||!await vmAllowed(value))return json({error:"vm_forbidden"},403,origin);
   const exists=await db.prepare("SELECT id FROM clients WHERE id=?").bind(client).first();if(!exists)return json({error:"client_not_found"},404,origin);
   await db.prepare("INSERT OR IGNORE INTO portefeuille(client_id,vm_id) VALUES(?,?)").bind(client,value).run();
  }else{
   if(s.role!=="admin"&&value!==s.id)return json({error:"supervisor_forbidden"},403,origin);
   const exists=await db.prepare("SELECT id FROM clients WHERE id=?").bind(client).first();if(!exists)return json({error:"client_not_found"},404,origin);
   await db.prepare("INSERT OR IGNORE INTO portefeuille_superviseurs(id,client_id,superviseur_id,created_at) VALUES(?,?,?,?)").bind(crypto.randomUUID(),client,value,now).run();
  }
  return json({ok:true},200,origin);
 }
 if(request.method==="DELETE"&&action==="assignment"){
  const client=String(body.client_id||""),kind=body.kind==="superviseur"?"superviseur":"vm",value=String(body.value||"");
  if(!client||!value)return json({error:"invalid_assignment"},400,origin);
  if(kind==="vm"){
   if(!["admin","superviseur"].includes(s.role)||!await vmAllowed(value))return json({error:"vm_forbidden"},403,origin);
   await db.prepare("DELETE FROM portefeuille WHERE client_id=? AND vm_id=?").bind(client,value).run();
  }else{
   if(s.role!=="admin"&&value!==s.id)return json({error:"supervisor_forbidden"},403,origin);
   await db.prepare("DELETE FROM portefeuille_superviseurs WHERE client_id=? AND superviseur_id=?").bind(client,value).run();
  }
  return json({ok:true},200,origin);
 }
 if(request.method==="POST"&&action==="create_client"){
  if(!["admin","superviseur"].includes(s.role))return json({error:"role_not_allowed"},403,origin);
  const p=body.client||{},name=String(p.nom||"").trim(),sector=String(p.secteur||"");
  const frequency=Number(p.frequence_visite_mensuelle);
  if(!name||name.length>200||!p.specialite||!p.potentiel||!["A","B"].includes(sector)||!Number.isFinite(frequency)||frequency<0||frequency>31)return json({error:"invalid_client_data"},400,origin);
  const vmIds=Array.isArray(body.vm_ids)?[...new Set(body.vm_ids.filter(x=>typeof x==="string"))]:[];
  for(const id of vmIds)if(!await vmAllowed(id))return json({error:"vm_out_of_scope"},403,origin);
  const supervisorId=s.role==="superviseur"?s.id:String(body.superviseur_id||"");
  if(supervisorId){const sp=await db.prepare("SELECT id FROM profiles WHERE id=? AND role='superviseur' AND actif=1").bind(supervisorId).first();if(!sp)return json({error:"supervisor_not_found"},400,origin);}
  const id=crypto.randomUUID();
  const statements=[db.prepare("INSERT INTO clients(id,nom,centre,specialite,potentiel,secteur,frequence_visite_mensuelle,contacts,observations,actif,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,1,?,?)").bind(id,name,p.centre||null,p.specialite,p.potentiel,sector,frequency,p.contacts||null,p.observations||null,now,now)];
  if(supervisorId)statements.push(db.prepare("INSERT INTO portefeuille_superviseurs(id,client_id,superviseur_id,created_at) VALUES(?,?,?,?)").bind(crypto.randomUUID(),id,supervisorId,now));
  for(const vm of vmIds)statements.push(db.prepare("INSERT INTO portefeuille(client_id,vm_id) VALUES(?,?)").bind(id,vm));
  await db.batch(statements);
  const client=await db.prepare("SELECT id,nom,centre,specialite,potentiel,secteur,frequence_visite_mensuelle,contacts,observations,actif FROM clients WHERE id=?").bind(id).first();
  return json({client,vm_ids:vmIds,superviseur_id:supervisorId||null},201,origin);
 }
 if(request.method==="DELETE"&&action==="delete_client"){
  if(s.role!=="admin")return json({error:"role_not_allowed"},403,origin);
  const id=String(body.client_id||""),kind=body.kind==="superviseur"?"superviseur":"vm",value=String(body.value||"");
  if(!id||!value)return json({error:"invalid_client"},400,origin);
  const [vms,sups]=await Promise.all([
   db.prepare("SELECT COUNT(*) AS n FROM portefeuille WHERE client_id=? AND NOT (vm_id=?)").bind(id,kind==="vm"?value:"").first(),
   db.prepare("SELECT COUNT(*) AS n FROM portefeuille_superviseurs WHERE client_id=? AND NOT (superviseur_id=?)").bind(id,kind==="superviseur"?value:"").first()
  ]);
  if(Number(vms?.n||0)+Number(sups?.n||0)>0)return json({error:"client_still_assigned"},409,origin);
  const checks=await Promise.all([
   db.prepare("SELECT COUNT(*) AS n FROM visites WHERE client_id=?").bind(id).first(),
   db.prepare("SELECT COUNT(*) AS n FROM programme_lignes WHERE client_id=?").bind(id).first(),
   db.prepare("SELECT COUNT(*) AS n FROM programme_visites_superviseur_lignes WHERE client_id=?").bind(id).first(),
   db.prepare("SELECT COUNT(*) AS n FROM tournee_programmations WHERE client_id=?").bind(id).first(),
   db.prepare("SELECT COUNT(*) AS n FROM tournee_decouvertes WHERE client_id=?").bind(id).first(),
   db.prepare("SELECT COUNT(*) AS n FROM tournee_rencontres WHERE client_id=?").bind(id).first()
  ]);
  const total=checks.reduce((a,x)=>a+Number(x?.n||0),0);
  if(total)return json({error:"client_has_history",counts:checks.map(x=>Number(x?.n||0))},409,origin);
  await db.batch([
   kind==="vm"?db.prepare("DELETE FROM portefeuille WHERE client_id=? AND vm_id=?").bind(id,value):db.prepare("DELETE FROM portefeuille_superviseurs WHERE client_id=? AND superviseur_id=?").bind(id,value),
   db.prepare("DELETE FROM clients WHERE id=?").bind(id)
  ]);
  return json({ok:true},200,origin);
 }
 return json({error:"unknown_portfolio_action"},400,origin);
}


async function managementFieldTracking(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return json({error:"session_invalid"},401,origin);
 if(!["admin","superviseur","superviseur_obs"].includes(s.role))return json({error:"role_not_allowed"},403,origin);
 const db=env.PROVISIT_DB,url=new URL(request.url),vmId=url.searchParams.get("vm_id")||"",date=url.searchParams.get("date")||"";
 const teams=s.role==="admin"?[]:((await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(s.id).all()).results||[]).map(x=>x.equipe_id);
 const vms=(await db.prepare("SELECT id,full_name,equipe_id FROM profiles WHERE role='vm' ORDER BY full_name").all()).results||[];
 const visible=vms.filter(v=>s.role==="admin"||teams.includes(v.equipe_id));
 if(!vmId||!/^\d{4}-\d{2}-\d{2}$/.test(date))return json({vms:visible},200,origin);
 if(!visible.some(v=>v.id===vmId))return json({error:"vm_forbidden"},403,origin);
 const day=new Date(date+"T12:00:00Z"),monday=new Date(day);monday.setUTCDate(monday.getUTCDate()-((monday.getUTCDay()+6)%7));
 const friday=new Date(monday);friday.setUTCDate(friday.getUTCDate()+4);
 const start=monday.toISOString().slice(0,10),end=friday.toISOString().slice(0,10);
 const [lines,visits,closure,guard,weeklyLines,weeklyVisits]=await Promise.all([
  db.prepare(`SELECT pl.id AS programme_ligne_id,pl.client_id,date(ph.semaine_debut,CASE pl.jour WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days' ELSE '+0 days' END) AS date_visite,pl.type_visite,pl.ordre,c.nom AS client_nom,c.potentiel,c.specialite,c.centre,c.secteur,v.id AS visite_id,COALESCE(v.statut,'EN_ATTENTE') AS statut_reel,v.hors_programme FROM programme_lignes pl JOIN programmes_hebdomadaires ph ON ph.id=pl.programme_id LEFT JOIN programme_jours_validation pj ON pj.programme_id=ph.id AND pj.jour=pl.jour LEFT JOIN clients c ON c.id=pl.client_id LEFT JOIN visites v ON v.programme_ligne_id=pl.id AND v.vm_id=ph.vm_id WHERE ph.vm_id=? AND date(ph.semaine_debut,CASE pl.jour WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days' ELSE '+0 days' END)=? AND (ph.statut IN ('VALIDE','VERROUILLE') OR pj.statut='VALIDE') ORDER BY pl.type_visite,pl.ordre`).bind(vmId,date).all(),
  db.prepare("SELECT v.*,c.nom AS client_nom,c.potentiel,c.specialite,c.centre,c.secteur FROM visites v LEFT JOIN clients c ON c.id=v.client_id WHERE v.vm_id=? AND v.jour=? ORDER BY v.horodatage").bind(vmId,date).all(),
  db.prepare("SELECT * FROM clotures_journalieres WHERE vm_id=? AND jour=? LIMIT 1").bind(vmId,date).first(),
  db.prepare("SELECT * FROM gardes WHERE vm_id=? AND jour=? LIMIT 1").bind(vmId,date).first(),
  db.prepare(`SELECT pl.id AS programme_ligne_id,pl.client_id,date(ph.semaine_debut,CASE pl.jour WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days' ELSE '+0 days' END) AS date_visite,pl.type_visite,pl.ordre,c.nom AS client_nom,c.potentiel,c.specialite,c.centre,c.secteur,v.id AS visite_id,v.statut AS statut_reel,v.hors_programme FROM programme_lignes pl JOIN programmes_hebdomadaires ph ON ph.id=pl.programme_id LEFT JOIN programme_jours_validation pj ON pj.programme_id=ph.id AND pj.jour=pl.jour LEFT JOIN clients c ON c.id=pl.client_id LEFT JOIN visites v ON v.programme_ligne_id=pl.id AND v.vm_id=ph.vm_id WHERE ph.vm_id=? AND date(ph.semaine_debut,CASE pl.jour WHEN 'LUNDI' THEN '+0 days' WHEN 'MARDI' THEN '+1 days' WHEN 'MERCREDI' THEN '+2 days' WHEN 'JEUDI' THEN '+3 days' WHEN 'VENDREDI' THEN '+4 days' WHEN 'SAMEDI' THEN '+5 days' ELSE '+0 days' END) BETWEEN ? AND ? AND (ph.statut IN ('VALIDE','VERROUILLE') OR pj.statut='VALIDE') ORDER BY date_visite,pl.type_visite,pl.ordre`).bind(vmId,start,end).all(),
  db.prepare("SELECT v.*,c.nom AS client_nom,c.potentiel,c.specialite,c.centre,c.secteur FROM visites v LEFT JOIN clients c ON c.id=v.client_id WHERE v.vm_id=? AND v.jour BETWEEN ? AND ? ORDER BY v.horodatage").bind(vmId,start,end).all()
 ]);
 const allVisits=[...(visits.results||[]),...(weeklyVisits.results||[])],visitIds=[...new Set(allVisits.map(v=>v.id))];
 let productMap=new Map();
 if(visitIds.length){const marks=visitIds.map(()=>"?").join(",");const rows=await db.prepare("SELECT vp.visite_id,p.nom FROM visite_produits vp JOIN produits p ON p.id=vp.produit_id WHERE vp.visite_id IN ("+marks+")").bind(...visitIds).all();for(const row of rows.results||[]){const a=productMap.get(row.visite_id)||[];a.push({produits:{nom:row.nom}});productMap.set(row.visite_id,a);}}
 const normalizeVisit=v=>({...v,clients:v.client_id?{nom:v.client_nom,potentiel:v.potentiel,specialite:v.specialite,centre:v.centre,secteur:v.secteur}:null,visite_produits:productMap.get(v.id)||[]});
 const normalizedVisits=(visits.results||[]).map(normalizeVisit),normalizedWeeklyVisits=(weeklyVisits.results||[]).map(normalizeVisit);
 const lineIds=(lines.results||[]).map(x=>x.programme_ligne_id).filter(Boolean);let missing=[];
 if(lineIds.length){const marks=lineIds.map(()=>"?").join(",");missing=(await db.prepare("SELECT vm.programme_ligne_id,vm.commentaire,m.libelle AS motif_libelle FROM visite_manquante_motifs vm LEFT JOIN motifs_non_visite m ON m.id=vm.motif_id WHERE vm.programme_ligne_id IN ("+marks+")").bind(...lineIds).all()).results||[];}
 const normalizePhotos=row=>{if(!row)return null;let paths=row.photo_paths||[];try{if(typeof paths==="string")paths=JSON.parse(paths)}catch{paths=[]}return {...row,photo_paths:Array.isArray(paths)?paths:[]};};
 return json({vms:visible,lines:lines.results||[],visits:normalizedVisits,closure:normalizePhotos(closure),guard:normalizePhotos(guard),weeklyLines:weeklyLines.results||[],weeklyVisits:normalizedWeeklyVisits,missing:missing.map(x=>({...x,motifs_non_visite:{libelle:x.motif_libelle}})),supervisedIds:teams},200,origin);
}
async function managementFieldFile(request,env,origin){
 const s=await authenticatedSession(request,env);if(!s||!s.actif)return new Response("Unauthorized",{status:401});
 const path=new URL(request.url).searchParams.get("path")||"";
 if(!path||!env.PROVISIT_FILES)return new Response("Not found",{status:404});
 let allowed=s.role==="admin";
 if(!allowed){
  const teams=(await env.PROVISIT_DB.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(s.id).all()).results||[];
  const ids=teams.map(x=>x.equipe_id);
  if(path.startsWith("daily-sheets/")){const parts=path.split("/");const owner=parts[1];const p=await env.PROVISIT_DB.prepare("SELECT equipe_id FROM profiles WHERE id=? AND role='vm'").bind(owner).first();allowed=ids.includes(p?.equipe_id);}
  else {const row=await env.PROVISIT_DB.prepare("SELECT v.vm_id FROM visites v WHERE v.commande_photo_path=? LIMIT 1").bind(path).first();if(row){const p=await env.PROVISIT_DB.prepare("SELECT equipe_id FROM profiles WHERE id=?").bind(row.vm_id).first();allowed=ids.includes(p?.equipe_id);}}
 }
 if(!allowed)return new Response("Not found",{status:404});
 const object=await env.PROVISIT_FILES.get(path);if(!object)return new Response("Not found",{status:404});
 const headers=new Headers();object.writeHttpMetadata(headers);headers.set("cache-control","private, max-age=300");if(origin)headers.set("access-control-allow-origin",origin);
 return new Response(object.body,{headers});
}

export default {
  async scheduled(event, env, ctx) {
    if (event.cron === "0 4 * * *") ctx.waitUntil(notifyUpcomingBirthdays(env));
    ctx.waitUntil(forceDailyClosures(env));
  },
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

    if (url.pathname.startsWith("/api/public/avatar/") && request.method === "GET") return publicAvatar(request, env);
    if (url.pathname === "/api/profile/avatar" && request.method === "POST") return uploadOwnAvatar(request, env, origin || "");
    const vmClientMatch = url.pathname.match(/^\/api\/vm\/client\/([^/]+)$/);
    if (vmClientMatch && request.method === "GET") return vmClientDetail(request,env,origin || "",decodeURIComponent(vmClientMatch[1]));
    if (vmClientMatch && request.method === "POST") return saveVmClientJustification(request,env,origin || "",decodeURIComponent(vmClientMatch[1]));
    if (url.pathname === "/api/management/team-members" && ["GET","POST","PATCH"].includes(request.method)) return managementTeamMembers(request, env, origin || "");
    if (url.pathname === "/api/management/absences" && ["GET","POST","PATCH"].includes(request.method)) return managementAbsences(request, env, origin || "");
    if (url.pathname === "/api/supervisor/vad" && ["GET","POST"].includes(request.method)) return supervisorVadApi(request,env,origin || "");
    if (url.pathname === "/api/supervisor/planning" && ["GET","POST"].includes(request.method)) return supervisorPlanningApi(request, env, origin || "");
    if (url.pathname === "/api/supervisor/visits" && request.method === "GET") return supervisorVisitsApi(request, env, origin || "", "list");
    if (url.pathname === "/api/supervisor/visits" && request.method === "POST") return supervisorVisitsApi(request, env, origin || "", "save");
    const supervisorLineMatch = url.pathname.match(/^\/api\/supervisor\/visits\/([^/]+)$/);
    if (supervisorLineMatch && request.method === "GET") return supervisorVisitsApi(request, env, origin || "", "detail", decodeURIComponent(supervisorLineMatch[1]));
    if (url.pathname === "/api/management/daily-reports" && request.method === "GET") return managementDailyReports(request, env, origin || "");
    if (url.pathname === "/api/management/duo-reports" && ["GET","POST"].includes(request.method)) return managementDuoReports(request, env, origin || "");
    if (url.pathname === "/api/management/monthly-goals" && ["GET","POST","DELETE"].includes(request.method)) return managementMonthlyGoals(request,env,origin || "");
    if (url.pathname === "/api/management/sales-dashboard" && ["GET","POST"].includes(request.method)) return managementSalesDashboard(request,env,origin || "");
    if (url.pathname === "/api/management/sales-weekly" && request.method === "GET") return managementSalesWeekly(request, env, origin || "");
    if (url.pathname === "/api/management/grossiste-sync" && ["GET","POST"].includes(request.method)) return managementGrossisteSync(request,env,origin || "");
    if (url.pathname === "/api/management/anniversaires" && ["GET","POST","PATCH"].includes(request.method)) return managementAnniversaires(request, env, origin || "");
    if (url.pathname === "/api/vm/reporting/pdf" && request.method === "GET") return vmWeeklyReportingPdf(request, env, origin || "", url.searchParams.get("week"));
    if (url.pathname === "/api/vm/reporting" && ["GET","POST"].includes(request.method)) return vmWeeklyReporting(request, env, origin || "");
    if (url.pathname === "/api/management/reporting" && ["GET","PATCH"].includes(request.method)) return managementWeeklyReporting(request, env, origin || "");
    if (url.pathname === "/api/management/anniversaires/photo" && request.method === "POST") return uploadBirthdayPhoto(request, env, origin || "");
    if (url.pathname.startsWith("/api/public/birthday-photo/") && request.method === "GET") return publicBirthdayPhoto(request, env);
    if (url.pathname === "/api/tournees" && ["GET","POST"].includes(request.method)) return tourneesApi(request, env, origin || "");
    if (url.pathname === "/api/profile/summary" && request.method === "GET") return profileSummary(request, env, origin || "");
    if (url.pathname === "/api/profile" && request.method === "PATCH") return updateOwnProfile(request, env, origin || "");
    if (url.pathname === "/api/profile/password" && request.method === "POST") return changeOwnPassword(request, env, origin || "");
    if (url.pathname === "/api/auth/login" && request.method === "POST") return login(request, env, origin || "");
    if (url.pathname === "/api/vm/notifications/unread" && request.method === "GET") return vmUnreadNotifications(request, env, origin || "");
    if (url.pathname === "/api/vm/dashboard" && request.method === "GET") return vmDashboard(request, env, origin || "");
    if (url.pathname === "/api/notifications" && ["GET", "PATCH"].includes(request.method)) return vmNotifications(request, env, origin || "");
    if (url.pathname === "/api/push/devices" && ["GET", "POST", "DELETE"].includes(request.method)) return pushDevice(request, env, origin || "");
    if (url.pathname === "/api/push/config" && request.method === "GET") return pushConfig(request, env, origin || "");
    if (url.pathname === "/api/push/send-fcm" && request.method === "POST") return sendFcmNotification(request, env, origin || "");
    if (url.pathname === "/api/push/subscriptions" && ["GET", "POST", "DELETE"].includes(request.method)) return pushSubscription(request, env, origin || "");
    if (url.pathname === "/api/management/products" && ["GET","POST"].includes(request.method)) return managementProducts(request, env, origin || "");
    if (url.pathname === "/api/management/zones" && ["GET","POST"].includes(request.method)) return managementZones(request, env, origin || "");
    if (url.pathname === "/api/management/settings" && ["GET","POST"].includes(request.method)) return managementSettings(request, env, origin || "");
    if (url.pathname === "/api/messaging" && ["GET","POST"].includes(request.method)) return messagingApi(request,env,origin || "");
    if (url.pathname === "/api/messaging/files" && ["GET","POST"].includes(request.method)) return messagingFiles(request,env,origin || "");
    if (url.pathname === "/api/management/animation" && ["GET","POST"].includes(request.method)) return managementAnimation(request,env,origin || "");
    if (url.pathname === "/api/management/forums" && ["GET","POST","PATCH","DELETE"].includes(request.method)) return managementForums(request,env,origin || "");
    if (url.pathname === "/api/management/weekly-activity-reports" && ["GET","POST"].includes(request.method)) return managementWeeklyActivityReports(request,env,origin || "");
    if (url.pathname === "/api/management/field-tracking" && request.method === "GET") return managementFieldTracking(request,env,origin || "");
    if (url.pathname === "/api/management/field-files" && request.method === "GET") return managementFieldFile(request,env,origin || "");
    if (url.pathname === "/api/management/monthly-coverage" && request.method === "GET") return managementMonthlyCoverage(request,env,origin || "");
    if (url.pathname === "/api/management/client-frequency" && request.method === "GET") return managementClientFrequency(request,env,origin || "");
    if (url.pathname === "/api/management/animation-indicators" && request.method === "GET") return managementAnimationIndicators(request,env,origin || "");
    if (url.pathname === "/api/management/activity" && request.method === "GET") return managementActivity(request, env, origin || "");
    if (url.pathname === "/api/management/monthly-deadlines" && ["GET","POST"].includes(request.method)) return managementMonthlyDeadlines(request, env, origin || "");
    if (url.pathname === "/api/management/activity-plans" && ["GET","POST"].includes(request.method)) return managementActivityPlans(request, env, origin || "");
    if (url.pathname === "/api/management/activity-plans/files" && request.method === "POST") return uploadActivityPlanFile(request, env, origin || "");
    if (url.pathname === "/api/management/activity-plans/file" && request.method === "GET") return downloadActivityPlanFile(request, env, origin || "");
    if (url.pathname === "/api/management/vad" && ["GET","POST"].includes(request.method)) return managementVad(request, env, origin || "");
    if (url.pathname === "/api/management/programmes" && ["GET","POST"].includes(request.method)) return managementProgrammes(request, env, origin || "");
    if (url.pathname === "/api/management/dashboard/overview" && request.method === "GET") return managementDashboardOverview(request, env, origin || "");
    if (url.pathname === "/api/management/dashboard/metrics" && request.method === "GET") return managementDashboardMetrics(request, env, origin || "");
    if (url.pathname === "/api/management/supervisor-evaluations" && ["GET","POST"].includes(request.method)) return managementSupervisorEvaluations(request,env,origin || "");
    if (url.pathname === "/api/management/evaluations/monthly" && request.method === "GET") return managementMonthlyEvaluations(request, env, origin || "");
    if (url.pathname === "/api/management/closure-photo" && request.method === "GET") return managementClosurePhoto(request, env, origin || "");
    if (url.pathname === "/api/management/dashboard/progress" && request.method === "GET") return managementDashboardProgress(request, env, origin || "");
    if (url.pathname === "/api/management/portfolio" && request.method === "GET") return managementPortfolio(request, env, origin || "");
    if (url.pathname === "/api/management/portfolio-assignments" && ["POST","DELETE"].includes(request.method)) return managementPortfolioAssignments(request,env,origin || "");
    if (url.pathname === "/api/management/portfolio-import" && ["GET","POST"].includes(request.method)) return managementPortfolioImport(request,env,origin || "");
    if (url.pathname === "/api/management/clients" && request.method === "GET") return managementClients(request, env, origin || "");
    if (url.pathname === "/api/management/clients" && request.method === "PATCH") return updateManagementClient(request, env, origin || "");
    if (url.pathname === "/api/management/clients" && request.method === "POST") return saveManagementClient(request, env, origin || "");
    if (url.pathname === "/api/vm/planning/eligible-clients" && request.method === "GET") return vmEligibleClients(request, env, origin || "");
    if (url.pathname === "/api/vm/products" && request.method === "GET") return vmProducts(request, env, origin || "");
    if (url.pathname === "/api/vm/portfolio" && request.method === "GET") return vmPortfolio(request, env, origin || "");
    if (url.pathname === "/api/vm/planning/config" && request.method === "GET") return vmPlanningConfig(request, env, origin || "", url.searchParams.get("programme_id"));
    if (url.pathname === "/api/vm/planning/lines" && request.method === "POST") return addVmPlanningLines(request, env, origin || "");
    if (url.pathname === "/api/vm/planning/submit-day" && request.method === "POST") return submitVmPlanningDay(request, env, origin || "");
    if (url.pathname === "/api/vm/planning/submit-week" && request.method === "POST") return submitVmPlanningWeek(request, env, origin || "");
    if (url.pathname === "/api/vm/planning" && request.method === "GET") return vmPlanning(request, env, origin || "", url.searchParams.get("week"));
    if (url.pathname === "/api/vm/programmes" && request.method === "POST") return createVmProgramme(request, env, origin || "");
    const vmProgrammeSectorMatch = url.pathname.match(/^\/api\/vm\/programmes\/([^/]+)\/sector$/);
    if (vmProgrammeSectorMatch && request.method === "PATCH") return updateVmProgrammeSector(request, env, origin || "", decodeURIComponent(vmProgrammeSectorMatch[1]));
    if (url.pathname === "/api/vm/programmes" && request.method === "GET") return vmProgrammes(request, env, origin || "", url.searchParams.get("weeks"));
    if (url.pathname === "/api/vm/planning/derogations" && request.method === "GET") return vmPlanningDerogations(request, env, origin || "", url.searchParams.get("week"));
    if (url.pathname === "/api/vm/planning/metrics" && request.method === "GET") return vmPlanningMetrics(request, env, origin || "", url.searchParams.get("from"), url.searchParams.get("to"));
    if (url.pathname === "/api/vm/daily-sheet" && request.method === "GET") return vmDailySheet(request, env, origin || "", url.searchParams.get("date"));
    if (url.pathname === "/api/vm/garde" && request.method === "GET") return vmGarde(request, env, origin || "", url.searchParams.get("date"));
    if (url.pathname === "/api/vm/garde/photos" && request.method === "POST") return uploadGardePhoto(request, env, origin || "");
    if (url.pathname === "/api/vm/garde/finish" && request.method === "POST") return finishVmGarde(request, env, origin || "");
    if (url.pathname === "/api/vm/closure" && request.method === "GET") return vmDailyClosure(request, env, origin || "", url.searchParams.get("date"));
    if (url.pathname === "/api/vm/closure/config" && request.method === "GET") return vmClosureConfig(request, env, origin || "");
    if (url.pathname === "/api/vm/closure/progress") return vmClosureProgress(request, env, origin || "");
    if (url.pathname === "/api/vm/closure/photos" && request.method === "POST") {
      const reference = request.headers.get("X-Request-ID") || crypto.randomUUID();
      try {
        return await uploadClosurePhoto(request, env, origin || "");
      } catch (error) {
        console.error("VM_CLOSURE_PHOTO_UNHANDLED", JSON.stringify({
          reference, message: String(error), name: error?.name || "Error"
        }));
        return json({
          error: "closure_photo_upload_failed",
          message: `Le téléversement de la photo de clôture a échoué. Référence : ${reference}`
        }, 500, origin || "");
      }
    }
    if (url.pathname === "/api/vm/closure/sync" && request.method === "POST") {
      const reference = request.headers.get("X-Request-ID") || crypto.randomUUID();
      try {
        return await syncVmClosure(request, env, origin || "");
      } catch (error) {
        console.error("VM_CLOSURE_SYNC_UNHANDLED", JSON.stringify({
          reference, message: String(error), name: error?.name || "Error"
        }));
        return json({
          error: "closure_sync_failed",
          message: `La synchronisation de la clôture a échoué. Référence : ${reference}`
        }, 500, origin || "");
      }
    }
    const vmLineDeleteMatch = url.pathname.match(/^\/api\/vm\/line\/([^/]+)$/);
    if (vmLineDeleteMatch && request.method === "DELETE") return deleteVmPlanningLine(request, env, origin || "", decodeURIComponent(vmLineDeleteMatch[1]));
    const vmLineMatch = url.pathname.match(/^\/api\/vm\/line\/([^/]+)$/);
    if (vmLineMatch && request.method === "GET") return vmLineDetail(request, env, origin || "", decodeURIComponent(vmLineMatch[1]));
    if (url.pathname === "/api/vm/today" && request.method === "GET") return vmToday(request, env, origin || "", url.searchParams.get("date"));
    if (url.pathname === "/api/vm/occasionals" && request.method === "GET") return vmOccasionals(request, env, origin || "", url.searchParams.get("date"));
    if (url.pathname === "/api/vm/visits" && request.method === "POST") return saveVmVisit(request, env, origin || "");
    if (url.pathname === "/api/vm/order-proof" && request.method === "POST") return uploadOrderProof(request, env, origin || "");
    if (url.pathname === "/api/auth/me" && request.method === "GET") return authMe(request, env, origin || "");
    if (url.pathname === "/api/auth/logout" && request.method === "POST") return authLogout(request, env, origin || "");
    if (url.pathname === "/api/auth/first-login/request" && request.method === "POST") return issueEmailOtp(request, env, origin || "", "first_login");
    if (url.pathname === "/api/auth/first-login/verify" && request.method === "POST") return verifyEmailOtp(request, env, origin || "", "first_login");
    if (url.pathname === "/api/auth/recovery/request" && request.method === "POST") return issueEmailOtp(request, env, origin || "", "password_recovery");
    if (url.pathname === "/api/auth/recovery/verify" && request.method === "POST") return verifyEmailOtp(request, env, origin || "", "password_recovery");
    if ((url.pathname === "/api/auth/first-login" || url.pathname === "/api/auth/recovery") && request.method === "POST") {
      return json({ error: "use_request_and_verify_routes" }, 400, origin || "");
    }






async function tourneesApi(request, env, origin) {
  const user = await authenticatedSession(request, env);
  if (!user || !user.actif) return json({ error: "session_invalid" }, 401, origin);
  const db = env.PROVISIT_DB, now = new Date().toISOString();
  const isAdmin = user.role === "admin", isVm = user.role === "vm", isSupervisor = user.role === "superviseur";
  if (!isAdmin && !isVm && !isSupervisor) return json({ error: "forbidden" }, 403, origin);
  const teams = isSupervisor ? await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(user.id).all() : {results:[]};
  const teamIds = (teams.results || []).map(x => x.equipe_id);
  const allowedVm = async (vmId) => {
    if (isAdmin) return true;
    if (isVm) return vmId === user.id;
    if (!teamIds.length) return false;
    const row = await db.prepare("SELECT 1 ok FROM profiles WHERE id=? AND equipe_id IN ("+teamIds.map(()=>"?").join(",")+")").bind(vmId,...teamIds).first();
    return Boolean(row);
  };
  const notify = async (profileId,type,titre,corps,metadata={}) => db.prepare(
    "INSERT INTO notifications (id,profile_id,type,titre,corps,lue,metadata,created_at) VALUES (?,?,?,?,?,0,?,?)"
  ).bind(crypto.randomUUID(),profileId,type,titre,corps,JSON.stringify(metadata),now).run();
  if (request.method === "GET") {
    const toursRes = isAdmin
      ? await db.prepare("SELECT * FROM tournees ORDER BY created_at DESC").all()
      : isVm
        ? await db.prepare("SELECT * FROM tournees WHERE demandeur_id=? ORDER BY created_at DESC").bind(user.id).all()
        : teamIds.length
          ? await db.prepare("SELECT t.* FROM tournees t JOIN profiles p ON p.id=t.demandeur_id WHERE p.equipe_id IN ("+teamIds.map(()=>"?").join(",")+") ORDER BY t.created_at DESC").bind(...teamIds).all()
          : {results:[]};
    const tours = toursRes.results || [], ids = tours.map(t=>t.id);
    let jours=[], rapports=[], rencontres=[], planifications=[], clients=[], decouvertes=[], noms={};
    if (ids.length) {
      const q = ids.map(()=>"?").join(",");
      jours=(await db.prepare("SELECT * FROM tournee_jours WHERE tournee_id IN ("+q+") ORDER BY jour").bind(...ids).all()).results||[];
      const dayIds=jours.map(x=>x.id);
      if(dayIds.length){
        const dq=dayIds.map(()=>"?").join(",");
        planifications=(await db.prepare("SELECT p.id,p.tournee_jour_id,p.client_id,c.nom FROM tournee_programmations p LEFT JOIN clients c ON c.id=p.client_id WHERE p.tournee_jour_id IN ("+dq+")").bind(...dayIds).all()).results||[];
        rapports=(await db.prepare("SELECT * FROM tournee_rapports WHERE tournee_jour_id IN ("+dq+")").bind(...dayIds).all()).results||[];
      }
      const reportIds=rapports.map(x=>x.id);
      if(reportIds.length){const rq=reportIds.map(()=>"?").join(",");rencontres=(await db.prepare("SELECT * FROM tournee_rencontres WHERE rapport_id IN ("+rq+") ORDER BY created_at").bind(...reportIds).all()).results||[];}
      const vmIds=[...new Set(tours.map(x=>x.demandeur_id))];
      if(vmIds.length){const vq=vmIds.map(()=>"?").join(",");const rows=(await db.prepare("SELECT id,full_name FROM profiles WHERE id IN ("+vq+")").bind(...vmIds).all()).results||[];noms=Object.fromEntries(rows.map(x=>[x.id,x.full_name]));}
    }
    if(isVm){
      const rows=(await db.prepare("SELECT c.id,c.nom,c.centre,c.specialite,c.potentiel FROM portefeuille p JOIN clients c ON c.id=p.client_id WHERE p.vm_id=? AND c.actif=1 ORDER BY c.nom").bind(user.id).all()).results||[];
      clients=rows;
    }
    if(isAdmin) decouvertes=(await db.prepare("SELECT d.*,r.tournee_jour_id FROM tournee_decouvertes d JOIN tournee_rapports r ON r.id=d.rapport_id WHERE d.statut='EN_ATTENTE' ORDER BY d.created_at DESC").all()).results||[];
    return json({tours,jours,rapports,rencontres,planifications,clients,decouvertes,noms,hasPortfolio:clients.length>0},200,origin);
  }
  if(request.method!=="POST") return json({error:"method_not_allowed"},405,origin);
  const body=await requestJson(request), action=body?.action;
  const fail=(message,status=400)=>json({error:"invalid_action",message},status,origin);
  const getTour=async id=>db.prepare("SELECT * FROM tournees WHERE id=?").bind(id).first();
  const getJour=async id=>db.prepare("SELECT j.*,t.demandeur_id,t.statut tournee_statut,t.id tournee_id FROM tournee_jours j JOIN tournees t ON t.id=j.tournee_id WHERE j.id=?").bind(id).first();
  try {
    if(action==="request"){
      if(!isVm)return fail("Seuls les visiteurs médicaux peuvent demander une tournée.",403);
      const zone=String(body.zone||"").trim(), start=String(body.date_debut||""), end=String(body.date_fin||"");
      const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Porto-Novo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
      if(zone.length<2||zone.length>160||!/^\d{4}-\d{2}-\d{2}$/.test(start)||!/^\d{4}-\d{2}-\d{2}$/.test(end)||end<start||start<today||(Date.parse(end)-Date.parse(start))/86400000>30)return fail("Vérifiez la zone et les dates de la tournée (31 jours maximum).");
      const port=await db.prepare("SELECT COUNT(*) n FROM portefeuille WHERE vm_id=?").bind(user.id).first();
      const id=crypto.randomUUID();
      await db.prepare("INSERT INTO tournees(id,demandeur_id,zone,date_debut,date_fin,avec_portefeuille,statut,created_at,updated_at) VALUES(?,?,?,?,?,?, 'EN_ATTENTE',?,?)").bind(id,user.id,zone,start,end,port.n>0?1:0,now,now).run();
      const admins=(await db.prepare("SELECT id FROM profiles WHERE role='admin' AND actif=1").all()).results||[];
      for(const a of admins) await notify(a.id,"TOURNEE_DEMANDE","Nouvelle demande de tournée",user.full_name+" demande une tournée à "+zone+" du "+start+" au "+end+".",{tournee_id:id,demandeur_id:user.id});
      return json({ok:true,id},200,origin);
    }
    if(action==="decide"){
      if(!isAdmin)return fail("Action réservée à l’administrateur.",403);
      const t=await getTour(body.tournee_id);if(!t||t.statut!=="EN_ATTENTE")return fail("Cette demande a déjà été traitée ou n’existe plus.");
      const approve=body.approuver===true, motif=String(body.motif||"").trim();
      await db.prepare("UPDATE tournees SET statut=?,decision_admin_id=?,decision_at=?,motif_refus=?,updated_at=? WHERE id=?").bind(approve?"APPROUVEE":"REFUSEE",user.id,now,approve?null:(motif||null),now,t.id).run();
      if(approve){const start=new Date(t.date_debut+"T00:00:00Z"),end=new Date(t.date_fin+"T00:00:00Z");const stmts=[];for(let d=new Date(start);d<=end;d.setUTCDate(d.getUTCDate()+1)){stmts.push(db.prepare("INSERT OR IGNORE INTO tournee_jours(id,tournee_id,jour,statut) VALUES(?,?,?,'A_DEMARRER')").bind(crypto.randomUUID(),t.id,d.toISOString().slice(0,10)));}if(stmts.length)await db.batch(stmts);}
      await notify(t.demandeur_id,approve?"TOURNEE_APPROUVEE":"TOURNEE_REFUSEE",approve?"Tournée approuvée":"Tournée refusée",approve?"Votre tournée à "+t.zone+" est approuvée.":"Votre tournée à "+t.zone+" a été refusée."+(motif?" Motif : "+motif:""),{tournee_id:t.id});
      return json({ok:true},200,origin);
    }
    if(action==="add_plan"){
      const j=await getJour(body.jour_id);if(!j||!await allowedVm(j.demandeur_id)||j.demandeur_id!==user.id||j.statut!=="A_DEMARRER")return fail("Vous ne pouvez pas modifier cette programmation.",403);
      const client=await db.prepare("SELECT 1 ok FROM portefeuille WHERE vm_id=? AND client_id=?").bind(user.id,body.client_id).first();if(!client)return fail("Client absent de votre portefeuille.");
      const id=crypto.randomUUID();await db.prepare("INSERT INTO tournee_programmations(id,tournee_jour_id,client_id,created_at) VALUES(?,?,?,?)").bind(id,j.id,body.client_id,now).run();return json({ok:true,id},200,origin);
    }
    if(action==="remove_plan"){
      const p=await db.prepare("SELECT p.id,j.statut,j.tournee_id,t.demandeur_id FROM tournee_programmations p JOIN tournee_jours j ON j.id=p.tournee_jour_id JOIN tournees t ON t.id=j.tournee_id WHERE p.id=?").bind(body.id).first();
      if(!p||p.demandeur_id!==user.id||p.statut!=="A_DEMARRER")return fail("Suppression non autorisée.",403);
      await db.prepare("DELETE FROM tournee_programmations WHERE id=?").bind(p.id).run();return json({ok:true},200,origin);
    }
    if(action==="start"){
      if(!isVm)return fail("Action réservée au visiteur.",403);
      const t=await getTour(body.tournee_id),today=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Porto-Novo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
      if(!t||t.demandeur_id!==user.id||!["APPROUVEE","EN_COURS"].includes(t.statut)||body.jour!==today||body.jour<t.date_debut||body.jour>t.date_fin)return fail("Tournée non approuvée ou journée ne correspondant pas à la date du jour.");
      const existing=await db.prepare("SELECT * FROM tournee_jours WHERE tournee_id=? AND jour=?").bind(t.id,today).first();
      if(existing?.statut==="TERMINEE")return fail("Cette journée est déjà clôturée.");
      const jid=existing?.id||crypto.randomUUID();
      await db.prepare("INSERT INTO tournee_jours(id,tournee_id,jour,statut,demarree_at) VALUES(?,?,?,'EN_COURS',?) ON CONFLICT(tournee_id,jour) DO UPDATE SET statut='EN_COURS',demarree_at=COALESCE(tournee_jours.demarree_at,excluded.demarree_at)").bind(jid,t.id,today,now).run();
      await db.prepare("UPDATE tournees SET statut='EN_COURS',updated_at=? WHERE id=?").bind(now,t.id).run();
      await db.prepare("INSERT OR IGNORE INTO tournee_rapports(id,tournee_jour_id,resume,created_at,updated_at) VALUES(?,?,'',?,?)").bind(crypto.randomUUID(),jid,now,now).run();
      return json({ok:true,id:jid},200,origin);
    }
    if(action==="save_report"||action==="submit_report"){
      const j=await getJour(body.jour_id);if(!j||j.demandeur_id!==user.id||!["EN_COURS","EFFECTUEE"].includes(j.statut)||j.tournee_statut!=="EN_COURS")return fail("Rapport non accessible.",403);
      const report=await db.prepare("SELECT * FROM tournee_rapports WHERE tournee_jour_id=?").bind(j.id).first();if(!report||report.soumis_at)return fail("Rapport déjà soumis.");
      const resume=String(body.resume??report.resume??""),obs=String(body.observations??report.observations??"");
      if(action==="submit_report"&&!resume.trim())return fail("Le résumé de la tournée est obligatoire.");
      await db.prepare("UPDATE tournee_rapports SET resume=?,observations=?,updated_at=? WHERE id=?").bind(resume,obs||null,now,report.id).run();
      if(action==="submit_report"){
        await db.prepare("UPDATE tournee_rapports SET soumis_at=? WHERE id=?").bind(now,report.id).run();
        await db.prepare("UPDATE tournee_jours SET statut='TERMINEE',terminee_at=? WHERE id=?").bind(now,j.id).run();
        const remaining=await db.prepare("SELECT COUNT(*) n FROM tournee_jours WHERE tournee_id=? AND statut<>'TERMINEE'").bind(j.tournee_id).first();
        if(remaining.n===0)await db.prepare("UPDATE tournees SET statut='TERMINEE',updated_at=? WHERE id=?").bind(now,j.tournee_id).run();
      }
      return json({ok:true},200,origin);
    }
    if(action==="add_encounter"){
      const report=await db.prepare("SELECT r.*,j.statut jour_statut,t.id tour_id,t.demandeur_id,t.statut tour_statut,t.avec_portefeuille FROM tournee_rapports r JOIN tournee_jours j ON j.id=r.tournee_jour_id JOIN tournees t ON t.id=j.tournee_id WHERE r.id=?").bind(body.rapport_id).first();
      if(!report||report.demandeur_id!==user.id||report.soumis_at||report.tour_statut!=="EN_COURS"||!["EN_COURS","EFFECTUEE"].includes(report.jour_statut))return fail("Ajout de rencontre non autorisé.",403);
      if(body.nouveau){
        const nom=String(body.nom||"").trim(),specialite=String(body.specialite||""),potentiel=String(body.potentiel||""),secteur=String(body.secteur||user.secteur||"");
        if(nom.length<2||!specialite||!potentiel||!secteur)return fail("Nom, spécialité, potentiel et secteur sont obligatoires.");
        if(user.secteur&&secteur!==user.secteur)return fail("Le secteur doit correspondre à votre secteur.");
        const id=crypto.randomUUID(),nowIso=now;
        await db.prepare("INSERT INTO tournee_decouvertes(id,rapport_id,nom,centre,specialite,potentiel,secteur,contacts,notes,statut,created_at) VALUES(?,?,?,?,?,?,?,?,?,'EN_ATTENTE',?)").bind(id,report.id,nom,body.centre||null,specialite,potentiel,secteur,body.telephone||null,body.notes||null,nowIso).run();
        await db.prepare("INSERT INTO tournee_rencontres(id,rapport_id,client_id,nom,centre,specialite,potentiel,telephone,notes,nouveau_prescripteur,created_at) VALUES(?,?,NULL,?,?,?,?,?,?,1,?)").bind(crypto.randomUUID(),report.id,nom,body.centre||null,specialite,potentiel,body.telephone||null,body.notes||null,nowIso).run();
        return json({ok:true,id},200,origin);
      }
      const nom=String(body.nom||"").trim();if(!nom)return fail("Indiquez le nom de la personne rencontrée.");
      let client=null;
      if(report.avec_portefeuille){
        client=await db.prepare("SELECT c.* FROM portefeuille p JOIN clients c ON c.id=p.client_id WHERE p.vm_id=? AND p.client_id=?").bind(user.id,body.client_id).first();
        if(!client)return fail("Sélectionnez un client de votre portefeuille.");
      }
      await db.prepare("INSERT INTO tournee_rencontres(id,rapport_id,client_id,nom,centre,specialite,potentiel,telephone,notes,nouveau_prescripteur,created_at) VALUES(?,?,?,?,?,?,?,?,?,0,?)").bind(crypto.randomUUID(),report.id,client?.id||null,client?.nom||nom,client?.centre||body.centre||null,client?.specialite||null,client?.potentiel||null,body.telephone||null,body.notes||null,now).run();
      return json({ok:true},200,origin);
    }
    if(action==="start_gps"||action==="finish_gps"){
      const j=await getJour(body.jour_id);if(!j||j.demandeur_id!==user.id||j.statut!=="EN_COURS")return fail("Journée non accessible.",403);
      const lat=Number(body.latitude),lon=Number(body.longitude);
      if(!Number.isFinite(lat)||!Number.isFinite(lon)||lat < -90||lat>90||lon < -180||lon>180)return fail("Coordonnées GPS invalides.");
      const prefix=action==="start_gps"?"latitude_depart=?,longitude_depart=?":"latitude_cloture=?,longitude_cloture=?";
      await db.prepare("UPDATE tournee_jours SET "+prefix+" WHERE id=?").bind(lat,lon,j.id).run();return json({ok:true},200,origin);
    }
    if(action==="mark_done"){
      const j=await getJour(body.jour_id);const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Porto-Novo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
      if(!j||j.demandeur_id!==user.id||j.statut!=="EN_COURS"||j.jour!==today||j.tournee_statut!=="EN_COURS")return fail("Journée non démarrée, hors date ou déjà clôturée.");
      await db.prepare("UPDATE tournee_jours SET statut='EFFECTUEE',terminee_at=COALESCE(terminee_at,?) WHERE id=?").bind(now,j.id).run();return json({ok:true},200,origin);
    }
    if(action==="validate_discovery"){
      if(!isAdmin)return fail("Action réservée à l’administration.",403);
      const d=await db.prepare("SELECT * FROM tournee_decouvertes WHERE id=? AND statut='EN_ATTENTE'").bind(body.id).first();if(!d)return fail("Cette découverte a déjà été traitée ou est introuvable.");
      const report=await db.prepare("SELECT t.demandeur_id FROM tournee_rapports r JOIN tournee_jours j ON j.id=r.tournee_jour_id JOIN tournees t ON t.id=j.tournee_id WHERE r.id=?").bind(d.rapport_id).first();if(!report)return fail("Tournée introuvable.");
      const clientId=crypto.randomUUID(),freq=d.potentiel==="GROS"?4:d.potentiel==="MOYEN"?2:1;
      await db.batch([
        db.prepare("INSERT INTO clients(id,nom,centre,specialite,potentiel,secteur,contacts,observations,frequence_visite_mensuelle,actif,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,1,?,?)").bind(clientId,d.nom,d.centre,d.specialite,d.potentiel,d.secteur,d.contacts,d.notes,freq,now,now),
        db.prepare("INSERT INTO portefeuille(id,client_id,vm_id,created_at) VALUES(?,?,?,?)").bind(crypto.randomUUID(),clientId,report.demandeur_id,now),
        db.prepare("UPDATE tournee_decouvertes SET statut='AJOUTE',client_id=?,valide_par=?,valide_at=? WHERE id=?").bind(clientId,user.id,now,d.id)
      ]);
      return json({ok:true,id:clientId},200,origin);
    }
    return fail("Action de tournée inconnue.");
  } catch(error) {
    console.error("TOURNEES_API_ERROR",error);
    return json({error:"tournees_operation_failed",message:error?.message||"Opération impossible."},500,origin);
  }
}



function validWeekStart(value){
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const d=new Date(value+"T00:00:00Z");
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value&&d.getUTCDay()===1;
}

async function vmWeeklyReportingPdf(request,env,origin,week){
  const session=await authenticatedSession(request,env);
  if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
  if(session.role!=="vm")return json({error:"role_not_allowed"},403,origin);
  if(!validWeekStart(week))return json({error:"invalid_week"},400,origin);
  const profile=await env.PROVISIT_DB.prepare("SELECT full_name,secteur FROM profiles WHERE id=? LIMIT 1").bind(session.id).first();
  const reportRequest=new Request(new URL("/api/vm/reporting?week="+encodeURIComponent(week),request.url),{method:"GET",headers:request.headers});
  const reportResponse=await vmWeeklyReporting(reportRequest,env,origin);
  if(!reportResponse.ok)return reportResponse;
  const payload=await reportResponse.json();
  const reporting=payload.reporting||{}, taux=payload.taux||[];
  let visaName="";
  if(reporting.visa_superviseur_id){
    const visa=await env.PROVISIT_DB.prepare("SELECT full_name FROM profiles WHERE id=? LIMIT 1").bind(reporting.visa_superviseur_id).first();
    visaName=visa?.full_name||"";
  }
  const pdf=await PDFDocument.create();
  pdf.setTitle("Reporting hebdomadaire Provisit - "+week);
  pdf.setAuthor("Provisit");
  const font=await pdf.embedFont(StandardFonts.Helvetica);
  const bold=await pdf.embedFont(StandardFonts.HelveticaBold);
  let logo=null;
  try{logo=await pdf.embedPng(Uint8Array.from(atob(LOGO_PNG_BASE64),c=>c.charCodeAt(0)));}catch{}
  const royal=rgb(0.082,0.294,0.678), emerald=rgb(0.149,0.6,0.463), ink=rgb(0.11,0.13,0.16), grey=rgb(0.55,0.58,0.64), pale=rgb(0.96,0.975,0.995);
  const wrap=(value,maxChars)=>{const words=String(value||"—").split(/\\s+/);const out=[];let line="";for(const word of words){if((line+" "+word).trim().length>maxChars&&line){out.push(line);line=word;}else line=(line+" "+word).trim();}if(line)out.push(line);return out;};
  let page=pdf.addPage([595.28,841.89]), y=800;
  const x0=40;
  const header=()=>{
    page.drawRectangle({x:0,y:735,width:595.28,height:106.89,color:pale});
    page.drawRectangle({x:0,y:735,width:6,height:106.89,color:royal});
    if(logo)page.drawImage(logo,{x:472,y:762,width:78,height:58});
    page.drawText("GRAAL MEDICAL SOLUTIONS",{x:x0,y:800,size:16,font:bold,color:royal});
    page.drawText("REPORTING HEBDOMADAIRE",{x:x0,y:777,size:10,font:bold,color:emerald});
    page.drawText("Semaine du "+week,{x:x0,y:760,size:10,font,color:ink});
    page.drawText("VM : "+String(profile?.full_name||"")+"    Secteur : "+String(profile?.secteur||""),{x:x0,y:744,size:9,font,color:grey});
  };
  header(); y=710;
  page.drawText("Synthèse des visites (calculée automatiquement)",{x:x0,y,size:11,font:bold,color:royal}); y-=18;
  const headers=["Cible","Prévu","Réalisé","Taux"], widths=[220,80,80,80]; let x=x0;
  headers.forEach((h,i)=>{page.drawRectangle({x,y:y-16,width:widths[i],height:16,color:royal});page.drawText(h,{x:x+4,y:y-12,size:8,font:bold,color:rgb(1,1,1)});x+=widths[i];});
  y-=16;
  for(const t of taux){
    x=x0;const cells=[String(t.libelle||t.cible||"—").replace(/_/g," "),String(t.prevues??0),String(t.realisees??0),Math.round(Number(t.taux||0)*100)+"%"];
    cells.forEach((cell,i)=>{page.drawRectangle({x,y:y-16,width:widths[i],height:16,borderColor:rgb(0.85,0.87,0.9),borderWidth:0.5});page.drawText(cell,{x:x+4,y:y-12,size:8,font,color:ink});x+=widths[i];});y-=16;
  }
  if(payload.scorePondere?.score_pondere_pourcentage!==undefined){y-=8;page.drawText("Score pondéré : "+payload.scorePondere.score_pondere_pourcentage+"%",{x:x0,y,size:9,font:bold,color:emerald});}
  y-=28;
  const sections=[
    ["Analyse générale des visites / marketing",reporting.analyse_generale],
    ["Points forts de la semaine",reporting.points_forts],
    ["Veille concurrentielle",reporting.veille_concurrentielle],
    ["Suggestions / apports",reporting.suggestions],
    ["Appréciation personnelle",reporting.appreciation_personnelle],
    ["Appréciations et recommandations du superviseur",reporting.appreciation_superviseur||reporting.recommandations_superviseur]
  ];
  for(const [label,value] of sections){
    if(y<105){page=pdf.addPage([595.28,841.89]);y=790;page.drawRectangle({x:0,y:790,width:595.28,height:51.89,color:pale});page.drawRectangle({x:0,y:790,width:6,height:51.89,color:royal});if(logo)page.drawImage(logo,{x:500,y:799,width:45,height:34});page.drawText("GRAAL MEDICAL SOLUTIONS",{x:x0,y:817,size:11,font:bold,color:royal});page.drawText("Reporting hebdomadaire · Semaine du "+week,{x:x0,y:801,size:8,font,color:grey});y=770;}
    page.drawText(label,{x:x0,y,size:9.5,font:bold,color:emerald});y-=13;
    for(const line of wrap(value,95).slice(0,8)){page.drawText(line,{x:x0,y,size:9,font,color:ink});y-=12;}
    y-=8;
  }
  if(y>40)page.drawText(visaName?"Visé électroniquement par "+visaName:"En attente de visa du superviseur",{x:x0,y,size:9,font:bold,color:visaName?emerald:grey});
  const bytes=await pdf.save();
  return new Response(bytes,{status:200,headers:{"content-type":"application/pdf","content-disposition":'attachment; filename="reporting-'+week+'.pdf"',"cache-control":"no-store","access-control-allow-origin":origin||"*","access-control-allow-headers":"Authorization, Content-Type","access-control-allow-methods":"GET, OPTIONS"}});
}

async function vmWeeklyReporting(request,env,origin){
  const session=await authenticatedSession(request,env);
  if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
  if(session.role!=="vm")return json({error:"role_not_allowed"},403,origin);
  const url=new URL(request.url),week=url.searchParams.get("week");
  if(!validWeekStart(week))return json({error:"invalid_week"},400,origin);
  const db=env.PROVISIT_DB;
  if(request.method==="GET"){
    const [report,targets,teamTargets,teamWeights,vmWeights,progress,score]=await Promise.all([
      db.prepare("SELECT * FROM reporting_hebdomadaire WHERE vm_id=? AND semaine_debut=? LIMIT 1").bind(session.id,week).first(),
      db.prepare("SELECT cible,libelle,quota_hebdomadaire,ordre FROM vm_quotas_cibles WHERE vm_id=? ORDER BY ordre").bind(session.id).all(),
      db.prepare("SELECT cible,libelle,quota_hebdomadaire,ordre FROM quotas_cibles WHERE equipe_id=? ORDER BY ordre").bind(session.equipe_id||"").all(),
      db.prepare("SELECT specialite,poids FROM poids_specialite_visite WHERE equipe_id=?").bind(session.equipe_id||"").all(),
      db.prepare("SELECT specialite,poids FROM vm_poids_specialite_visite WHERE vm_id=?").bind(session.id).all(),
      db.prepare(`SELECT CASE WHEN pl.type_visite='PHARMACIE' THEN 'PHARMACIES' ELSE COALESCE(csm.cible,'AUTRES_SPECIALITES') END AS cible,
        COUNT(DISTINCT pl.id) AS prevues,
        COUNT(DISTINCT CASE WHEN v.id IS NOT NULL THEN pl.id END) AS realisees
        FROM programmes_hebdomadaires ph JOIN programme_lignes pl ON pl.programme_id=ph.id
        JOIN clients c ON c.id=pl.client_id
        LEFT JOIN cible_specialite_map csm ON csm.equipe_id=? AND csm.specialite=c.specialite
        LEFT JOIN visites v ON v.programme_ligne_id=pl.id AND v.statut='REALISEE'
        LEFT JOIN programme_jours_validation jv ON jv.programme_id=ph.id AND jv.jour=pl.jour
        WHERE ph.vm_id=? AND ph.semaine_debut=? AND (ph.statut IN ('VALIDE','VERROUILLE') OR jv.statut='VALIDE')
        GROUP BY 1 ORDER BY 1`).bind(session.equipe_id||"",session.id,week).all(),
      db.prepare(`SELECT SUM(COALESCE(vw.poids,tw.poids,1)) AS points_prevus,
        SUM(CASE WHEN v.id IS NOT NULL THEN COALESCE(vw.poids,tw.poids,1) ELSE 0 END) AS points_realises
        FROM programmes_hebdomadaires ph JOIN programme_lignes pl ON pl.programme_id=ph.id
        JOIN clients c ON c.id=pl.client_id
        LEFT JOIN visites v ON v.programme_ligne_id=pl.id AND v.statut='REALISEE'
        LEFT JOIN programme_jours_validation jv ON jv.programme_id=ph.id AND jv.jour=pl.jour
        LEFT JOIN vm_poids_specialite_visite vw ON vw.vm_id=ph.vm_id AND vw.specialite=c.specialite
        LEFT JOIN poids_specialite_visite tw ON tw.equipe_id=? AND tw.specialite=c.specialite
        WHERE ph.vm_id=? AND ph.semaine_debut=? AND pl.type_visite='MEDICAL'
          AND (ph.statut IN ('VALIDE','VERROUILLE') OR jv.statut='VALIDE')`).bind(session.equipe_id||"",session.id,week).first()
    ]);
    const targetRows=(targets.results||[]).length?(targets.results||[]):(teamTargets.results||[]);
    const progressMap=new Map((progress.results||[]).map(x=>[x.cible,x]));
    const taux=targetRows.map(t=>{const p=progressMap.get(t.cible)||{};const prevues=Number(p.prevues||0),realisees=Number(p.realisees||0);return {cible:t.cible,libelle:t.libelle,prevues,realisees,taux:prevues?realisees/prevues:0,quota_hebdomadaire:t.quota_hebdomadaire};});
    const planned=Number(score?.points_prevus||0),done=Number(score?.points_realises||0);
    return json({reporting:report||{},taux,scorePondere:planned?{score_pondere_pourcentage:Math.round(done/planned*1000)/10}:null},200,origin);
  }
  if(request.method==="POST"){
    const body=await requestJson(request),fields=["analyse_generale","points_forts","veille_concurrentielle","suggestions","appreciation_personnelle"];
    const values=fields.map(k=>typeof body?.[k]==="string"?body[k].slice(0,10000):null);
    const existing=await db.prepare("SELECT id FROM reporting_hebdomadaire WHERE vm_id=? AND semaine_debut=?").bind(session.id,week).first();
    const now=new Date().toISOString();
    if(existing){
      await db.prepare("UPDATE reporting_hebdomadaire SET analyse_generale=?,points_forts=?,veille_concurrentielle=?,suggestions=?,appreciation_personnelle=?,updated_at=? WHERE id=?").bind(...values,now,existing.id).run();
      return json({ok:true,id:existing.id},200,origin);
    }
    const id=crypto.randomUUID();
    await db.prepare("INSERT INTO reporting_hebdomadaire(id,vm_id,semaine_debut,analyse_generale,points_forts,veille_concurrentielle,suggestions,appreciation_personnelle,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(id,session.id,week,...values,now,now).run();
    return json({ok:true,id},201,origin);
  }
  return json({error:"method_not_allowed"},405,origin);
}

async function managementWeeklyReporting(request,env,origin){
  const session=await authenticatedSession(request,env);
  if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
  const admin=session.role==="admin",supervisor=session.role==="superviseur",readOnly=session.role==="superviseur_obs";
  if(!admin&&!supervisor&&!readOnly)return json({error:"role_not_allowed"},403,origin);
  const db=env.PROVISIT_DB,url=new URL(request.url),week=url.searchParams.get("week");
  if(!validWeekStart(week))return json({error:"invalid_week"},400,origin);
  const teams=admin?{results:(await db.prepare("SELECT id,nom FROM equipes ORDER BY nom").all()).results||[]}:await db.prepare("SELECT e.id,e.nom FROM superviseur_equipes se JOIN equipes e ON e.id=se.equipe_id WHERE se.superviseur_id=? ORDER BY e.nom").bind(session.id).all();
  const teamIds=(teams.results||[]).map(x=>x.id);
  const rows=admin
    ? await db.prepare("SELECT r.*,p.full_name,p.equipe_id FROM reporting_hebdomadaire r JOIN profiles p ON p.id=r.vm_id WHERE r.semaine_debut=? ORDER BY r.created_at DESC").bind(week).all()
    : teamIds.length
      ? await db.prepare("SELECT r.*,p.full_name,p.equipe_id FROM reporting_hebdomadaire r JOIN profiles p ON p.id=r.vm_id WHERE r.semaine_debut=? AND p.equipe_id IN ("+teamIds.map(()=>"?").join(",")+") ORDER BY r.created_at DESC").bind(week,...teamIds).all()
      : {results:[]};
  if(request.method==="GET")return json({rows:rows.results||[],equipes:teams.results||[]},200,origin);
  if(request.method!=="PATCH")return json({error:"method_not_allowed"},405,origin);
  if(readOnly)return json({error:"read_only_role"},403,origin);
  const body=await requestJson(request),id=String(body?.id||"");
  const row=(rows.results||[]).find(x=>x.id===id);
  if(!row)return json({error:"reporting_not_found"},404,origin);
  const appreciation=typeof body?.appreciation==="string"?body.appreciation.slice(0,10000):null;
  const recommandations=typeof body?.recommandations==="string"?body.recommandations.slice(0,10000):null;
  if(admin)await db.prepare("UPDATE reporting_hebdomadaire SET appreciation_admin=?,recommandations_admin=?,visa_admin_id=?,visa_admin_at=?,updated_at=? WHERE id=?").bind(appreciation,recommandations,session.id,new Date().toISOString(),new Date().toISOString(),id).run();
  else await db.prepare("UPDATE reporting_hebdomadaire SET appreciation_superviseur=?,recommandations_superviseur=?,visa_superviseur_id=?,visa_horodatage=?,updated_at=? WHERE id=?").bind(appreciation,recommandations,session.id,new Date().toISOString(),new Date().toISOString(),id).run();
  return json({ok:true},200,origin);
}





async function managementGrossisteSync(request,env,origin){
 const session=await authenticatedSession(request,env);
 if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
 if(session.role!=="admin")return json({error:"admin_required"},403,origin);
 const db=env.PROVISIT_DB,url=new URL(request.url),now=new Date().toISOString();
 if(request.method==="GET"){
  const runId=url.searchParams.get("run_id")||"";
  const [runs,grossistes,catalog,validations,captureRows,salesRows,mappings]=await Promise.all([
   db.prepare("SELECT * FROM grossiste_sync_runs ORDER BY started_at DESC LIMIT 100").all(),
   db.prepare("SELECT id,nom,actif FROM grossistes ORDER BY nom").all(),
   db.prepare("SELECT id,nom,equipe_id FROM produits WHERE actif=1 ORDER BY nom").all(),
   db.prepare("SELECT grossiste_id,date_capture FROM grossiste_capture_validations").all(),
   db.prepare("SELECT grossiste_id,date_capture,created_at FROM grossiste_ventes_snapshots ORDER BY created_at DESC LIMIT 3000").all(),
   db.prepare("SELECT * FROM grossiste_ventes_journalieres ORDER BY date_capture DESC,produit_source LIMIT 1500").all(),
   db.prepare("SELECT grossiste_id,code_externe,produit_id FROM mappings_produits_grossistes").all()
  ]);
  let pages={results:[]},stockRows={results:[]};
  if(runId){
   [pages,stockRows]=await Promise.all([
    db.prepare("SELECT * FROM grossiste_sync_preview_pages WHERE sync_run_id=? ORDER BY page_order").bind(runId).all(),
    db.prepare("SELECT id,code_externe,designation_source,stock_quantity,order_quantity,cumulative_quantity,produit_id,reviewed,created_at FROM grossiste_sales_snapshots WHERE sync_run_id=? ORDER BY designation_source").bind(runId).all()
   ]);
  }else{
   const first=(runs.results||[])[0];
   if(first){[pages,stockRows]=await Promise.all([
    db.prepare("SELECT * FROM grossiste_sync_preview_pages WHERE sync_run_id=? ORDER BY page_order").bind(first.id).all(),
    db.prepare("SELECT id,code_externe,designation_source,stock_quantity,order_quantity,cumulative_quantity,produit_id,reviewed,created_at FROM grossiste_sales_snapshots WHERE sync_run_id=? ORDER BY designation_source").bind(first.id).all()
   ]);}
  }
  return json({runs:runs.results||[],grossistes:grossistes.results||[],catalog:catalog.results||[],validations:validations.results||[],captureRows:captureRows.results||[],salesRows:salesRows.results||[],mappings:mappings.results||[],pages:pages.results||[],stockRows:stockRows.results||[]},200,origin);
 }
 if(request.method!=="POST")return json({error:"method_not_allowed"},405,origin);
 const body=await requestJson(request),action=String(body?.action||"");
 if(action==="mapping"){
  const grossisteId=String(body.grossiste_id||""),code=String(body.code_externe||"").trim(),productId=String(body.produit_id||"");
  if(!grossisteId||!code||!productId)return json({error:"invalid_mapping"},400,origin);
  if(!await db.prepare("SELECT id FROM grossistes WHERE id=?").bind(grossisteId).first())return json({error:"grossiste_not_found"},404,origin);
  if(!await db.prepare("SELECT id FROM produits WHERE id=? AND actif=1").bind(productId).first())return json({error:"product_not_found"},404,origin);
  await db.batch([
   db.prepare("INSERT INTO mappings_produits_grossistes(id,grossiste_id,code_externe,produit_id,created_at) VALUES(?,?,?,?,?) ON CONFLICT(grossiste_id,code_externe) DO UPDATE SET produit_id=excluded.produit_id").bind(crypto.randomUUID(),grossisteId,code,productId,now),
   db.prepare("UPDATE grossiste_sales_snapshots SET produit_id=? WHERE grossiste_id=? AND code_externe=?").bind(productId,grossisteId,code)
  ]);
  return json({ok:true},200,origin);
 }
 if(action==="page_review"){
  const pageId=String(body.page_id||""),status=String(body.status||"");
  if(!pageId||!["approved","rejected"].includes(status))return json({error:"invalid_page_review"},400,origin);
  const page=await db.prepare("SELECT id,sync_run_id FROM grossiste_sync_preview_pages WHERE id=?").bind(pageId).first();
  if(!page)return json({error:"page_not_found"},404,origin);
  await db.prepare("UPDATE grossiste_sync_preview_pages SET review_status=?,reviewed_by=?,reviewed_at=? WHERE id=?").bind(status,session.id,now,pageId).run();
  return json({ok:true,sync_run_id:page.sync_run_id},200,origin);
 }
 if(action==="page_payload"){
  const pageId=String(body.page_id||"");
  if(!pageId||!body.extracted_payload||typeof body.extracted_payload!=="object")return json({error:"invalid_page_payload"},400,origin);
  const page=await db.prepare("SELECT id FROM grossiste_sync_preview_pages WHERE id=?").bind(pageId).first();
  if(!page)return json({error:"page_not_found"},404,origin);
  await db.prepare("UPDATE grossiste_sync_preview_pages SET extracted_payload=? WHERE id=?").bind(JSON.stringify(body.extracted_payload),pageId).run();
  return json({ok:true},200,origin);
 }
 if(action==="approve_capture"){
  const grossisteId=String(body.grossiste_id||""),captureDate=String(body.date_capture||"");
  if(!grossisteId||!/^\d{4}-\d{2}-\d{2}$/.test(captureDate))return json({error:"invalid_capture"},400,origin);
  const exists=await db.prepare("SELECT COUNT(*) AS n FROM grossiste_ventes_snapshots WHERE grossiste_id=? AND date_capture=?").bind(grossisteId,captureDate).first();
  if(!Number(exists?.n))return json({error:"capture_not_found"},404,origin);
  const prior=await db.prepare("SELECT grossiste_id FROM grossiste_capture_validations WHERE grossiste_id=? AND date_capture=?").bind(grossisteId,captureDate).first();
  if(prior)return json({already_validated:true,capture_date:captureDate,published_rows:0,published_quantity:0},200,origin);
  await db.prepare("INSERT INTO grossiste_capture_validations(grossiste_id,date_capture,approved_by,approved_at) VALUES(?,?,?,?)").bind(grossisteId,captureDate,session.id,now).run();
  const postings=await db.prepare("SELECT * FROM grossiste_ventes_journalieres WHERE grossiste_id=? AND date_capture=? AND status='calculated' AND produit_id IS NOT NULL AND COALESCE(ventes_jour_precedent,0)>0").bind(grossisteId,captureDate).all();
  const rows=postings.results||[];
  for(const r of rows){
   await db.prepare("INSERT OR IGNORE INTO grossiste_ventes_integrations(id,grossiste_id,code_externe,produit_id,mois_reference,date_capture,date_vente,quantite,created_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),r.grossiste_id,r.code_externe,r.produit_id,r.mois_reference,r.date_capture,r.date_vente,r.ventes_jour_precedent,now).run();
   const inserted=await db.prepare("SELECT changes() AS n").first();
   if(Number(inserted?.n)>0)await db.prepare("INSERT INTO ventes_hebdomadaires(id,produit_id,grossiste_id,semaine_debut,quantite,created_by,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(produit_id,grossiste_id,semaine_debut) DO UPDATE SET quantite=ventes_hebdomadaires.quantite+excluded.quantite,updated_at=excluded.updated_at").bind(crypto.randomUUID(),r.produit_id,r.grossiste_id,weekStart(r.date_vente),r.ventes_jour_precedent,session.id,now).run();
  }
  return json({already_validated:false,capture_date:captureDate,published_rows:rows.length,published_quantity:rows.reduce((n,r)=>n+Number(r.ventes_jour_precedent||0),0)},200,origin);
 }
 if(action==="approve_run"){
  const runId=String(body.run_id||"");
  const run=await db.prepare("SELECT * FROM grossiste_sync_runs WHERE id=?").bind(runId).first();
  if(!run)return json({error:"run_not_found"},404,origin);
  const pending=await db.prepare("SELECT COUNT(*) AS n FROM grossiste_sync_preview_pages WHERE sync_run_id=? AND review_status<>'approved'").bind(runId).first();
  if(Number(pending?.n)>0)return json({error:"pages_pending",message:"Toutes les pages doivent être validées."},409,origin);
  await db.prepare("UPDATE grossiste_sales_snapshots SET produit_id=(SELECT m.produit_id FROM mappings_produits_grossistes m WHERE m.grossiste_id=grossiste_sales_snapshots.grossiste_id AND m.code_externe=grossiste_sales_snapshots.code_externe) WHERE sync_run_id=? AND EXISTS(SELECT 1 FROM mappings_produits_grossistes m WHERE m.grossiste_id=grossiste_sales_snapshots.grossiste_id AND m.code_externe=grossiste_sales_snapshots.code_externe)").bind(runId).run();
  const missing=await db.prepare("SELECT COUNT(*) AS n FROM grossiste_sales_snapshots WHERE sync_run_id=? AND code_externe IS NOT NULL AND cumulative_quantity IS NOT NULL AND produit_id IS NULL").bind(runId).first();
  if(Number(missing?.n)>0)return json({error:"unmapped_products",unmapped_rows:Number(missing.n),message:"Des références ne sont pas encore associées au catalogue."},409,origin);
  await db.prepare("UPDATE grossiste_sales_snapshots SET reviewed=1 WHERE sync_run_id=?").bind(runId).run();
  const captureDate=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Porto-Novo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(run.started_at));
  const month=run.report_month||captureDate.slice(0,7)+"-01";
  const snaps=(await db.prepare("SELECT * FROM grossiste_sales_snapshots WHERE sync_run_id=? AND code_externe IS NOT NULL AND cumulative_quantity IS NOT NULL").bind(runId).all()).results||[];
  for(const s of snaps){
   await db.prepare("INSERT INTO grossiste_ventes_snapshots(id,grossiste_id,code_externe,produit_source,mois_reference,date_capture,cumul_mois,raw_row,created_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(grossiste_id,code_externe,mois_reference,date_capture) DO UPDATE SET produit_source=excluded.produit_source,cumul_mois=excluded.cumul_mois,raw_row=excluded.raw_row,created_at=excluded.created_at WHERE excluded.created_at>grossiste_ventes_snapshots.created_at").bind(crypto.randomUUID(),s.grossiste_id,s.code_externe,s.designation_source,month,captureDate,s.cumulative_quantity,JSON.stringify({source:"grossiste_sales_snapshots",sync_run_id:s.sync_run_id,source_snapshot_id:s.id,stock_quantity:s.stock_quantity,order_quantity:s.order_quantity,source_row:s.source_row}),s.created_at||now).run();
  }
  const stocks=(await db.prepare("SELECT * FROM grossiste_sales_snapshots WHERE sync_run_id=? AND produit_id IS NOT NULL AND stock_quantity IS NOT NULL").bind(runId).all()).results||[];
  for(const s of stocks)await db.prepare("INSERT INTO stocks_hebdomadaires(id,produit_id,grossiste_id,semaine_debut,quantite,created_by,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(produit_id,grossiste_id,semaine_debut) DO UPDATE SET quantite=excluded.quantite,updated_at=excluded.updated_at").bind(crypto.randomUUID(),s.produit_id,s.grossiste_id,weekStart(captureDate),s.stock_quantity,session.id,now).run();
  const daily=(await db.prepare("SELECT * FROM grossiste_ventes_journalieres WHERE grossiste_id=? AND mois_reference=? AND date_capture=? AND status='calculated' AND produit_id IS NOT NULL AND COALESCE(ventes_jour_precedent,0)>0").bind(run.grossiste_id,month,captureDate).all()).results||[];
  let posted=0;
  for(const d of daily){
   await db.prepare("INSERT OR IGNORE INTO grossiste_ventes_integrations(id,grossiste_id,code_externe,produit_id,mois_reference,date_capture,date_vente,quantite,created_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),d.grossiste_id,d.code_externe,d.produit_id,d.mois_reference,d.date_capture,d.date_vente,d.ventes_jour_precedent,now).run();
   const inserted=await db.prepare("SELECT changes() AS n").first();
   if(Number(inserted?.n)>0){posted++;await db.prepare("INSERT INTO ventes_hebdomadaires(id,produit_id,grossiste_id,semaine_debut,quantite,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(produit_id,grossiste_id,semaine_debut) DO UPDATE SET quantite=ventes_hebdomadaires.quantite+excluded.quantite,updated_at=excluded.updated_at").bind(crypto.randomUUID(),d.produit_id,d.grossiste_id,weekStart(d.date_vente),d.ventes_jour_precedent,session.id,now).run();}
  }
  await db.prepare("UPDATE grossiste_sync_runs SET status='success',finished_at=COALESCE(finished_at,?),summary=COALESCE(summary,'')||' Relevé validé et intégré dans Cloudflare D1.' WHERE id=?").bind(now,runId).run();
  return json({ok:true,daily_sales_postings_inserted:posted,weekly_stock_rows_upserted:stocks.length},200,origin);
 }
 return json({error:"unknown_action"},400,origin);
}
function weekStart(isoDate){
 const d=new Date(isoDate+"T12:00:00Z"),day=(d.getUTCDay()+6)%7;d.setUTCDate(d.getUTCDate()-day);return d.toISOString().slice(0,10);
}

async function managementSalesWeekly(request,env,origin){
 const session=await authenticatedSession(request,env);
 if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
 if(!["admin","superviseur","superviseur_obs"].includes(session.role))return json({error:"role_not_allowed"},403,origin);
 const url=new URL(request.url),lab=url.searchParams.get("lab")||"",month=url.searchParams.get("month")||"";
 const fromMonth=url.searchParams.get("from")||month,toMonth=url.searchParams.get("to")||month;
 if((fromMonth&&!/^\d{4}-\d{2}$/.test(fromMonth))||(toMonth&&!/^\d{4}-\d{2}$/.test(toMonth))||(fromMonth&&toMonth&&fromMonth>toMonth))return json({error:"invalid_month_range"},400,origin);
 const db=env.PROVISIT_DB;
 const [labs,grossistes]=await Promise.all([
  db.prepare("SELECT id,nom FROM laboratoires ORDER BY nom").all(),
  db.prepare("SELECT id,nom FROM grossistes ORDER BY nom").all()
 ]);
 if(!lab)return json({labs:labs.results||[],grossistes:grossistes.results||[],products:[],sales:[],stockRows:[],monthlySnapshots:[],goals:[]},200,origin);
 const products=(await (lab==="all" ? db.prepare("SELECT pp.produit_id AS id,p.nom,MAX(pp.pght) AS pght FROM produits_pilotage pp JOIN produits p ON p.id=pp.produit_id GROUP BY pp.produit_id,p.nom ORDER BY p.nom").all() : db.prepare("SELECT pp.produit_id AS id,p.nom,pp.pght FROM produits_pilotage pp JOIN produits p ON p.id=pp.produit_id WHERE pp.laboratoire_id=? ORDER BY p.nom").bind(lab).all())).results||[];
 if(!products.length)return json({labs:labs.results||[],grossistes:grossistes.results||[],products:[],sales:[],stockRows:[],monthlySnapshots:[],goals:[]},200,origin);
 if(!fromMonth||!toMonth)return json({labs:labs.results||[],grossistes:grossistes.results||[],products,sales:[],stockRows:[],monthlySnapshots:[],goals:[]},200,origin);
 const start=fromMonth+"-01",endExclusive=new Date(Date.UTC(Number(toMonth.slice(0,4)),Number(toMonth.slice(5,7)),1)).toISOString().slice(0,10);
 const marks=products.map(()=>"?").join(","),ids=products.map(p=>p.id);
 const [sales,stockRows,snapshots,goals]=await Promise.all([
  db.prepare("SELECT produit_id,grossiste_id,semaine_debut,quantite FROM ventes_hebdomadaires WHERE produit_id IN ("+marks+") AND semaine_debut>=? AND semaine_debut<? ORDER BY semaine_debut").bind(...ids,start,endExclusive).all(),
  db.prepare("SELECT produit_id,grossiste_id,semaine_debut,quantite FROM stocks_hebdomadaires WHERE produit_id IN ("+marks+") AND semaine_debut<? ORDER BY semaine_debut DESC").bind(...ids,endExclusive).all(),
  db.prepare("SELECT produit_id,grossiste_id,report_month,cumulative_quantity AS quantite_cumulee FROM (SELECT produit_id,grossiste_id,report_month,cumulative_quantity,ROW_NUMBER() OVER(PARTITION BY produit_id,grossiste_id,report_month ORDER BY created_at DESC) AS rn FROM grossiste_sales_snapshots WHERE produit_id IN ("+marks+") AND report_month>=? AND report_month<?) WHERE rn=1 ORDER BY report_month").bind(...ids,start,endExclusive).all(),
  month?db.prepare("SELECT produit_id,objectif_quantite FROM objectifs_mensuels_produits WHERE produit_id IN ("+marks+") AND mois=?").bind(...ids,month+"-01").all():Promise.resolve({results:[]})
 ]);
 return json({labs:labs.results||[],grossistes:grossistes.results||[],products,sales:sales.results||[],stockRows:stockRows.results||[],monthlySnapshots:snapshots.results||[],goals:goals.results||[]},200,origin);
}

async function managementDuoReports(request,env,origin){
 const session=await authenticatedSession(request,env);
 if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
 const admin=session.role==="admin",supervisor=session.role==="superviseur",readOnly=session.role==="superviseur_obs";
 if(!admin&&!supervisor&&!readOnly)return json({error:"role_not_allowed"},403,origin);
 const db=env.PROVISIT_DB;
 const teams=admin?await db.prepare("SELECT id,nom FROM equipes ORDER BY nom").all():await db.prepare("SELECT e.id,e.nom FROM superviseur_equipes se JOIN equipes e ON e.id=se.equipe_id WHERE se.superviseur_id=? ORDER BY e.nom").bind(session.id).all();
 const teamIds=(teams.results||[]).map(x=>x.id),marks=teamIds.map(()=>"?").join(",");
 const vms=admin
  ?await db.prepare("SELECT id,full_name,role,secteur,equipe_id,phone,avatar_url,actif,created_at,updated_at,email,zone_id,date_anniversaire FROM profiles WHERE role='vm' ORDER BY full_name").all()
  :teamIds.length?await db.prepare("SELECT id,full_name,role,secteur,equipe_id,phone,avatar_url,actif,created_at,updated_at,email,zone_id,date_anniversaire FROM profiles WHERE role='vm' AND equipe_id IN ("+marks+") ORDER BY full_name").bind(...teamIds).all():{results:[]};
 const reports=admin
  ?await db.prepare("SELECT r.*,p.full_name,p.equipe_id FROM rapports_duo r JOIN profiles p ON p.id=r.vm_id ORDER BY r.jour DESC LIMIT 50").all()
  :teamIds.length?await db.prepare("SELECT r.*,p.full_name,p.equipe_id FROM rapports_duo r JOIN profiles p ON p.id=r.vm_id WHERE p.equipe_id IN ("+marks+") ORDER BY r.jour DESC LIMIT 50").bind(...teamIds).all():{results:[]};
 const sessions=admin
  ?await db.prepare("SELECT s.id,s.vm_id,s.jour,s.statut,p.full_name FROM vad_duo_sessions s LEFT JOIN profiles p ON p.id=s.vm_id WHERE s.statut='TERMINE' ORDER BY s.jour DESC LIMIT 50").all()
  :supervisor||readOnly
   ?await db.prepare("SELECT s.id,s.vm_id,s.jour,s.statut,p.full_name FROM vad_duo_sessions s LEFT JOIN profiles p ON p.id=s.vm_id WHERE s.superviseur_id=? AND s.statut='TERMINE' ORDER BY s.jour DESC LIMIT 50").bind(session.id).all()
   :{results:[]};
 if(request.method==="GET")return json({vms:vms.results||[],rapports:reports.results||[],equipes:teams.results||[],sessions:sessions.results||[]},200,origin);
 if(request.method!=="POST")return json({error:"method_not_allowed"},405,origin);
 if(!supervisor)return json({error:"supervisor_required"},403,origin);
 const body=await requestJson(request),vmId=String(body?.vm_id||""),sessionId=String(body?.duo_session_id||"");
 const s=await db.prepare("SELECT id,vm_id,jour,statut,superviseur_id FROM vad_duo_sessions WHERE id=?").bind(sessionId).first();
 if(!s||s.superviseur_id!==session.id||s.vm_id!==vmId||s.statut!=="TERMINE")return json({error:"duo_session_not_allowed"},403,origin);
 const vm=await db.prepare("SELECT id,equipe_id FROM profiles WHERE id=? AND role='vm' AND actif=1").bind(vmId).first();
 if(!vm||!teamIds.includes(vm.equipe_id))return json({error:"vm_not_in_supervised_teams"},403,origin);
 if(await db.prepare("SELECT id FROM rapports_duo WHERE duo_session_id=? LIMIT 1").bind(sessionId).first())return json({error:"duo_already_evaluated",message:"Ce VAD a déjà été évalué."},409,origin);
 const keys=["preparation_visite","utilisation_argumentaire","gestion_objections","obtention_engagement","posture_professionnelle","presence_terrain"];
 const scores=keys.map(k=>Number(body?.[k]));
 if(scores.some(n=>!Number.isInteger(n)||n<1||n>5))return json({error:"invalid_score",message:"Chaque critère doit être noté de 1 à 5."},400,origin);
 const average=Math.round(scores.reduce((a,b)=>a+b,0)/scores.length),comment=typeof body?.commentaire==="string"?body.commentaire.slice(0,5000):null,id=crypto.randomUUID();
 await db.prepare("INSERT INTO rapports_duo(id,superviseur_id,vm_id,jour,connaissance_produits,maitrise_portefeuille,relationnel,commentaire,created_at,preparation_visite,utilisation_argumentaire,gestion_objections,obtention_engagement,posture_professionnelle,presence_terrain,duo_session_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
  .bind(id,session.id,vmId,s.jour,average,average,average,comment,new Date().toISOString(),...scores,sessionId).run();
 return json({ok:true,id},201,origin);
}

async function supervisorVisitsApi(request,env,origin,kind,lineId=null){
 const session=await authenticatedSession(request,env);
 if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
 if(session.role!=="superviseur")return json({error:"supervisor_required"},403,origin);
 const db=env.PROVISIT_DB;
 const teamRows=await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(session.id).all();
 const teamIds=(teamRows.results||[]).map(x=>x.equipe_id).filter(Boolean);
 if(!teamIds.length)return json({error:"no_supervised_team"},403,origin);
 const marks=teamIds.map(()=>"?").join(",");
 if(kind==="list"){
  const date=new URL(request.url).searchParams.get("date");
  if(!validIsoDate(date))return json({error:"invalid_date"},400,origin);
  const d=new Date(date+"T12:00:00Z"),weekday=["DIMANCHE","LUNDI","MARDI","MERCREDI","JEUDI","VENDREDI","SAMEDI"][d.getUTCDay()];
  const monday=new Date(d);monday.setUTCDate(monday.getUTCDate()-((d.getUTCDay()+6)%7));const week=monday.toISOString().slice(0,10);
  if(weekday==="DIMANCHE")return json({lignes:[],realisees:[]},200,origin);
  const programme=await db.prepare("SELECT id,statut FROM programmes_visites_superviseurs WHERE superviseur_id=? AND semaine_debut=? LIMIT 1").bind(session.id,week).first();
  if(!programme||programme.statut!=="VALIDE")return json({lignes:[],realisees:[]},200,origin);
  const [rows,visits]=await Promise.all([
   db.prepare("SELECT l.id,l.client_id,l.jour,l.type_visite,l.ordre,c.id AS c_id,c.nom AS c_nom,c.centre AS c_centre,c.specialite AS c_specialite,c.potentiel AS c_potentiel FROM programme_visites_superviseur_lignes l JOIN clients c ON c.id=l.client_id WHERE l.programme_id=? AND l.jour=? ORDER BY l.ordre").bind(programme.id,weekday).all(),
   db.prepare("SELECT id,programme_ligne_id,statut FROM visites WHERE vm_id=? AND jour=? AND programme_ligne_id IS NOT NULL").bind(session.id,date).all()
  ]);
  const lignes=(rows.results||[]).map(r=>({id:r.id,client_id:r.client_id,jour:r.jour,type_visite:r.type_visite,ordre:r.ordre,clients:{id:r.c_id,nom:r.c_nom,centre:r.c_centre,specialite:r.c_specialite,potentiel:r.c_potentiel}}));
  return json({lignes,realisees:visits.results||[]},200,origin);
 }
 if(kind==="detail"){
  if(!lineId||lineId.length>128)return json({error:"invalid_line_id"},400,origin);
  const row=await db.prepare("SELECT l.id,l.programme_id,l.client_id,l.jour,l.type_visite,l.ordre,c.id AS c_id,c.nom AS c_nom,c.centre AS c_centre,c.specialite AS c_specialite,c.potentiel AS c_potentiel FROM programme_visites_superviseur_lignes l JOIN programmes_visites_superviseurs p ON p.id=l.programme_id JOIN clients c ON c.id=l.client_id WHERE l.id=? AND p.superviseur_id=? AND p.statut='VALIDE' LIMIT 1").bind(lineId,session.id).first();
  if(!row)return json({error:"supervisor_line_not_found"},404,origin);
  return json({data:{id:row.id,programme_id:row.programme_id,client_id:row.client_id,jour:row.jour,type_visite:row.type_visite,ordre:row.ordre,clients:{id:row.c_id,nom:row.c_nom,centre:row.c_centre,specialite:row.c_specialite,potentiel:row.c_potentiel}}},200,origin);
 }
 if(kind==="save"){
  if(request.method!=="POST")return json({error:"method_not_allowed"},405,origin);
  const body=await requestJson(request),id=String(body?.programme_ligne_id||""),date=String(body?.jour||"");
  const lat=Number(body?.latitude),lng=Number(body?.longitude),products=Array.isArray(body?.produits_ids)?[...new Set(body.produits_ids.filter(x=>typeof x==="string"))]:[];
  if(!id||!validIsoDate(date)||!Number.isFinite(lat)||!Number.isFinite(lng)||lat < -90||lat>90||lng < -180||lng>180||products.length>100||!["MEDICAL","PHARMACIE"].includes(body?.type_visite))return json({error:"invalid_visit_payload"},400,origin);
  const d=new Date(date+"T12:00:00Z"),weekday=["DIMANCHE","LUNDI","MARDI","MERCREDI","JEUDI","VENDREDI","SAMEDI"][d.getUTCDay()];
  const monday=new Date(d);monday.setUTCDate(monday.getUTCDate()-((d.getUTCDay()+6)%7));const week=monday.toISOString().slice(0,10);
  const line=await db.prepare("SELECT l.id,l.client_id,l.type_visite,l.jour,p.id AS programme_id FROM programme_visites_superviseur_lignes l JOIN programmes_visites_superviseurs p ON p.id=l.programme_id WHERE l.id=? AND p.superviseur_id=? AND p.semaine_debut=? AND p.statut='VALIDE'").bind(id,session.id,week).first();
  if(!line)return json({error:"supervisor_line_not_found"},404,origin);
  if(line.type_visite!==body.type_visite||String(line.jour).toUpperCase()!==weekday)return json({error:"visit_date_mismatch"},400,origin);
  const profile=await db.prepare("SELECT equipe_id FROM profiles WHERE id=? AND actif=1").bind(session.id).first();
  if(!profile)return json({error:"account_unavailable"},403,origin);
  if(products.length){
   const productMarks=products.map(()=>"?").join(",");
   const allowed=await db.prepare("SELECT id FROM produits WHERE actif=1 AND equipe_id IN ("+marks+") AND id IN ("+productMarks+")").bind(...teamIds,...products).all();
   if((allowed.results||[]).length!==products.length)return json({error:"invalid_or_unassigned_product"},400,origin);
  }
  if(typeof body.commande_photo_path==="string"&&!body.commande_photo_path.startsWith("order-proofs/"+session.id+"/"))return json({error:"invalid_order_proof_path"},400,origin);
  const existing=await db.prepare("SELECT id FROM visites WHERE programme_ligne_id=? AND vm_id=? LIMIT 1").bind(id,session.id).first();
  const visitId=existing?.id||crypto.randomUUID(),now=new Date().toISOString();
  const allowedFields=["cachet_prospect","cachet_centre","promesses_obtenues","promesses_libre","prescriptions_constatees","stock_disponible","commande_obtenue","veille_concurrentielle","cachets_obtenus","engagements_prescription","produits_habituels_prescription","constats_prescription","resume_visite","stock_observe","commande_photo_path","activites_menees","horodatage"];
  const v={};for(const k of allowedFields)if(body[k]!==undefined)v[k]=body[k];
  const columns=["id","programme_ligne_id","client_id","vm_id","jour","type_visite","statut","hors_programme","motif_hors_programme_id","motif_hors_programme_commentaire","client_nom_libre","client_specialite_libre","client_centre_libre","cachet_prospect","cachet_centre","promesses_obtenues","promesses_libre","prescriptions_constatees","stock_disponible","commande_obtenue","veille_concurrentielle","horodatage","latitude","longitude","created_at","cachets_obtenus","engagements_prescription","produits_habituels_prescription","constats_prescription","resume_visite","stock_observe","commande_photo_path","activites_menees"];
  const row=[visitId,id,line.client_id,session.id,date,line.type_visite,"REALISEE",0,null,null,null,null,null,v.cachet_prospect===true?1:0,v.cachet_centre===true?1:0,v.promesses_obtenues??null,v.promesses_libre??null,Math.max(0,Number(v.prescriptions_constatees)||0),v.stock_disponible??null,v.commande_obtenue??null,v.veille_concurrentielle??null,v.horodatage||now,lat,lng,now,v.cachets_obtenus??null,v.engagements_prescription??null,v.produits_habituels_prescription??null,v.constats_prescription??null,v.resume_visite??null,v.stock_observe??null,v.commande_photo_path??null,v.activites_menees??null];
  const stmts=[];
  if(existing){stmts.push(db.prepare("UPDATE visites SET "+columns.slice(4).map(c=>c+"=?").join(",")+" WHERE id=? AND vm_id=?").bind(...row.slice(4),visitId,session.id));stmts.push(db.prepare("DELETE FROM visite_produits WHERE visite_id=?").bind(visitId));}
  else stmts.push(db.prepare("INSERT INTO visites ("+columns.join(",")+") VALUES ("+columns.map(()=>"?").join(",")+")").bind(...row));
  for(const productId of products)stmts.push(db.prepare("INSERT OR IGNORE INTO visite_produits(visite_id,produit_id) VALUES(?,?)").bind(visitId,productId));
  try{await db.batch(stmts);return json({ok:true,id:visitId},200,origin)}catch(error){console.error("SUPERVISOR_VISIT_SAVE_FAILED",String(error));return json({error:"visit_save_failed"},500,origin)}
 }
 return json({error:"invalid_action"},400,origin);
}

async function managementDailyReports(request,env,origin){
 const session=await authenticatedSession(request,env);
 if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
 const admin=session.role==="admin",supervisor=["superviseur","superviseur_obs"].includes(session.role);
 if(!admin&&!supervisor)return json({error:"role_not_allowed"},403,origin);
 const day=new URL(request.url).searchParams.get("date");
 if(!validIsoDate(day))return json({error:"invalid_date"},400,origin);
 const db=env.PROVISIT_DB;
 const teams=admin?await db.prepare("SELECT id,nom FROM equipes ORDER BY nom").all():await db.prepare("SELECT e.id,e.nom FROM superviseur_equipes se JOIN equipes e ON e.id=se.equipe_id WHERE se.superviseur_id=? ORDER BY e.nom").bind(session.id).all();
 const ids=(teams.results||[]).map(x=>x.id);
 const rows=admin
  ?await db.prepare("SELECT r.* FROM rapports_journaliers_vm r JOIN profiles p ON p.id=r.vm_id WHERE r.jour=? ORDER BY r.created_at DESC").bind(day).all()
  :ids.length
   ?await db.prepare("SELECT r.* FROM rapports_journaliers_vm r JOIN profiles p ON p.id=r.vm_id WHERE r.jour=? AND p.equipe_id IN ("+ids.map(()=>"?").join(",")+") ORDER BY r.created_at DESC").bind(day,...ids).all()
   :{results:[]};
 const people=admin
  ?await db.prepare("SELECT id,full_name,equipe_id FROM profiles WHERE role='vm' AND actif=1 ORDER BY full_name").all()
  :ids.length
   ?await db.prepare("SELECT id,full_name,equipe_id FROM profiles WHERE role='vm' AND actif=1 AND equipe_id IN ("+ids.map(()=>"?").join(",")+") ORDER BY full_name").bind(...ids).all()
   :{results:[]};
 return json({rapports:rows.results||[],vms:people.results||[],equipes:teams.results||[]},200,origin);
}

async function managementAnniversaires(request, env, origin) {
  const session=await authenticatedSession(request,env);
  if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
  const isAdmin=session.role==="admin",isSupervisor=["superviseur","superviseur_obs"].includes(session.role);
  if(!isAdmin&&!isSupervisor)return json({error:"role_not_allowed"},403,origin);
  const db=env.PROVISIT_DB;
  const teamRows=isSupervisor?await db.prepare("SELECT equipe_id FROM superviseur_equipes WHERE superviseur_id=?").bind(session.id).all():{results:[]};
  const teams=(teamRows.results||[]).map(x=>x.equipe_id);
  const scope=isAdmin?"":teams.length?" AND (a.profile_id IN (SELECT id FROM profiles WHERE equipe_id IN ("+teams.map(()=>"?").join(",")+") AND role='vm'))":" AND 1=0";
  const scopeArgs=isAdmin?[]:teams;
  if(request.method==="GET"){
    const rows=await db.prepare("SELECT a.id,a.profile_id,a.nom,a.date_anniversaire,a.annee_connue,a.photo_url,a.created_at,a.updated_at,p.full_name,p.avatar_url FROM anniversaires_collaborateurs a LEFT JOIN profiles p ON p.id=a.profile_id WHERE 1=1"+scope+" ORDER BY substr(a.date_anniversaire,6,5),a.nom").bind(...scopeArgs).all();
    const selectedId=new URL(request.url).searchParams.get("anniversaire_id");
    let history=[];
    if(selectedId){
      const allowed=await db.prepare("SELECT a.id FROM anniversaires_collaborateurs a WHERE a.id=?"+scope).bind(selectedId,...scopeArgs).first();
      if(!allowed)return json({error:"birthday_not_found"},404,origin);
      history=(await db.prepare("SELECT id,message,created_at FROM cartes_anniversaire WHERE anniversaire_id=? ORDER BY created_at DESC LIMIT 10").bind(selectedId).all()).results||[];
    }
    return json({items:rows.results||[],history},200,origin);
  }
  if(request.method==="PATCH"){
    if(!isAdmin)return json({error:"admin_required"},403,origin);
    const body=await requestJson(request),id=String(body?.id||""),date=String(body?.date_anniversaire||"");
    if(!/^[0-9a-f-]{36}$/i.test(id)||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date+"T00:00:00Z"))||new Date(date+"T00:00:00Z").toISOString().slice(0,10)!==date)return json({error:"invalid_birthday_date"},400,origin);
    const row=await db.prepare("SELECT profile_id FROM anniversaires_collaborateurs WHERE id=?").bind(id).first();
    if(!row)return json({error:"birthday_not_found"},404,origin);
    const now=new Date().toISOString(),known=!date.startsWith("1900-")?1:0;
    const stmts=[db.prepare("UPDATE anniversaires_collaborateurs SET date_anniversaire=?,annee_connue=?,updated_at=? WHERE id=?").bind(date,known,now,id)];
    if(row.profile_id)stmts.push(db.prepare("UPDATE profiles SET date_anniversaire=?,updated_at=? WHERE id=?").bind(date,now,row.profile_id));
    await db.batch(stmts);return json({ok:true},200,origin);
  }
  if(request.method==="POST"){
    const body=await requestJson(request),id=String(body?.anniversaire_id||""),message=String(body?.message||"").trim();
    if(!/^[0-9a-f-]{36}$/i.test(id)||!message||message.length>3000)return json({error:"invalid_birthday_message"},400,origin);
    const allowed=await db.prepare("SELECT a.id FROM anniversaires_collaborateurs a WHERE a.id=?"+scope).bind(id,...scopeArgs).first();
    if(!allowed)return json({error:"birthday_not_found"},404,origin);
    const cardId=crypto.randomUUID();await db.prepare("INSERT INTO cartes_anniversaire(id,anniversaire_id,created_by,message,created_at) VALUES(?,?,?,?,?)").bind(cardId,id,session.id,message,new Date().toISOString()).run();
    const history=(await db.prepare("SELECT id,message,created_at FROM cartes_anniversaire WHERE anniversaire_id=? ORDER BY created_at DESC LIMIT 10").bind(id).all()).results||[];
    return json({ok:true,history},201,origin);
  }
  return json({error:"method_not_allowed"},405,origin);
}

async function uploadBirthdayPhoto(request,env,origin){
  const session=await authenticatedSession(request,env);
  if(!session||!session.actif)return json({error:"session_invalid"},401,origin);
  if(session.role!=="admin")return json({error:"admin_required"},403,origin);
  if(!env.PROVISIT_FILES)return json({error:"file_storage_unavailable"},503,origin);
  const form=await request.formData(),id=String(form.get("anniversaire_id")||""),file=form.get("file");
  if(!/^[0-9a-f-]{36}$/i.test(id)||!file||typeof file.arrayBuffer!=="function"||file.size<1||file.size>8*1024*1024||!["image/jpeg","image/png","image/webp"].includes(file.type))return json({error:"invalid_birthday_photo"},400,origin);
  const row=await env.PROVISIT_DB.prepare("SELECT photo_url FROM anniversaires_collaborateurs WHERE id=?").bind(id).first();
  if(!row)return json({error:"birthday_not_found"},404,origin);
  const ext={"image/jpeg":"jpg","image/png":"png","image/webp":"webp"}[file.type],key="birthdays/"+id+"/"+crypto.randomUUID()+"."+ext;
  await env.PROVISIT_FILES.put(key,file.stream(),{httpMetadata:{contentType:file.type,cacheControl:"public, max-age=86400"}});
  await env.PROVISIT_DB.prepare("UPDATE anniversaires_collaborateurs SET photo_url=?,updated_at=? WHERE id=?").bind(key,new Date().toISOString(),id).run();
  if(typeof row.photo_url==="string"&&row.photo_url.startsWith("birthdays/"+id+"/")){try{await env.PROVISIT_FILES.delete(row.photo_url)}catch{}}
  return json({ok:true,photo_url:"https://provisit-api.ccds22431.workers.dev/api/public/birthday-photo/"+id},200,origin);
}

async function publicBirthdayPhoto(request,env){
  if(!env.PROVISIT_FILES)return new Response("Not found",{status:404});
  const id=new URL(request.url).pathname.split("/").pop()||"";
  if(!/^[0-9a-f-]{36}$/i.test(id))return new Response("Not found",{status:404});
  const row=await env.PROVISIT_DB.prepare("SELECT photo_url FROM anniversaires_collaborateurs WHERE id=?").bind(id).first();
  const key=row?.photo_url;
  if(typeof key!=="string"||!key.startsWith("birthdays/"+id+"/"))return new Response("Not found",{status:404});
  const object=await env.PROVISIT_FILES.get(key);if(!object)return new Response("Not found",{status:404});
  const headers=new Headers();object.writeHttpMetadata(headers);headers.set("Cache-Control","public, max-age=3600");headers.set("X-Content-Type-Options","nosniff");
  return new Response(object.body,{headers});
}

async function forceDailyClosures(env) {
  const { date, time } = beninDateTime();
  const weekday = new Date(date + "T12:00:00Z").getUTCDay();
  if (weekday === 0 || weekday === 6) return { skipped: "weekend", date };

  const db = env.PROVISIT_DB;
  const config = await db.prepare(
    "SELECT key, value FROM parametres WHERE key IN ('heure_cloture_forcee','heure_cloture_journee')"
  ).all();
  const values = new Map((config.results || []).map(row => [row.key, String(row.value || "").slice(0, 5)]));
  const deadline = values.get("heure_cloture_forcee") || values.get("heure_cloture_journee") || "19:00";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(deadline) || time < deadline) {
    return { skipped: "before_deadline", date, time, deadline };
  }

  const rows = await db.prepare(
    `SELECT p.id, c.statut
     FROM profiles p
     LEFT JOIN clotures_journalieres c ON c.vm_id = p.id AND c.jour = ?
     WHERE p.role = 'vm' AND p.actif = 1
       AND NOT EXISTS (
         SELECT 1 FROM absences_vm a
         WHERE a.vm_id = p.id AND a.statut = 'VALIDEE'
           AND a.date_debut <= ? AND a.date_fin >= ?
       )`
  ).bind(date, date, date).all();

  const now = new Date().toISOString();
  const statements = [];
  for (const row of rows.results || []) {
    if (row.statut === "CLOTUREE" || row.statut === "CLOTUREE_FORCEE") continue;
    if (row.statut === "EN_ATTENTE") {
      statements.push(db.prepare(
        "UPDATE clotures_journalieres SET statut = 'CLOTUREE_FORCEE', heure_cloture = ?, en_retard = 1 WHERE vm_id = ? AND jour = ? AND statut = 'EN_ATTENTE'"
      ).bind(now, row.id, date));
    } else if (!row.statut) {
      statements.push(db.prepare(
        "INSERT OR IGNORE INTO clotures_journalieres (id, vm_id, jour, statut, heure_cloture, en_retard, created_at, photo_paths) VALUES (?, ?, ?, 'CLOTUREE_FORCEE', ?, 1, ?, '[]')"
      ).bind(crypto.randomUUID(), row.id, date, now, now));
    }
  }
  if (statements.length) await db.batch(statements);
  return { date, time, deadline, forced: statements.length };
}

async function notifyUpcomingBirthdays(env){
  const db=env.PROVISIT_DB, now=new Date();
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Porto-Novo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);
  const val=k=>parts.find(p=>p.type===k)?.value||"";
  const today=new Date(Date.UTC(Number(val("year")),Number(val("month"))-1,Number(val("day"))));
  const target=new Date(today);target.setUTCDate(target.getUTCDate()+2);
  const mmdd=target.toISOString().slice(5,10),year=Number(val("year")),todayIso=today.toISOString().slice(0,10);
  const rows=(await db.prepare("SELECT id,profile_id,nom,date_anniversaire,photo_url FROM anniversaires_collaborateurs WHERE substr(date_anniversaire,6,5)=?").bind(mmdd).all()).results||[];
  for(const b of rows){
    const recipients=new Set((await db.prepare("SELECT id FROM profiles WHERE role='admin' AND actif=1").all()).results.map(x=>x.id));
    if(b.profile_id){
      const sup=(await db.prepare("SELECT se.superviseur_id AS id FROM profiles vm JOIN superviseur_equipes se ON se.equipe_id=vm.equipe_id JOIN profiles s ON s.id=se.superviseur_id AND s.actif=1 WHERE vm.id=? AND vm.role='vm'").bind(b.profile_id).all()).results||[];
      for(const s of sup)recipients.add(s.id);
    }
    const metadata=JSON.stringify({anniversaire_id:b.id,membre_id:b.profile_id,annee:year,date_anniversaire:b.date_anniversaire,photo_url:b.photo_url?'https://provisit-api.ccds22431.workers.dev/api/public/birthday-photo/'+b.id:null});
    for(const recipient of recipients){
      const exists=await db.prepare("SELECT id FROM notifications WHERE profile_id=? AND type='ANNIVERSAIRE_J2' AND json_extract(metadata,'$.anniversaire_id')=? AND json_extract(metadata,'$.annee')=? LIMIT 1").bind(recipient,b.id,year).first();
      if(!exists)await db.prepare("INSERT INTO notifications(id,profile_id,type,titre,corps,lue,metadata,created_at) VALUES(?,?,'ANNIVERSAIRE_J2','Anniversaire dans 48 heures 🎂',?,0,?,?)").bind(crypto.randomUUID(),recipient,b.nom+" fêtera son anniversaire le "+target.toISOString().slice(8,10)+"/"+mmdd.slice(0,2)+"/"+year+". Préparez sa carte GRAAL.",metadata,now.toISOString()).run();
    }
  }
}

async function managementAbsences(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({error:"session_invalid"},401,origin);
  if (session.role !== "admin") return json({error:"role_not_allowed"},403,origin);
  if (request.method === "GET") {
    const [people, absences] = await Promise.all([
      env.PROVISIT_DB.prepare("SELECT id,full_name FROM profiles WHERE role='vm' AND actif=1 ORDER BY full_name").all(),
      env.PROVISIT_DB.prepare(
        `SELECT a.*, p.full_name AS vm_full_name
         FROM absences_vm a LEFT JOIN profiles p ON p.id=a.vm_id
         WHERE a.statut='VALIDEE' ORDER BY a.date_debut DESC LIMIT 150`
      ).all()
    ]);
    return json({vms:people.results||[],absences:(absences.results||[]).map(a=>({
      id:a.id,vm_id:a.vm_id,date_debut:a.date_debut,date_fin:a.date_fin,motif:a.motif,
      commentaire:a.commentaire,created_at:a.created_at,
      profiles:a.vm_full_name?{full_name:a.vm_full_name}:null
    }))},200,origin);
  }
  if (request.method === "POST") {
    const body=await requestJson(request);
    const vmId=typeof body?.vm_id==="string"?body.vm_id:"";
    const debut=body?.date_debut, fin=body?.date_fin, motif=body?.motif;
    const commentaire=typeof body?.commentaire==="string"?body.commentaire.trim().slice(0,1000):null;
    if (!vmId || !validIsoDate(debut) || !validIsoDate(fin) || fin<debut ||
        !["PERMISSION","MALADIE","AUTRE"].includes(motif)) return json({error:"invalid_absence",message:"Vérifiez le VM, les dates et le motif."},400,origin);
    const vm=await env.PROVISIT_DB.prepare("SELECT id FROM profiles WHERE id=? AND role='vm' AND actif=1").bind(vmId).first();
    if (!vm) return json({error:"vm_not_found"},404,origin);
    const id=crypto.randomUUID(), now=new Date().toISOString();
    await env.PROVISIT_DB.prepare(
      "INSERT INTO absences_vm (id,vm_id,date_debut,date_fin,motif,commentaire,statut,cree_par,valide_par,created_at) VALUES (?,?,?,?,?,?,'VALIDEE',?,?,?)"
    ).bind(id,vmId,debut,fin,motif,commentaire||null,session.id,session.id,now).run();
    return json({ok:true,id},201,origin);
  }
  if (request.method === "PATCH") {
    const body=await requestJson(request);
    const id=typeof body?.id==="string"?body.id:"";
    if (!id) return json({error:"absence_id_required"},400,origin);
    const result=await env.PROVISIT_DB.prepare(
      "UPDATE absences_vm SET statut='ANNULEE' WHERE id=? AND statut='VALIDEE'"
    ).bind(id).run();
    if (!result.meta?.changes) return json({error:"absence_not_found_or_cancelled"},404,origin);
    return json({ok:true},200,origin);
  }
  return json({error:"method_not_allowed"},405,origin);
}

async function managementTeamMembers(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error:"session_invalid" },401,origin);
  if (!["admin","superviseur","superviseur_obs"].includes(session.role)) return json({ error:"role_not_allowed" },403,origin);
  const isAdmin = session.role === "admin";
  if (request.method === "GET") {
    const [allTeams, assignments] = await Promise.all([
      env.PROVISIT_DB.prepare("SELECT id, nom, actif, created_at FROM equipes ORDER BY nom").all(),
      env.PROVISIT_DB.prepare("SELECT superviseur_id, equipe_id FROM superviseur_equipes").all()
    ]);
    const teamIds = isAdmin ? (allTeams.results || []).map(x => x.id) :
      (assignments.results || []).filter(x => x.superviseur_id === session.id).map(x => x.equipe_id);
    const visibleTeams = (allTeams.results || []).filter(x => teamIds.includes(x.id));
    let profiles;
    if (isAdmin) {
      profiles = await env.PROVISIT_DB.prepare(
        `SELECT p.*, u.email AS account_email FROM profiles p
         LEFT JOIN auth_users u ON u.id=p.id
         WHERE u.deleted_at IS NULL OR u.id IS NULL ORDER BY p.full_name`
      ).all();
    } else if (teamIds.length) {
      const marks = teamIds.map(() => "?").join(",");
      profiles = await env.PROVISIT_DB.prepare(
        `SELECT p.*, u.email AS account_email FROM profiles p
         LEFT JOIN auth_users u ON u.id=p.id
         WHERE p.role='vm' AND p.equipe_id IN (${marks}) AND (u.deleted_at IS NULL OR u.id IS NULL)
         ORDER BY p.full_name`
      ).bind(...teamIds).all();
    } else {
      profiles = { results: [] };
    }
    const data = (profiles.results || []).map(p => ({ ...safeProfile(p), email:p.account_email || p.email || null }));
    return json({
      equipes: visibleTeams,
      profiles: data,
      superviseur_equipes: (assignments.results || []).filter(x => isAdmin || x.superviseur_id === session.id)
    },200,origin);
  }
  if (!isAdmin) return json({ error:"role_not_allowed" },403,origin);
  const body = await requestJson(request);
  const now = new Date().toISOString();
  if (request.method === "POST") {
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const fullName = typeof body?.full_name === "string" ? body.full_name.trim() : "";
    const role = body?.role;
    const secteur = role === "vm" ? (body?.secteur === "B" ? "B" : "A") : null;
    const equipeId = role === "vm" && typeof body?.equipe_id === "string" ? body.equipe_id : null;
    if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email) || email.length > 254 || fullName.length < 2 || fullName.length > 120 ||
        !["vm","superviseur","superviseur_obs","admin"].includes(role) || (role === "vm" && !equipeId)) {
      return json({ error:"invalid_member",message:"Vérifiez l’email, le nom, le rôle et l’équipe du VM." },400,origin);
    }
    if (role === "vm" && !await env.PROVISIT_DB.prepare("SELECT id FROM equipes WHERE id=? AND actif=1").bind(equipeId).first()) {
      return json({ error:"team_not_found" },400,origin);
    }
    if (await env.PROVISIT_DB.prepare("SELECT id FROM auth_users WHERE lower(email)=? AND deleted_at IS NULL").bind(email).first()) {
      return json({ error:"email_already_used",message:"Cette adresse email est déjà utilisée." },409,origin);
    }
    const id = crypto.randomUUID();
    try {
      await env.PROVISIT_DB.batch([
        env.PROVISIT_DB.prepare("INSERT INTO auth_users (id,email,invited_at,created_at,updated_at) VALUES (?,?,?,?,?)").bind(id,email,now,now,now),
        env.PROVISIT_DB.prepare("INSERT INTO profiles (id,full_name,role,secteur,equipe_id,actif,created_at,updated_at,email) VALUES (?,?,?,?,?,1,?,?,?)").bind(id,fullName,role,secteur,equipeId,now,now,email)
      ]);
      const inviteRequest = new Request("https://provisit-api.ccds22431.workers.dev/api/auth/first-login/request", {
        method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({email})
      });
      const inviteResponse = await issueEmailOtp(inviteRequest,env,origin,"first_login");
      if (!inviteResponse.ok) {
        await env.PROVISIT_DB.batch([
          env.PROVISIT_DB.prepare("UPDATE auth_users SET deleted_at=?, updated_at=? WHERE id=?").bind(now,now,id),
          env.PROVISIT_DB.prepare("UPDATE profiles SET actif=0, updated_at=? WHERE id=?").bind(now,id)
        ]);
        return json({error:"invitation_failed",message:"Le compte n’a pas pu être invité. Vérifiez la configuration email puis réessayez."},503,origin);
      }
      return json({ok:true,id,email},201,origin);
    } catch (error) {
      console.error("MANAGEMENT_CREATE_MEMBER_FAILED",String(error));
      return json({error:"member_creation_failed",message:"Impossible de créer ce compte."},500,origin);
    }
  }
  if (request.method === "PATCH") {
    const action = body?.action;
    const id = typeof body?.id === "string" ? body.id : "";
    if (action === "assign_team" || action === "remove_team") {
      const supervisorId = typeof body?.superviseur_id === "string" ? body.superviseur_id : "";
      const teamId = typeof body?.equipe_id === "string" ? body.equipe_id : "";
      const supervisor = await env.PROVISIT_DB.prepare("SELECT id FROM profiles WHERE id=? AND role IN ('superviseur','superviseur_obs') AND actif=1").bind(supervisorId).first();
      const team = await env.PROVISIT_DB.prepare("SELECT id FROM equipes WHERE id=?").bind(teamId).first();
      if (!supervisor || !team) return json({error:"invalid_team_assignment"},400,origin);
      if (action === "assign_team") await env.PROVISIT_DB.prepare("INSERT OR IGNORE INTO superviseur_equipes (superviseur_id,equipe_id) VALUES (?,?)").bind(supervisorId,teamId).run();
      else await env.PROVISIT_DB.prepare("DELETE FROM superviseur_equipes WHERE superviseur_id=? AND equipe_id=?").bind(supervisorId,teamId).run();
      return json({ok:true},200,origin);
    }
    if (action === "update_member") {
      const fullName = typeof body.full_name === "string" ? body.full_name.trim() : "";
      const role = body.role;
      const equipeId = role === "vm" && typeof body.equipe_id === "string" ? body.equipe_id : null;
      const secteur = role === "vm" && ["A","B"].includes(body.secteur) ? body.secteur : null;
      if (!id || fullName.length < 2 || fullName.length > 120 || !["vm","superviseur","superviseur_obs","admin"].includes(role) || (role === "vm" && !equipeId)) {
        return json({error:"invalid_member_update"},400,origin);
      }
      if (id === session.id && role !== "admin") return json({error:"cannot_change_own_role"},400,origin);
      if (role === "vm" && !await env.PROVISIT_DB.prepare("SELECT id FROM equipes WHERE id=? AND actif=1").bind(equipeId).first()) return json({error:"team_not_found"},400,origin);
      const current = await env.PROVISIT_DB.prepare("SELECT id,role FROM profiles WHERE id=?").bind(id).first();
      if (!current) return json({error:"member_not_found"},404,origin);
      await env.PROVISIT_DB.batch([
        env.PROVISIT_DB.prepare("UPDATE profiles SET full_name=?, role=?, equipe_id=?, secteur=?, updated_at=? WHERE id=?").bind(fullName,role,equipeId,secteur,now,id),
        ...(["superviseur","superviseur_obs"].includes(current.role) && !["superviseur","superviseur_obs"].includes(role)
          ? [env.PROVISIT_DB.prepare("DELETE FROM superviseur_equipes WHERE superviseur_id=?").bind(id)] : [])
      ]);
      sessionCache.clear();
      return json({ok:true},200,origin);
    }
    if (action === "set_team" || action === "set_sector" || action === "set_active") {
      if (!id) return json({error:"member_id_required"},400,origin);
      if (action === "set_active") {
        if (id === session.id) return json({error:"cannot_disable_own_account"},400,origin);
        if (typeof body.actif !== "boolean") return json({error:"invalid_active_state"},400,origin);
        await env.PROVISIT_DB.prepare("UPDATE profiles SET actif=?,updated_at=? WHERE id=?").bind(body.actif?1:0,now,id).run();
        if (!body.actif) await env.PROVISIT_DB.prepare("UPDATE auth_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL").bind(now,id).run();
      } else if (action === "set_team") {
        const teamId = body.equipe_id || null;
        if (teamId && !await env.PROVISIT_DB.prepare("SELECT id FROM equipes WHERE id=? AND actif=1").bind(teamId).first()) return json({error:"team_not_found"},400,origin);
        await env.PROVISIT_DB.prepare("UPDATE profiles SET equipe_id=?,updated_at=? WHERE id=? AND role='vm'").bind(teamId,now,id).run();
      } else {
        const secteur = body.secteur || null;
        if (secteur !== null && !["A","B"].includes(secteur)) return json({error:"invalid_sector"},400,origin);
        await env.PROVISIT_DB.prepare("UPDATE profiles SET secteur=?,updated_at=? WHERE id=? AND role='vm'").bind(secteur,now,id).run();
      }
      sessionCache.clear();
      return json({ok:true},200,origin);
    }
    if (action === "update_email") {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!id || !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email) || email.length>254) return json({error:"invalid_email"},400,origin);
      if (await env.PROVISIT_DB.prepare("SELECT id FROM auth_users WHERE lower(email)=? AND id<>? AND deleted_at IS NULL").bind(email,id).first()) return json({error:"email_already_used",message:"Cette adresse email est déjà utilisée."},409,origin);
      const user = await env.PROVISIT_DB.prepare("SELECT id FROM auth_users WHERE id=? AND deleted_at IS NULL").bind(id).first();
      if (!user) return json({error:"member_not_found"},404,origin);
      await env.PROVISIT_DB.batch([
        env.PROVISIT_DB.prepare("UPDATE auth_users SET email=?,updated_at=? WHERE id=?").bind(email,now,id),
        env.PROVISIT_DB.prepare("UPDATE profiles SET email=?,updated_at=? WHERE id=?").bind(email,now,id),
        env.PROVISIT_DB.prepare("UPDATE auth_identities SET email=?,updated_at=? WHERE user_id=?").bind(email,now,id),
        env.PROVISIT_DB.prepare("UPDATE auth_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL").bind(now,id)
      ]);
      sessionCache.clear();
      const inviteRequest = new Request("https://provisit-api.ccds22431.workers.dev/api/auth/first-login/request",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email})});
      const inviteResponse = await issueEmailOtp(inviteRequest,env,origin,"first_login");
      if (!inviteResponse.ok) return json({error:"email_updated_invitation_failed",message:"Email modifié, mais l’invitation n’a pas pu être envoyée."},503,origin);
      return json({ok:true,email},200,origin);
    }
    if (action === "resend_invitation") {
      if (!id) return json({error:"member_id_required"},400,origin);
      const user = await env.PROVISIT_DB.prepare("SELECT email FROM auth_users WHERE id=? AND deleted_at IS NULL").bind(id).first();
      if (!user?.email) return json({error:"member_not_found"},404,origin);
      const inviteRequest = new Request("https://provisit-api.ccds22431.workers.dev/api/auth/first-login/request",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email:user.email})});
      const response = await issueEmailOtp(inviteRequest,env,origin,"first_login");
      if (!response.ok) return json({error:"invitation_failed",message:"L’invitation n’a pas pu être envoyée."},503,origin);
      return json({ok:true,email:user.email},200,origin);
    }
    if (action === "delete_member") {
      if (!id || id === session.id) return json({error:"cannot_delete_member"},400,origin);
      const user = await env.PROVISIT_DB.prepare("SELECT id FROM auth_users WHERE id=? AND deleted_at IS NULL").bind(id).first();
      if (!user) return json({error:"member_not_found"},404,origin);
      await env.PROVISIT_DB.batch([
        env.PROVISIT_DB.prepare("UPDATE auth_users SET deleted_at=?,updated_at=? WHERE id=?").bind(now,now,id),
        env.PROVISIT_DB.prepare("UPDATE profiles SET actif=0,updated_at=? WHERE id=?").bind(now,id),
        env.PROVISIT_DB.prepare("UPDATE auth_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL").bind(now,id),
        env.PROVISIT_DB.prepare("DELETE FROM superviseur_equipes WHERE superviseur_id=?").bind(id)
      ]);
      sessionCache.clear();
      return json({ok:true},200,origin);
    }
  }
  return json({error:"method_not_allowed"},405,origin);
}

async function uploadOwnAvatar(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error:"session_invalid" },401,origin);
  if (!env.PROVISIT_FILES) return json({ error:"file_storage_unavailable" },503,origin);
  const form = await request.formData();
  const file = form.get("file");
  if (!file || typeof file.arrayBuffer !== "function" || file.size < 1 || file.size > 5 * 1024 * 1024) {
    return json({ error:"invalid_file", message:"Image invalide ou supérieure à 5 Mo." },400,origin);
  }
  const allowed = new Set(["image/jpeg","image/png","image/webp","image/gif"]);
  if (!allowed.has(file.type)) return json({ error:"invalid_image_type", message:"Formats acceptés : JPG, PNG, WEBP ou GIF." },400,origin);
  const ext = ({ "image/jpeg":"jpg", "image/png":"png", "image/webp":"webp", "image/gif":"gif" })[file.type];
  const path = `avatars/${session.id}/${crypto.randomUUID()}.${ext}`;
  await env.PROVISIT_FILES.put(path,file.stream(),{httpMetadata:{contentType:file.type,cacheControl:"public, max-age=86400"}});
  const url = `https://provisit-api.ccds22431.workers.dev/api/public/avatar/${session.id}`;
  const previous = await env.PROVISIT_DB.prepare("SELECT avatar_url FROM profiles WHERE id=?").bind(session.id).first();
  await env.PROVISIT_DB.prepare("UPDATE profiles SET avatar_url=?, updated_at=? WHERE id=?").bind(path,new Date().toISOString(),session.id).run();
  if (previous?.avatar_url && previous.avatar_url.startsWith(`avatars/${session.id}/`)) {
    try { await env.PROVISIT_FILES.delete(previous.avatar_url); } catch {}
  }
  sessionCache.clear();
  return json({ avatar_url:url },200,origin);
}

async function publicAvatar(request, env) {
  if (!env.PROVISIT_FILES) return new Response("Not found",{status:404});
  const profileId = new URL(request.url).pathname.split("/").pop() || "";
  if (!/^[0-9a-f-]{36}$/i.test(profileId)) return new Response("Not found",{status:404});
  const profile = await env.PROVISIT_DB.prepare("SELECT avatar_url FROM profiles WHERE id=? AND actif=1").bind(profileId).first();
  const path = profile?.avatar_url;
  if (typeof path !== "string" || !path.startsWith(`avatars/${profileId}/`)) return new Response("Not found",{status:404});
  const object = await env.PROVISIT_FILES.get(path);
  if (!object) return new Response("Not found",{status:404});
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("Cache-Control","public, max-age=3600");
  headers.set("X-Content-Type-Options","nosniff");
  return new Response(object.body,{headers});
}

async function profileSummary(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  const start = new Intl.DateTimeFormat("en-CA", { timeZone:"Africa/Porto-Novo", year:"numeric", month:"2-digit", day:"2-digit" }).format(new Date(Date.now() - 13 * 86400000));
  const monthStart = new Intl.DateTimeFormat("en-CA", { timeZone:"Africa/Porto-Novo", year:"numeric", month:"2-digit", day:"2-digit" }).format(new Date(new Date().toLocaleString("en-US", { timeZone:"Africa/Porto-Novo" }).replace(/,/, "")));
  const month = monthStart.slice(0,7) + "-01";
  const [team, supervised, history, monthCount] = await Promise.all([
    session.equipe_id ? env.PROVISIT_DB.prepare("SELECT nom FROM equipes WHERE id=? LIMIT 1").bind(session.equipe_id).first() : Promise.resolve(null),
    ["superviseur","superviseur_obs"].includes(session.role)
      ? env.PROVISIT_DB.prepare("SELECT e.nom FROM superviseur_equipes se JOIN equipes e ON e.id=se.equipe_id WHERE se.superviseur_id=? ORDER BY e.nom").bind(session.id).all()
      : Promise.resolve({ results: [] }),
    env.PROVISIT_DB.prepare("SELECT jour, COUNT(*) AS visites_realisees FROM visites WHERE vm_id=? AND jour>=? AND statut='REALISEE' GROUP BY jour ORDER BY jour DESC LIMIT 14").bind(session.id,start).all(),
    env.PROVISIT_DB.prepare("SELECT COUNT(*) AS total FROM visites WHERE vm_id=? AND jour>=? AND statut='REALISEE'").bind(session.id,month).first()
  ]);
  return json({
    team_name: team?.nom || null,
    supervised_teams: (supervised.results || []).map(x => x.nom),
    history: (history.results || []).map(x => ({ jour:x.jour, visites_realisees:Number(x.visites_realisees || 0) })),
    realisees_mois: Number(monthCount?.total || 0)
  }, 200, origin);
}

async function updateOwnProfile(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  const body = await requestJson(request);
  const fullName = typeof body?.full_name === "string" ? body.full_name.trim() : "";
  const phone = typeof body?.phone === "string" ? body.phone.trim() : "";
  if (fullName.length < 2 || fullName.length > 120) return json({ error:"invalid_full_name" },400,origin);
  if (phone.length > 40) return json({ error:"invalid_phone" },400,origin);
  await env.PROVISIT_DB.prepare("UPDATE profiles SET full_name=?, phone=?, updated_at=? WHERE id=?")
    .bind(fullName, phone || null, new Date().toISOString(), session.id).run();
  const profile = await env.PROVISIT_DB.prepare("SELECT * FROM profiles WHERE id=?").bind(session.id).first();
  sessionCache.clear();
  return json({ profile: safeProfile(profile) },200,origin);
}

async function changeOwnPassword(request, env, origin) {
  const session = await authenticatedSession(request, env);
  if (!session || !session.actif) return json({ error: "session_invalid" }, 401, origin);
  const body = await requestJson(request);
  const password = typeof body?.password === "string" ? body.password : "";
  if (password.length < 8 || password.length > 1024) return json({ error:"weak_password", message:"Le mot de passe doit contenir au moins 8 caractères." },400,origin);
  const hash = await bcrypt.hash(password, 12);
  const now = new Date().toISOString();
  await env.PROVISIT_DB.prepare("UPDATE auth_users SET encrypted_password=?, updated_at=? WHERE id=?")
    .bind(hash,now,session.id).run();
  await env.PROVISIT_DB.prepare("UPDATE auth_sessions SET revoked_at=? WHERE user_id=? AND id<>? AND revoked_at IS NULL")
    .bind(now,session.id,session.session_id).run();
  return json({ ok:true, message:"Mot de passe mis à jour. Les autres sessions ont été déconnectées." },200,origin);
}

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "migration_in_progress", message: "Les routes métier restent désactivées jusqu'à migration et validation des autorisations et workflows." }, 503, origin || "");
    }
    return json({ error: "not_found" }, 404, origin || "");
  }
};
