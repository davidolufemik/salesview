// ==========================================
// 1. SUPABASE CLOUD CONFIG & STATE
// ==========================================
const SUPABASE_URL = "https://aquhcxjurhioxrhzyvoj.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_4fIqHXg7AaoliWHl0DiGuA_oxP4BwR3";
const SUPABASE_TABLE = "salesview_workspaces";
const REGISTRATION_AUTH_EMAIL = "salesview31@gmail.com";

const LOCAL_CACHE_KEY = "sales_view_cloud_cache_v4";
const SESSION_KEY = "sales_view_active_session_v4";
const KNOWN_USERS_REGISTRY_KEY = "sales_view_known_users_v4";
const DEVICE_ID_KEY = "sales_view_device_id_v4";

const DEFAULT_THEME = {
  primary: "#1d5bbf",
  primaryHover: "#164694",
  primarySoftBg: "#eff6ff",
  primarySoftBorder: "#bfdbfe",
  teal: "#0d9488"
};

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

function getDeviceId() {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = "dev_" + Math.random().toString(36).slice(2, 10) + "_" + Date.now().toString(36);
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

function createEmptyWorkspace(orgEmail = "", orgName = "") {
  const clean = String(orgEmail || "").trim().toLowerCase();
  return {
    id: clean ? `ws_${clean}` : "",
    isRegistered: false,
    updatedAt: new Date().toISOString(),
    organization: {
      organization_id: clean ? `org_${btoa(clean).slice(0, 12)}` : "",
      name: orgName,
      email: clean,
      logoDataUrl: "",
      periodicVerifyDays: 7,
      theme: { ...DEFAULT_THEME }
    },
    superAdminAuth: {
      email: "",
      passwordHash: ""
    },
    purchases: [],
    products: [],
    dailySalesByDate: {},
    payments: [],
    invoices: [],
    services: [],
    expenses: [],
    creditEntries: [],
    teamMembers: []
  };
}

let pendingVerification = null;
let pendingPeriodicCheck = null;
let pendingPaymentDraft = null;
let currentPaymentCart = [];
let currentInvoiceCart = [];
let activeReceiptForPrint = null;
let workspace = createEmptyWorkspace();
let activeUserId = "";
let rolePreviewOverride = "Full";

function setCloudStatus(text, isError = false) {
  const el = document.getElementById("cloudSyncBadge");
  if (!el) return;
  el.textContent = text;
  el.style.color = isError ? "#f87171" : "#2dd4bf";
}

async function hashPassword(password) {
  const raw = String(password || "");
  if (crypto && crypto.subtle) {
    const enc = new TextEncoder().encode(`salesview_salt_v1:${raw}`);
    const buf = await crypto.subtle.digest("SHA-256", enc);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  return "fallback_" + btoa(unescape(encodeURIComponent(raw)));
}

function getKnownUsersMap() {
  try {
    return JSON.parse(localStorage.getItem(KNOWN_USERS_REGISTRY_KEY) || "{}");
  } catch {
    return {};
  }
}

function recordKnownUserSession(orgEmail, member) {
  if (!orgEmail || !member) return;
  const map = getKnownUsersMap();
  const cleanEmail = member.email.trim().toLowerCase();
  map[cleanEmail] = {
    orgEmail: orgEmail.trim().toLowerCase(),
    name: member.name,
    email: cleanEmail,
    roles: Array.isArray(member.roles) && member.roles.length ? member.roles : ["Salesman"],
    lastVerifiedAt: member.lastVerifiedAt || new Date().toISOString(),
    verifiedDevices: Array.isArray(member.verifiedDevices) ? member.verifiedDevices : [getDeviceId()]
  };
  localStorage.setItem(KNOWN_USERS_REGISTRY_KEY, JSON.stringify(map));
}

function saveLocalSession() {
  localStorage.setItem(
    SESSION_KEY,
    JSON.stringify({
      orgEmail: workspace.organization.email || "",
      activeUserId,
      rolePreviewOverride
    })
  );
  if (workspace.organization.email) {
    const cleanOrg = workspace.organization.email.trim().toLowerCase();
    localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(workspace));
    localStorage.setItem(`${LOCAL_CACHE_KEY}_${cleanOrg}`, JSON.stringify(workspace));
    const curMember = workspace.teamMembers.find((m) => m.id === activeUserId);
    if (curMember) {
      recordKnownUserSession(cleanOrg, curMember);
    }
  }
}

function normalizeWorkspaceData(rawPayload, cleanEmail) {
  const loadedOrg = rawPayload?.organization || {};
  const base = createEmptyWorkspace(cleanEmail, loadedOrg.name || "");
  const members = Array.isArray(rawPayload?.teamMembers)
    ? rawPayload.teamMembers.map((m) => ({
        ...m,
        email: String(m.email || "").trim().toLowerCase(),
        roles: Array.isArray(m.roles) && m.roles.length ? m.roles : ["Salesman"],
        status: m.status || "Active",
        verifiedDevices: Array.isArray(m.verifiedDevices) ? m.verifiedDevices : []
      }))
    : [];

  return {
    ...base,
    ...rawPayload,
    updatedAt: rawPayload?.updatedAt || new Date().toISOString(),
    organization: {
      ...base.organization,
      ...loadedOrg,
      email: (loadedOrg.email || cleanEmail).trim().toLowerCase(),
      periodicVerifyDays: Number(loadedOrg.periodicVerifyDays ?? 7),
      theme: {
        ...DEFAULT_THEME,
        ...(loadedOrg.theme || {})
      }
    },
    superAdminAuth: {
      ...base.superAdminAuth,
      ...(rawPayload?.superAdminAuth || {})
    },
    purchases: Array.isArray(rawPayload?.purchases) ? rawPayload.purchases : [],
    products: Array.isArray(rawPayload?.products) ? rawPayload.products : [],
    dailySalesByDate: rawPayload?.dailySalesByDate && typeof rawPayload.dailySalesByDate === "object"
      ? rawPayload.dailySalesByDate
      : {},
    payments: Array.isArray(rawPayload?.payments) ? rawPayload.payments : [],
    invoices: Array.isArray(rawPayload?.invoices) ? rawPayload.invoices : [],
    services: Array.isArray(rawPayload?.services) ? rawPayload.services : [],
    expenses: Array.isArray(rawPayload?.expenses) ? rawPayload.expenses : [],
    creditEntries: Array.isArray(rawPayload?.creditEntries) ? rawPayload.creditEntries : [],
    teamMembers: members,
    id: `ws_${cleanEmail}`,
    isRegistered: true
  };
}

async function fetchWorkspaceFromCloud(orgEmail) {
  const cleanEmail = String(orgEmail || "").trim().toLowerCase();
  if (!cleanEmail) return null;

  const url =
    `${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}` +
    `?org_email=eq.${encodeURIComponent(cleanEmail)}` +
    `&select=org_email,workspace,updated_at`;

  const res = await fetch(url, {
    cache: "no-store",
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`
    }
  });

  if (!res.ok) {
    throw new Error(`Supabase read failed (${res.status})`);
  }

  const rows = await res.json();
  if (!Array.isArray(rows) || rows.length === 0) {
    return null;
  }

  const normalized = normalizeWorkspaceData(rows[0].workspace || {}, cleanEmail);
  if (rows[0].updated_at) {
    normalized.updatedAt = rows[0].updated_at;
  }
  return normalized;
}

async function pushWorkspaceToCloud() {
  if (!workspace.organization.email) return;
  const cleanEmail = workspace.organization.email.trim().toLowerCase();
  const wsId = `ws_${cleanEmail}`;
  workspace.id = wsId;
  workspace.isRegistered = true;
  workspace.updatedAt = new Date().toISOString();

  saveLocalSession();
  setCloudStatus("Saving...");

  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}?on_conflict=org_email`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal"
      },
      body: JSON.stringify([
        {
          org_email: cleanEmail,
          workspace,
          updated_at: workspace.updatedAt
        }
      ])
    });

    if (!res.ok) {
      throw new Error(`Sync error ${res.status}`);
    }
    setCloudStatus("Cloud Synced");
  } catch (err) {
    console.error(err);
    setCloudStatus("Offline / Check SQL", true);
  }
}

function formatNaira(amount) {
  const num = Number(amount) || 0;
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(num);
}

function showToast(elementId, message, isError = false) {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.style.color = isError ? "#dc2626" : "#059669";
  el.textContent = message;
  setTimeout(() => {
    el.textContent = "";
  }, 3500);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getCurrentTimeLabel() {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

const todayIso = new Date().toISOString().split("T")[0];

// ==========================================
// EXCEL SPREADSHEET EXPORT UTILITY (.XLS)
// ==========================================
function downloadExcelWorkbook(filenameBase, sheets) {
  const safeBase = filenameBase.replace(/[^a-zA-Z0-9_-]+/g, "_");
  const fullFilename = `${safeBase}.xls`;

  const worksheetsXml = sheets
    .map((sheet) => {
      const sheetName = String(sheet.name || "Sheet1").slice(0, 31).replace(/[\\/?*[\]:]/g, "");
      const rowsXml = sheet.rows
        .map((row) => {
          const cellsXml = row
            .map((cell) => {
              const isNum = typeof cell === "number" && !isNaN(cell);
              const type = isNum ? "Number" : "String";
              const val = isNum ? cell : escapeHtml(cell ?? "");
              return `<Cell><Data ss:Type="${type}">${val}</Data></Cell>`;
            })
            .join("");
          return `<Row>${cellsXml}</Row>`;
        })
        .join("");

      return `
        <Worksheet ss:Name="${escapeHtml(sheetName)}">
          <Table>
            ${rowsXml}
          </Table>
        </Worksheet>
      `;
    })
    .join("");

  const xmlContent = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  ${worksheetsXml}
</Workbook>`;

  const blob = new Blob([xmlContent], { type: "application/vnd.ms-excel;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fullFilename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

// ==========================================
// 2. ADAPTIVE THEME FROM LOGO COLORS
// ==========================================
function rgbToHex(r, g, b) {
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
  return "#" + [clamp(r), clamp(g), clamp(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function darkenHex(hex, factor = 0.78) {
  const clean = hex.replace("#", "");
  return rgbToHex(
    parseInt(clean.slice(0, 2), 16) * factor,
    parseInt(clean.slice(2, 4), 16) * factor,
    parseInt(clean.slice(4, 6), 16) * factor
  );
}

function softTintHex(hex, mixRatio = 0.9) {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return rgbToHex(r + (255 - r) * mixRatio, g + (255 - g) * mixRatio, b + (255 - b) * mixRatio);
}

function extractThemeFromImageDataUrl(dataUrl) {
  return new Promise((resolve) => {
    if (!dataUrl) return resolve({ ...DEFAULT_THEME });
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        const size = 48;
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;
        const buckets = new Map();
        for (let i = 0; i < data.length; i += 4) {
          const alpha = data[i + 3];
          if (alpha < 128) continue;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
          const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
          if ((maxC > 240 && sat < 0.12) || maxC < 28) continue;
          const key = `${Math.round(r / 32) * 32},${Math.round(g / 32) * 32},${Math.round(b / 32) * 32}`;
          const prev = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0, sat };
          prev.count += 1 + sat * 2;
          prev.r += r; prev.g += g; prev.b += b;
          buckets.set(key, prev);
        }
        const sorted = Array.from(buckets.values()).sort((a, b) => b.count - a.count);
        if (!sorted.length) return resolve({ ...DEFAULT_THEME });
        const w = 1 + sorted[0].sat * 2;
        const primaryHex = rgbToHex(sorted[0].r / (sorted[0].count / w), sorted[0].g / (sorted[0].count / w), sorted[0].b / (sorted[0].count / w));
        resolve({
          primary: primaryHex,
          primaryHover: darkenHex(primaryHex, 0.78),
          primarySoftBg: softTintHex(primaryHex, 0.92),
          primarySoftBorder: softTintHex(primaryHex, 0.72),
          teal: DEFAULT_THEME.teal
        });
      } catch {
        resolve({ ...DEFAULT_THEME });
      }
    };
    img.onerror = () => resolve({ ...DEFAULT_THEME });
    img.src = dataUrl;
  });
}

function applyWorkspaceTheme() {
  const theme = { ...DEFAULT_THEME, ...(workspace.organization?.theme || {}) };
  const root = document.documentElement;
  root.style.setProperty("--primary", theme.primary);
  root.style.setProperty("--primary-hover", theme.primaryHover);
  root.style.setProperty("--primary-soft-bg", theme.primarySoftBg);
  root.style.setProperty("--primary-soft-border", theme.primarySoftBorder);
  root.style.setProperty("--teal", theme.teal);
}

// ==========================================
// 3. ROLE & PERMISSION HELPERS
// ==========================================
function getLoggedInMember() {
  return workspace.teamMembers.find((m) => m.id === activeUserId) || null;
}

function isActualSuperAdmin() {
  const member = getLoggedInMember();
  return Boolean(member && Array.isArray(member.roles) && member.roles.includes("Super Admin"));
}

function getEffectiveRoles() {
  const member = getLoggedInMember();
  if (!member) return [];
  const actualRoles = Array.isArray(member.roles) ? member.roles : [];
  if (actualRoles.includes("Super Admin") && rolePreviewOverride !== "Full") {
    return [rolePreviewOverride];
  }
  return actualRoles;
}

function hasEffectiveRole(roleName) {
  return getEffectiveRoles().includes(roleName);
}

function isPureSalesman() {
  const roles = getEffectiveRoles();
  return roles.includes("Salesman") && !roles.includes("Super Admin") && !roles.includes("Accountant");
}

function canViewFinancials() {
  return hasEffectiveRole("Super Admin") || hasEffectiveRole("Accountant");
}

function canGiveDiscount() {
  return hasEffectiveRole("Super Admin") || hasEffectiveRole("Accountant");
}

// ==========================================
// 4. AUTH, SUPER ADMIN PASSWORD & PERIODIC EMAIL VERIFICATION
// ==========================================
const authGateScreen = document.getElementById("authGateScreen");
const appShell = document.getElementById("appShell");
const modeSignInBtn = document.getElementById("modeSignInBtn");
const modeSignUpBtn = document.getElementById("modeSignUpBtn");
const signInForm = document.getElementById("signInForm");
const periodicVerifyForm = document.getElementById("periodicVerifyForm");
const signUpContainer = document.getElementById("signUpContainer");
const superAdminRegForm = document.getElementById("superAdminRegForm");
const verifyCodeForm = document.getElementById("verifyCodeForm");

function setAuthMode(mode) {
  const isSignIn = mode === "signin";
  modeSignInBtn.classList.toggle("active", isSignIn);
  modeSignUpBtn.classList.toggle("active", !isSignIn);
  signInForm.classList.toggle("hidden", !isSignIn);
  periodicVerifyForm.classList.add("hidden");
  signUpContainer.classList.toggle("hidden", isSignIn);
  pendingPeriodicCheck = null;
  document.getElementById("authTitle").textContent = isSignIn
    ? "Sign In to Sales View"
    : "Super Admin Registration";
  document.getElementById("authSubtitle").textContent = isSignIn
    ? "Assigned staff sign in with email only. Super Admins sign in with email & password."
    : `Create Super Admin password & route verification code to ${REGISTRATION_AUTH_EMAIL}.`;
}

modeSignInBtn.addEventListener("click", () => setAuthMode("signin"));
modeSignUpBtn.addEventListener("click", () => setAuthMode("signup"));

function findCachedWorkspaceForOrg(orgEmail) {
  const cleanOrg = String(orgEmail || "").trim().toLowerCase();
  const specific = localStorage.getItem(`${LOCAL_CACHE_KEY}_${cleanOrg}`);
  if (specific) {
    try {
      return normalizeWorkspaceData(JSON.parse(specific), cleanOrg);
    } catch { /* ignore */ }
  }
  const general = localStorage.getItem(LOCAL_CACHE_KEY);
  if (general) {
    try {
      const parsed = JSON.parse(general);
      if ((parsed.organization?.email || "").toLowerCase() === cleanOrg) {
        return normalizeWorkspaceData(parsed, cleanOrg);
      }
    } catch { /* ignore */ }
  }
  return null;
}

function needsPeriodicEmailVerification(member, org) {
  const intervalDays = Number(org?.periodicVerifyDays ?? 7);
  if (intervalDays === 0) return true;
  const deviceId = getDeviceId();
  const verifiedDevices = Array.isArray(member.verifiedDevices) ? member.verifiedDevices : [];
  if (!verifiedDevices.includes(deviceId)) return true;
  if (!member.lastVerifiedAt) return true;
  const elapsedDays = (Date.now() - new Date(member.lastVerifiedAt).getTime()) / (1000 * 60 * 60 * 24);
  return elapsedDays >= intervalDays;
}

function startPeriodicVerification(orgEmail, member, loadedWs, reasonText) {
  const code = String(Math.floor(100000 + Math.random() * 900000));
  pendingPeriodicCheck = {
    code,
    orgEmail,
    memberId: member.id,
    email: member.email,
    workspace: loadedWs
  };

  console.log(`[Sales View Periodic Verification] Code for ${member.email} (routed to ${REGISTRATION_AUTH_EMAIL}): ${code}`);

  const subject = encodeURIComponent(`Sales View Periodic Verification — ${member.email}`);
  const body = encodeURIComponent(
    `Periodic Email Verification Request:\nOrganization: ${orgEmail}\nUser: ${member.email}\nDevice: ${getDeviceId()}\nCode: ${code}`
  );
  const mailtoHref = `mailto:${REGISTRATION_AUTH_EMAIL}?subject=${subject}&body=${body}`;

  document.getElementById("periodicVerifyBanner").innerHTML = `
    <strong>${escapeHtml(reasonText)}</strong><br/>
    Verification code dispatched to <strong>${escapeHtml(member.email)}</strong> &amp; <strong>${escapeHtml(REGISTRATION_AUTH_EMAIL)}</strong>.<br/>
    <span>Code: <strong>${code}</strong></span><br/>
    <a href="${mailtoHref}" style="display:inline-block;margin-top:6px;font-weight:700;text-decoration:underline;">Open Email Client to Send Verification</a>
  `;

  signInForm.classList.add("hidden");
  periodicVerifyForm.classList.remove("hidden");
}

async function completeSignIn(orgEmail, member, loadedWs) {
  const deviceId = getDeviceId();
  member.lastVerifiedAt = new Date().toISOString();
  member.verifiedDevices = Array.from(new Set([...(member.verifiedDevices || []), deviceId]));

  workspace = loadedWs;
  activeUserId = member.id;
  rolePreviewOverride = "Full";
  recordKnownUserSession(orgEmail, member);
  saveLocalSession();
  await pushWorkspaceToCloud();
  syncAppGate();
}

signInForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("signInError");
  const submitBtn = document.getElementById("signInSubmitBtn");
  errEl.classList.add("hidden");

  const orgEmail = document.getElementById("signInOrgEmail").value.trim().toLowerCase();
  const staffEmail = document.getElementById("signInEmail").value.trim().toLowerCase();
  const password = document.getElementById("signInPassword").value;

  submitBtn.disabled = true;
  submitBtn.textContent = "Checking Cloud Records...";

  try {
    let cloudWs = null;
    try {
      cloudWs = await fetchWorkspaceFromCloud(orgEmail);
    } catch {
      cloudWs = findCachedWorkspaceForOrg(orgEmail);
    }

    const cachedWs = findCachedWorkspaceForOrg(orgEmail);
    if (cloudWs && cachedWs) {
      const cloudTime = new Date(cloudWs.updatedAt || 0).getTime();
      const localTime = new Date(cachedWs.updatedAt || 0).getTime();
      if (localTime > cloudTime) cloudWs = cachedWs;
    } else if (!cloudWs && cachedWs) {
      cloudWs = cachedWs;
    }

    if (!cloudWs || !cloudWs.isRegistered) {
      errEl.textContent = "Organization not found. Check the registered organization email or register via Super Admin Sign Up.";
      errEl.classList.remove("hidden");
      return;
    }

    let matchedMember = (cloudWs.teamMembers || []).find(
      (m) => m.email.trim().toLowerCase() === staffEmail && m.status !== "Revoked"
    );

    const knownMap = getKnownUsersMap();
    const priorUser = knownMap[staffEmail];
    if (!matchedMember && priorUser && priorUser.orgEmail === orgEmail) {
      matchedMember = {
        id: "usr_" + btoa(staffEmail).replace(/=/g, ""),
        name: priorUser.name || staffEmail.split("@")[0],
        email: staffEmail,
        roles: priorUser.roles && priorUser.roles.length ? priorUser.roles : ["Salesman"],
        status: "Active",
        verifiedDevices: priorUser.verifiedDevices || [],
        lastVerifiedAt: priorUser.lastVerifiedAt || ""
      };
      cloudWs.teamMembers.push(matchedMember);
    }

    if (!matchedMember) {
      errEl.textContent = "Access denied: This email has not been assigned by the Super Admin for this organization.";
      errEl.classList.remove("hidden");
      return;
    }

    const isSA = Array.isArray(matchedMember.roles) && matchedMember.roles.includes("Super Admin");
    if (isSA && cloudWs.superAdminAuth?.passwordHash) {
      if (!password) {
        errEl.textContent = "Super Admin accounts require your password to sign in.";
        errEl.classList.remove("hidden");
        return;
      }
      const pwHash = await hashPassword(password);
      if (pwHash !== cloudWs.superAdminAuth.passwordHash) {
        errEl.textContent = "Incorrect Super Admin password.";
        errEl.classList.remove("hidden");
        return;
      }
    }

    if (needsPeriodicEmailVerification(matchedMember, cloudWs.organization)) {
      const reason = !Array.isArray(matchedMember.verifiedDevices) || !matchedMember.verifiedDevices.includes(getDeviceId())
        ? "New device detected — periodic email verification required."
        : "Periodic email verification interval reached.";
      startPeriodicVerification(orgEmail, matchedMember, cloudWs, reason);
      return;
    }

    await completeSignIn(orgEmail, matchedMember, cloudWs);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Sign In";
  }
});

periodicVerifyForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("periodicVerifyError");
  errEl.classList.add("hidden");
  const code = document.getElementById("periodicCodeInput").value.trim();

  if (!pendingPeriodicCheck || code !== pendingPeriodicCheck.code) {
    errEl.textContent = "Invalid verification code. Please check and try again.";
    errEl.classList.remove("hidden");
    return;
  }

  const { orgEmail, memberId, workspace: loadedWs } = pendingPeriodicCheck;
  const member = loadedWs.teamMembers.find((m) => m.id === memberId);
  pendingPeriodicCheck = null;
  periodicVerifyForm.reset();
  periodicVerifyForm.classList.add("hidden");
  signInForm.classList.remove("hidden");

  if (member) {
    await completeSignIn(orgEmail, member, loadedWs);
  }
});

document.getElementById("resendPeriodicCodeBtn").addEventListener("click", () => {
  if (!pendingPeriodicCheck) return;
  const { orgEmail, memberId, workspace: loadedWs } = pendingPeriodicCheck;
  const member = loadedWs.teamMembers.find((m) => m.id === memberId);
  if (member) {
    startPeriodicVerification(orgEmail, member, loadedWs, "New periodic verification code sent.");
  }
});

document.getElementById("cancelPeriodicVerifyBtn").addEventListener("click", () => {
  pendingPeriodicCheck = null;
  periodicVerifyForm.reset();
  periodicVerifyForm.classList.add("hidden");
  signInForm.classList.remove("hidden");
});

function dispatchVerificationCode(orgName, orgEmail, adminName, adminEmail, passwordHash) {
  const code = String(Math.floor(100000 + Math.random() * 900000));
  pendingVerification = {
    code,
    orgName,
    orgEmail: orgEmail.toLowerCase(),
    adminName,
    adminEmail: adminEmail.toLowerCase(),
    passwordHash,
    authRecipient: REGISTRATION_AUTH_EMAIL
  };

  console.log(`[Sales View Email Verification] Authorization routed to ${REGISTRATION_AUTH_EMAIL} for ${adminEmail} (${orgName}) — Code: ${code}`);

  const subject = encodeURIComponent(`Sales View Registration Authorization — ${orgName}`);
  const body = encodeURIComponent(
    `New Organization Registration Request:\nOrganization: ${orgName}\nOrg Email: ${orgEmail}\nSuper Admin: ${adminName} (${adminEmail})\nVerification Code: ${code}`
  );
  const mailtoHref = `mailto:${REGISTRATION_AUTH_EMAIL}?subject=${subject}&body=${body}`;

  const banner = document.getElementById("verificationDispatchBanner");
  banner.innerHTML = `
    Authorization &amp; verification code routed to <strong>${escapeHtml(REGISTRATION_AUTH_EMAIL)}</strong><br/>
    <span>Applicant: <strong>${escapeHtml(adminEmail)}</strong> • Verification Code: <strong>${code}</strong></span><br/>
    <a href="${mailtoHref}" style="display:inline-block;margin-top:6px;font-weight:700;text-decoration:underline;">Open Email Client to Send Authorization to ${escapeHtml(REGISTRATION_AUTH_EMAIL)}</a>
  `;
  verifyCodeForm.classList.remove("hidden");
}

superAdminRegForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("regError");
  errEl.classList.add("hidden");

  const orgName = document.getElementById("regOrgName").value.trim();
  const orgEmail = document.getElementById("regOrgEmail").value.trim().toLowerCase();
  const adminName = document.getElementById("regAdminName").value.trim();
  const adminEmail = document.getElementById("regAdminEmail").value.trim().toLowerCase();
  const pw = document.getElementById("regAdminPassword").value;
  const pwConfirm = document.getElementById("regAdminPasswordConfirm").value;

  if (pw.length < 8) {
    errEl.textContent = "Password must be at least 8 characters.";
    errEl.classList.remove("hidden");
    return;
  }
  if (pw !== pwConfirm) {
    errEl.textContent = "Passwords do not match.";
    errEl.classList.remove("hidden");
    return;
  }

  const passwordHash = await hashPassword(pw);
  dispatchVerificationCode(orgName, orgEmail, adminName, adminEmail, passwordHash);
});

document.getElementById("resendCodeBtn").addEventListener("click", () => {
  if (!pendingVerification) return;
  const { orgName, orgEmail, adminName, adminEmail, passwordHash } = pendingVerification;
  dispatchVerificationCode(orgName, orgEmail, adminName, adminEmail, passwordHash);
});

verifyCodeForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("verifyError");
  errEl.classList.add("hidden");

  const inputCode = document.getElementById("verificationCodeInput").value.trim();
  if (!pendingVerification || inputCode !== pendingVerification.code) {
    errEl.textContent = "Invalid verification code. Please check the code and try again.";
    errEl.classList.remove("hidden");
    return;
  }

  const { orgName, orgEmail, adminName, adminEmail, passwordHash } = pendingVerification;
  const existing = (await fetchWorkspaceFromCloud(orgEmail).catch(() => null)) || findCachedWorkspaceForOrg(orgEmail);
  const adminId = "usr_" + btoa(adminEmail).replace(/=/g, "");
  const deviceId = getDeviceId();

  if (existing && existing.isRegistered) {
    workspace = existing;
    workspace.organization.name = orgName || workspace.organization.name;
    workspace.superAdminAuth = { email: adminEmail, passwordHash };
    let adm = workspace.teamMembers.find((m) => m.email.toLowerCase() === adminEmail);
    if (!adm) {
      adm = { id: adminId, name: adminName, email: adminEmail, roles: ["Super Admin"], status: "Active", verifiedDevices: [deviceId], lastVerifiedAt: new Date().toISOString() };
      workspace.teamMembers.push(adm);
    } else {
      if (!adm.roles.includes("Super Admin")) adm.roles.push("Super Admin");
      adm.verifiedDevices = Array.from(new Set([...(adm.verifiedDevices || []), deviceId]));
      adm.lastVerifiedAt = new Date().toISOString();
    }
  } else {
    workspace = createEmptyWorkspace(orgEmail, orgName);
    workspace.isRegistered = true;
    workspace.superAdminAuth = { email: adminEmail, passwordHash };
    workspace.teamMembers = [
      { id: adminId, name: adminName, email: adminEmail, roles: ["Super Admin"], status: "Active", verifiedDevices: [deviceId], lastVerifiedAt: new Date().toISOString() }
    ];
  }

  activeUserId = adminId;
  rolePreviewOverride = "Full";
  pendingVerification = null;
  verifyCodeForm.classList.add("hidden");
  superAdminRegForm.reset();
  verifyCodeForm.reset();

  recordKnownUserSession(orgEmail, workspace.teamMembers.find((m) => m.id === adminId));
  await pushWorkspaceToCloud();
  syncAppGate();
});

function syncAppGate() {
  const member = getLoggedInMember();
  if (workspace.isRegistered && member) {
    authGateScreen.classList.add("hidden");
    appShell.classList.remove("hidden");
    refreshAllViews();
  } else {
    authGateScreen.classList.remove("hidden");
    appShell.classList.add("hidden");
    setAuthMode("signin");
  }
}

function handleSignOut() {
  activeUserId = "";
  rolePreviewOverride = "Full";
  workspace = createEmptyWorkspace();
  applyWorkspaceTheme();
  saveLocalSession();
  closeMobileDrawer();
  syncAppGate();
}

document.getElementById("logoutSwitchUserBtn").addEventListener("click", handleSignOut);
document.getElementById("mobileSignOutBtn").addEventListener("click", handleSignOut);

document.getElementById("refreshCloudBtn").addEventListener("click", async () => {
  if (!workspace.organization.email) return;
  setCloudStatus("Syncing...");
  try {
    const fresh = await fetchWorkspaceFromCloud(workspace.organization.email);
    if (fresh) {
      workspace = fresh;
      saveLocalSession();
      refreshAllViews();
      setCloudStatus("Cloud Synced");
    }
  } catch {
    setCloudStatus("Sync Failed", true);
  }
});

// ==========================================
// 5. DRAWER, COPY EMAIL, TABS & ROLE VISIBILITY
// ==========================================
const sidebar = document.getElementById("sidebar");
const sidebarBackdrop = document.getElementById("sidebarBackdrop");

function closeMobileDrawer() {
  sidebar.classList.remove("open");
  sidebarBackdrop.classList.add("hidden");
}

document.getElementById("mobileMenuToggle").addEventListener("click", () => {
  sidebar.classList.toggle("open");
  sidebarBackdrop.classList.toggle("hidden", !sidebar.classList.contains("open"));
});

sidebarBackdrop.addEventListener("click", closeMobileDrawer);

const copyOrgEmailBtn = document.getElementById("copyOrgEmailBtn");
const copyEmailStatus = document.getElementById("copyEmailStatus");

copyOrgEmailBtn.addEventListener("click", async () => {
  const emailToCopy = workspace.organization.email;
  if (!emailToCopy) return;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(emailToCopy);
    } else {
      const temp = document.createElement("input");
      temp.value = emailToCopy;
      document.body.appendChild(temp);
      temp.select();
      document.execCommand("copy");
      document.body.removeChild(temp);
    }
    copyEmailStatus.textContent = "Copied!";
    copyEmailStatus.classList.add("copied");
  } catch {
    copyEmailStatus.textContent = "Failed";
  }
  setTimeout(() => {
    copyEmailStatus.textContent = "Copy";
    copyEmailStatus.classList.remove("copied");
  }, 1800);
});

function activateTab(tabName) {
  document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  const navBtn = document.querySelector(`.nav-btn[data-tab="${tabName}"]`);
  const panel = document.getElementById(`tab-${tabName}`);
  if (navBtn && !navBtn.classList.contains("hidden")) navBtn.classList.add("active");
  if (panel) panel.classList.add("active");
}

document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.classList.contains("hidden")) return;
    activateTab(btn.dataset.tab);
    closeMobileDrawer();
  });
});

const activeRoleSelect = document.getElementById("activeRoleSelect");
activeRoleSelect.addEventListener("change", (e) => {
  if (!isActualSuperAdmin()) return;
  rolePreviewOverride = e.target.value;
  saveLocalSession();
  refreshAllViews();
});

function applyRolePermissionsUI() {
  const member = getLoggedInMember();
  if (!member) return;

  document.getElementById("sidebarUserName").textContent = member.name;
  document.getElementById("sidebarUserEmail").textContent = member.email;
  document.getElementById("mobileOrgLabel").textContent = `${workspace.organization.name} • ${member.name}`;

  document.getElementById("sidebarUserRoles").innerHTML = member.roles
    .map((r) => `<span class="sidebar-role-chip">${escapeHtml(r)}</span>`)
    .join("");

  document.getElementById("superAdminRoleSwitcherBox").classList.toggle("hidden", !isActualSuperAdmin());
  if (isActualSuperAdmin()) activeRoleSelect.value = rolePreviewOverride;

  const isSA = hasEffectiveRole("Super Admin");
  const pureSalesman = isPureSalesman();
  const showFinance = canViewFinancials();

  const allowedTabs = pureSalesman
    ? new Set(["purchase-records", "daily-sales", "payments", "expenses", "credit-part-payment"])
    : isSA
    ? new Set(["dashboard", "purchase-records", "daily-sales", "payments", "expenses", "credit-part-payment", "team-settings"])
    : new Set(["dashboard", "purchase-records", "daily-sales", "payments", "expenses", "credit-part-payment"]);

  let firstVisibleTab = null;
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    const tab = btn.dataset.tab;
    const isAllowed = allowedTabs.has(tab);
    btn.classList.toggle("hidden", !isAllowed);
    if (isAllowed && !firstVisibleTab) firstVisibleTab = tab;
  });

  const currentActivePanel = document.querySelector(".tab-panel.active");
  const currentActiveTab = currentActivePanel ? currentActivePanel.id.replace("tab-", "") : "";
  if (!allowedTabs.has(currentActiveTab) && firstVisibleTab) activateTab(firstVisibleTab);

  document.querySelectorAll(".finance-restricted").forEach((el) => el.classList.toggle("hidden", !showFinance));
  document.querySelectorAll(".super-admin-col").forEach((el) => el.classList.toggle("hidden", !isSA));
  document.getElementById("servicesSetupCard").classList.toggle("hidden", !isSA);
}

// ==========================================
// 6. PURCHASE RECORDS
// ==========================================
const purchDateInput = document.getElementById("purchDate");
const purchQtyInput = document.getElementById("purchQty");
const purchUnitCostInput = document.getElementById("purchUnitCost");
const purchSellingPriceInput = document.getElementById("purchSellingPrice");
const purchMinLevelInput = document.getElementById("purchMinLevel");
const purchReorderLevelInput = document.getElementById("purchReorderLevel");
const purchMaxLevelInput = document.getElementById("purchMaxLevel");

purchDateInput.value = todayIso;

const purchaseFilterMode = document.getElementById("purchaseFilterMode");
const purchaseFilterDay = document.getElementById("purchaseFilterDay");
const purchaseFilterWeek = document.getElementById("purchaseFilterWeek");
const purchaseFilterMonth = document.getElementById("purchaseFilterMonth");

purchaseFilterDay.value = todayIso;
purchaseFilterMonth.value = todayIso.slice(0, 7);

function getIsoWeekString(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  if (isNaN(d.getTime())) return "";
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

purchaseFilterWeek.value = getIsoWeekString(todayIso);

function syncPurchaseFilterInputs() {
  const mode = purchaseFilterMode.value;
  purchaseFilterDay.classList.toggle("hidden", mode !== "day");
  purchaseFilterWeek.classList.toggle("hidden", mode !== "week");
  purchaseFilterMonth.classList.toggle("hidden", mode !== "month");
  renderPurchaseTable();
}

purchaseFilterMode.addEventListener("change", syncPurchaseFilterInputs);
purchaseFilterDay.addEventListener("change", renderPurchaseTable);
purchaseFilterWeek.addEventListener("change", renderPurchaseTable);
purchaseFilterMonth.addEventListener("change", renderPurchaseTable);

function getFilteredPurchases() {
  const mode = purchaseFilterMode.value;
  if (mode === "day") {
    const t = purchaseFilterDay.value;
    return t ? workspace.purchases.filter((p) => p.date === t) : workspace.purchases;
  }
  if (mode === "week") {
    const t = purchaseFilterWeek.value;
    return t ? workspace.purchases.filter((p) => getIsoWeekString(p.date) === t) : workspace.purchases;
  }
  if (mode === "month") {
    const t = purchaseFilterMonth.value;
    return t ? workspace.purchases.filter((p) => p.date.startsWith(t)) : workspace.purchases;
  }
  return workspace.purchases;
}

function getPurchaseStockColorClass(remaining, minLevel, reorderLevel, maxLevel) {
  const rem = Number(remaining) || 0;
  const minLvl = Number(minLevel ?? 5);
  const reorderLvl = Number(reorderLevel ?? 15);
  const maxLvl = Number(maxLevel ?? 100);
  if (rem <= 0) return "stock-black";
  if (rem <= minLvl) return "stock-red";
  if (maxLvl > 0 && rem >= maxLvl) return "stock-green";
  if (rem <= reorderLvl) return "stock-yellow";
  return "stock-green";
}

function syncPurchasesToProductsAndServices() {
  const existingMap = new Map(workspace.products.map((p) => [p.name.toLowerCase(), p]));
  const aggregated = new Map();
  const ordered = [...workspace.purchases].reverse();

  ordered.forEach((pur) => {
    const key = pur.itemName.trim().toLowerCase();
    const prevProd = existingMap.get(key);
    const prevId = prevProd ? prevProd.id : `prod_${btoa(key).replace(/=/g, "")}`;
    if (!aggregated.has(key)) {
      aggregated.set(key, {
        id: prevId,
        name: pur.itemName.trim(),
        unitType: pur.unitType || pur.sku || "pcs",
        quantity: 0,
        costPrice: Number(pur.unitCost || 0),
        sellingPrice: Number(pur.sellingPrice || 0),
        minLevel: Number(pur.minLevel ?? 5),
        reorderLevel: Number(pur.reorderLevel ?? 15),
        maxLevel: Number(pur.maxLevel ?? 100)
      });
    }
    const entry = aggregated.get(key);
    entry.quantity += Number(pur.remainingToStock ?? pur.quantity ?? 0);
    entry.unitType = pur.unitType || pur.sku || entry.unitType;
    entry.costPrice = Number(pur.unitCost || 0);
    entry.sellingPrice = Number(pur.sellingPrice || 0);
    entry.minLevel = Number(pur.minLevel ?? 5);
    entry.reorderLevel = Number(pur.reorderLevel ?? 15);
    entry.maxLevel = Number(pur.maxLevel ?? 100);
  });

  workspace.products = Array.from(aggregated.values());
  workspace.services = workspace.products.map((prod) => ({
    id: `srv_prod_${prod.id}`,
    productId: prod.id,
    name: prod.name,
    sellingPrice: Number(prod.sellingPrice || 0),
    fromPurchaseStock: true
  }));
}

document.getElementById("downloadPurchasesExcelBtn").addEventListener("click", () => {
  const filtered = getFilteredPurchases();
  const mode = purchaseFilterMode.value;
  const orgName = workspace.organization.name || "Organization";
  const showFinance = canViewFinancials();

  const header = showFinance
    ? ["Date", "Supplier", "Item", "Unit", "Bought", "Remaining", "Min", "Reorder", "Max", "Unit Cost (NGN)", "Selling (NGN)", "Amount to Purchase (NGN)", "Amount to Make (NGN)"]
    : ["Date", "Supplier", "Item", "Unit", "Bought", "Remaining", "Min", "Reorder", "Max"];

  const rows = [[`${orgName} — Purchase Records (${mode.toUpperCase()})`], [`Generated: ${todayIso}`], [], header];
  let totalBought = 0, totalCost = 0, totalSales = 0;

  filtered.forEach((pur) => {
    const qty = Number(pur.quantity || 0);
    const costVal = qty * Number(pur.unitCost || 0);
    const salesVal = qty * Number(pur.sellingPrice || 0);
    totalBought += qty; totalCost += costVal; totalSales += salesVal;
    rows.push(showFinance
      ? [pur.date, pur.supplier, pur.itemName, pur.unitType || "pcs", qty, Number(pur.remainingToStock ?? qty), Number(pur.minLevel ?? 5), Number(pur.reorderLevel ?? 15), Number(pur.maxLevel ?? 100), Number(pur.unitCost || 0), Number(pur.sellingPrice || 0), costVal, salesVal]
      : [pur.date, pur.supplier, pur.itemName, pur.unitType || "pcs", qty, Number(pur.remainingToStock ?? qty), Number(pur.minLevel ?? 5), Number(pur.reorderLevel ?? 15), Number(pur.maxLevel ?? 100)]);
  });

  rows.push([]);
  rows.push(showFinance ? ["TOTAL", "", "", "", totalBought, "", "", "", "", "", "", totalCost, totalSales] : ["TOTAL", "", "", "", totalBought, "", "", "", ""]);
  downloadExcelWorkbook(`${orgName}_Purchase_Records_${mode}_${todayIso}`, [{ name: "Purchase Records", rows }]);
});

document.getElementById("downloadPurchasesPdfBtn").addEventListener("click", () => {
  const filtered = getFilteredPurchases();
  const mode = purchaseFilterMode.value;
  const showFinance = canViewFinancials();
  const headers = showFinance
    ? [
        { label: "Date" }, { label: "Supplier" }, { label: "Item" }, { label: "Unit" },
        { label: "Bought", num: true }, { label: "Rem.", num: true },
        { label: "Cost", num: true }, { label: "Sell", num: true },
        { label: "Purchase Val.", num: true }, { label: "Expected Sales", num: true }
      ]
    : [
        { label: "Date" }, { label: "Supplier" }, { label: "Item" }, { label: "Unit" },
        { label: "Bought", num: true }, { label: "Rem.", num: true }, { label: "Min/Re/Max" }
      ];

  let totalBought = 0, totalCost = 0, totalSales = 0;
  const rows = filtered.map((p) => {
    const qty = Number(p.quantity || 0);
    const costVal = qty * Number(p.unitCost || 0);
    const salesVal = qty * Number(p.sellingPrice || 0);
    totalBought += qty; totalCost += costVal; totalSales += salesVal;
    return showFinance
      ? [p.date, p.supplier, p.itemName, p.unitType || "pcs", qty, Number(p.remainingToStock ?? qty), formatNaira(p.unitCost), formatNaira(p.sellingPrice), formatNaira(costVal), formatNaira(salesVal)]
      : [p.date, p.supplier, p.itemName, p.unitType || "pcs", qty, Number(p.remainingToStock ?? qty), `${p.minLevel ?? 5}/${p.reorderLevel ?? 15}/${p.maxLevel ?? 100}`];
  });

  const totals = showFinance
    ? ["TOTAL", "", "", "", String(totalBought), "", "", "", formatNaira(totalCost), formatNaira(totalSales)]
    : ["TOTAL", "", "", "", String(totalBought), "", ""];

  openReportPdfModal("Purchase Records & Valuation", `Filter: ${mode.toUpperCase()}`, headers, rows, totals);
});

function updatePurchasePreview() {
  const qty = parseFloat(purchQtyInput.value) || 0;
  const cost = parseFloat(purchUnitCostInput.value) || 0;
  const sell = parseFloat(purchSellingPriceInput.value) || 0;
  document.getElementById("livePurchaseTotal").textContent = formatNaira(qty * cost);
  document.getElementById("livePurchaseExpectedSales").textContent = `Amount to make: ${formatNaira(qty * sell)}`;
}

[purchQtyInput, purchUnitCostInput, purchSellingPriceInput].forEach((inp) => inp.addEventListener("input", updatePurchasePreview));

document.getElementById("purchaseForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const formRef = e.currentTarget;
  const date = purchDateInput.value || todayIso;
  const supplier = document.getElementById("purchSupplier").value.trim();
  const itemName = document.getElementById("purchItemName").value.trim();
  const unitType = document.getElementById("purchUnitType").value.trim();
  const quantity = Math.max(1, parseInt(purchQtyInput.value, 10) || 0);
  const unitCost = Math.max(0, parseFloat(purchUnitCostInput.value) || 0);
  const sellingPrice = Math.max(0, parseFloat(purchSellingPriceInput.value) || 0);
  const minLevel = Math.max(0, parseInt(purchMinLevelInput.value, 10) || 0);
  const reorderLevel = Math.max(0, parseInt(purchReorderLevelInput.value, 10) || 0);
  const maxLevel = Math.max(1, parseInt(purchMaxLevelInput.value, 10) || 100);
  if (!supplier || !itemName || !unitType) return;

  workspace.purchases.unshift({
    id: "pur_" + Date.now(), date, supplier, itemName, unitType,
    quantity, remainingToStock: quantity, unitCost, sellingPrice, minLevel, reorderLevel, maxLevel
  });

  syncPurchasesToProductsAndServices();
  await pushWorkspaceToCloud();

  formRef.reset();
  purchDateInput.value = todayIso;
  purchMinLevelInput.value = 5; purchReorderLevelInput.value = 15; purchMaxLevelInput.value = 100;
  updatePurchasePreview();
  renderPurchaseTable(); renderDailySalesSheet(); renderServicesTable(); populateServiceSelect(); populateInvoiceServiceSelect();
  showToast("purchaseToast", `Saved purchase of ${quantity} ${unitType} of ${itemName}.`);
});

function renderPurchaseTable() {
  const tbody = document.getElementById("purchaseTableBody");
  const filtered = getFilteredPurchases();
  const showFinance = canViewFinancials();
  document.getElementById("totalPurchasesValue").textContent = formatNaira(filtered.reduce((s, p) => s + p.quantity * p.unitCost, 0));
  document.getElementById("totalPurchasesSalesValue").textContent = formatNaira(filtered.reduce((s, p) => s + p.quantity * p.sellingPrice, 0));

  tbody.innerHTML = filtered.length === 0
    ? `<tr><td colspan="11" style="text-align:center;color:#64748b;">No purchase records match the selected filter.</td></tr>`
    : filtered.map((pur) => {
        const remaining = Number(pur.remainingToStock ?? pur.quantity ?? 0);
        const minLvl = Number(pur.minLevel ?? 5), reorderLvl = Number(pur.reorderLevel ?? 15), maxLvl = Number(pur.maxLevel ?? 100);
        const colorClass = getPurchaseStockColorClass(remaining, minLvl, reorderLvl, maxLvl);
        return `
          <tr>
            <td>${escapeHtml(pur.date)}</td>
            <td>${escapeHtml(pur.supplier)}</td>
            <td><strong>${escapeHtml(pur.itemName)}</strong></td>
            <td>${escapeHtml(pur.unitType || "pcs")}</td>
            <td class="num">${pur.quantity}</td>
            <td class="num"><span class="stock-badge ${colorClass}">${remaining}</span></td>
            <td class="num"><small class="muted">${minLvl} / ${reorderLvl} / ${maxLvl}</small></td>
            <td class="num">${formatNaira(pur.unitCost)}</td>
            <td class="num">${formatNaira(pur.sellingPrice)}</td>
            <td class="num finance-restricted ${showFinance ? "" : "hidden"}"><strong>${formatNaira(pur.quantity * pur.unitCost)}</strong></td>
            <td class="num finance-restricted ${showFinance ? "" : "hidden"}" style="color:#059669;"><strong>${formatNaira(pur.quantity * pur.sellingPrice)}</strong></td>
          </tr>
        `;
      }).join("");
}

// ==========================================
// 7. DAILY SALES SHEET + EXCEL & PDF EXPORT
// ==========================================
const salesDateInput = document.getElementById("salesDateInput");
const salesDateDisplay = document.getElementById("salesDateDisplay");
const dailySalesSearchInput = document.getElementById("dailySalesSearchInput");
salesDateInput.value = todayIso;
let draftSalesItems = {};

function getDayKey(dateStr) { return `${workspace.organization.organization_id || "org"}_${dateStr}`; }
function getDayRecord(dateStr) { return workspace.dailySalesByDate[getDayKey(dateStr)] || null; }

function loadDraftFromDayRecord(dateStr) {
  const savedDay = getDayRecord(dateStr);
  draftSalesItems = {};
  workspace.products.forEach((prod) => {
    const entry = savedDay?.items?.[prod.id];
    draftSalesItems[prod.id] = { qty: entry ? Number(entry.qty || 0) : 0, discount: entry ? Number(entry.discount || 0) : 0 };
  });
}

salesDateInput.addEventListener("change", () => { loadDraftFromDayRecord(salesDateInput.value || todayIso); renderDailySalesSheet(); });
dailySalesSearchInput.addEventListener("input", renderDailySalesSheet);
document.getElementById("clearSalesSearchBtn").addEventListener("click", () => { dailySalesSearchInput.value = ""; renderDailySalesSheet(); });

function exportSalesRecordsToExcel(scopeLabel, records) {
  const orgName = workspace.organization.name || "Organization";
  const showFinance = canViewFinancials();
  const prodMap = Object.fromEntries(workspace.products.map((p) => [p.id, p]));
  const summaryRows = [
    [`${orgName} — Sales Summary (${scopeLabel})`], [`Exported: ${todayIso}`], [],
    showFinance ? ["Date", "Time Saved", "Recorded By", "Units Sold", "Discount (NGN)", "Revenue (NGN)", "Profit (NGN)"] : ["Date", "Time Saved", "Recorded By", "Units Sold"]
  ];
  const detailRows = [
    [`${orgName} — Itemized Sales (${scopeLabel})`], [],
    showFinance ? ["Date", "Item", "Unit", "Price (NGN)", "Qty Sold", "Discount (NGN)", "Line Total (NGN)", "Line Profit (NGN)"] : ["Date", "Item", "Unit", "Price (NGN)", "Qty Sold"]
  ];
  let totalUnits = 0, totalDiscount = 0, totalRev = 0, totalProf = 0;

  records.forEach((rec) => {
    totalUnits += Number(rec.totalUnits || 0); totalDiscount += Number(rec.totalDiscount || 0);
    totalRev += Number(rec.totalRevenue || 0); totalProf += Number(rec.totalProfit || 0);
    summaryRows.push(showFinance
      ? [rec.date, rec.savedTime || "—", rec.recordedBy || "Staff", Number(rec.totalUnits || 0), Number(rec.totalDiscount || 0), Number(rec.totalRevenue || 0), Number(rec.totalProfit || 0)]
      : [rec.date, rec.savedTime || "—", rec.recordedBy || "Staff", Number(rec.totalUnits || 0)]);

    if (rec.items) {
      Object.entries(rec.items).forEach(([pid, valObj]) => {
        const prod = prodMap[pid];
        const qty = typeof valObj === "object" ? Number(valObj.qty || 0) : Number(valObj || 0);
        const disc = typeof valObj === "object" ? Number(valObj.discount || 0) : 0;
        if (qty <= 0 && disc <= 0) return;
        const unitPrice = prod ? Number(prod.sellingPrice || 0) : 0;
        const costPrice = prod ? Number(prod.costPrice || 0) : 0;
        const lineNet = Math.max(0, qty * unitPrice - disc);
        detailRows.push(showFinance
          ? [rec.date, prod?.name || pid, prod?.unitType || "pcs", unitPrice, qty, disc, lineNet, lineNet - qty * costPrice]
          : [rec.date, prod?.name || pid, prod?.unitType || "pcs", unitPrice, qty]);
      });
    }
  });
  summaryRows.push([]);
  summaryRows.push(showFinance ? ["TOTAL", "", "", totalUnits, totalDiscount, totalRev, totalProf] : ["TOTAL", "", "", totalUnits]);
  downloadExcelWorkbook(`${orgName}_Sales_${scopeLabel}_${todayIso}`, [{ name: "Daily Sales Summary", rows: summaryRows }, { name: "Itemized Sales", rows: detailRows }]);
}

function exportSalesRecordsToPdf(title, scopeLabel, records) {
  const showFinance = canViewFinancials();
  const headers = showFinance
    ? [{ label: "Date" }, { label: "Time" }, { label: "Recorded By" }, { label: "Units", num: true }, { label: "Discount", num: true }, { label: "Revenue", num: true }, { label: "Profit", num: true }]
    : [{ label: "Date" }, { label: "Time" }, { label: "Recorded By" }, { label: "Units", num: true }];

  let totalUnits = 0, totalDisc = 0, totalRev = 0, totalProf = 0;
  const rows = records.map((r) => {
    totalUnits += Number(r.totalUnits || 0); totalDisc += Number(r.totalDiscount || 0);
    totalRev += Number(r.totalRevenue || 0); totalProf += Number(r.totalProfit || 0);
    return showFinance
      ? [r.date, r.savedTime || "—", r.recordedBy || "Staff", r.totalUnits, formatNaira(r.totalDiscount || 0), formatNaira(r.totalRevenue || 0), formatNaira(r.totalProfit || 0)]
      : [r.date, r.savedTime || "—", r.recordedBy || "Staff", r.totalUnits];
  });
  const totals = showFinance
    ? ["TOTAL", "", "", String(totalUnits), formatNaira(totalDisc), formatNaira(totalRev), formatNaira(totalProf)]
    : ["TOTAL", "", "", String(totalUnits)];
  openReportPdfModal(title, scopeLabel, headers, rows, totals);
}

document.getElementById("downloadSalesExcelBtn").addEventListener("click", () => {
  const m = (salesDateInput.value || todayIso).slice(0, 7);
  exportSalesRecordsToExcel(`Month_${m}`, Object.values(workspace.dailySalesByDate).filter((r) => r.date.startsWith(m) && r.totalUnits > 0).sort((a, b) => a.date.localeCompare(b.date)));
});

document.getElementById("downloadSalesPdfBtn").addEventListener("click", () => {
  const m = (salesDateInput.value || todayIso).slice(0, 7);
  const recs = Object.values(workspace.dailySalesByDate).filter((r) => r.date.startsWith(m) && r.totalUnits > 0).sort((a, b) => a.date.localeCompare(b.date));
  exportSalesRecordsToPdf("Monthly Sales Report", `Month: ${m}`, recs);
});

document.getElementById("downloadAllSalesHistoryExcelBtn").addEventListener("click", () => {
  exportSalesRecordsToExcel("All_Saved_Sales", Object.values(workspace.dailySalesByDate).filter((r) => r.totalUnits > 0).sort((a, b) => b.date.localeCompare(a.date)));
});

document.getElementById("downloadAllSalesHistoryPdfBtn").addEventListener("click", () => {
  const recs = Object.values(workspace.dailySalesByDate).filter((r) => r.totalUnits > 0).sort((a, b) => b.date.localeCompare(a.date));
  exportSalesRecordsToPdf("Saved Sales History", "All Saved Dates", recs);
});

function deductFromPurchasesFIFO(itemName, qtyDelta) {
  if (qtyDelta === 0) return;
  const key = itemName.trim().toLowerCase();
  const matching = workspace.purchases.filter((p) => p.itemName.trim().toLowerCase() === key);
  if (qtyDelta > 0) {
    let rem = qtyDelta;
    for (let i = matching.length - 1; i >= 0 && rem > 0; i--) {
      const cur = Number(matching[i].remainingToStock ?? matching[i].quantity ?? 0);
      const take = Math.min(cur, rem);
      matching[i].remainingToStock = cur - take;
      rem -= take;
    }
  } else {
    let restore = Math.abs(qtyDelta);
    for (let i = 0; i < matching.length && restore > 0; i++) {
      const cur = Number(matching[i].remainingToStock ?? matching[i].quantity ?? 0);
      const room = Math.max(0, Number(matching[i].quantity || 0) - cur);
      const putBack = Math.min(room, restore);
      matching[i].remainingToStock = cur + putBack;
      restore -= putBack;
    }
  }
}

function renderDailySalesSheet() {
  const dateStr = salesDateInput.value || todayIso;
  salesDateDisplay.textContent = dateStr;
  document.querySelectorAll(".sales-date-label").forEach((el) => (el.textContent = dateStr));
  if (Object.keys(draftSalesItems).length === 0 && workspace.products.length > 0) loadDraftFromDayRecord(dateStr);

  const savedDay = getDayRecord(dateStr);
  const badge = document.getElementById("salesDayStatusBadge");
  badge.textContent = savedDay ? `Saved Sales for ${dateStr}${savedDay.savedTime ? ` (${savedDay.savedTime})` : ""}` : "New Day Entry (Starts at 0)";
  badge.className = `role-pill ${savedDay ? "status-synced" : "status-pending"}`;

  const query = dailySalesSearchInput.value.trim().toLowerCase();
  const filteredProducts = query
    ? workspace.products.filter((p) => p.name.toLowerCase().includes(query) || (p.unitType || "").toLowerCase().includes(query))
    : workspace.products;

  const tbody = document.getElementById("dailySalesTableBody");
  const allowDiscount = canGiveDiscount();
  const showFinance = canViewFinancials();
  tbody.innerHTML = "";

  if (!filteredProducts.length) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:#64748b;">No products recorded in Purchase Records yet.</td></tr>`;
    recalculateDailySheetTotals();
    return;
  }

  filteredProducts.forEach((prod) => {
    const savedEntry = savedDay?.items?.[prod.id];
    const prevQty = savedEntry ? Number(savedEntry.qty || 0) : 0;
    if (!draftSalesItems[prod.id]) draftSalesItems[prod.id] = { qty: prevQty, discount: savedEntry ? Number(savedEntry.discount || 0) : 0 };
    const curQty = Number(draftSalesItems[prod.id].qty || 0);
    const curDisc = Number(draftSalesItems[prod.id].discount || 0);
    const balBF = prod.quantity + prevQty;
    const isOutOfStock = balBF <= 0;
    const balAfterSale = Math.max(0, balBF - curQty);
    const lineTotal = Math.max(0, curQty * prod.sellingPrice - curDisc);
    const lineProfit = lineTotal - curQty * prod.costPrice;

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${escapeHtml(prod.name)}</strong><br/><small class="muted">${escapeHtml(prod.unitType || "pcs")}${isOutOfStock ? " • OUT OF STOCK" : ""}</small></td>
      <td class="num">${formatNaira(prod.sellingPrice)}</td>
      <td class="num"><span class="stock-badge ${getPurchaseStockColorClass(balBF, prod.minLevel, prod.reorderLevel, prod.maxLevel)}" id="bal-bf-${prod.id}" data-bal-bf="${balBF}">${isOutOfStock ? "0 (Out)" : balBF}</span></td>
      <td class="num"><input type="number" class="qty-sale-input" min="0" max="${balBF}" step="1" value="${curQty}" data-product-id="${prod.id}" ${isOutOfStock ? "disabled" : ""} /></td>
      <td class="num"><span class="stock-badge ${getPurchaseStockColorClass(balAfterSale, prod.minLevel, prod.reorderLevel, prod.maxLevel)}" id="bal-after-${prod.id}">${balAfterSale}</span></td>
      <td class="num"><input type="number" class="discount-sale-input" min="0" step="0.01" value="${curDisc}" data-disc-id="${prod.id}" ${allowDiscount && !isOutOfStock ? "" : "disabled"} /></td>
      <td class="num" id="line-total-${prod.id}"><strong>${formatNaira(lineTotal)}</strong></td>
      <td class="num ${showFinance ? "" : "hidden"}" id="line-profit-${prod.id}" style="color:#059669;">${formatNaira(lineProfit)}</td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll(".qty-sale-input, .discount-sale-input").forEach((inp) => {
    inp.addEventListener("input", () => {
      const prodId = inp.dataset.productId || inp.dataset.discId;
      const prod = workspace.products.find((p) => p.id === prodId);
      if (!prod) return;
      const qtyInput = tbody.querySelector(`.qty-sale-input[data-product-id="${prodId}"]`);
      const discInput = tbody.querySelector(`.discount-sale-input[data-disc-id="${prodId}"]`);
      const balBF = parseInt(document.getElementById(`bal-bf-${prodId}`).dataset.balBf, 10) || 0;
      let qty = Math.max(0, Math.min(balBF, parseInt(qtyInput.value, 10) || 0));
      qtyInput.value = qty;
      const maxGross = qty * prod.sellingPrice;
      let disc = Math.max(0, Math.min(maxGross, parseFloat(discInput.value) || 0));
      draftSalesItems[prodId] = { qty, discount: disc };
      const balAfter = balBF - qty;
      const netLine = Math.max(0, maxGross - disc);
      const afterEl = document.getElementById(`bal-after-${prodId}`);
      afterEl.textContent = balAfter;
      afterEl.className = `stock-badge ${getPurchaseStockColorClass(balAfter, prod.minLevel, prod.reorderLevel, prod.maxLevel)}`;
      document.getElementById(`line-total-${prodId}`).innerHTML = `<strong>${formatNaira(netLine)}</strong>`;
      const profEl = document.getElementById(`line-profit-${prodId}`);
      if (profEl) profEl.textContent = formatNaira(netLine - qty * prod.costPrice);
      recalculateDailySheetTotals();
    });
  });

  recalculateDailySheetTotals();
  renderSalesHistoryLog();
}

function recalculateDailySheetTotals() {
  let totalUnits = 0, totalDiscount = 0, grandTotal = 0, grossProfit = 0;
  workspace.products.forEach((prod) => {
    const entry = draftSalesItems[prod.id] || { qty: 0, discount: 0 };
    const qty = Math.max(0, Number(entry.qty || 0));
    const disc = Math.max(0, Number(entry.discount || 0));
    const netLine = Math.max(0, qty * prod.sellingPrice - disc);
    totalUnits += qty; totalDiscount += disc; grandTotal += netLine; grossProfit += netLine - qty * prod.costPrice;
  });
  document.getElementById("liveTotalUnitsSold").textContent = totalUnits;
  document.getElementById("liveSheetUnitsBadge").textContent = totalUnits;
  document.getElementById("footerTotalDiscount").textContent = formatNaira(totalDiscount);
  document.getElementById("footerGrandTotal").textContent = formatNaira(grandTotal);
  document.getElementById("footerGrossProfit").textContent = formatNaira(grossProfit);
  document.getElementById("liveSheetGrandTotal").textContent = formatNaira(grandTotal);
  document.getElementById("liveSheetGrossProfit").textContent = formatNaira(grossProfit);
  const m = (salesDateInput.value || todayIso).slice(0, 7);
  document.getElementById("monthlySalesTotal").textContent = formatNaira(
    Object.values(workspace.dailySalesByDate).filter((r) => r.date.startsWith(m)).reduce((s, r) => s + (r.totalRevenue || 0), 0)
  );
}

document.getElementById("submitDailySalesBtn").addEventListener("click", async () => {
  const dateStr = salesDateInput.value || todayIso;
  const prevRec = getDayRecord(dateStr);
  const member = getLoggedInMember();
  const savedTime = getCurrentTimeLabel();
  const itemsMap = {};
  let totalUnits = 0, totalDiscount = 0, totalRevenue = 0, totalProfit = 0;

  workspace.products.forEach((prod) => {
    const oldQty = prevRec?.items?.[prod.id] ? Number(prevRec.items[prod.id].qty || 0) : 0;
    const draft = draftSalesItems[prod.id] || { qty: 0, discount: 0 };
    const newQty = Math.max(0, Number(draft.qty || 0));
    const disc = Math.max(0, Number(draft.discount || 0));
    deductFromPurchasesFIFO(prod.name, newQty - oldQty);
    const netLine = Math.max(0, newQty * prod.sellingPrice - disc);
    if (newQty > 0 || disc > 0) itemsMap[prod.id] = { qty: newQty, discount: disc };
    totalUnits += newQty; totalDiscount += disc; totalRevenue += netLine; totalProfit += netLine - newQty * prod.costPrice;
  });

  workspace.dailySalesByDate[getDayKey(dateStr)] = {
    date: dateStr, savedTime,
    recordedBy: member ? `${member.name} (${getEffectiveRoles().join(" + ")})` : "Staff",
    items: itemsMap, totalUnits, totalDiscount, totalRevenue, totalProfit
  };

  syncPurchasesToProductsAndServices();
  await pushWorkspaceToCloud();
  loadDraftFromDayRecord(dateStr);
  renderPurchaseTable(); renderDailySalesSheet(); renderDashboard();
  showToast("salesToast", `Saved & synced sales sheet for ${dateStr} at ${savedTime}.`);
});

function renderSalesHistoryLog() {
  const tbody = document.getElementById("salesHistoryTableBody");
  const showFinance = canViewFinancials();
  const list = Object.values(workspace.dailySalesByDate).filter((r) => r.totalUnits > 0).sort((a, b) => b.date.localeCompare(a.date));
  tbody.innerHTML = !list.length
    ? `<tr><td colspan="8" style="text-align:center;color:#64748b;">No saved daily sales yet.</td></tr>`
    : list.map((rec) => `
        <tr>
          <td><strong>${escapeHtml(rec.date)}</strong></td>
          <td>${escapeHtml(rec.savedTime || "—")}</td>
          <td>${escapeHtml(rec.recordedBy)}</td>
          <td class="num">${rec.totalUnits}</td>
          <td class="num">${formatNaira(rec.totalDiscount || 0)}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}"><strong>${formatNaira(rec.totalRevenue)}</strong></td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}" style="color:#059669;">${formatNaira(rec.totalProfit)}</td>
          <td><button type="button" class="btn-edit-sm" data-open-date="${rec.date}">Open Day</button></td>
        </tr>
      `).join("");

  tbody.querySelectorAll("[data-open-date]").forEach((btn) => {
    btn.addEventListener("click", () => {
      salesDateInput.value = btn.dataset.openDate;
      loadDraftFromDayRecord(salesDateInput.value);
      renderDailySalesSheet();
    });
  });
}

// ==========================================
// 8. PAYMENTS, A4 RETAIL CUSTOMER RECEIPT (1 PAGE) & INVOICE (1 PAGE)
// ==========================================
const subTabPaymentBtn = document.getElementById("subTabPaymentBtn");
const subTabInvoiceBtn = document.getElementById("subTabInvoiceBtn");
const paymentSubPanel = document.getElementById("paymentSubPanel");
const invoiceSubPanel = document.getElementById("invoiceSubPanel");

subTabPaymentBtn.addEventListener("click", () => {
  subTabPaymentBtn.classList.add("active"); subTabInvoiceBtn.classList.remove("active");
  paymentSubPanel.classList.remove("hidden"); invoiceSubPanel.classList.add("hidden");
});

subTabInvoiceBtn.addEventListener("click", () => {
  subTabInvoiceBtn.classList.add("active"); subTabPaymentBtn.classList.remove("active");
  invoiceSubPanel.classList.remove("hidden"); paymentSubPanel.classList.add("hidden");
  populateInvoiceServiceSelect(); renderInvoicesHistory();
});

const payDateInput = document.getElementById("payDate");
const payServiceSelect = document.getElementById("payServiceSelect");
const payItemQtyInput = document.getElementById("payItemQtyInput");
const payItemUnitPriceInput = document.getElementById("payItemUnitPriceInput");
const payAmountInput = document.getElementById("payAmount");
const paymentSummaryDateInput = document.getElementById("paymentSummaryDateInput");

payDateInput.value = todayIso;
paymentSummaryDateInput.value = todayIso;

function populateServiceSelect() {
  const currentVal = payServiceSelect.value;
  payServiceSelect.innerHTML = `<option value="">-- Select an item / service --</option>`;
  workspace.services.forEach((srv) => {
    const price = Number(srv.sellingPrice ?? srv.defaultAmount ?? 0);
    const opt = document.createElement("option");
    opt.value = srv.id; opt.dataset.name = srv.name; opt.dataset.sellingPrice = String(price);
    opt.textContent = `${srv.name} — ${formatNaira(price)}`;
    payServiceSelect.appendChild(opt);
  });
  if (currentVal && workspace.services.some((s) => s.id === currentVal)) payServiceSelect.value = currentVal;
}

payServiceSelect.addEventListener("change", () => {
  const opt = payServiceSelect.options[payServiceSelect.selectedIndex];
  const price = opt ? parseFloat(opt.dataset.sellingPrice || "0") : 0;
  payItemUnitPriceInput.value = price > 0 ? price.toFixed(2) : "";
});

function renderSelectedPaymentItems() {
  const tbody = document.getElementById("selectedPaymentItemsBody");
  if (!currentPaymentCart.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#64748b;">No items added yet.</td></tr>`;
    payAmountInput.value = "";
    return;
  }
  let total = 0;
  tbody.innerHTML = currentPaymentCart.map((item, idx) => {
    const lineTotal = item.qty * item.sellingPrice;
    total += lineTotal;
    return `<tr><td><strong>${escapeHtml(item.name)}</strong></td><td class="num">${item.qty}</td><td class="num">${formatNaira(item.sellingPrice)}</td><td class="num"><strong>${formatNaira(lineTotal)}</strong></td><td><button type="button" class="btn-danger-sm" data-remove-pay-idx="${idx}">Remove</button></td></tr>`;
  }).join("");
  payAmountInput.value = total.toFixed(2);
  tbody.querySelectorAll("[data-remove-pay-idx]").forEach((btn) => {
    btn.addEventListener("click", () => { currentPaymentCart.splice(parseInt(btn.dataset.removePayIdx, 10), 1); renderSelectedPaymentItems(); });
  });
}

document.getElementById("addPaymentItemBtn").addEventListener("click", () => {
  const opt = payServiceSelect.options[payServiceSelect.selectedIndex];
  if (!opt || !opt.value) return showToast("paymentToast", "Select an item first.", true);
  const qty = Math.max(1, parseInt(payItemQtyInput.value, 10) || 1);
  const sellingPrice = Math.max(0, parseFloat(payItemUnitPriceInput.value) || parseFloat(opt.dataset.sellingPrice || "0"));
  const existing = currentPaymentCart.find((i) => i.serviceId === opt.value && i.sellingPrice === sellingPrice);
  if (existing) existing.qty += qty;
  else currentPaymentCart.push({ serviceId: opt.value, name: opt.dataset.name || opt.textContent, qty, sellingPrice });
  payServiceSelect.value = ""; payItemQtyInput.value = 1; payItemUnitPriceInput.value = "";
  renderSelectedPaymentItems();
});

const paymentConfirmModal = document.getElementById("paymentConfirmModal");
const paymentConfirmSummaryBox = document.getElementById("paymentConfirmSummaryBox");

document.getElementById("paymentEntryForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const dateOfService = payDateInput.value || todayIso;
  const customerName = document.getElementById("payCustomerName").value.trim();
  const amount = Math.max(0, parseFloat(payAmountInput.value) || 0);
  if (!customerName || !currentPaymentCart.length || amount <= 0) {
    return showToast("paymentToast", "Enter customer name, add at least one item, and verify amount.", true);
  }
  const member = getLoggedInMember();
  pendingPaymentDraft = {
    id: "pay_" + Date.now(), receiptNo: "RCP-" + String(Date.now()).slice(-6),
    date: dateOfService, customerName, items: currentPaymentCart.map((i) => ({ ...i })),
    serviceName: currentPaymentCart.map((i) => `${i.name} (x${i.qty})`).join(", "),
    amount, modeOfPayment: document.getElementById("payMode").value, statusOfPayment: document.getElementById("payStatus").value,
    recordedBy: member ? member.name : "Staff"
  };
  paymentConfirmSummaryBox.innerHTML = `
    <div><strong>Date:</strong> ${escapeHtml(pendingPaymentDraft.date)}</div>
    <div><strong>Customer:</strong> ${escapeHtml(pendingPaymentDraft.customerName)}</div>
    <div><strong>Items:</strong> ${escapeHtml(pendingPaymentDraft.serviceName)}</div>
    <div><strong>Total Amount:</strong> ${formatNaira(pendingPaymentDraft.amount)}</div>
    <div><strong>Mode:</strong> ${escapeHtml(pendingPaymentDraft.modeOfPayment)} • <strong>Status:</strong> ${escapeHtml(pendingPaymentDraft.statusOfPayment)}</div>
  `;
  paymentConfirmModal.classList.remove("hidden");
});

document.getElementById("cancelPaymentConfirmBtn").addEventListener("click", () => { pendingPaymentDraft = null; paymentConfirmModal.classList.add("hidden"); });

document.getElementById("confirmProcessPaymentBtn").addEventListener("click", async () => {
  if (!pendingPaymentDraft) return;
  const finalized = { ...pendingPaymentDraft };
  pendingPaymentDraft = null;
  paymentConfirmModal.classList.add("hidden");
  workspace.payments.unshift(finalized);
  paymentSummaryDateInput.value = finalized.date;
  await pushWorkspaceToCloud();
  document.getElementById("paymentEntryForm").reset();
  payDateInput.value = todayIso; payItemQtyInput.value = 1; currentPaymentCart = [];
  renderSelectedPaymentItems(); renderPaymentsSummary();
  showToast("paymentToast", `Payment processed for ${finalized.customerName}.`);
});

paymentSummaryDateInput.addEventListener("change", renderPaymentsSummary);

function renderPaymentsSummary() {
  const targetDate = paymentSummaryDateInput.value || todayIso;
  document.getElementById("paymentDayLabel").textContent = targetDate;
  document.getElementById("paymentSummaryDateTitle").textContent = targetDate;
  const showFinance = canViewFinancials();
  const dayPayments = workspace.payments.filter((p) => p.date === targetDate);
  const dayTotal = dayPayments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
  document.getElementById("paymentDayCountKpi").textContent = String(dayPayments.length);
  document.getElementById("paymentDayTotalKpi").textContent = formatNaira(dayTotal);
  document.getElementById("paymentsSummaryFooterTotal").textContent = formatNaira(dayTotal);

  const tbody = document.getElementById("paymentsSummaryTableBody");
  tbody.innerHTML = !dayPayments.length
    ? `<tr><td colspan="7" style="text-align:center;color:#64748b;">No payments processed for ${escapeHtml(targetDate)} yet.</td></tr>`
    : dayPayments.map((p) => `
        <tr>
          <td>${escapeHtml(p.date)}</td>
          <td><strong>${escapeHtml(p.customerName)}</strong></td>
          <td>${escapeHtml(Array.isArray(p.items) && p.items.length ? p.items.map((i) => `${i.name} (x${i.qty})`).join(", ") : p.serviceName)}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}"><strong>${formatNaira(p.amount)}</strong></td>
          <td>${escapeHtml(p.modeOfPayment)}</td>
          <td><span class="role-pill ${p.statusOfPayment === "Full" ? "status-synced" : "status-pending"}">${escapeHtml(p.statusOfPayment)}</span></td>
          <td><button type="button" class="btn-edit-sm" data-print-receipt="${p.id}">Print Receipt</button></td>
        </tr>
      `).join("");

  tbody.querySelectorAll("[data-print-receipt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const payment = workspace.payments.find((item) => item.id === btn.dataset.printReceipt);
      if (payment) openReceiptPrintModal(payment);
    });
  });
}

// ---------- A4 RETAIL CUSTOMER COPY ONLY (NO COMPANY COPY, BIG & 1 PAGE) ----------
function buildA4RetailReceiptHtml(payment) {
  const orgName = workspace.organization.name || "Organization";
  const orgEmail = workspace.organization.email || "";
  const customLogo = workspace.organization.logoDataUrl;
  const logoHtml = customLogo
    ? `<img src="${customLogo}" class="receipt-logo-img" alt="${escapeHtml(orgName)} Logo" />`
    : `<div class="receipt-logo-img" style="display:flex;align-items:center;justify-content:center;font-weight:800;font-size:18px;">SV</div>`;

  const itemsList = Array.isArray(payment.items) && payment.items.length
    ? payment.items
    : [{ name: payment.serviceName || "Service", qty: 1, sellingPrice: payment.amount }];

  const subtotal = itemsList.reduce((sum, item) => sum + Number(item.qty || 1) * Number(item.sellingPrice ?? item.unitPrice ?? 0), 0);

  const itemRowsHtml = itemsList.map((item, idx) => {
    const unitP = Number(item.sellingPrice ?? item.unitPrice ?? 0);
    return `<tr><td>${idx + 1}</td><td>${escapeHtml(item.name)}</td><td class="num">${item.qty}</td><td class="num">${formatNaira(unitP)}</td><td class="num"><strong>${formatNaira(item.qty * unitP)}</strong></td></tr>`;
  }).join("");

  return `
    <div class="receipt-copy-pane">
      <div>
        <div class="receipt-copy-header-top">
          <span class="receipt-copy-label">Retail Customer Copy</span>
          <span class="receipt-meta-small"><strong>Receipt No:</strong> ${escapeHtml(payment.receiptNo || payment.id)}</span>
        </div>

        <div class="receipt-header-row">
          <div class="receipt-brand-left">
            ${logoHtml}
            <div>
              <div class="receipt-org-name">${escapeHtml(orgName)}</div>
              ${orgEmail ? `<div class="receipt-meta-small">${escapeHtml(orgEmail)}</div>` : ""}
              <div class="receipt-meta-small">Customer: <strong>${escapeHtml(payment.customerName)}</strong></div>
            </div>
          </div>
          <div class="receipt-meta-small" style="text-align:right;">
            <div><strong>Date of Service</strong></div>
            <div>${escapeHtml(payment.date)}</div>
          </div>
        </div>

        <table class="receipt-items-table">
          <thead>
            <tr>
              <th style="width:42px;">#</th>
              <th>Item / Service</th>
              <th class="num">Qty</th>
              <th class="num">Unit Price (₦)</th>
              <th class="num">Amount (₦)</th>
            </tr>
          </thead>
          <tbody>${itemRowsHtml}</tbody>
        </table>

        <div class="receipt-rows">
          <div class="receipt-line-item"><span>Items Subtotal:</span><span>${formatNaira(subtotal)}</span></div>
          <div class="receipt-line-item"><span><strong>Total Amount Paid:</strong></span><span><strong>${formatNaira(payment.amount)}</strong></span></div>
          <div class="receipt-line-item"><span><strong>Mode of Payment:</strong></span><span>${escapeHtml(payment.modeOfPayment)}</span></div>
          <div class="receipt-line-item"><span><strong>Payment Status:</strong></span><span>${escapeHtml(payment.statusOfPayment)}</span></div>
        </div>
      </div>

      <div class="receipt-footer-bw">
        <span>Processed by: ${escapeHtml(payment.recordedBy || "Staff")}</span>
        <span>Thank you for your patronage!</span>
      </div>
    </div>
  `;
}

function buildThermalReceiptHtml(payment) {
  const orgName = workspace.organization.name || "Organization";
  const orgEmail = workspace.organization.email || "";
  const itemsList = Array.isArray(payment.items) && payment.items.length ? payment.items : [{ name: payment.serviceName || "Service", qty: 1, sellingPrice: payment.amount }];
  const subtotal = itemsList.reduce((sum, item) => sum + Number(item.qty || 1) * Number(item.sellingPrice ?? item.unitPrice ?? 0), 0);

  return `
    <div class="thermal-header">
      <div class="thermal-org-title">${escapeHtml(orgName)}</div>
      ${orgEmail ? `<div class="thermal-sub-line">${escapeHtml(orgEmail)}</div>` : ""}
      <div class="thermal-sub-line"><strong>RETAIL CUSTOMER RECEIPT</strong></div>
    </div>
    <div class="thermal-meta-block">
      <div><strong>Receipt No:</strong> ${escapeHtml(payment.receiptNo || payment.id)}</div>
      <div><strong>Date:</strong> ${escapeHtml(payment.date)}</div>
      <div><strong>Customer:</strong> ${escapeHtml(payment.customerName)}</div>
      <div><strong>Mode:</strong> ${escapeHtml(payment.modeOfPayment)} • <strong>Status:</strong> ${escapeHtml(payment.statusOfPayment)}</div>
    </div>
    <table class="thermal-table">
      <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Amount</th></tr></thead>
      <tbody>${itemsList.map((i) => `<tr><td>${escapeHtml(i.name)}</td><td class="num">${i.qty}</td><td class="num"><strong>${formatNaira(i.qty * Number(i.sellingPrice ?? i.unitPrice ?? 0))}</strong></td></tr>`).join("")}</tbody>
    </table>
    <div class="thermal-totals-block">
      <div class="thermal-total-row"><span>Subtotal:</span><span>${formatNaira(subtotal)}</span></div>
      <div class="thermal-total-row thermal-total-grand"><span>TOTAL PAID:</span><span>${formatNaira(payment.amount)}</span></div>
    </div>
    <div class="thermal-footer"><div>Issued by: ${escapeHtml(payment.recordedBy || "Staff")}</div><div>Thank you!</div></div>
  `;
}

const receiptPrintModal = document.getElementById("receiptPrintModal");
const receiptSheetContainer = document.getElementById("receiptSheetContainer");
const receiptPaperFormatSelect = document.getElementById("receiptPaperFormatSelect");
const receiptPreviewHeaderLabel = document.getElementById("receiptPreviewHeaderLabel");

function renderActiveReceiptPreview() {
  if (!activeReceiptForPrint) return;
  if (receiptPaperFormatSelect.value === "thermal") {
    receiptSheetContainer.className = "receipt-thermal-roll";
    receiptPreviewHeaderLabel.textContent = "Receipt Preview (Thermal Roll Paper — 80mm)";
    receiptSheetContainer.innerHTML = buildThermalReceiptHtml(activeReceiptForPrint);
  } else {
    receiptSheetContainer.className = "receipt-a4-portrait";
    receiptPreviewHeaderLabel.textContent = "Receipt Preview (A4 Retail Customer Copy — 1 Page)";
    receiptSheetContainer.innerHTML = buildA4RetailReceiptHtml(activeReceiptForPrint);
  }
}

receiptPaperFormatSelect.addEventListener("change", renderActiveReceiptPreview);
function openReceiptPrintModal(payment) { activeReceiptForPrint = payment; renderActiveReceiptPreview(); receiptPrintModal.classList.remove("hidden"); }
document.getElementById("closeReceiptModalBtn").addEventListener("click", () => receiptPrintModal.classList.add("hidden"));
document.getElementById("printReceiptNowBtn").addEventListener("click", () => window.print());

// ---------- INVOICE GENERATOR (1-PAGE A4) ----------
const invDateInput = document.getElementById("invDate");
const invDueDateInput = document.getElementById("invDueDate");
const invServiceSelect = document.getElementById("invServiceSelect");
const invItemQtyInput = document.getElementById("invItemQtyInput");
const invItemUnitPriceInput = document.getElementById("invItemUnitPriceInput");
invDateInput.value = todayIso; invDueDateInput.value = todayIso;

function populateInvoiceServiceSelect() {
  const currentVal = invServiceSelect.value;
  invServiceSelect.innerHTML = `<option value="">-- Select an item from Services Rendered --</option>`;
  workspace.services.forEach((srv) => {
    const price = Number(srv.sellingPrice ?? srv.defaultAmount ?? 0);
    const opt = document.createElement("option");
    opt.value = srv.id; opt.dataset.name = srv.name; opt.dataset.sellingPrice = String(price);
    opt.textContent = `${srv.name} — ${formatNaira(price)}`;
    invServiceSelect.appendChild(opt);
  });
  if (currentVal && workspace.services.some((s) => s.id === currentVal)) invServiceSelect.value = currentVal;
}

invServiceSelect.addEventListener("change", () => {
  const opt = invServiceSelect.options[invServiceSelect.selectedIndex];
  const price = opt ? parseFloat(opt.dataset.sellingPrice || "0") : 0;
  invItemUnitPriceInput.value = price > 0 ? price.toFixed(2) : "";
});

function renderSelectedInvoiceItems() {
  const tbody = document.getElementById("selectedInvoiceItemsBody");
  const totalLabel = document.getElementById("invoiceDraftTotalLabel");
  if (!currentInvoiceCart.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#64748b;">No invoice items added yet.</td></tr>`;
    totalLabel.textContent = formatNaira(0);
    return;
  }
  let total = 0;
  tbody.innerHTML = currentInvoiceCart.map((item, idx) => {
    const lineTotal = item.qty * item.sellingPrice;
    total += lineTotal;
    return `<tr><td><strong>${escapeHtml(item.name)}</strong></td><td class="num">${item.qty}</td><td class="num">${formatNaira(item.sellingPrice)}</td><td class="num"><strong>${formatNaira(lineTotal)}</strong></td><td><button type="button" class="btn-danger-sm" data-remove-inv-idx="${idx}">Remove</button></td></tr>`;
  }).join("");
  totalLabel.textContent = formatNaira(total);
  tbody.querySelectorAll("[data-remove-inv-idx]").forEach((btn) => {
    btn.addEventListener("click", () => { currentInvoiceCart.splice(parseInt(btn.dataset.removeInvIdx, 10), 1); renderSelectedInvoiceItems(); });
  });
}

document.getElementById("addInvoiceItemBtn").addEventListener("click", () => {
  const opt = invServiceSelect.options[invServiceSelect.selectedIndex];
  if (!opt || !opt.value) return showToast("invoiceToast", "Select an item from Services Rendered first.", true);
  const qty = Math.max(1, parseInt(invItemQtyInput.value, 10) || 1);
  const sellingPrice = Math.max(0, parseFloat(invItemUnitPriceInput.value) || parseFloat(opt.dataset.sellingPrice || "0"));
  const existing = currentInvoiceCart.find((i) => i.serviceId === opt.value && i.sellingPrice === sellingPrice);
  if (existing) existing.qty += qty;
  else currentInvoiceCart.push({ serviceId: opt.value, name: opt.dataset.name || opt.textContent, qty, sellingPrice });
  invServiceSelect.value = ""; invItemQtyInput.value = 1; invItemUnitPriceInput.value = "";
  renderSelectedInvoiceItems();
});

document.getElementById("invoiceEntryForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const customerName = document.getElementById("invCustomerName").value.trim();
  if (!customerName || !currentInvoiceCart.length) return showToast("invoiceToast", "Enter customer name and add at least one item.", true);
  const member = getLoggedInMember();
  const invoiceObj = {
    id: "inv_" + Date.now(), invoiceNo: "INV-" + String(Date.now()).slice(-6),
    date: invDateInput.value || todayIso, dueDate: invDueDateInput.value || invDateInput.value || todayIso,
    customerName, customerContact: document.getElementById("invCustomerContact").value.trim(),
    items: currentInvoiceCart.map((i) => ({ ...i })),
    totalAmount: currentInvoiceCart.reduce((s, i) => s + i.qty * i.sellingPrice, 0),
    notes: document.getElementById("invNotes").value.trim(),
    issuedByName: member ? member.name : "Authorized Staff"
  };
  workspace.invoices.unshift(invoiceObj);
  await pushWorkspaceToCloud();
  document.getElementById("invoiceEntryForm").reset();
  invDateInput.value = todayIso; invDueDateInput.value = todayIso; invItemQtyInput.value = 1; currentInvoiceCart = [];
  renderSelectedInvoiceItems(); renderInvoicesHistory(); openInvoicePrintModal(invoiceObj);
  showToast("invoiceToast", `Invoice ${invoiceObj.invoiceNo} generated.`);
});

function renderInvoicesHistory() {
  const tbody = document.getElementById("invoicesHistoryTableBody");
  if (!tbody) return;
  tbody.innerHTML = !workspace.invoices.length
    ? `<tr><td colspan="8" style="text-align:center;color:#64748b;">No invoices generated yet.</td></tr>`
    : workspace.invoices.map((inv) => `
        <tr>
          <td><strong>${escapeHtml(inv.invoiceNo)}</strong></td>
          <td>${escapeHtml(inv.date)}</td>
          <td>${escapeHtml(inv.dueDate)}</td>
          <td><strong>${escapeHtml(inv.customerName)}</strong></td>
          <td>${escapeHtml((inv.items || []).map((i) => `${i.name} (x${i.qty})`).join(", "))}</td>
          <td class="num"><strong>${formatNaira(inv.totalAmount)}</strong></td>
          <td>${escapeHtml(inv.issuedByName)}</td>
          <td><button type="button" class="btn-edit-sm" data-view-invoice="${inv.id}">View / Print</button></td>
        </tr>
      `).join("");

  tbody.querySelectorAll("[data-view-invoice]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const found = workspace.invoices.find((i) => i.id === btn.dataset.viewInvoice);
      if (found) openInvoicePrintModal(found);
    });
  });
}

const invoicePrintModal = document.getElementById("invoicePrintModal");
const invoiceSheetContainer = document.getElementById("invoiceSheetContainer");

function openInvoicePrintModal(invoice) {
  const orgName = workspace.organization.name || "Organization";
  const orgEmail = workspace.organization.email || "";
  const logoHtml = workspace.organization.logoDataUrl
    ? `<img src="${workspace.organization.logoDataUrl}" class="invoice-logo-img" alt="${escapeHtml(orgName)} Logo" />`
    : `<div class="invoice-logo-img" style="display:flex;align-items:center;justify-content:center;font-weight:800;font-size:18px;color:var(--primary);">SV</div>`;

  invoiceSheetContainer.innerHTML = `
    <div>
      <div class="invoice-top-banner">
        <div class="invoice-org-block">
          ${logoHtml}
          <div>
            <div class="invoice-org-title">${escapeHtml(orgName)}</div>
            ${orgEmail ? `<div class="invoice-org-sub">Email: ${escapeHtml(orgEmail)}</div>` : ""}
            <div class="invoice-org-sub">Official Commercial Invoice</div>
          </div>
        </div>
        <div class="invoice-badge-box">
          <div class="invoice-title-tag">INVOICE</div>
          <div class="invoice-org-sub"><strong>No:</strong> ${escapeHtml(invoice.invoiceNo)}</div>
        </div>
      </div>

      <div class="invoice-meta-grid">
        <div>
          <div style="font-size:0.75rem;text-transform:uppercase;color:#64748b;font-weight:700;">Billed To</div>
          <div style="font-size:1.05rem;font-weight:700;">${escapeHtml(invoice.customerName)}</div>
          ${invoice.customerContact ? `<div>${escapeHtml(invoice.customerContact)}</div>` : ""}
        </div>
        <div style="text-align:right;">
          <div><strong>Invoice Date:</strong> ${escapeHtml(invoice.date)}</div>
          <div><strong>Due Date:</strong> ${escapeHtml(invoice.dueDate)}</div>
        </div>
      </div>

      <table class="invoice-items-table">
        <thead><tr><th>#</th><th>Item / Service</th><th class="num">Qty</th><th class="num">Unit Price (₦)</th><th class="num">Amount (₦)</th></tr></thead>
        <tbody>${(invoice.items || []).map((item, idx) => `<tr><td>${idx + 1}</td><td><strong>${escapeHtml(item.name)}</strong></td><td class="num">${item.qty}</td><td class="num">${formatNaira(item.sellingPrice)}</td><td class="num"><strong>${formatNaira(item.qty * item.sellingPrice)}</strong></td></tr>`).join("")}</tbody>
      </table>

      <div class="invoice-totals-box">
        <div class="invoice-total-line"><span>Subtotal:</span><span>${formatNaira(invoice.totalAmount)}</span></div>
        <div class="invoice-total-line invoice-total-grand"><span>TOTAL DUE:</span><span>${formatNaira(invoice.totalAmount)}</span></div>
      </div>

      ${invoice.notes ? `<div class="invoice-notes-box"><strong>Notes / Terms:</strong> ${escapeHtml(invoice.notes)}</div>` : ""}
    </div>

    <div class="invoice-signature-footer">
      <div class="signature-block">
        <div class="signature-line"></div>
        <div class="signature-issuer-name">${escapeHtml(invoice.issuedByName)}</div>
        <div class="signature-issuer-role">Authorized Signature • ${escapeHtml(orgName)}</div>
      </div>
      <div style="text-align:right;font-size:0.82rem;color:#64748b;">Thank you for your business!</div>
    </div>
  `;
  invoicePrintModal.classList.remove("hidden");
}

document.getElementById("closeInvoiceModalBtn").addEventListener("click", () => invoicePrintModal.classList.add("hidden"));
document.getElementById("printInvoiceNowBtn").addEventListener("click", () => window.print());

// ==========================================
// 9. EXPENSES TAB
// ==========================================
const editingExpenseIdInput = document.getElementById("editingExpenseId");
const expenseFormTitle = document.getElementById("expenseFormTitle");
const saveExpenseSubmitBtn = document.getElementById("saveExpenseSubmitBtn");
const cancelExpenseEditBtn = document.getElementById("cancelExpenseEditBtn");
document.getElementById("expDate").value = todayIso;

function resetExpenseForm() {
  editingExpenseIdInput.value = ""; expenseFormTitle.textContent = "Record Expense";
  saveExpenseSubmitBtn.textContent = "Save Expense"; cancelExpenseEditBtn.classList.add("hidden");
  document.getElementById("expenseForm").reset(); document.getElementById("expDate").value = todayIso;
}
cancelExpenseEditBtn.addEventListener("click", resetExpenseForm);

document.getElementById("expenseForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const date = document.getElementById("expDate").value || todayIso;
  const category = document.getElementById("expCategory").value;
  const amount = Math.max(0, parseFloat(document.getElementById("expAmount").value) || 0);
  const paymentMethod = document.getElementById("expPaymentMethod").value;
  const description = document.getElementById("expDescription").value.trim();
  const reference = document.getElementById("expReference").value.trim();
  if (!description || amount <= 0) return;

  const editId = editingExpenseIdInput.value;
  if (editId) {
    const existing = workspace.expenses.find((exp) => exp.id === editId);
    if (existing) Object.assign(existing, { date, category, amount, paymentMethod, description, reference });
  } else {
    workspace.expenses.unshift({ id: "exp_" + Date.now(), date, category, amount, paymentMethod, description, reference });
  }
  await pushWorkspaceToCloud(); resetExpenseForm(); renderExpensesTable(); renderDashboard();
  showToast("expenseToast", `Saved expense (${formatNaira(amount)}).`);
});

function renderExpensesTable() {
  const tbody = document.getElementById("expensesTableBody");
  const showFinance = canViewFinancials();
  const isSA = hasEffectiveRole("Super Admin");
  document.getElementById("expensesTabTotal").textContent = formatNaira(workspace.expenses.reduce((s, e) => s + (e.amount || 0), 0));

  tbody.innerHTML = !workspace.expenses.length
    ? `<tr><td colspan="8" style="text-align:center;color:#64748b;">No expenses recorded yet.</td></tr>`
    : workspace.expenses.map((exp) => `
        <tr>
          <td>${escapeHtml(exp.date)}</td>
          <td><span class="role-pill">${escapeHtml(exp.category)}</span></td>
          <td>${escapeHtml(exp.description)}</td>
          <td>${escapeHtml(exp.paymentMethod)}</td>
          <td>${escapeHtml(exp.reference || "—")}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}"><strong class="danger-text">${formatNaira(exp.amount)}</strong></td>
          <td><button type="button" class="btn-edit-sm" data-edit-exp="${exp.id}">Edit</button></td>
          <td class="super-admin-col ${isSA ? "" : "hidden"}"><button type="button" class="btn-danger-sm" data-del-exp="${exp.id}">Delete</button></td>
        </tr>
      `).join("");

  tbody.querySelectorAll("[data-edit-exp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const exp = workspace.expenses.find((e) => e.id === btn.dataset.editExp);
      if (!exp) return;
      editingExpenseIdInput.value = exp.id; document.getElementById("expDate").value = exp.date;
      document.getElementById("expCategory").value = exp.category; document.getElementById("expAmount").value = exp.amount;
      document.getElementById("expPaymentMethod").value = exp.paymentMethod; document.getElementById("expDescription").value = exp.description;
      document.getElementById("expReference").value = exp.reference || "";
      expenseFormTitle.textContent = "Edit Expense"; saveExpenseSubmitBtn.textContent = "Update Expense"; cancelExpenseEditBtn.classList.remove("hidden");
    });
  });

  if (isSA) {
    tbody.querySelectorAll("[data-del-exp]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        workspace.expenses = workspace.expenses.filter((e) => e.id !== btn.dataset.delExp);
        await pushWorkspaceToCloud(); renderExpensesTable(); renderDashboard();
      });
    });
  }
}

// ==========================================
// 10. CREDIT SALES AND PART PAYMENT TAB
// ==========================================
document.getElementById("credDate").value = todayIso;

document.getElementById("creditEntryForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const formRef = e.currentTarget;
  const customer = document.getElementById("credCustomer").value.trim();
  const totalOrder = Math.max(0, parseFloat(document.getElementById("credTotalOrder").value) || 0);
  const amountPaid = Math.max(0, parseFloat(document.getElementById("credAmountPaid").value) || 0);
  if (!customer) return;

  workspace.creditEntries.unshift({
    id: "cred_" + Date.now(), date: document.getElementById("credDate").value || todayIso,
    customer, channel: document.getElementById("credChannel").value, type: document.getElementById("credType").value,
    totalOrder, amountPaid, balanceDue: Math.max(0, totalOrder - amountPaid), notes: document.getElementById("credNotes").value.trim()
  });
  await pushWorkspaceToCloud(); formRef.reset(); document.getElementById("credDate").value = todayIso; renderCreditSummary();
  showToast("creditToast", `Saved credit entry for ${customer}.`);
});

function renderCreditSummary() {
  const showFinance = canViewFinancials();
  document.getElementById("creditTotalPaidKpi").textContent = formatNaira(workspace.creditEntries.reduce((s, c) => s + (c.amountPaid || 0), 0));
  document.getElementById("creditTotalBalanceKpi").textContent = formatNaira(workspace.creditEntries.reduce((s, c) => s + (c.balanceDue || 0), 0));

  const tbody = document.getElementById("creditSummaryTableBody");
  tbody.innerHTML = !workspace.creditEntries.length
    ? `<tr><td colspan="8" style="text-align:center;color:#64748b;">No credit or part payment records yet.</td></tr>`
    : workspace.creditEntries.map((entry) => `
        <tr>
          <td><strong>${escapeHtml(entry.customer)}</strong><br/><small class="muted">${escapeHtml(entry.date)}</small></td>
          <td><span class="role-pill ${entry.balanceDue <= 0 ? "status-synced" : "status-pending"}">${entry.balanceDue <= 0 ? "Settled" : escapeHtml(entry.type)}</span></td>
          <td>${escapeHtml(entry.channel)}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(entry.totalOrder)}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}" style="color:#059669;"><strong>${formatNaira(entry.amountPaid)}</strong></td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}"><strong class="${entry.balanceDue > 0 ? "danger-text" : ""}">${formatNaira(entry.balanceDue)}</strong></td>
          <td>${escapeHtml(entry.notes || "—")}</td>
          <td>${entry.balanceDue > 0 ? `<button type="button" class="btn-edit-sm" data-pay-credit="${entry.id}">+ Add Payment</button>` : `<span class="muted">Cleared</span>`}</td>
        </tr>
      `).join("");

  tbody.querySelectorAll("[data-pay-credit]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const entry = workspace.creditEntries.find((c) => c.id === btn.dataset.payCredit);
      if (!entry) return;
      const raw = prompt(`Balance due for ${entry.customer} is ${formatNaira(entry.balanceDue)}. Enter amount paid now (₦):`);
      if (raw === null) return;
      const paidNow = Math.min(entry.balanceDue, Math.max(0, parseFloat(raw) || 0));
      if (paidNow <= 0) return;
      entry.amountPaid += paidNow;
      entry.balanceDue = Math.max(0, entry.totalOrder - entry.amountPaid);
      if (entry.balanceDue === 0) entry.type = "Settled";
      await pushWorkspaceToCloud(); renderCreditSummary();
    });
  });
}

// ==========================================
// 11. DASHBOARD (EXCEL & PDF STATEMENTS)
// ==========================================
const dashboardYearSelect = document.getElementById("dashboardYearSelect");
const topSellingPeriodSelect = document.getElementById("topSellingPeriodSelect");
const topRevenuePeriodSelect = document.getElementById("topRevenuePeriodSelect");
const financialStatementPeriodSelect = document.getElementById("financialStatementPeriodSelect");

function populateYearSelector() {
  dashboardYearSelect.innerHTML = "";
  for (let yr = 2026; yr <= 2050; yr++) {
    const opt = document.createElement("option"); opt.value = String(yr); opt.textContent = String(yr);
    dashboardYearSelect.appendChild(opt);
  }
  const nowYr = new Date().getFullYear();
  dashboardYearSelect.value = nowYr >= 2026 && nowYr <= 2050 ? String(nowYr) : "2026";
}

dashboardYearSelect.addEventListener("change", renderDashboard);
topSellingPeriodSelect.addEventListener("change", renderTop10Stats);
topRevenuePeriodSelect.addEventListener("change", renderTop10Stats);

function filterRecordsByPeriod(allRecs, period, year, refDate) {
  return allRecs.filter((rec) => {
    const d = new Date(rec.date + "T00:00:00");
    if (period === "weekly") return (refDate - d) / 86400000 >= 0 && (refDate - d) / 86400000 <= 7;
    if (period === "monthly") return d.getFullYear() === refDate.getFullYear() && d.getMonth() === refDate.getMonth();
    if (period === "quarterly") return d.getFullYear() === refDate.getFullYear() && Math.floor(d.getMonth() / 3) === Math.floor(refDate.getMonth() / 3);
    if (period === "half-yearly") return d.getFullYear() === refDate.getFullYear() && Math.floor(d.getMonth() / 6) === Math.floor(refDate.getMonth() / 6);
    return d.getFullYear() === year;
  });
}

function computeFinancialStatementSummary() {
  const period = financialStatementPeriodSelect.value;
  const year = parseInt(dashboardYearSelect.value || "2026", 10);
  const refDate = new Date((salesDateInput.value || todayIso) + "T00:00:00");
  const periodSales = filterRecordsByPeriod(Object.values(workspace.dailySalesByDate), period, year, refDate).sort((a, b) => a.date.localeCompare(b.date));
  const periodExpenses = filterRecordsByPeriod(workspace.expenses, period, year, refDate).sort((a, b) => a.date.localeCompare(b.date));

  let totalUnits = 0, totalDiscount = 0, totalRevenue = 0, totalGrossProfit = 0;
  periodSales.forEach((r) => {
    totalUnits += Number(r.totalUnits || 0); totalDiscount += Number(r.totalDiscount || 0);
    totalRevenue += Number(r.totalRevenue || 0); totalGrossProfit += Number(r.totalProfit || 0);
  });
  const totalCOGS = Math.max(0, totalRevenue - totalGrossProfit);
  const totalExpenses = periodExpenses.reduce((s, e) => s + Number(e.amount || 0), 0);
  const netProfit = totalGrossProfit - totalExpenses;
  return { period, year, refDate, periodSales, periodExpenses, totalUnits, totalDiscount, totalRevenue, totalCOGS, totalGrossProfit, totalExpenses, netProfit };
}

document.getElementById("downloadFinancialExcelBtn").addEventListener("click", () => {
  if (!canViewFinancials()) return;
  const s = computeFinancialStatementSummary();
  const orgName = workspace.organization.name || "Organization";
  downloadExcelWorkbook(`${orgName}_Financial_Statement_${s.period}_${todayIso}`, [
    {
      name: "Financial Statement",
      rows: [
        [`${orgName} — FINANCIAL STATEMENT (${s.period.toUpperCase()})`], [`Generated: ${todayIso}`], [],
        ["Line Item", "Amount (NGN)"],
        ["Total Units Sold", s.totalUnits], ["Total Discounts", s.totalDiscount], ["Net Sales Revenue", s.totalRevenue],
        ["Cost of Goods Sold (COGS)", s.totalCOGS], ["Gross Profit", s.totalGrossProfit], ["Total Expenses", s.totalExpenses],
        ["NET PROFIT / (LOSS)", s.netProfit]
      ]
    }
  ]);
});

document.getElementById("downloadFinancialPdfBtn").addEventListener("click", () => {
  if (!canViewFinancials()) return;
  const s = computeFinancialStatementSummary();
  const rows = [
    ["Total Units Sold", String(s.totalUnits)],
    ["Total Discounts Given", formatNaira(s.totalDiscount)],
    ["Net Sales Revenue", formatNaira(s.totalRevenue)],
    ["Cost of Goods Sold (COGS)", formatNaira(s.totalCOGS)],
    ["Gross Profit", formatNaira(s.totalGrossProfit)],
    ["Total Operating Expenses", formatNaira(s.totalExpenses)],
    ["NET PROFIT / (LOSS)", formatNaira(s.netProfit)]
  ];
  openReportPdfModal("Financial Statement", `Period: ${s.period.toUpperCase()} • Year: ${s.year}`, [{ label: "Line Item" }, { label: "Amount / Value", num: true }], rows);
});

function aggregateItemStats(records, prodMap) {
  const stats = {};
  records.forEach((rec) => {
    if (!rec.items) return;
    Object.entries(rec.items).forEach(([pid, valObj]) => {
      const prod = prodMap[pid]; if (!prod) return;
      const qty = typeof valObj === "object" ? Number(valObj.qty || 0) : Number(valObj || 0);
      const disc = typeof valObj === "object" ? Number(valObj.discount || 0) : 0;
      if (!stats[pid]) stats[pid] = { name: prod.name, units: 0, revenue: 0 };
      stats[pid].units += qty;
      stats[pid].revenue += Math.max(0, qty * prod.sellingPrice - disc);
    });
  });
  return stats;
}

function renderDashboard() {
  const year = dashboardYearSelect.value || "2026";
  document.querySelectorAll(".dash-year-label").forEach((el) => (el.textContent = year));
  const showFinance = canViewFinancials();
  const prodMap = Object.fromEntries(workspace.products.map((p) => [p.id, p]));
  const yearSales = Object.values(workspace.dailySalesByDate).filter((r) => r.date.startsWith(year + "-"));
  const yearExpenses = workspace.expenses.filter((e) => e.date.startsWith(year + "-"));
  const tbody = document.getElementById("annualMonthlyTableBody");
  tbody.innerHTML = "";
  let yrUnits = 0, yrRevenue = 0, yrExp = 0, yrNetProfit = 0;

  for (let m = 0; m < 12; m++) {
    const prefix = `${year}-${String(m + 1).padStart(2, "0")}`;
    const mSales = yearSales.filter((r) => r.date.startsWith(prefix));
    const mExp = yearExpenses.filter((e) => e.date.startsWith(prefix)).reduce((s, e) => s + (e.amount || 0), 0);
    let mUnits = 0, mRev = 0, mGross = 0;
    const itemCounts = {};
    mSales.forEach((rec) => {
      mUnits += rec.totalUnits || 0; mRev += rec.totalRevenue || 0; mGross += rec.totalProfit || 0;
      if (rec.items) Object.entries(rec.items).forEach(([pid, v]) => { itemCounts[pid] = (itemCounts[pid] || 0) + (typeof v === "object" ? Number(v.qty || 0) : Number(v || 0)); });
    });
    const mNet = mGross - mExp;
    yrUnits += mUnits; yrRevenue += mRev; yrExp += mExp; yrNetProfit += mNet;
    const top = Object.entries(itemCounts).sort((a, b) => b[1] - a[1])[0];
    const topLabel = top && top[1] > 0 ? `${prodMap[top[0]]?.name || "Item"} (${top[1]})` : "—";

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${MONTH_NAMES[m]}</strong></td>
      <td class="num">${mUnits}</td>
      <td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(mRev)}</td>
      <td class="num finance-restricted ${showFinance ? "" : "hidden"}" style="color:#dc2626;">${formatNaira(mExp)}</td>
      <td class="num finance-restricted ${showFinance ? "" : "hidden"}" style="color:${mNet >= 0 ? "#059669" : "#dc2626"};"><strong>${formatNaira(mNet)}</strong></td>
      <td class="num">${escapeHtml(topLabel)}</td>
    `;
    tbody.appendChild(tr);
  }

  document.getElementById("dashTotalUnits").textContent = yrUnits;
  document.getElementById("dashTotalRevenue").textContent = formatNaira(yrRevenue);
  document.getElementById("dashTotalExpenses").textContent = formatNaira(yrExp);
  document.getElementById("dashNetProfit").textContent = formatNaira(yrNetProfit);
  document.getElementById("dashFooterUnits").textContent = yrUnits;
  document.getElementById("dashFooterRevenue").textContent = formatNaira(yrRevenue);
  document.getElementById("dashFooterExpenses").textContent = formatNaira(yrExp);
  document.getElementById("dashFooterNetProfit").textContent = formatNaira(yrNetProfit);
  renderTop10Stats();
}

function renderTop10Stats() {
  const year = parseInt(dashboardYearSelect.value || "2026", 10);
  const showFinance = canViewFinancials();
  const prodMap = Object.fromEntries(workspace.products.map((p) => [p.id, p]));
  const allRecs = Object.values(workspace.dailySalesByDate);
  const refDate = new Date((salesDateInput.value || todayIso) + "T00:00:00");

  const sellingStats = aggregateItemStats(filterRecordsByPeriod(allRecs, topSellingPeriodSelect.value, year, refDate), prodMap);
  const topSelling = Object.values(sellingStats).filter((i) => i.units > 0).sort((a, b) => b.units - a.units).slice(0, 10);
  document.getElementById("topSellingTableBody").innerHTML = !topSelling.length
    ? `<tr><td colspan="4" style="text-align:center;color:#64748b;">No sales for this period.</td></tr>`
    : topSelling.map((item, i) => `<tr><td><strong>#${i + 1}</strong></td><td>${escapeHtml(item.name)}</td><td class="num"><strong>${item.units}</strong></td><td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(item.revenue)}</td></tr>`).join("");

  const revenueStats = aggregateItemStats(filterRecordsByPeriod(allRecs, topRevenuePeriodSelect.value, year, refDate), prodMap);
  const topRevenue = Object.values(revenueStats).filter((i) => i.revenue > 0).sort((a, b) => b.revenue - a.revenue).slice(0, 10);
  document.getElementById("topRevenueTableBody").innerHTML = !topRevenue.length
    ? `<tr><td colspan="4" style="text-align:center;color:#64748b;">No money data for this period.</td></tr>`
    : topRevenue.map((item, i) => `<tr><td><strong>#${i + 1}</strong></td><td>${escapeHtml(item.name)}</td><td class="num">${item.units}</td><td class="num"><strong>${formatNaira(item.revenue)}</strong></td></tr>`).join("");
}

// ==========================================
// 12. TEAM, SERVICES & ORG SETTINGS
// ==========================================
const orgSettingsForm = document.getElementById("orgSettingsForm");
const orgLogoInput = document.getElementById("orgLogoInput");
const settingsLogoPreview = document.getElementById("settingsLogoPreview");
const settingsLogoPlaceholder = document.getElementById("settingsLogoPlaceholder");

function syncOrganizationUI() {
  applyWorkspaceTheme();
  document.getElementById("orgNameInput").value = workspace.organization.name;
  document.getElementById("orgEmailInput").value = workspace.organization.email;
  document.getElementById("periodicVerifyDaysInput").value = String(workspace.organization.periodicVerifyDays ?? 7);
  document.getElementById("sidebarOrgName").textContent = workspace.organization.name || "Organization";
  document.getElementById("sidebarOrgEmail").textContent = workspace.organization.email || "email@org.com";

  const defLogo = document.getElementById("sidebarDefaultLogo");
  const custLogo = document.getElementById("sidebarCustomLogo");
  if (workspace.organization.logoDataUrl) {
    custLogo.src = workspace.organization.logoDataUrl; custLogo.classList.remove("hidden"); defLogo.classList.add("hidden");
    settingsLogoPreview.src = workspace.organization.logoDataUrl; settingsLogoPreview.classList.remove("hidden"); settingsLogoPlaceholder.classList.add("hidden");
  } else {
    custLogo.classList.add("hidden"); defLogo.classList.remove("hidden");
    settingsLogoPreview.classList.add("hidden"); settingsLogoPlaceholder.classList.remove("hidden");
  }
}

orgLogoInput.addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    const dataUrl = reader.result;
    settingsLogoPreview.src = dataUrl; settingsLogoPreview.classList.remove("hidden"); settingsLogoPlaceholder.classList.add("hidden");
    settingsLogoPreview.dataset.pendingLogo = dataUrl;
    settingsLogoPreview.dataset.pendingTheme = JSON.stringify(await extractThemeFromImageDataUrl(dataUrl));
  };
  reader.readAsDataURL(file);
});

document.getElementById("clearCustomLogoBtn").addEventListener("click", async () => {
  if (!hasEffectiveRole("Super Admin")) return;
  delete settingsLogoPreview.dataset.pendingLogo; delete settingsLogoPreview.dataset.pendingTheme;
  workspace.organization.logoDataUrl = ""; workspace.organization.theme = { ...DEFAULT_THEME }; orgLogoInput.value = "";
  await pushWorkspaceToCloud(); syncOrganizationUI();
  showToast("orgToast", "Reverted to default Sales View emblem & colors.");
});

orgSettingsForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!hasEffectiveRole("Super Admin")) return;
  workspace.organization.name = document.getElementById("orgNameInput").value.trim() || workspace.organization.name;
  workspace.organization.email = document.getElementById("orgEmailInput").value.trim().toLowerCase() || workspace.organization.email;
  workspace.organization.periodicVerifyDays = parseInt(document.getElementById("periodicVerifyDaysInput").value, 10);
  if (settingsLogoPreview.dataset.pendingLogo) {
    workspace.organization.logoDataUrl = settingsLogoPreview.dataset.pendingLogo;
    workspace.organization.theme = settingsLogoPreview.dataset.pendingTheme ? JSON.parse(settingsLogoPreview.dataset.pendingTheme) : await extractThemeFromImageDataUrl(workspace.organization.logoDataUrl);
    delete settingsLogoPreview.dataset.pendingLogo; delete settingsLogoPreview.dataset.pendingTheme;
  }
  await pushWorkspaceToCloud(); syncOrganizationUI();
  showToast("orgToast", "Saved organization profile, verification policy & logo.");
});

function renderServicesTable() {
  const tbody = document.getElementById("servicesTableBody");
  tbody.innerHTML = !workspace.services.length
    ? `<tr><td colspan="3" style="text-align:center;color:#64748b;">No items in Purchase Records yet.</td></tr>`
    : workspace.services.map((srv) => `<tr><td><strong>${escapeHtml(srv.name)}</strong></td><td class="num">${formatNaira(srv.sellingPrice ?? srv.defaultAmount ?? 0)}</td><td><span class="role-pill status-synced">Purchase Records Stock</span></td></tr>`).join("");
}

document.getElementById("teamMemberForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!hasEffectiveRole("Super Admin")) return;
  const formRef = e.currentTarget;
  const name = document.getElementById("memberName").value.trim();
  const email = document.getElementById("memberEmail").value.trim().toLowerCase();
  const checkedRoles = Array.from(formRef.querySelectorAll('input[name="memberRoles"]:checked')).map((cb) => cb.value);
  if (!name || !email || !checkedRoles.length) return showToast("teamToast", "Fill name, email, and at least one role.", true);

  const existing = workspace.teamMembers.find((m) => m.email.toLowerCase() === email);
  if (existing) {
    existing.name = name; existing.roles = checkedRoles; existing.status = "Active";
    recordKnownUserSession(workspace.organization.email, existing);
  } else {
    const newMember = { id: "usr_" + Date.now(), name, email, roles: checkedRoles, status: "Active", verifiedDevices: [], lastVerifiedAt: "" };
    workspace.teamMembers.push(newMember);
    recordKnownUserSession(workspace.organization.email, newMember);
  }
  await pushWorkspaceToCloud(); formRef.reset(); renderTeamTable();
  showToast("teamToast", `Assigned ${email} (${checkedRoles.join(" + ")}) for email sign-in.`);
});

function renderTeamTable() {
  const tbody = document.getElementById("teamTableBody");
  const isSA = hasEffectiveRole("Super Admin");
  const allRoles = ["Super Admin", "Accountant", "Salesman"];

  tbody.innerHTML = workspace.teamMembers.map((m) => {
    const rolesHtml = isSA
      ? `<div class="inline-role-checks">${allRoles.map((r) => `<label class="inline-check-label"><input type="checkbox" data-uid="${m.id}" data-r="${r}" ${m.roles.includes(r) ? "checked" : ""} /><span>${r}</span></label>`).join("")}</div>`
      : m.roles.map((r) => `<span class="role-pill">${escapeHtml(r)}</span>`).join(" ");
    const verifiedLabel = m.lastVerifiedAt ? new Date(m.lastVerifiedAt).toLocaleDateString() : "Pending";
    return `
      <tr>
        <td><strong>${escapeHtml(m.name)}</strong></td>
        <td>${escapeHtml(m.email)}</td>
        <td>${rolesHtml}</td>
        <td><small class="muted">${escapeHtml(verifiedLabel)}</small></td>
        <td>${escapeHtml(m.status)}</td>
        <td class="${isSA ? "" : "hidden"}">${m.id === activeUserId ? `<span class="muted">Active</span>` : `<button type="button" class="btn-danger-sm" data-del-usr="${m.id}">Revoke</button>`}</td>
      </tr>
    `;
  }).join("");

  if (isSA) {
    tbody.querySelectorAll('input[type="checkbox"][data-uid]').forEach((cb) => {
      cb.addEventListener("change", async (e) => {
        const m = workspace.teamMembers.find((u) => u.id === e.target.dataset.uid);
        const r = e.target.dataset.r;
        if (!m) return;
        if (e.target.checked) { if (!m.roles.includes(r)) m.roles.push(r); }
        else {
          if (m.roles.length <= 1) { e.target.checked = true; return showToast("teamToast", "At least one role must remain assigned.", true); }
          m.roles = m.roles.filter((x) => x !== r);
        }
        recordKnownUserSession(workspace.organization.email, m);
        await pushWorkspaceToCloud(); applyRolePermissionsUI(); renderDailySalesSheet(); renderDashboard();
        showToast("teamToast", `Updated roles for ${m.name}: ${m.roles.join(" + ")}.`);
      });
    });

    tbody.querySelectorAll("[data-del-usr]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        workspace.teamMembers = workspace.teamMembers.filter((u) => u.id !== btn.dataset.delUsr);
        await pushWorkspaceToCloud(); renderTeamTable();
      });
    });
  }
}

// ==========================================
// REPORT PDF MODAL
// ==========================================
const reportPrintModal = document.getElementById("reportPrintModal");
const reportSheetContainer = document.getElementById("reportSheetContainer");
const reportPrintTitleLabel = document.getElementById("reportPrintTitleLabel");

function openReportPdfModal(title, subtitle, headers, rows, totalsCells = []) {
  const orgName = workspace.organization.name || "Organization";
  const orgEmail = workspace.organization.email || "";
  reportPrintTitleLabel.textContent = `${title} — PDF Preview`;
  reportSheetContainer.innerHTML = `
    <div class="report-pdf-header">
      <div><div class="report-pdf-org">${escapeHtml(orgName)}</div>${orgEmail ? `<div class="report-pdf-meta">${escapeHtml(orgEmail)}</div>` : ""}</div>
      <div style="text-align:right;"><div class="report-pdf-title">${escapeHtml(title)}</div><div class="report-pdf-meta">${escapeHtml(subtitle)}</div></div>
    </div>
    <table class="report-pdf-table">
      <thead><tr>${headers.map((h) => `<th class="${h.num ? "num" : ""}">${escapeHtml(h.label)}</th>`).join("")}</tr></thead>
      <tbody>${!rows.length ? `<tr><td colspan="${headers.length}" style="text-align:center;color:#64748b;">No records available.</td></tr>` : rows.map((row) => `<tr>${row.map((cell, idx) => `<td class="${headers[idx]?.num ? "num" : ""}">${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody>
      ${totalsCells.length ? `<tfoot><tr class="summary-row">${totalsCells.map((cell, idx) => `<td class="${headers[idx]?.num ? "num" : ""}"><strong>${escapeHtml(cell)}</strong></td>`).join("")}</tr></tfoot>` : ""}
    </table>
    <div class="report-pdf-footer"><span>Generated: ${todayIso}</span><span>Sales View Cloud</span></div>
  `;
  reportPrintModal.classList.remove("hidden");
}

document.getElementById("closeReportModalBtn").addEventListener("click", () => reportPrintModal.classList.add("hidden"));
document.getElementById("printReportNowBtn").addEventListener("click", () => window.print());

// ==========================================
// 13. BOOTSTRAP & AUTO CLOUD HYDRATION
// ==========================================
function refreshAllViews() {
  syncPurchasesToProductsAndServices();
  syncOrganizationUI();
  applyRolePermissionsUI();
  populateServiceSelect();
  populateInvoiceServiceSelect();
  renderServicesTable();
  renderSelectedPaymentItems();
  renderSelectedInvoiceItems();
  renderInvoicesHistory();
  renderPurchaseTable();
  updatePurchasePreview();
  loadDraftFromDayRecord(salesDateInput.value || todayIso);
  renderDailySalesSheet();
  renderPaymentsSummary();
  renderExpensesTable();
  renderCreditSummary();
  renderDashboard();
  renderTeamTable();
}

async function initApp() {
  populateYearSelector();
  try {
    const rawSession = localStorage.getItem(SESSION_KEY);
    if (rawSession) {
      const sess = JSON.parse(rawSession);
      rolePreviewOverride = sess.rolePreviewOverride || "Full";
      if (sess.orgEmail) {
        const cached = findCachedWorkspaceForOrg(sess.orgEmail);
        if (cached) workspace = cached;
        activeUserId = sess.activeUserId || "";
        const fresh = await fetchWorkspaceFromCloud(sess.orgEmail);
        if (fresh) { workspace = fresh; saveLocalSession(); }
      }
    }
  } catch (err) {
    console.warn("Initial cloud hydration check:", err);
  }
  syncAppGate();
}

initApp();
