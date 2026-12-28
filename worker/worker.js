const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS }
  });
}

function randomCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

async function sha256Hex(input) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function defaultState(orgName, orgEmail) {
  return {
    org: {
      orgName: orgName || "CIS Technologies",
      orgEmail: orgEmail || "cis.technologies31@gmail.com",
      logoDataUrl: "",
      themeColor: "#1d5bbf",
      themeAccent: "#14b8a6"
    },
    purchases: [],
    salesSheets: {},
    payments: [],
    invoices: [],
    expenses: [],
    credits: [],
    team: [],
    devices: [],
    customServices: [],
    approvals: []
  };
}

async function getSession(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return null;

  const row = await env.DB.prepare(
    `SELECT s.token, s.expires_at, s.org_email AS session_org_email,
            u.id, u.email, u.username, u.roles_json, u.org_email
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token = ?`
  )
    .bind(token)
    .first();

  if (!row || Number(row.expires_at) < Date.now()) return null;

  const orgEmail = row.org_email || row.session_org_email || "cis.technologies31@gmail.com";

  return {
    token: row.token,
    user: {
      id: row.id,
      email: row.email,
      username: row.username,
      roles: JSON.parse(row.roles_json || "[]")
    },
    orgEmail
  };
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (!env.DB) {
        return json({ error: "D1 binding DB is missing on this Worker." }, 500);
      }

      // 1. Start Super Admin Sign Up
      if (path === "/api/auth/register-init" && request.method === "POST") {
        const body = await request.json();
        const orgName = String(body.orgName || "").trim();
        const orgEmail = String(body.orgEmail || "").trim().toLowerCase();
        const username = String(body.username || "").trim();
        const adminEmail = String(body.adminEmail || "").trim().toLowerCase();
        const password = String(body.password || "");

        if (!orgName || !orgEmail || !username || !adminEmail || password.length < 6) {
          return json({ error: "All fields are required (password must be at least 6 characters)." }, 400);
        }

        const existing = await env.DB.prepare(
          `SELECT id FROM users WHERE lower(email) = ? OR lower(username) = ?`
        )
          .bind(adminEmail, username.toLowerCase())
          .first();
        if (existing) {
          return json({ error: "An account with that email or username already exists." }, 409);
        }

        const code = randomCode();
        const expiresAt = Date.now() + 15 * 60 * 1000;

        await env.DB.prepare(
          `INSERT INTO verification_codes (email, purpose, code, payload_json, expires_at)
           VALUES (?, 'signup', ?, ?, ?)
           ON CONFLICT(email, purpose) DO UPDATE SET
             code = excluded.code,
             payload_json = excluded.payload_json,
             expires_at = excluded.expires_at`
        )
          .bind(
            adminEmail,
            code,
            JSON.stringify({ orgName, orgEmail, username, adminEmail, password }),
            expiresAt
          )
          .run();

        return json({ ok: true, code });
      }

      // 2. Verify Sign Up Code & Create Super Admin Account
      if (path === "/api/auth/register-verify" && request.method === "POST") {
        const body = await request.json();
        const adminEmail = String(body.adminEmail || "").trim().toLowerCase();
        const code = String(body.code || "").trim();

        const row = await env.DB.prepare(
          `SELECT code, payload_json, expires_at
           FROM verification_codes
           WHERE email = ? AND purpose = 'signup'`
        )
          .bind(adminEmail)
          .first();

        if (!row || row.code !== code || Number(row.expires_at) < Date.now()) {
          return json({ error: "Invalid or expired verification code." }, 400);
        }

        const pending = JSON.parse(row.payload_json || "{}");
        const nowIso = new Date().toISOString();
        const salt = crypto.randomUUID();
        const passwordHash = await sha256Hex(`${salt}:${pending.password}`);
        const userId = "USR-" + crypto.randomUUID();
        const orgId = "ORG-" + crypto.randomUUID();

        await env.DB.prepare(
          `INSERT INTO users (
             id, org_id, email, username, password_hash, salt,
             roles_json, org_email, status, created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?)`
        )
          .bind(
            userId,
            orgId,
            pending.adminEmail,
            pending.username,
            passwordHash,
            salt,
            JSON.stringify(["Super Admin"]),
            pending.orgEmail,
            nowIso,
            nowIso
          )
          .run();

        const initState = defaultState(pending.orgName, pending.orgEmail);
        initState.team = [
          {
            name: pending.username,
            email: pending.adminEmail,
            roles: ["Super Admin"],
            status: "Active"
          }
        ];

        await env.DB.prepare(
          `INSERT INTO orgs (org_email, org_name, state_json, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(org_email) DO NOTHING`
        )
          .bind(pending.orgEmail, pending.orgName, JSON.stringify(initState), nowIso)
          .run();

        await env.DB.prepare(
          `DELETE FROM verification_codes WHERE email = ? AND purpose = 'signup'`
        )
          .bind(adminEmail)
          .run();

        const token = crypto.randomUUID() + "." + crypto.randomUUID();
        await env.DB.prepare(
          `INSERT INTO sessions (token, user_id, org_email, expires_at) VALUES (?, ?, ?, ?)`
        )
          .bind(token, userId, pending.orgEmail, Date.now() + 7 * 24 * 3600 * 1000)
          .run();

        return json({
          token,
          user: {
            id: userId,
            email: pending.adminEmail,
            username: pending.username,
            roles: ["Super Admin"]
          },
          org: { orgName: pending.orgName, orgEmail: pending.orgEmail }
        });
      }

      // 3. Sign In (Multi-device)
      if (path === "/api/auth/login" && request.method === "POST") {
        const body = await request.json();
        const identifier = String(body.identifier || "").trim().toLowerCase();
        const password = String(body.password || "");

        const user = await env.DB.prepare(
          `SELECT * FROM users WHERE lower(email) = ? OR lower(username) = ? LIMIT 1`
        )
          .bind(identifier, identifier)
          .first();

        if (!user) return json({ error: "Account not found." }, 401);

        const saltedHash = await sha256Hex(`${user.salt || ""}:${password}`);
        const legacyHash = await sha256Hex(password);
        if (saltedHash !== user.password_hash && legacyHash !== user.password_hash) {
          return json({ error: "Incorrect password." }, 401);
        }

        const orgEmail = user.org_email || "cis.technologies31@gmail.com";
        const nowIso = new Date().toISOString();

        const token = crypto.randomUUID() + "." + crypto.randomUUID();
        await env.DB.prepare(
          `INSERT INTO sessions (token, user_id, org_email, expires_at) VALUES (?, ?, ?, ?)`
        )
          .bind(token, user.id, orgEmail, Date.now() + 7 * 24 * 3600 * 1000)
          .run();

        let orgRow = await env.DB.prepare(
          `SELECT org_name, org_email FROM orgs WHERE org_email = ?`
        )
          .bind(orgEmail)
          .first();

        if (!orgRow) {
          const initState = defaultState("CIS Technologies", orgEmail);
          await env.DB.prepare(
            `INSERT INTO orgs (org_email, org_name, state_json, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(org_email) DO NOTHING`
          )
            .bind(orgEmail, "CIS Technologies", JSON.stringify(initState), nowIso)
            .run();
          orgRow = { org_name: "CIS Technologies", org_email: orgEmail };
        }

        return json({
          token,
          user: {
            id: user.id,
            email: user.email,
            username: user.username,
            roles: JSON.parse(user.roles_json || "[]")
          },
          org: {
            orgName: orgRow.org_name || "CIS Technologies",
            orgEmail
          }
        });
      }

      // 4. Activate Staff Account
      if (path === "/api/auth/activate-staff" && request.method === "POST") {
        const body = await request.json();
        const email = String(body.email || "").trim().toLowerCase();
        const username = String(body.username || "").trim();
        const password = String(body.password || "");

        if (!email || !username || password.length < 6) {
          return json({ error: "Email, username, and password (>= 6 chars) are required." }, 400);
        }

        let roles = ["Salesman"];
        let orgEmail = "cis.technologies31@gmail.com";
        let orgName = "CIS Technologies";
        const nowIso = new Date().toISOString();

        const orgRows = await env.DB.prepare(`SELECT org_email, org_name, state_json FROM orgs`).all();
        for (const r of orgRows.results || []) {
          const st = JSON.parse(r.state_json || "{}");
          const member = (st.team || []).find(
            (m) => String(m.email || "").toLowerCase() === email
          );
          if (member) {
            roles = member.roles?.length ? member.roles : ["Salesman"];
            orgEmail = r.org_email;
            orgName = r.org_name;
            member.status = "Active";
            await env.DB.prepare(
              `UPDATE orgs SET state_json = ?, updated_at = ? WHERE org_email = ?`
            )
              .bind(JSON.stringify(st), nowIso, orgEmail)
              .run();
            break;
          }
        }

        const salt = crypto.randomUUID();
        const passwordHash = await sha256Hex(`${salt}:${password}`);

        const existingUser = await env.DB.prepare(
          `SELECT id, org_id FROM users WHERE lower(email) = ? LIMIT 1`
        )
          .bind(email)
          .first();

        let userId;
        if (existingUser) {
          userId = existingUser.id;
          await env.DB.prepare(
            `UPDATE users
             SET username = ?, password_hash = ?, salt = ?, roles_json = ?,
                 org_email = ?, status = 'Active', updated_at = ?
             WHERE id = ?`
          )
            .bind(username, passwordHash, salt, JSON.stringify(roles), orgEmail, nowIso, userId)
            .run();
        } else {
          userId = "USR-" + crypto.randomUUID();
          const orgId = "ORG-" + crypto.randomUUID();
          await env.DB.prepare(
            `INSERT INTO users (
               id, org_id, email, username, password_hash, salt,
               roles_json, org_email, status, created_at, updated_at
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?)`
          )
            .bind(userId, orgId, email, username, passwordHash, salt, JSON.stringify(roles), orgEmail, nowIso, nowIso)
            .run();
        }

        const token = crypto.randomUUID() + "." + crypto.randomUUID();
        await env.DB.prepare(
          `INSERT INTO sessions (token, user_id, org_email, expires_at) VALUES (?, ?, ?, ?)`
        )
          .bind(token, userId, orgEmail, Date.now() + 7 * 24 * 3600 * 1000)
          .run();

        return json({
          token,
          user: { id: userId, email, username, roles },
          org: { orgName, orgEmail }
        });
      }

      // 5. Forgot Password (Request Code)
      if (path === "/api/auth/forgot-password" && request.method === "POST") {
        const { email } = await request.json();
        const clean = String(email || "").trim().toLowerCase();

        const user = await env.DB.prepare(`SELECT id FROM users WHERE lower(email) = ? LIMIT 1`)
          .bind(clean)
          .first();
        if (!user) return json({ error: "No account found with that email." }, 404);

        const code = randomCode();
        await env.DB.prepare(
          `INSERT INTO verification_codes (email, purpose, code, payload_json, expires_at)
           VALUES (?, 'reset', ?, NULL, ?)
           ON CONFLICT(email, purpose) DO UPDATE SET
             code = excluded.code,
             expires_at = excluded.expires_at`
        )
          .bind(clean, code, Date.now() + 15 * 60 * 1000)
          .run();

        return json({ ok: true, code });
      }

      // 6. Reset Password
      if (path === "/api/auth/reset-password" && request.method === "POST") {
        const { email, code, newPassword } = await request.json();
        const clean = String(email || "").trim().toLowerCase();

        const row = await env.DB.prepare(
          `SELECT code, expires_at
           FROM verification_codes
           WHERE email = ? AND purpose = 'reset'`
        )
          .bind(clean)
          .first();

        if (!row || row.code !== String(code || "").trim() || Number(row.expires_at) < Date.now()) {
          return json({ error: "Invalid or expired reset code." }, 400);
        }

        const salt = crypto.randomUUID();
        const passwordHash = await sha256Hex(`${salt}:${newPassword}`);

        await env.DB.prepare(
          `UPDATE users SET password_hash = ?, salt = ?, updated_at = ? WHERE lower(email) = ?`
        )
          .bind(passwordHash, salt, new Date().toISOString(), clean)
          .run();

        await env.DB.prepare(
          `DELETE FROM verification_codes WHERE email = ? AND purpose = 'reset'`
        )
          .bind(clean)
          .run();

        return json({ ok: true });
      }

      // Authenticated State Endpoints
      const session = await getSession(request, env);
      if (!session) return json({ error: "Unauthorized" }, 401);

      if (path === "/api/state" && request.method === "GET") {
        const row = await env.DB.prepare(
          `SELECT state_json FROM orgs WHERE org_email = ?`
        )
          .bind(session.orgEmail)
          .first();

        return json(
          row ? JSON.parse(row.state_json) : defaultState("CIS Technologies", session.orgEmail)
        );
      }

      if (path === "/api/state" && request.method === "POST") {
        const { section, payload } = await request.json();
        const row = await env.DB.prepare(
          `SELECT org_name, state_json FROM orgs WHERE org_email = ?`
        )
          .bind(session.orgEmail)
          .first();

        const current = row
          ? JSON.parse(row.state_json)
          : defaultState("CIS Technologies", session.orgEmail);

        if (section) current[section] = payload;
        const orgName = current.org?.orgName || row?.org_name || "CIS Technologies";

        await env.DB.prepare(
          `INSERT INTO orgs (org_email, org_name, state_json, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(org_email) DO UPDATE SET
             org_name = excluded.org_name,
             state_json = excluded.state_json,
             updated_at = excluded.updated_at`
        )
          .bind(session.orgEmail, orgName, JSON.stringify(current), new Date().toISOString())
          .run();

        return json({ ok: true });
      }

      return json({ error: "Not found" }, 404);
    } catch (err) {
      return json({ error: err.message || "Worker error" }, 500);
    }
  }
};
