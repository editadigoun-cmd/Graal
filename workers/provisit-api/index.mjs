const REQUIRED_TABLES = [
  "profiles",
  "auth_users",
  "auth_identities",
  "clients",
  "portefeuille",
  "programmes_hebdomadaires",
  "programme_lignes",
  "visites",
  "notifications"
];

function json(data, status = 200, origin = "") {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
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
  const allowed = String(env.APP_ORIGINS || "")
    .split(",")
    .map(value => value.trim())
    .filter(Boolean);
  return allowed.includes(origin) ? origin : "";
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = allowedOrigin(request, env);

    if (request.method === "OPTIONS") {
      if (!origin) return new Response(null, { status: 403 });
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
          "access-control-allow-headers": "Authorization, Content-Type, X-Request-ID",
          "access-control-max-age": "86400",
          "vary": "Origin"
        }
      });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return json({
        ok: true,
        service: "provisit-api",
        runtime: "cloudflare-workers",
        timestamp: new Date().toISOString()
      }, 200, origin);
    }

    if (url.pathname === "/ready" && request.method === "GET") {
      if (!env.PROVISIT_DB) {
        return json({ ok: false, service: "provisit-api", checks: { d1: false } }, 503, origin);
      }

      try {
        const rows = await env.PROVISIT_DB
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all();
        const existing = new Set((rows.results || []).map(row => row.name));
        const missing = REQUIRED_TABLES.filter(name => !existing.has(name));
        return json({
          ok: missing.length === 0,
          service: "provisit-api",
          checks: {
            d1: true,
            requiredTables: REQUIRED_TABLES.length,
            presentTables: REQUIRED_TABLES.length - missing.length,
            missingTables: missing
          },
          note: "Readiness only; this endpoint does not certify authentication or business workflows."
        }, missing.length ? 503 : 200, origin);
      } catch {
        return json({
          ok: false,
          service: "provisit-api",
          checks: { d1: false },
          error: "database_unavailable"
        }, 503, origin);
      }
    }

    if (url.pathname.startsWith("/api/")) {
      return json({
        error: "migration_in_progress",
        message: "The Provisit API is not enabled for application traffic until authentication, authorization and workflow tests pass."
      }, 503, origin);
    }

    return json({ error: "not_found" }, 404, origin);
  }
};
