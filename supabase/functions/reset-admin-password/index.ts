import { getCorsHeaders } from "./cors.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { isAdminWithMfa } from "../_shared/jwtAal.ts";
import { sendEmail } from "../_shared/notify.ts";

const ALLOWED_BODY_KEYS = new Set(["email", "clear_authenticator"]);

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

function isLocalSupabase(): boolean {
  const url = (Deno.env.get("SUPABASE_URL") || "").toLowerCase();
  return (
    url.includes("localhost") ||
    url.includes("127.0.0.1") ||
    url.includes("kong:") ||
    url.includes("host.docker.internal")
  );
}

function recoveryRedirectUrl(): string {
  const explicit = Deno.env.get("ADMIN_PASSWORD_RESET_URL")?.trim();
  if (explicit) return explicit;
  const site = (Deno.env.get("SITE_URL") || "").toLowerCase();
  // Local edge runtime often has no SITE_URL; SUPABASE_URL is http://kong:8000.
  // Never send a local recovery session to the production admin host.
  if (
    site.includes("localhost") ||
    site.includes("127.0.0.1") ||
    isLocalSupabase()
  ) {
    return "http://admin.localhost:3000/admin-reset-password";
  }
  return "https://admin.u-filldumpsters.com/admin-reset-password";
}

async function listAllUsers(supabaseAdmin: ReturnType<typeof createClient>) {
  const perPage = 1000;
  const users: Array<{
    id: string;
    email?: string;
    app_metadata?: { is_admin?: boolean };
  }> = [];
  let page = 1;
  while (true) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
    if (error) throw error;
    const batch = data?.users ?? [];
    users.push(...batch);
    if (batch.length < perPage) return users;
    page += 1;
  }
}

async function findAuthUserByEmail(
  supabaseAdmin: ReturnType<typeof createClient>,
  email: string,
) {
  const users = await listAllUsers(supabaseAdmin);
  return users.find((user) => user.email && normalizeEmail(user.email) === email) ?? null;
}

async function notifyOtherAdmins(
  supabaseAdmin: ReturnType<typeof createClient>,
  opts: {
    actorId: string;
    actorEmail: string | null;
    targetId: string;
    targetEmail: string;
    clearAuthenticator: boolean;
  },
) {
  const users = await listAllUsers(supabaseAdmin);
  const others = users.filter(
    (user) =>
      user.app_metadata?.is_admin === true &&
      user.id !== opts.actorId &&
      user.id !== opts.targetId &&
      user.email,
  );
  const subject = opts.clearAuthenticator
    ? "Admin authenticator removed"
    : "Admin password reset requested";
  const html = opts.clearAuthenticator
    ? `<p>${opts.actorEmail || "Another administrator"} removed the authenticator for ${opts.targetEmail} and signed out that account.</p><p>If you did not expect this, check with the other administrators immediately.</p>`
    : `<p>${opts.actorEmail || "Another administrator"} requested a password reset for ${opts.targetEmail} and signed out that account.</p>`;
  let emailed = 0;
  for (const admin of others) {
    const result = await sendEmail(admin.email as string, subject, html);
    if (result.success) emailed += 1;
  }
  return { recipients: others.length, emailed };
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

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey);
    const existingUser = await findAuthUserByEmail(supabaseAdmin, email);
    if (!existingUser || existingUser.app_metadata?.is_admin !== true) {
      return jsonResponse({ error: "No admin account found for that email" }, 404, corsHeaders);
    }
    if (existingUser.id === caller.id) {
      return jsonResponse(
        { error: "Use Change password in Settings for your own account" },
        403,
        corsHeaders,
      );
    }

    const clearAuthenticator = body.clear_authenticator === true;
    const action = clearAuthenticator ? "clear_authenticator_and_reset" : "password_reset_email";
    const { data: auditRow, error: auditError } = await supabaseAdmin
      .from("admin_security_events")
      .insert({
        action,
        actor_id: caller.id,
        target_id: existingUser.id,
        target_email: existingUser.email ?? email,
        factors_removed: 0,
        notice_emailed: false,
      })
      .select("id")
      .single();
    if (auditError || !auditRow?.id) {
      throw new Error(auditError?.message || "Could not write the admin security audit row");
    }

    const adminHeaders = {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
    };
    let factorsRemoved = 0;
    if (clearAuthenticator) {
      const listed = await fetch(`${supabaseUrl}/auth/v1/admin/users/${existingUser.id}/factors`, {
        headers: adminHeaders,
      });
      if (!listed.ok) throw new Error(`Could not list authenticators (${listed.status})`);
      const listedBody = await listed.json();
      const factors = Array.isArray(listedBody) ? listedBody : listedBody?.factors ?? [];
      for (const factor of factors) {
        const removed = await fetch(
          `${supabaseUrl}/auth/v1/admin/users/${existingUser.id}/factors/${factor.id}`,
          { method: "DELETE", headers: adminHeaders },
        );
        if (!removed.ok) throw new Error(`Could not remove authenticator (${removed.status})`);
        factorsRemoved += 1;
      }
    }

    const { error: revokeError } = await supabaseAdmin.rpc("revoke_user_sessions", {
      target: existingUser.id,
    });
    if (revokeError) throw revokeError;

    const redirectTo = recoveryRedirectUrl();
    const mailer = createClient(supabaseUrl, anonKey);
    const { error: mailError } = await mailer.auth.resetPasswordForEmail(existingUser.email ?? email, {
      redirectTo,
    });
    if (mailError) throw mailError;

    const notice = await sendEmail(
      existingUser.email ?? email,
      clearAuthenticator
        ? "Your admin authenticator was removed"
        : "An admin password reset was requested",
      clearAuthenticator
        ? `<p>Another administrator removed the authenticator on this account and signed out every session.</p><p>A separate email contains a 15-minute link to set a new password. After that, enroll an authenticator before using the dashboard.</p><p>If you did not expect this, contact the other administrators immediately.</p>`
        : `<p>Another administrator requested a password reset for this account and signed out every session.</p><p>A separate email contains a 15-minute link to set a new password. Your authenticator is still required.</p>`,
    );
    const staff = await notifyOtherAdmins(supabaseAdmin, {
      actorId: caller.id,
      actorEmail: caller.email ? normalizeEmail(caller.email) : null,
      targetId: existingUser.id,
      targetEmail: existingUser.email ?? email,
      clearAuthenticator,
    });

    const { error: auditUpdateError } = await supabaseAdmin
      .from("admin_security_events")
      .update({
        factors_removed: factorsRemoved,
        notice_emailed: notice.success,
      })
      .eq("id", auditRow.id);
    if (auditUpdateError) {
      throw new Error(`Action completed but audit update failed: ${auditUpdateError.message}`);
    }

    return jsonResponse(
      {
        message: "Recovery email sent to that admin. The link is not shown here.",
        email,
        clear_authenticator: clearAuthenticator,
        factors_removed: factorsRemoved,
        staff_notified: staff.emailed,
        expires_in_seconds: RECOVERY_TTL_SECONDS,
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
