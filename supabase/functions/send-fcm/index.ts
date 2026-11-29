import { createClient } from "jsr:@supabase/supabase-js@2";
import { importPKCS8, SignJWT } from "npm:jose@5.9.6";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const serviceAccountRaw = Deno.env.get("FIREBASE_SERVICE_ACCOUNT_JSON");
    if (!url || !anonKey || !serviceKey) return json({ error: "Supabase server configuration missing" }, 500);
    if (!serviceAccountRaw) return json({ error: "FIREBASE_SERVICE_ACCOUNT_JSON secret is not configured" }, 503);

    const authorization = req.headers.get("Authorization");
    if (!authorization?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Unauthorized" }, 401);

    const admin = createClient(url, serviceKey);
    const { data: actor } = await admin.from("profiles").select("role, actif").eq("id", userData.user.id).single();
    if (!actor || actor.role !== "admin" || actor.actif !== true) return json({ error: "Forbidden" }, 403);

    const body = await req.json();
    const profileId = typeof body.profile_id === "string" ? body.profile_id : "";
    const title = typeof body.title === "string" ? body.title.slice(0, 120) : "";
    const message = typeof body.body === "string" ? body.body.slice(0, 1000) : "";
    if (!profileId || !title || !message) return json({ error: "profile_id, title and body are required" }, 400);

    const serviceAccount = JSON.parse(serviceAccountRaw);
    const projectId = serviceAccount.project_id;
    if (!projectId || !serviceAccount.client_email || !serviceAccount.private_key) {
      return json({ error: "Invalid Firebase service account JSON" }, 500);
    }

    const privateKey = await importPKCS8(serviceAccount.private_key, "RS256");
    const now = Math.floor(Date.now() / 1000);
    const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/firebase.messaging" })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(serviceAccount.client_email)
      .setSubject(serviceAccount.client_email)
      .setAudience("https://oauth2.googleapis.com/token")
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(privateKey);

    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    });
    const tokenResult = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenResult.access_token) {
      return json({ error: "Firebase OAuth authentication failed", details: tokenResult.error ?? "unknown" }, 502);
    }

    const { data: devices, error: devicesError } = await admin
      .from("push_devices").select("id, token").eq("profile_id", profileId);
    if (devicesError) return json({ error: "Unable to load target devices" }, 500);
    if (!devices?.length) return json({ sent: 0, message: "No registered Android device for this user" });

    let sent = 0;
    const invalid: string[] = [];
    for (const device of devices) {
      const response = await fetch(
        `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tokenResult.access_token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            message: {
              token: device.token,
              notification: { title, body: message },
              data: Object.fromEntries(
                Object.entries(body.data ?? {}).filter(([key, value]) =>
                  typeof key === "string" && typeof value === "string"
                ),
              ),
              android: { priority: "high", notification: { channel_id: "provisit-general" } },
            },
          }),
        },
      );
      if (response.ok) sent++;
      else {
        const error = await response.json().catch(() => ({}));
        if (error?.error?.details?.some?.((item: { errorCode?: string }) =>
          item.errorCode === "UNREGISTERED" || item.errorCode === "INVALID_ARGUMENT"
        )) invalid.push(device.id);
        console.error("[send-fcm] FCM rejected device", response.status, error);
      }
    }
    if (invalid.length) await admin.from("push_devices").delete().in("id", invalid);
    return json({ sent, total: devices.length, removed_invalid_tokens: invalid.length });
  } catch (error) {
    console.error("[send-fcm]", error);
    return json({ error: error instanceof Error ? error.message : "Unexpected error" }, 500);
  }
});
