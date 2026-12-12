import { getCorsHeaders } from "./cors.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { isAdminWithMfa } from "../_shared/jwtAal.ts";

const ALLOWED_BODY_KEYS = new Set(["email"]);

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>,
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

const RECOVERY_TTL_SECONDS = 900;

function recoveryRedirectUrl(): string {
  const explicit = Deno.env.get("ADMIN_PASSWORD_RESET_URL")?.trim();
  if (explicit) return explicit;
  const site = (Deno.env.get("SITE_URL") || "").toLowerCase();
  if (site.includes("localhost") || site.includes("127.0.0.1")) {
    return "http://admin.localhost:3000/admin-reset-password";
  }
  return "https://admin.u-filldumpsters.com/admin-reset-password";
}

async function findAuthUserByEmail(
  supabaseAdmin: ReturnType<typeof createClient>,
  email: string,
) {
  const perPage = 1000;
  let page = 1;

  while (true) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
    if (error) throw error;

    const users = data?.users ?? [];
    const match = users.find(
      (user) => user.email && normalizeEmail(user.email) === email,
    );
    if (match) return match;
    if (users.length < perPage) return null;
    page += 1;
  }
}

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

    if (!supabaseUrl || !serviceRoleKey || !anonKey) {
      return jsonResponse({ error: "Supabase configuration missing" }, 500, corsHeaders);
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return jsonResponse({ error: "Authentication required" }, 401, corsHeaders);
    }

    const token = authHeader.replace("Bearer ", "").trim();
    const authClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
    });

    const { data: userData, error: userError } = await authClient.auth.getUser();
    if (userError || !userData?.user) {
      return jsonResponse({ error: "Invalid session" }, 401, corsHeaders);
    }

    const caller = userData.user;
    if (!isAdminWithMfa(caller, token)) {
      return jsonResponse(
        { error: "Admin privileges and authenticator MFA are required" },
        403,
        corsHeaders,
      );
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400, corsHeaders);
    }

    const extraKeys = Object.keys(body).filter((k) => !ALLOWED_BODY_KEYS.has(k));
    if (extraKeys.length > 0) {
      return jsonResponse(
        { error: `Unexpected fields: ${extraKeys.join(", ")}` },
        400,
        corsHeaders,
      );
    }

    const rawEmail = body.email;
    if (typeof rawEmail !== "string" || !rawEmail.trim()) {
      return jsonResponse({ error: "Email is required" }, 400, corsHeaders);
    }

    const email = normalizeEmail(rawEmail);
    if (!isValidEmail(email)) {
      return jsonResponse({ error: "Invalid email address" }, 400, corsHeaders);
    }

    const callerEmail = caller.email ? normalizeEmail(caller.email) : null;
    if (callerEmail && email === callerEmail) {
      return jsonResponse(
        { error: "Use Change password in Settings for your own account" },
        403,
        corsHeaders,
      );
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey);
    const existingUser = await findAuthUserByEmail(supabaseAdmin, email);
    if (!existingUser || existingUser.app_metadata?.is_admin !== true) {
      return jsonResponse({ error: "No admin account found for that email" }, 404, corsHeaders);
    }

    const redirectTo = recoveryRedirectUrl();
    const { data, error } = await supabaseAdmin.auth.admin.generateLink({
      type: "recovery",
      email: existingUser.email ?? email,
      options: { redirectTo },
    });
    if (error) throw error;

    const recoveryLink = data?.properties?.action_link;
    if (!recoveryLink) {
      return jsonResponse({ error: "Could not create a recovery link" }, 500, corsHeaders);
    }

    return jsonResponse(
      {
        message: "Admin recovery link created.",
        email,
        recovery_link: recoveryLink,
        expires_in_seconds: RECOVERY_TTL_SECONDS,
        user: { id: existingUser.id, email: existingUser.email },
      },
      200,
      corsHeaders,
    );
  } catch (error) {
    console.error("[reset-admin-password]", error);
    const message = error instanceof Error ? error.message : "Internal error";
    return jsonResponse({ error: message }, 500, corsHeaders);
  }
});
