// ==========================================
// 1. SUPABASE CLOUD CONFIG & STATE
// ==========================================
const SUPABASE_URL = "[https://aquhcxjurhioxrhzyvoj.supabase.com](https://aquhcxjurhioxrhzyvoj.supabase.com)";
const SUPABASE_ANON_KEY = "sb_publishable_4fIqHXg7AaoliWHl0DiGuA_oxP4BwR3";
const SUPABASE_TABLE = "sales_view_workspaces";
const REGISTRATION_AUTH_EMAIL = "salesview31@gmail.com";

const LOCAL_CACHE_KEY = "sales_view_cloud_cache_v3";
const SESSION_KEY = "sales_view_active_session_v3";
const KNOWN_USERS_REGISTRY_KEY = "sales_view_known_users_v3";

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

function createEmptyWorkspace(orgEmail = "", orgName = "") {
  return {
    id: orgEmail ? `ws_${orgEmail.toLowerCase()}` : "",
    isRegistered: false,
    organization: {
      organization_id: orgEmail ? `org_${btoa(orgEmail.toLowerCase()).slice(0, 12)}` : "",
      name: orgName,
      email: orgEmail.toLowerCase(),
      logoDataUrl: "",
      theme: { ...DEFAULT_THEME }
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
  map[member.email.trim().toLowerCase()] = {
    orgEmail: orgEmail.trim().toLowerCase(),
    name: member.name,
    email: member.email.trim().toLowerCase(),
    roles: Array.isArray(member.roles) && member.roles.length ? member.roles : ["Salesman"]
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
  return {
    ...base,
    ...rawPayload,
    organization: {
      ...base.organization,
      ...loadedOrg,
      email: (loadedOrg.email || cleanEmail).toLowerCase(),
      theme: {
        ...DEFAULT_THEME,
        ...(loadedOrg.theme || {})
      }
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
    teamMembers: Array.isArray(rawPayload?.teamMembers) ? rawPayload.teamMembers : [],
    id: `ws_${cleanEmail}`,
    isRegistered: true
  };
}

async function fetchWorkspaceFromCloud(orgEmail) {
  const cleanEmail = orgEmail.trim().toLowerCase();
  const wsId = `ws_${cleanEmail}`;
  const url = `${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}?id=eq.${encodeURIComponent(wsId)}&select=id,org_email,payload,updated_at`;

  const res = await fetch(url, {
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

  return normalizeWorkspaceData(rows[0].payload || {}, cleanEmail);
}

async function pushWorkspaceToCloud() {
  if (!workspace.organization.email) return;
  const cleanEmail = workspace.organization.email.trim().toLowerCase();
  const wsId = `ws_${cleanEmail}`;
  workspace.id = wsId;
  workspace.isRegistered = true;

  saveLocalSession();
  setCloudStatus("Saving...");

  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}?on_conflict=id`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal"
      },
      body: JSON.stringify([
        {
          id: wsId,
          org_email: cleanEmail,
          payload: workspace,
          updated_at: new Date().toISOString()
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
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((x) => x.toString(16).padStart(2, "0"))
      .join("")
  );
}

function darkenHex(hex, factor = 0.78) {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) * factor;
  const g = parseInt(clean.slice(2, 4), 16) * factor;
  const b = parseInt(clean.slice(4, 6), 16) * factor;
  return rgbToHex(r, g, b);
}

function softTintHex(hex, mixRatio = 0.9) {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return rgbToHex(
    r + (255 - r) * mixRatio,
    g + (255 - g) * mixRatio,
    b + (255 - b) * mixRatio
  );
}

function extractThemeFromImageDataUrl(dataUrl) {
  return new Promise((resolve) => {
    if (!dataUrl) {
      resolve({ ...DEFAULT_THEME });
      return;
    }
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
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];

          const maxC = Math.max(r, g, b);
          const minC = Math.min(r, g, b);
          const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
          if (maxC > 240 && sat < 0.12) continue;
          if (maxC < 28) continue;

          const qr = Math.round(r / 32) * 32;
          const qg = Math.round(g / 32) * 32;
          const qb = Math.round(b / 32) * 32;
          const key = `${qr},${qg},${qb}`;
          const prev = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0, sat };
          prev.count += 1 + sat * 2;
          prev.r += r;
          prev.g += g;
          prev.b += b;
          buckets.set(key, prev);
        }

        const sorted = Array.from(buckets.values()).sort((a, b) => b.count - a.count);
        if (sorted.length === 0) {
          resolve({ ...DEFAULT_THEME });
          return;
        }

        const primaryRgb = {
          r: sorted[0].r / (sorted[0].count / (1 + sorted[0].sat * 2)),
          g: sorted[0].g / (sorted[0].count / (1 + sorted[0].sat * 2)),
          b: sorted[0].b / (sorted[0].count / (1 + sorted[0].sat * 2))
        };

        let secondaryHex = DEFAULT_THEME.teal;
        for (let i = 1; i < sorted.length; i++) {
          const candR = sorted[i].r / (sorted[i].count / (1 + sorted[i].sat * 2));
          const candG = sorted[i].g / (sorted[i].count / (1 + sorted[i].sat * 2));
          const candB = sorted[i].b / (sorted[i].count / (1 + sorted[i].sat * 2));
          const dist = Math.hypot(candR - primaryRgb.r, candG - primaryRgb.g, candB - primaryRgb.b);
          if (dist > 65) {
            secondaryHex = rgbToHex(candR, candG, candB);
            break;
          }
        }

        const primaryHex = rgbToHex(primaryRgb.r, primaryRgb.g, primaryRgb.b);
        resolve({
          primary: primaryHex,
          primaryHover: darkenHex(primaryHex, 0.78),
          primarySoftBg: softTintHex(primaryHex, 0.92),
          primarySoftBorder: softTintHex(primaryHex, 0.72),
          teal: secondaryHex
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
  const theme = {
    ...DEFAULT_THEME,
    ...(workspace.organization?.theme || {})
  };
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
// 4. CROSS-DEVICE SIGN IN & PERSISTENT EMAIL RECOGNITION
// ==========================================
const authGateScreen = document.getElementById("authGateScreen");
const appShell = document.getElementById("appShell");
const modeSignInBtn = document.getElementById("modeSignInBtn");
const modeSignUpBtn = document.getElementById("modeSignUpBtn");
const signInForm = document.getElementById("signInForm");
const signUpContainer = document.getElementById("signUpContainer");
const superAdminRegForm = document.getElementById("superAdminRegForm");
const verifyCodeForm = document.getElementById("verifyCodeForm");

function setAuthMode(mode) {
  const isSignIn = mode === "signin";
  modeSignInBtn.classList.toggle("active", isSignIn);
  modeSignUpBtn.classList.toggle("active", !isSignIn);
  signInForm.classList.toggle("hidden", !isSignIn);
  signUpContainer.classList.toggle("hidden", isSignIn);
  document.getElementById("authTitle").textContent = isSignIn
    ? "Sign In to Sales View"
    : "Super Admin Registration";
  document.getElementById("authSubtitle").textContent = isSignIn
    ? "Enter the registered organization email and any previously used or approved email."
    : `Registration authorization and verification code are routed to ${REGISTRATION_AUTH_EMAIL}.`;
}

modeSignInBtn.addEventListener("click", () => setAuthMode("signin"));
modeSignUpBtn.addEventListener("click", () => setAuthMode("signup"));

function findCachedWorkspaceForOrg(orgEmail) {
  const cleanOrg = orgEmail.trim().toLowerCase();
  const specific = localStorage.getItem(`${LOCAL_CACHE_KEY}_${cleanOrg}`);
  if (specific) {
    try {
      return normalizeWorkspaceData(JSON.parse(specific), cleanOrg);
    } catch {
      // ignore parse error
    }
  }
  const general = localStorage.getItem(LOCAL_CACHE_KEY);
  if (general) {
    try {
      const parsed = JSON.parse(general);
      if ((parsed.organization?.email || "").toLowerCase() === cleanOrg) {
        return normalizeWorkspaceData(parsed, cleanOrg);
      }
    } catch {
      // ignore parse error
    }
  }
  return null;
}

signInForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("signInError");
  const submitBtn = document.getElementById("signInSubmitBtn");
  errEl.classList.add("hidden");

  const orgEmail = document.getElementById("signInOrgEmail").value.trim().toLowerCase();
  const staffEmail = document.getElementById("signInEmail").value.trim().toLowerCase();

  submitBtn.disabled = true;
  submitBtn.textContent = "Checking Records...";

  try {
    let cloudWs = null;
    try {
      cloudWs = await fetchWorkspaceFromCloud(orgEmail);
    } catch {
      cloudWs = findCachedWorkspaceForOrg(orgEmail);
    }

    const cachedWs = findCachedWorkspaceForOrg(orgEmail);
    if (cloudWs && cachedWs) {
      const cloudUpdated = new Date(cloudWs.updatedAt || 0).getTime();
      const localUpdated = new Date(cachedWs.updatedAt || 0).getTime();
      if (localUpdated > cloudUpdated) {
        cloudWs = cachedWs;
      }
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
        status: "Active"
      };
      cloudWs.teamMembers.push(matchedMember);
    }

    if (!matchedMember) {
      errEl.textContent = "Access denied: This email is not recognized for this organization yet. Ask the Super Admin to add it.";
      errEl.classList.remove("hidden");
      return;
    }

    workspace = cloudWs;
    activeUserId = matchedMember.id;
    rolePreviewOverride = "Full";
    recordKnownUserSession(orgEmail, matchedMember);
    saveLocalSession();
    await pushWorkspaceToCloud();
    syncAppGate();
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Sign In with Email";
  }
});

function dispatchVerificationCode(orgName, orgEmail, adminName, adminEmail) {
  const code = String(Math.floor(100000 + Math.random() * 900000));
  pendingVerification = {
    code,
    orgName,
    orgEmail: orgEmail.toLowerCase(),
    adminName,
    adminEmail: adminEmail.toLowerCase(),
    authRecipient: REGISTRATION_AUTH_EMAIL
  };

  console.log(
    `[Sales View Email Verification] Authorization routed to ${REGISTRATION_AUTH_EMAIL} for ${adminEmail} (${orgName}) — Code: ${code}`
  );

  const subject = encodeURIComponent(`Sales View Registration Authorization — ${orgName}`);
  const body = encodeURIComponent(
    `New Organization Registration Request:\n` +
      `Organization: ${orgName}\n` +
      `Org Email: ${orgEmail}\n` +
      `Super Admin: ${adminName} (${adminEmail})\n` +
      `Verification Code: ${code}`
  );
  const mailtoHref = `mailto:${REGISTRATION_AUTH_EMAIL}?subject=${subject}&body=${body}`;

  const banner = document.getElementById("verificationDispatchBanner");
  banner.innerHTML = `
    Authorization &amp; verification code routed to <strong>${escapeHtml(REGISTRATION_AUTH_EMAIL)}</strong><br/>
    <span>Applicant: <strong>${escapeHtml(adminEmail)}</strong> • Verification Code: <strong>${code}</strong></span><br/>
    <a href="${mailtoHref}" style="display:inline-block;margin-top:6px;font-weight:700;text-decoration:underline;">
      Open Email Client to Send Authorization to ${escapeHtml(REGISTRATION_AUTH_EMAIL)}
    </a>
  `;
  verifyCodeForm.classList.remove("hidden");
}

superAdminRegForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const orgName = document.getElementById("regOrgName").value.trim();
  const orgEmail = document.getElementById("regOrgEmail").value.trim().toLowerCase();
  const adminName = document.getElementById("regAdminName").value.trim();
  const adminEmail = document.getElementById("regAdminEmail").value.trim().toLowerCase();

  if (!orgName || !orgEmail || !adminName || !adminEmail) return;
  dispatchVerificationCode(orgName, orgEmail, adminName, adminEmail);
});

document.getElementById("resendCodeBtn").addEventListener("click", () => {
  if (!pendingVerification) return;
  const { orgName, orgEmail, adminName, adminEmail } = pendingVerification;
  dispatchVerificationCode(orgName, orgEmail, adminName, adminEmail);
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

  const { orgName, orgEmail, adminName, adminEmail } = pendingVerification;
  const existing = (await fetchWorkspaceFromCloud(orgEmail).catch(() => null)) || findCachedWorkspaceForOrg(orgEmail);

  const adminId = "usr_" + btoa(adminEmail).replace(/=/g, "");
  if (existing && existing.isRegistered) {
    workspace = existing;
    workspace.organization.name = orgName || workspace.organization.name;
    if (!workspace.teamMembers.some((m) => m.email.toLowerCase() === adminEmail)) {
      workspace.teamMembers.push({
        id: adminId,
        name: adminName,
        email: adminEmail,
        roles: ["Super Admin"],
        status: "Active"
      });
    }
  } else {
    workspace = createEmptyWorkspace(orgEmail, orgName);
    workspace.isRegistered = true;
    workspace.teamMembers = [
      {
        id: adminId,
        name: adminName,
        email: adminEmail,
        roles: ["Super Admin"],
        status: "Active"
      }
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
  if (navBtn && !navBtn.classList.contains("hidden")) {
    navBtn.classList.add("active");
  }
  if (panel) {
    panel.classList.add("active");
  }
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
  if (isActualSuperAdmin()) {
    activeRoleSelect.value = rolePreviewOverride;
  }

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
    if (isAllowed && !firstVisibleTab) {
      firstVisibleTab = tab;
    }
  });

  const currentActivePanel = document.querySelector(".tab-panel.active");
  const currentActiveTab = currentActivePanel ? currentActivePanel.id.replace("tab-", "") : "";
  if (!allowedTabs.has(currentActiveTab) && firstVisibleTab) {
    activateTab(firstVisibleTab);
  }

  document.querySelectorAll(".finance-restricted").forEach((el) => {
    el.classList.toggle("hidden", !showFinance);
  });

  document.querySelectorAll(".super-admin-col").forEach((el) => el.classList.toggle("hidden", !isSA));
  document.getElementById("servicesSetupCard").classList.toggle("hidden", !isSA);
}

// ==========================================
// 6. PURCHASE RECORDS (THRESHOLDS, COLOUR CODING, VALUATION & SYNC)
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
    const targetDay = purchaseFilterDay.value;
    return targetDay ? workspace.purchases.filter((p) => p.date === targetDay) : workspace.purchases;
  }
  if (mode === "week") {
    const targetWeek = purchaseFilterWeek.value;
    return targetWeek ? workspace.purchases.filter((p) => getIsoWeekString(p.date) === targetWeek) : workspace.purchases;
  }
  if (mode === "month") {
    const targetMonth = purchaseFilterMonth.value;
    return targetMonth ? workspace.purchases.filter((p) => p.date.startsWith(targetMonth)) : workspace.purchases;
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
  if (maxLvl > 0 && rem >= maxLvl) return "stock-red";
  if (rem <= reorderLvl) return "stock-yellow";
  return "stock-green";
}

function syncPurchasesToProductsAndServices() {
  const existingMap = new Map(workspace.products.map((p) => [p.name.toLowerCase(), p]));
  const aggregated = new Map();

  // Purchases are stored newest-first (unshift), so iterate oldest-first to compute net remaining stock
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
    ? [
        "Date", "Supplier / Vendor", "Item Name", "Value / Unit",
        "Quantity Bought", "Remaining Stock", "Min Level", "Re-Order Level", "Max Level",
        "Unit Cost (NGN)", "Selling Price (NGN)", "Amount to Purchase (NGN)", "Amount to Make (NGN)"
      ]
    : [
        "Date", "Supplier / Vendor", "Item Name", "Value / Unit",
        "Quantity Bought", "Remaining Stock", "Min Level", "Re-Order Level", "Max Level"
      ];

  const rows = [
    [`${orgName} — Purchase Records (${mode.toUpperCase()})`],
    [`Generated on: ${todayIso}`],
    [],
    header
  ];

  let totalBought = 0;
  let totalCostVal = 0;
  let totalSalesVal = 0;

  filtered.forEach((pur) => {
    const qty = Number(pur.quantity || 0);
    const costVal = qty * Number(pur.unitCost || 0);
    const salesVal = qty * Number(pur.sellingPrice || 0);
    totalBought += qty;
    totalCostVal += costVal;
    totalSalesVal += salesVal;

    if (showFinance) {
      rows.push([
        pur.date,
        pur.supplier,
        pur.itemName,
        pur.unitType || pur.sku || "pcs",
        qty,
        Number(pur.remainingToStock ?? qty),
        Number(pur.minLevel ?? 5),
        Number(pur.reorderLevel ?? 15),
        Number(pur.maxLevel ?? 100),
        Number(pur.unitCost || 0),
        Number(pur.sellingPrice || 0),
        costVal,
        salesVal
      ]);
    } else {
      rows.push([
        pur.date,
        pur.supplier,
        pur.itemName,
        pur.unitType || pur.sku || "pcs",
        qty,
        Number(pur.remainingToStock ?? qty),
        Number(pur.minLevel ?? 5),
        Number(pur.reorderLevel ?? 15),
        Number(pur.maxLevel ?? 100)
      ]);
    }
  });

  rows.push([]);
  if (showFinance) {
    rows.push(["TOTAL", "", "", "", totalBought, "", "", "", "", "", "", totalCostVal, totalSalesVal]);
  } else {
    rows.push(["TOTAL", "", "", "", totalBought, "", "", "", ""]);
  }

  downloadExcelWorkbook(`${orgName}_Purchase_Records_${mode}_${todayIso}`, [
    { name: "Purchase Records", rows }
  ]);
});

function updatePurchasePreview() {
  const qty = parseFloat(purchQtyInput.value) || 0;
  const cost = parseFloat(purchUnitCostInput.value) || 0;
  const sell = parseFloat(purchSellingPriceInput.value) || 0;
  document.getElementById("livePurchaseTotal").textContent = formatNaira(qty * cost);
  document.getElementById("livePurchaseExpectedSales").textContent = `Amount to make: ${formatNaira(qty * sell)}`;
}

[purchQtyInput, purchUnitCostInput, purchSellingPriceInput].forEach((inp) =>
  inp.addEventListener("input", updatePurchasePreview)
);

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
    id: "pur_" + Date.now(),
    date,
    supplier,
    itemName,
    unitType,
    quantity,
    remainingToStock: quantity,
    unitCost,
    sellingPrice,
    minLevel,
    reorderLevel,
    maxLevel
  });

  syncPurchasesToProductsAndServices();
  await pushWorkspaceToCloud();

  formRef.reset();
  purchDateInput.value = todayIso;
  purchMinLevelInput.value = 5;
  purchReorderLevelInput.value = 15;
  purchMaxLevelInput.value = 100;
  updatePurchasePreview();
  renderPurchaseTable();
  renderDailySalesSheet();
  renderServicesTable();
  populateServiceSelect();
  populateInvoiceServiceSelect();
  showToast("purchaseToast", `Saved purchase of ${quantity} ${unitType} of ${itemName}.`);
});

function renderPurchaseTable() {
  const tbody = document.getElementById("purchaseTableBody");
  const filtered = getFilteredPurchases();
  const showFinance = canViewFinancials();

  const totalCostSpend = filtered.reduce((sum, p) => sum + p.quantity * p.unitCost, 0);
  const totalExpectedSales = filtered.reduce((sum, p) => sum + p.quantity * p.sellingPrice, 0);

  document.getElementById("totalPurchasesValue").textContent = formatNaira(totalCostSpend);
  document.getElementById("totalPurchasesSalesValue").textContent = formatNaira(totalExpectedSales);

  tbody.innerHTML = filtered.length === 0
    ? `<tr><td colspan="11" style="text-align:center;color:#64748b;">No purchase records match the selected filter.</td></tr>`
    : filtered.map((pur) => {
        const unitLabel = pur.unitType || pur.sku || "pcs";
        const remaining = Number(pur.remainingToStock ?? pur.quantity ?? 0);
        const minLvl = Number(pur.minLevel ?? 5);
        const reorderLvl = Number(pur.reorderLevel ?? 15);
        const maxLvl = Number(pur.maxLevel ?? 100);
        const colorClass = getPurchaseStockColorClass(remaining, minLvl, reorderLvl, maxLvl);
        const amountToPurchase = pur.quantity * Number(pur.unitCost || 0);
        const amountToMake = pur.quantity * Number(pur.sellingPrice || 0);

        return `
          <tr>
            <td>${escapeHtml(pur.date)}</td>
            <td>${escapeHtml(pur.supplier)}</td>
            <td><strong>${escapeHtml(pur.itemName)}</strong></td>
            <td>${escapeHtml(unitLabel)}</td>
            <td class="num">${pur.quantity}</td>
            <td class="num">
              <span class="stock-badge ${colorClass}">${remaining}</span>
            </td>
            <td class="num"><small class="muted">${minLvl} / ${reorderLvl} / ${maxLvl}</small></td>
            <td class="num">${formatNaira(pur.unitCost)}</td>
            <td class="num">${formatNaira(pur.sellingPrice)}</td>
            <td class="num finance-restricted ${showFinance ? "" : "hidden"}"><strong>${formatNaira(amountToPurchase)}</strong></td>
            <td class="num finance-restricted ${showFinance ? "" : "hidden"}" style="color:#059669;"><strong>${formatNaira(amountToMake)}</strong></td>
          </tr>
        `;
      }).join("");
}

// ==========================================
// 7. DAILY SALES SHEET + ITEM SEARCH + EXCEL EXPORT
// ==========================================
const salesDateInput = document.getElementById("salesDateInput");
const salesDateDisplay = document.getElementById("salesDateDisplay");
const dailySalesSearchInput = document.getElementById("dailySalesSearchInput");
salesDateInput.value = todayIso;

let draftSalesItems = {};

function getDayKey(dateStr) {
  return `${workspace.organization.organization_id || "org"}_${dateStr}`;
}

function getDayRecord(dateStr) {
  return workspace.dailySalesByDate[getDayKey(dateStr)] || null;
}

function loadDraftFromDayRecord(dateStr) {
  const savedDay = getDayRecord(dateStr);
  draftSalesItems = {};
  workspace.products.forEach((prod) => {
    const entry = savedDay && savedDay.items ? savedDay.items[prod.id] : null;
    draftSalesItems[prod.id] = {
      qty: entry ? Number(entry.qty || 0) : 0,
      discount: entry ? Number(entry.discount || 0) : 0
    };
  });
}

salesDateInput.addEventListener("change", () => {
  loadDraftFromDayRecord(salesDateInput.value || todayIso);
  renderDailySalesSheet();
});

dailySalesSearchInput.addEventListener("input", () => {
  renderDailySalesSheet();
});

document.getElementById("clearSalesSearchBtn").addEventListener("click", () => {
  dailySalesSearchInput.value = "";
  renderDailySalesSheet();
});

function exportSalesRecordsToExcel(scopeLabel, records) {
  const orgName = workspace.organization.name || "Organization";
  const showFinance = canViewFinancials();
  const prodMap = Object.fromEntries(workspace.products.map((p) => [p.id, p]));

  const summaryHeader = showFinance
    ? ["Date", "Time Saved", "Recorded By", "Units Sold", "Discount (NGN)", "Revenue (NGN)", "Profit (NGN)"]
    : ["Date", "Time Saved", "Recorded By", "Units Sold"];

  const summaryRows = [
    [`${orgName} — Sales Summary (${scopeLabel})`],
    [`Exported on: ${todayIso}`],
    [],
    summaryHeader
  ];

  const detailHeader = showFinance
    ? ["Date", "Item Name", "Unit / Value", "Selling Price (NGN)", "Qty Sold", "Discount (NGN)", "Line Total (NGN)", "Line Profit (NGN)"]
    : ["Date", "Item Name", "Unit / Value", "Selling Price (NGN)", "Qty Sold"];

  const detailRows = [
    [`${orgName} — Itemized Sales Breakdown (${scopeLabel})`],
    [],
    detailHeader
  ];

  let totalUnits = 0;
  let totalDiscount = 0;
  let totalRev = 0;
  let totalProf = 0;

  records.forEach((rec) => {
    totalUnits += Number(rec.totalUnits || 0);
    totalDiscount += Number(rec.totalDiscount || 0);
    totalRev += Number(rec.totalRevenue || 0);
    totalProf += Number(rec.totalProfit || 0);

    if (showFinance) {
      summaryRows.push([
        rec.date,
        rec.savedTime || "—",
        rec.recordedBy || "Staff",
        Number(rec.totalUnits || 0),
        Number(rec.totalDiscount || 0),
        Number(rec.totalRevenue || 0),
        Number(rec.totalProfit || 0)
      ]);
    } else {
      summaryRows.push([
        rec.date,
        rec.savedTime || "—",
        rec.recordedBy || "Staff",
        Number(rec.totalUnits || 0)
      ]);
    }

    if (rec.items) {
      Object.entries(rec.items).forEach(([pid, valObj]) => {
        const prod = prodMap[pid];
        const qty = typeof valObj === "object" ? Number(valObj.qty || 0) : Number(valObj || 0);
        const disc = typeof valObj === "object" ? Number(valObj.discount || 0) : 0;
        if (qty <= 0 && disc <= 0) return;
        const unitPrice = prod ? Number(prod.sellingPrice || 0) : 0;
        const costPrice = prod ? Number(prod.costPrice || 0) : 0;
        const lineNet = Math.max(0, qty * unitPrice - disc);
        const lineProf = lineNet - qty * costPrice;

        if (showFinance) {
          detailRows.push([
            rec.date,
            prod ? prod.name : pid,
            prod ? (prod.unitType || prod.sku || "pcs") : "pcs",
            unitPrice,
            qty,
            disc,
            lineNet,
            lineProf
          ]);
        } else {
          detailRows.push([
            rec.date,
            prod ? prod.name : pid,
            prod ? (prod.unitType || prod.sku || "pcs") : "pcs",
            unitPrice,
            qty
          ]);
        }
      });
    }
  });

  summaryRows.push([]);
  if (showFinance) {
    summaryRows.push(["TOTAL", "", "", totalUnits, totalDiscount, totalRev, totalProf]);
  } else {
    summaryRows.push(["TOTAL", "", "", totalUnits]);
  }

  downloadExcelWorkbook(`${orgName}_Sales_${scopeLabel}_${todayIso}`, [
    { name: "Daily Sales Summary", rows: summaryRows },
    { name: "Itemized Sales", rows: detailRows }
  ]);
}

document.getElementById("downloadSalesExcelBtn").addEventListener("click", () => {
  const dateStr = salesDateInput.value || todayIso;
  const selectedMonth = dateStr.slice(0, 7);
  const monthRecords = Object.values(workspace.dailySalesByDate)
    .filter((r) => r.date.startsWith(selectedMonth) && r.totalUnits > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  exportSalesRecordsToExcel(`Month_${selectedMonth}`, monthRecords);
});

document.getElementById("downloadAllSalesHistoryExcelBtn").addEventListener("click", () => {
  const allRecords = Object.values(workspace.dailySalesByDate)
    .filter((r) => r.totalUnits > 0)
    .sort((a, b) => b.date.localeCompare(a.date));
  exportSalesRecordsToExcel("All_Saved_Sales", allRecords);
});

function deductFromPurchasesFIFO(itemName, qtyDelta) {
  if (qtyDelta === 0) return;
  const key = itemName.trim().toLowerCase();
  const matching = workspace.purchases.filter((p) => p.itemName.trim().toLowerCase() === key);

  if (qtyDelta > 0) {
    let remainingToDeduct = qtyDelta;
    for (let i = matching.length - 1; i >= 0 && remainingToDeduct > 0; i--) {
      const pur = matching[i];
      const curRem = Number(pur.remainingToStock ?? pur.quantity ?? 0);
      const take = Math.min(curRem, remainingToDeduct);
      pur.remainingToStock = curRem - take;
      remainingToDeduct -= take;
    }
  } else {
    let remainingToRestore = Math.abs(qtyDelta);
    for (let i = 0; i < matching.length && remainingToRestore > 0; i++) {
      const pur = matching[i];
      const curRem = Number(pur.remainingToStock ?? pur.quantity ?? 0);
      const room = Math.max(0, Number(pur.quantity || 0) - curRem);
      const putBack = Math.min(room, remainingToRestore);
      pur.remainingToStock = curRem + putBack;
      remainingToRestore -= putBack;
    }
  }
}

function renderDailySalesSheet() {
  const dateStr = salesDateInput.value || todayIso;
  salesDateDisplay.textContent = dateStr;
  document.querySelectorAll(".sales-date-label").forEach((el) => (el.textContent = dateStr));

  if (Object.keys(draftSalesItems).length === 0 && workspace.products.length > 0) {
    loadDraftFromDayRecord(dateStr);
  }

  const savedDay = getDayRecord(dateStr);
  const badge = document.getElementById("salesDayStatusBadge");
  if (savedDay) {
    badge.textContent = `Saved Sales for ${dateStr}${savedDay.savedTime ? ` (${savedDay.savedTime})` : ""}`;
    badge.className = "role-pill status-synced";
  } else {
    badge.textContent = "New Day Entry (Starts at 0)";
    badge.className = "role-pill status-pending";
  }

  const query = dailySalesSearchInput.value.trim().toLowerCase();
  const filteredProducts = query
    ? workspace.products.filter(
        (p) =>
          p.name.toLowerCase().includes(query) ||
          (p.unitType || p.sku || "").toLowerCase().includes(query)
      )
    : workspace.products;

  const tbody = document.getElementById("dailySalesTableBody");
  const allowDiscount = canGiveDiscount();
  const showFinance = canViewFinancials();
  tbody.innerHTML = "";

  if (filteredProducts.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:#64748b;">${
      workspace.products.length === 0
        ? "No products recorded in Purchase Records yet."
        : "No matching items found for your search."
    }</td></tr>`;
    recalculateDailySheetTotals();
    return;
  }

  filteredProducts.forEach((prod) => {
    const savedEntry = savedDay && savedDay.items ? savedDay.items[prod.id] : null;
    const prevQty = savedEntry ? Number(savedEntry.qty || 0) : 0;

    if (!draftSalesItems[prod.id]) {
      draftSalesItems[prod.id] = {
        qty: prevQty,
        discount: savedEntry ? Number(savedEntry.discount || 0) : 0
      };
    }

    const curQty = Number(draftSalesItems[prod.id].qty || 0);
    const curDisc = Number(draftSalesItems[prod.id].discount || 0);

    const balBF = prod.quantity + prevQty;
    const isOutOfStock = balBF <= 0;
    const colorClass = getPurchaseStockColorClass(balBF, prod.minLevel, prod.reorderLevel, prod.maxLevel);

    const balAfterSale = Math.max(0, balBF - curQty);
    const grossLine = curQty * prod.sellingPrice;
    const lineTotal = Math.max(0, grossLine - curDisc);
    const lineProfit = lineTotal - curQty * prod.costPrice;
    const unitLabel = prod.unitType || prod.sku || "pcs";

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>
        <strong>${escapeHtml(prod.name)}</strong><br/>
        <small class="muted">${escapeHtml(unitLabel)}${isOutOfStock ? " • OUT OF STOCK" : ""}</small>
      </td>
      <td class="num">${formatNaira(prod.sellingPrice)}</td>
      <td class="num">
        <span class="stock-badge ${colorClass}" id="bal-bf-${prod.id}" data-bal-bf="${balBF}">
          ${isOutOfStock ? "0 (Out)" : balBF}
        </span>
      </td>
      <td class="num">
        <input
          type="number"
          class="qty-sale-input"
          min="0"
          max="${balBF}"
          step="1"
          value="${curQty}"
          data-product-id="${prod.id}"
          ${isOutOfStock ? "disabled" : ""}
        />
      </td>
      <td class="num">
        <span class="stock-badge ${getPurchaseStockColorClass(balAfterSale, prod.minLevel, prod.reorderLevel, prod.maxLevel)}" id="bal-after-${prod.id}">
          ${balAfterSale}
        </span>
      </td>
      <td class="num">
        <input
          type="number"
          class="discount-sale-input"
          min="0"
          step="0.01"
          value="${curDisc}"
          data-disc-id="${prod.id}"
          ${allowDiscount && !isOutOfStock ? "" : "disabled"}
        />
      </td>
      <td class="num" id="line-total-${prod.id}"><strong>${formatNaira(lineTotal)}</strong></td>
      <td class="num ${showFinance ? "" : "hidden"}" id="line-profit-${prod.id}" style="color:#059669;">
        ${formatNaira(lineProfit)}
      </td>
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
      const balBFEl = document.getElementById(`bal-bf-${prodId}`);
      const balBF = parseInt(balBFEl.dataset.balBf, 10) || 0;

      let qty = parseInt(qtyInput.value, 10);
      if (isNaN(qty) || qty < 0) qty = 0;
      if (qty > balBF) {
        qty = balBF;
        qtyInput.value = qty;
      }

      const maxLineGross = qty * prod.sellingPrice;
      let disc = parseFloat(discInput.value) || 0;
      if (disc < 0) disc = 0;
      if (disc > maxLineGross) {
        disc = maxLineGross;
        discInput.value = disc.toFixed(2);
      }

      draftSalesItems[prodId] = { qty, discount: disc };

      const balAfter = balBF - qty;
      const netLine = Math.max(0, maxLineGross - disc);
      const lineProf = netLine - qty * prod.costPrice;

      const afterEl = document.getElementById(`bal-after-${prodId}`);
      afterEl.textContent = balAfter;
      afterEl.className = `stock-badge ${getPurchaseStockColorClass(balAfter, prod.minLevel, prod.reorderLevel, prod.maxLevel)}`;

      document.getElementById(`line-total-${prodId}`).innerHTML = `<strong>${formatNaira(netLine)}</strong>`;
      const profEl = document.getElementById(`line-profit-${prodId}`);
      if (profEl) profEl.textContent = formatNaira(lineProf);

      recalculateDailySheetTotals();
    });
  });

  recalculateDailySheetTotals();
  renderSalesHistoryLog();
}

function recalculateDailySheetTotals() {
  let totalUnits = 0;
  let totalDiscount = 0;
  let grandTotal = 0;
  let grossProfit = 0;

  workspace.products.forEach((prod) => {
    const entry = draftSalesItems[prod.id] || { qty: 0, discount: 0 };
    const qty = Math.max(0, Number(entry.qty || 0));
    const disc = Math.max(0, Number(entry.discount || 0));
    const netLine = Math.max(0, qty * prod.sellingPrice - disc);

    totalUnits += qty;
    totalDiscount += disc;
    grandTotal += netLine;
    grossProfit += netLine - qty * prod.costPrice;
  });

  document.getElementById("liveTotalUnitsSold").textContent = totalUnits;
  document.getElementById("liveSheetUnitsBadge").textContent = totalUnits;
  document.getElementById("footerTotalDiscount").textContent = formatNaira(totalDiscount);
  document.getElementById("footerGrandTotal").textContent = formatNaira(grandTotal);
  document.getElementById("footerGrossProfit").textContent = formatNaira(grossProfit);
  document.getElementById("liveSheetGrandTotal").textContent = formatNaira(grandTotal);
  document.getElementById("liveSheetGrossProfit").textContent = formatNaira(grossProfit);

  const selectedMonth = (salesDateInput.value || todayIso).slice(0, 7);
  const monthlyRev = Object.values(workspace.dailySalesByDate)
    .filter((r) => r.date.startsWith(selectedMonth))
    .reduce((sum, r) => sum + (r.totalRevenue || 0), 0);
  document.getElementById("monthlySalesTotal").textContent = formatNaira(monthlyRev);
}

document.getElementById("submitDailySalesBtn").addEventListener("click", async () => {
  const dateStr = salesDateInput.value || todayIso;
  const prevRec = getDayRecord(dateStr);
  const member = getLoggedInMember();
  const savedTime = getCurrentTimeLabel();

  const itemsMap = {};
  let totalUnits = 0;
  let totalDiscount = 0;
  let totalRevenue = 0;
  let totalProfit = 0;

  workspace.products.forEach((prod) => {
    const oldQty = prevRec && prevRec.items && prevRec.items[prod.id] ? Number(prevRec.items[prod.id].qty || 0) : 0;
    const draft = draftSalesItems[prod.id] || { qty: 0, discount: 0 };
    const newQty = Math.max(0, Number(draft.qty || 0));
    const disc = Math.max(0, Number(draft.discount || 0));

    const delta = newQty - oldQty;
    deductFromPurchasesFIFO(prod.name, delta);

    const netLine = Math.max(0, newQty * prod.sellingPrice - disc);
    if (newQty > 0 || disc > 0) {
      itemsMap[prod.id] = { qty: newQty, discount: disc };
    }

    totalUnits += newQty;
    totalDiscount += disc;
    totalRevenue += netLine;
    totalProfit += netLine - newQty * prod.costPrice;
  });

  workspace.dailySalesByDate[getDayKey(dateStr)] = {
    date: dateStr,
    savedTime,
    recordedBy: member ? `${member.name} (${getEffectiveRoles().join(" + ")})` : "Staff",
    items: itemsMap,
    totalUnits,
    totalDiscount,
    totalRevenue,
    totalProfit
  };

  syncPurchasesToProductsAndServices();
  await pushWorkspaceToCloud();
  loadDraftFromDayRecord(dateStr);
  renderPurchaseTable();
  renderDailySalesSheet();
  renderDashboard();
  showToast("salesToast", `Saved & synced sales sheet for ${dateStr} at ${savedTime}.`);
});

function renderSalesHistoryLog() {
  const tbody = document.getElementById("salesHistoryTableBody");
  const showFinance = canViewFinancials();
  const list = Object.values(workspace.dailySalesByDate)
    .filter((r) => r.totalUnits > 0)
    .sort((a, b) => b.date.localeCompare(a.date));

  tbody.innerHTML = list.length === 0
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
// 8. PAYMENTS TAB (MULTI-ITEM), RECEIPT (A4 & THERMAL) & INVOICE GENERATOR
// ==========================================
const subTabPaymentBtn = document.getElementById("subTabPaymentBtn");
const subTabInvoiceBtn = document.getElementById("subTabInvoiceBtn");
const paymentSubPanel = document.getElementById("paymentSubPanel");
const invoiceSubPanel = document.getElementById("invoiceSubPanel");

subTabPaymentBtn.addEventListener("click", () => {
  subTabPaymentBtn.classList.add("active");
  subTabInvoiceBtn.classList.remove("active");
  paymentSubPanel.classList.remove("hidden");
  invoiceSubPanel.classList.add("hidden");
});

subTabInvoiceBtn.addEventListener("click", () => {
  subTabInvoiceBtn.classList.add("active");
  subTabPaymentBtn.classList.remove("active");
  invoiceSubPanel.classList.remove("hidden");
  paymentSubPanel.classList.add("hidden");
  populateInvoiceServiceSelect();
  renderInvoicesHistory();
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
    opt.value = srv.id;
    opt.dataset.name = srv.name;
    opt.dataset.sellingPrice = String(price);
    opt.textContent = `${srv.name} — ${formatNaira(price)}`;
    payServiceSelect.appendChild(opt);
  });
  if (currentVal && workspace.services.some((s) => s.id === currentVal)) {
    payServiceSelect.value = currentVal;
  }
  document.getElementById("payServiceHint").textContent = workspace.services.length > 0
    ? `${workspace.services.length} item(s) available from Purchase Records.`
    : "No items in Purchase Records yet. Record a purchase to populate Services Rendered.";
}

payServiceSelect.addEventListener("change", () => {
  const selectedOpt = payServiceSelect.options[payServiceSelect.selectedIndex];
  const price = selectedOpt ? parseFloat(selectedOpt.dataset.sellingPrice || "0") : 0;
  payItemUnitPriceInput.value = price > 0 ? price.toFixed(2) : "";
});

function renderSelectedPaymentItems() {
  const tbody = document.getElementById("selectedPaymentItemsBody");
  if (currentPaymentCart.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#64748b;">No items added yet. Pick an item above and click "+ Add Item".</td></tr>`;
    payAmountInput.value = "";
    return;
  }

  let total = 0;
  tbody.innerHTML = currentPaymentCart.map((item, idx) => {
    const lineTotal = item.qty * item.sellingPrice;
    total += lineTotal;
    return `
      <tr>
        <td><strong>${escapeHtml(item.name)}</strong></td>
        <td class="num">${item.qty}</td>
        <td class="num">${formatNaira(item.sellingPrice)}</td>
        <td class="num"><strong>${formatNaira(lineTotal)}</strong></td>
        <td><button type="button" class="btn-danger-sm" data-remove-pay-idx="${idx}">Remove</button></td>
      </tr>
    `;
  }).join("");

  payAmountInput.value = total.toFixed(2);

  tbody.querySelectorAll("[data-remove-pay-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = parseInt(btn.dataset.removePayIdx, 10);
      currentPaymentCart.splice(idx, 1);
      renderSelectedPaymentItems();
    });
  });
}

document.getElementById("addPaymentItemBtn").addEventListener("click", () => {
  const selectedOpt = payServiceSelect.options[payServiceSelect.selectedIndex];
  if (!selectedOpt || !selectedOpt.value) {
    showToast("paymentToast", "Select an item first before adding.", true);
    return;
  }

  const name = selectedOpt.dataset.name || selectedOpt.textContent;
  const qty = Math.max(1, parseInt(payItemQtyInput.value, 10) || 1);
  const sellingPrice = Math.max(0, parseFloat(payItemUnitPriceInput.value) || parseFloat(selectedOpt.dataset.sellingPrice || "0"));

  const existing = currentPaymentCart.find((i) => i.serviceId === selectedOpt.value && i.sellingPrice === sellingPrice);
  if (existing) {
    existing.qty += qty;
  } else {
    currentPaymentCart.push({
      serviceId: selectedOpt.value,
      name,
      qty,
      sellingPrice
    });
  }

  payServiceSelect.value = "";
  payItemQtyInput.value = 1;
  payItemUnitPriceInput.value = "";
  renderSelectedPaymentItems();
});

const paymentConfirmModal = document.getElementById("paymentConfirmModal");
const paymentConfirmSummaryBox = document.getElementById("paymentConfirmSummaryBox");

document.getElementById("paymentEntryForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const dateOfService = payDateInput.value || todayIso;
  const customerName = document.getElementById("payCustomerName").value.trim();

  if (currentPaymentCart.length === 0 && payServiceSelect.value) {
    const selectedOpt = payServiceSelect.options[payServiceSelect.selectedIndex];
    const name = selectedOpt.dataset.name || selectedOpt.textContent;
    const qty = Math.max(1, parseInt(payItemQtyInput.value, 10) || 1);
    const sellingPrice = Math.max(0, parseFloat(payItemUnitPriceInput.value) || parseFloat(selectedOpt.dataset.sellingPrice || "0"));
    currentPaymentCart.push({
      serviceId: selectedOpt.value,
      name,
      qty,
      sellingPrice
    });
    renderSelectedPaymentItems();
  }

  const amount = Math.max(0, parseFloat(payAmountInput.value) || 0);
  const modeOfPayment = document.getElementById("payMode").value;
  const statusOfPayment = document.getElementById("payStatus").value;

  if (!customerName || currentPaymentCart.length === 0 || amount <= 0) {
    showToast("paymentToast", "Enter customer name, add at least one item, and verify amount.", true);
    return;
  }

  const member = getLoggedInMember();
  const summaryLabel = currentPaymentCart.map((i) => `${i.name} (x${i.qty})`).join(", ");

  pendingPaymentDraft = {
    id: "pay_" + Date.now(),
    receiptNo: "RCP-" + String(Date.now()).slice(-6),
    date: dateOfService,
    customerName,
    items: currentPaymentCart.map((i) => ({ ...i })),
    serviceName: summaryLabel,
    amount,
    modeOfPayment,
    statusOfPayment,
    recordedBy: member ? member.name : "Staff"
  };

  const itemsListHtml = pendingPaymentDraft.items
    .map((i) => `<li>${escapeHtml(i.name)} — ${i.qty} x ${formatNaira(i.sellingPrice)} = <strong>${formatNaira(i.qty * i.sellingPrice)}</strong></li>`)
    .join("");

  paymentConfirmSummaryBox.innerHTML = `
    <div><strong>Date of Service:</strong> ${escapeHtml(pendingPaymentDraft.date)}</div>
    <div><strong>Customer:</strong> ${escapeHtml(pendingPaymentDraft.customerName)}</div>
    <div><strong>Items / Services (${pendingPaymentDraft.items.length}):</strong></div>
    <ul style="margin: 4px 0 6px 18px;">${itemsListHtml}</ul>
    <div><strong>Total Amount:</strong> ${formatNaira(pendingPaymentDraft.amount)}</div>
    <div><strong>Mode of Payment:</strong> ${escapeHtml(pendingPaymentDraft.modeOfPayment)}</div>
    <div><strong>Status:</strong> ${escapeHtml(pendingPaymentDraft.statusOfPayment)}</div>
  `;
  paymentConfirmModal.classList.remove("hidden");
});

document.getElementById("cancelPaymentConfirmBtn").addEventListener("click", () => {
  pendingPaymentDraft = null;
  paymentConfirmModal.classList.add("hidden");
});

document.getElementById("confirmProcessPaymentBtn").addEventListener("click", async () => {
  if (!pendingPaymentDraft) return;
  const finalized = { ...pendingPaymentDraft };
  pendingPaymentDraft = null;
  paymentConfirmModal.classList.add("hidden");

  workspace.payments.unshift(finalized);
  paymentSummaryDateInput.value = finalized.date;

  await pushWorkspaceToCloud();
  document.getElementById("paymentEntryForm").reset();
  payDateInput.value = todayIso;
  payItemQtyInput.value = 1;
  currentPaymentCart = [];
  renderSelectedPaymentItems();
  renderPaymentsSummary();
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
  tbody.innerHTML = dayPayments.length === 0
    ? `<tr><td colspan="7" style="text-align:center;color:#64748b;">No payments processed for ${escapeHtml(targetDate)} yet.</td></tr>`
    : dayPayments.map((p) => {
        const itemsDisplay = Array.isArray(p.items) && p.items.length > 0
          ? p.items.map((i) => `${i.name} (x${i.qty})`).join(", ")
          : p.serviceName;
        return `
          <tr>
            <td>${escapeHtml(p.date)}</td>
            <td><strong>${escapeHtml(p.customerName)}</strong></td>
            <td>${escapeHtml(itemsDisplay)}</td>
            <td class="num finance-restricted ${showFinance ? "" : "hidden"}"><strong>${formatNaira(p.amount)}</strong></td>
            <td>${escapeHtml(p.modeOfPayment)}</td>
            <td><span class="role-pill ${p.statusOfPayment === "Full" ? "status-synced" : "status-pending"}">${escapeHtml(p.statusOfPayment)}</span></td>
            <td><button type="button" class="btn-edit-sm" data-print-receipt="${p.id}">Print Receipt</button></td>
          </tr>
        `;
      }).join("");

  tbody.querySelectorAll("[data-print-receipt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const payment = workspace.payments.find((item) => item.id === btn.dataset.printReceipt);
      if (payment) {
        openReceiptPrintModal(payment);
      }
    });
  });
}

// ---------- RECEIPT BUILDERS (A4 PORTRAIT & THERMAL ROLL PAPER) ----------
function buildSingleReceiptCopyHtml(payment, copyTitle) {
  const orgName = workspace.organization.name || "Organization";
  const customLogo = workspace.organization.logoDataUrl;
  const logoHtml = customLogo
    ? `<img src="${customLogo}" class="receipt-logo-img" alt="${escapeHtml(orgName)} Logo" />`
    : `<div class="receipt-logo-img" style="display:flex;align-items:center;justify-content:center;font-weight:800;font-size:12px;">SV</div>`;

  const itemsList = Array.isArray(payment.items) && payment.items.length > 0
    ? payment.items
    : [{ name: payment.serviceName || "Service", qty: 1, sellingPrice: payment.amount }];

  const itemRowsHtml = itemsList.map((item) => {
    const unitP = Number(item.sellingPrice ?? item.unitPrice ?? 0);
    return `
      <tr>
        <td>${escapeHtml(item.name)}</td>
        <td class="num">${item.qty}</td>
        <td class="num">${formatNaira(unitP)}</td>
        <td class="num"><strong>${formatNaira(item.qty * unitP)}</strong></td>
      </tr>
    `;
  }).join("");

  return `
    <div class="receipt-copy-pane">
      <div>
        <div class="receipt-copy-header-top">
          <span class="receipt-copy-label">${escapeHtml(copyTitle)}</span>
          <span class="receipt-meta-small"><strong>Receipt No:</strong> ${escapeHtml(payment.receiptNo || payment.id)}</span>
        </div>

        <div class="receipt-header-row">
          <div class="receipt-brand-left">
            ${logoHtml}
            <div>
              <div class="receipt-org-name">${escapeHtml(orgName)}</div>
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
              <th>Item / Service</th>
              <th class="num">Qty</th>
              <th class="num">Selling Price (₦)</th>
              <th class="num">Amount (₦)</th>
            </tr>
          </thead>
          <tbody>
            ${itemRowsHtml}
          </tbody>
        </table>

        <div class="receipt-rows">
          <div class="receipt-line-item">
            <span><strong>Total Amount Paid:</strong></span>
            <span><strong>${formatNaira(payment.amount)}</strong></span>
          </div>
          <div class="receipt-line-item">
            <span><strong>Mode of Payment:</strong></span>
            <span>${escapeHtml(payment.modeOfPayment)}</span>
          </div>
          <div class="receipt-line-item">
            <span><strong>Payment Status:</strong></span>
            <span>${escapeHtml(payment.statusOfPayment)}</span>
          </div>
        </div>
      </div>

      <div class="receipt-footer-bw">
        <span>Processed by: ${escapeHtml(payment.recordedBy || "Staff")}</span>
        <span>${escapeHtml(copyTitle)}</span>
      </div>
    </div>
  `;
}

function buildThermalReceiptHtml(payment) {
  const orgName = workspace.organization.name || "Organization";
  const orgEmail = workspace.organization.email || "";
  const customLogo = workspace.organization.logoDataUrl;
  const logoHtml = customLogo
    ? `<img src="${customLogo}" class="thermal-logo-img" alt="${escapeHtml(orgName)} Logo" />`
    : "";

  const itemsList = Array.isArray(payment.items) && payment.items.length > 0
    ? payment.items
    : [{ name: payment.serviceName || "Service", qty: 1, sellingPrice: payment.amount }];

  const subtotal = itemsList.reduce((sum, item) => {
    const unitP = Number(item.sellingPrice ?? item.unitPrice ?? 0);
    return sum + Number(item.qty || 1) * unitP;
  }, 0);

  const itemRowsHtml = itemsList.map((item) => {
    const unitP = Number(item.sellingPrice ?? item.unitPrice ?? 0);
    const lineAmt = Number(item.qty || 1) * unitP;
    return `
      <tr>
        <td>${escapeHtml(item.name)}<br/><small>@ ${formatNaira(unitP)}</small></td>
        <td class="num">${item.qty}</td>
        <td class="num"><strong>${formatNaira(lineAmt)}</strong></td>
      </tr>
    `;
  }).join("");

  return `
    <div class="thermal-header">
      ${logoHtml}
      <div class="thermal-org-title">${escapeHtml(orgName)}</div>
      ${orgEmail ? `<div class="thermal-sub-line">${escapeHtml(orgEmail)}</div>` : ""}
      <div class="thermal-sub-line"><strong>PAYMENT RECEIPT</strong></div>
    </div>

    <div class="thermal-meta-block">
      <div><strong>Receipt No:</strong> ${escapeHtml(payment.receiptNo || payment.id)}</div>
      <div><strong>Date:</strong> ${escapeHtml(payment.date)}</div>
      <div><strong>Customer:</strong> ${escapeHtml(payment.customerName)}</div>
      <div><strong>Payment Mode:</strong> ${escapeHtml(payment.modeOfPayment)}</div>
      <div><strong>Status:</strong> ${escapeHtml(payment.statusOfPayment)}</div>
    </div>

    <table class="thermal-table">
      <thead>
        <tr>
          <th>Item / Price</th>
          <th class="num">Qty</th>
          <th class="num">Amount</th>
        </tr>
      </thead>
      <tbody>
        ${itemRowsHtml}
      </tbody>
    </table>

    <div class="thermal-totals-block">
      <div class="thermal-total-row">
        <span>Items Subtotal:</span>
        <span>${formatNaira(subtotal)}</span>
      </div>
      <div class="thermal-total-row thermal-total-grand">
        <span>TOTAL PAID:</span>
        <span>${formatNaira(payment.amount)}</span>
      </div>
    </div>

    <div class="thermal-footer">
      <div>Issued by: ${escapeHtml(payment.recordedBy || "Staff")}</div>
      <div>Thank you for your patronage!</div>
    </div>
  `;
}

const receiptPrintModal = document.getElementById("receiptPrintModal");
const receiptSheetContainer = document.getElementById("receiptSheetContainer");
const receiptPaperFormatSelect = document.getElementById("receiptPaperFormatSelect");
const receiptPreviewHeaderLabel = document.getElementById("receiptPreviewHeaderLabel");

function renderActiveReceiptPreview() {
  if (!activeReceiptForPrint) return;
  const format = receiptPaperFormatSelect.value;

  if (format === "thermal") {
    receiptSheetContainer.className = "receipt-thermal-roll";
    receiptPreviewHeaderLabel.textContent = "Receipt Preview (Thermal Roll Paper — 80mm)";
    receiptSheetContainer.innerHTML = buildThermalReceiptHtml(activeReceiptForPrint);
  } else {
    receiptSheetContainer.className = "receipt-a4-portrait";
    receiptPreviewHeaderLabel.textContent = "Receipt Preview (A4 Portrait — 2 Copies)";
    receiptSheetContainer.innerHTML = `
      ${buildSingleReceiptCopyHtml(activeReceiptForPrint, "Customer Copy")}
      <div class="receipt-dashed-divider" aria-hidden="true"></div>
      ${buildSingleReceiptCopyHtml(activeReceiptForPrint, "Company's Copy")}
    `;
  }
}

receiptPaperFormatSelect.addEventListener("change", renderActiveReceiptPreview);

function openReceiptPrintModal(payment) {
  activeReceiptForPrint = payment;
  renderActiveReceiptPreview();
  receiptPrintModal.classList.remove("hidden");
}

document.getElementById("closeReceiptModalBtn").addEventListener("click", () => {
  receiptPrintModal.classList.add("hidden");
});

document.getElementById("printReceiptNowBtn").addEventListener("click", () => {
  window.print();
});

// ---------- INVOICE GENERATOR (LINKED TO SERVICES RENDERED) ----------
const invDateInput = document.getElementById("invDate");
const invDueDateInput = document.getElementById("invDueDate");
const invServiceSelect = document.getElementById("invServiceSelect");
const invItemQtyInput = document.getElementById("invItemQtyInput");
const invItemUnitPriceInput = document.getElementById("invItemUnitPriceInput");

invDateInput.value = todayIso;
invDueDateInput.value = todayIso;

function populateInvoiceServiceSelect() {
  const currentVal = invServiceSelect.value;
  invServiceSelect.innerHTML = `<option value="">-- Select an item from Services Rendered --</option>`;
  workspace.services.forEach((srv) => {
    const price = Number(srv.sellingPrice ?? srv.defaultAmount ?? 0);
    const opt = document.createElement("option");
    opt.value = srv.id;
    opt.dataset.name = srv.name;
    opt.dataset.sellingPrice = String(price);
    opt.textContent = `${srv.name} — ${formatNaira(price)}`;
    invServiceSelect.appendChild(opt);
  });
  if (currentVal && workspace.services.some((s) => s.id === currentVal)) {
    invServiceSelect.value = currentVal;
  }
  document.getElementById("invServiceHint").textContent = workspace.services.length > 0
    ? `${workspace.services.length} service/item(s) linked from Purchase Records.`
    : "No items in Services Rendered yet. Record items in Purchase Records first.";
}

invServiceSelect.addEventListener("change", () => {
  const selectedOpt = invServiceSelect.options[invServiceSelect.selectedIndex];
  const price = selectedOpt ? parseFloat(selectedOpt.dataset.sellingPrice || "0") : 0;
  invItemUnitPriceInput.value = price > 0 ? price.toFixed(2) : "";
});

function renderSelectedInvoiceItems() {
  const tbody = document.getElementById("selectedInvoiceItemsBody");
  const totalLabel = document.getElementById("invoiceDraftTotalLabel");

  if (currentInvoiceCart.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#64748b;">No invoice items added yet. Pick an item above and click "+ Add Item".</td></tr>`;
    totalLabel.textContent = formatNaira(0);
    return;
  }

  let total = 0;
  tbody.innerHTML = currentInvoiceCart.map((item, idx) => {
    const lineTotal = item.qty * item.sellingPrice;
    total += lineTotal;
    return `
      <tr>
        <td><strong>${escapeHtml(item.name)}</strong></td>
        <td class="num">${item.qty}</td>
        <td class="num">${formatNaira(item.sellingPrice)}</td>
        <td class="num"><strong>${formatNaira(lineTotal)}</strong></td>
        <td><button type="button" class="btn-danger-sm" data-remove-inv-idx="${idx}">Remove</button></td>
      </tr>
    `;
  }).join("");

  totalLabel.textContent = formatNaira(total);

  tbody.querySelectorAll("[data-remove-inv-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = parseInt(btn.dataset.removeInvIdx, 10);
      currentInvoiceCart.splice(idx, 1);
      renderSelectedInvoiceItems();
    });
  });
}

document.getElementById("addInvoiceItemBtn").addEventListener("click", () => {
  const selectedOpt = invServiceSelect.options[invServiceSelect.selectedIndex];
  if (!selectedOpt || !selectedOpt.value) {
    showToast("invoiceToast", "Select an item from Services Rendered first.", true);
    return;
  }

  const name = selectedOpt.dataset.name || selectedOpt.textContent;
  const qty = Math.max(1, parseInt(invItemQtyInput.value, 10) || 1);
  const sellingPrice = Math.max(0, parseFloat(invItemUnitPriceInput.value) || parseFloat(selectedOpt.dataset.sellingPrice || "0"));

  const existing = currentInvoiceCart.find((i) => i.serviceId === selectedOpt.value && i.sellingPrice === sellingPrice);
  if (existing) {
    existing.qty += qty;
  } else {
    currentInvoiceCart.push({
      serviceId: selectedOpt.value,
      name,
      qty,
      sellingPrice
    });
  }

  invServiceSelect.value = "";
  invItemQtyInput.value = 1;
  invItemUnitPriceInput.value = "";
  renderSelectedInvoiceItems();
});

document.getElementById("invoiceEntryForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const invDate = invDateInput.value || todayIso;
  const dueDate = invDueDateInput.value || invDate;
  const customerName = document.getElementById("invCustomerName").value.trim();
  const customerContact = document.getElementById("invCustomerContact").value.trim();
  const notes = document.getElementById("invNotes").value.trim();

  if (currentInvoiceCart.length === 0 && invServiceSelect.value) {
    const selectedOpt = invServiceSelect.options[invServiceSelect.selectedIndex];
    const name = selectedOpt.dataset.name || selectedOpt.textContent;
    const qty = Math.max(1, parseInt(invItemQtyInput.value, 10) || 1);
    const sellingPrice = Math.max(0, parseFloat(invItemUnitPriceInput.value) || parseFloat(selectedOpt.dataset.sellingPrice || "0"));
    currentInvoiceCart.push({
      serviceId: selectedOpt.value,
      name,
      qty,
      sellingPrice
    });
    renderSelectedInvoiceItems();
  }

  if (!customerName || currentInvoiceCart.length === 0) {
    showToast("invoiceToast", "Enter customer name and add at least one item from Services Rendered.", true);
    return;
  }

  const totalAmount = currentInvoiceCart.reduce((sum, i) => sum + i.qty * i.sellingPrice, 0);
  const member = getLoggedInMember();

  const invoiceObj = {
    id: "inv_" + Date.now(),
    invoiceNo: "INV-" + String(Date.now()).slice(-6),
    date: invDate,
    dueDate,
    customerName,
    customerContact,
    items: currentInvoiceCart.map((i) => ({ ...i })),
    totalAmount,
    notes,
    issuedByName: member ? member.name : "Authorized Staff",
    issuedByEmail: member ? member.email : ""
  };

  workspace.invoices.unshift(invoiceObj);
  await pushWorkspaceToCloud();

  document.getElementById("invoiceEntryForm").reset();
  invDateInput.value = todayIso;
  invDueDateInput.value = todayIso;
  invItemQtyInput.value = 1;
  currentInvoiceCart = [];
  renderSelectedInvoiceItems();
  renderInvoicesHistory();
  openInvoicePrintModal(invoiceObj);
  showToast("invoiceToast", `Invoice ${invoiceObj.invoiceNo} generated for ${customerName}.`);
});

function renderInvoicesHistory() {
  const tbody = document.getElementById("invoicesHistoryTableBody");
  if (!tbody) return;

  tbody.innerHTML = workspace.invoices.length === 0
    ? `<tr><td colspan="8" style="text-align:center;color:#64748b;">No invoices generated yet.</td></tr>`
    : workspace.invoices.map((inv) => {
        const itemsSummary = (inv.items || []).map((i) => `${i.name} (x${i.qty})`).join(", ");
        return `
          <tr>
            <td><strong>${escapeHtml(inv.invoiceNo)}</strong></td>
            <td>${escapeHtml(inv.date)}</td>
            <td>${escapeHtml(inv.dueDate)}</td>
            <td><strong>${escapeHtml(inv.customerName)}</strong></td>
            <td>${escapeHtml(itemsSummary)}</td>
            <td class="num"><strong>${formatNaira(inv.totalAmount)}</strong></td>
            <td>${escapeHtml(inv.issuedByName)}</td>
            <td><button type="button" class="btn-edit-sm" data-view-invoice="${inv.id}">View / Print</button></td>
          </tr>
        `;
      }).join("");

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
  const customLogo = workspace.organization.logoDataUrl;

  const logoHtml = customLogo
    ? `<img src="${customLogo}" class="invoice-logo-img" alt="${escapeHtml(orgName)} Logo" />`
    : `<svg class="invoice-logo-img" viewBox="0 0 120 120" aria-label="Sales View Logo">
         <circle cx="60" cy="60" r="55" fill="#ffffff" stroke="#1d5bbf" stroke-width="5" />
         <circle cx="60" cy="60" r="49" fill="none" stroke="#0d9488" stroke-width="3" />
         <path d="M56 34 C41 34 33 41 33 50 C33 60 44 63 54 66 C62 68 65 71 65 76 C65 81 59 85 50 85 C42 85 36 82 32 78 L27 86 C32 91 40 94 50 94 C66 94 75 86 75 75 C75 64 64 60 54 57 C46 55 43 52 43 49 C43 45 48 42 56 42 C61 42 65 44 69 46 L73 38 C68 35 62 34 56 34 Z" fill="#1d5bbf" />
         <path d="M62 35 L77 92 L87 92 L101 35 L91 35 L82 77 L72 35 Z" fill="#0d9488" />
       </svg>`;

  const itemRowsHtml = (invoice.items || []).map((item, index) => {
    const unitP = Number(item.sellingPrice || 0);
    const lineTotal = Number(item.qty || 1) * unitP;
    return `
      <tr>
        <td>${index + 1}</td>
        <td><strong>${escapeHtml(item.name)}</strong></td>
        <td class="num">${item.qty}</td>
        <td class="num">${formatNaira(unitP)}</td>
        <td class="num"><strong>${formatNaira(lineTotal)}</strong></td>
      </tr>
    `;
  }).join("");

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
          <div class="invoice-org-sub"><strong>Invoice No:</strong> ${escapeHtml(invoice.invoiceNo)}</div>
        </div>
      </div>

      <div class="invoice-meta-grid">
        <div>
          <div style="font-size:0.75rem;text-transform:uppercase;color:#64748b;font-weight:700;">Billed To</div>
          <div style="font-size:1.05rem;font-weight:700;color:#0f172a;">${escapeHtml(invoice.customerName)}</div>
          ${invoice.customerContact ? `<div>${escapeHtml(invoice.customerContact)}</div>` : ""}
        </div>
        <div style="text-align:right;">
          <div><strong>Invoice Date:</strong> ${escapeHtml(invoice.date)}</div>
          <div><strong>Due Date:</strong> ${escapeHtml(invoice.dueDate)}</div>
          <div><strong>Currency:</strong> Nigerian Naira (₦)</div>
        </div>
      </div>

      <table class="invoice-items-table">
        <thead>
          <tr>
            <th style="width:45px;">#</th>
            <th>Item / Service Description</th>
            <th class="num">Qty</th>
            <th class="num">Unit Price (₦)</th>
            <th class="num">Amount (₦)</th>
          </tr>
        </thead>
        <tbody>
          ${itemRowsHtml}
        </tbody>
      </table>

      <div class="invoice-totals-box">
        <div class="invoice-total-line">
          <span>Subtotal:</span>
          <span>${formatNaira(invoice.totalAmount)}</span>
        </div>
        <div class="invoice-total-line invoice-total-grand">
          <span>TOTAL DUE:</span>
          <span>${formatNaira(invoice.totalAmount)}</span>
        </div>
      </div>

      ${
        invoice.notes
          ? `<div class="invoice-notes-box"><strong>Notes / Terms:</strong> ${escapeHtml(invoice.notes)}</div>`
          : ""
      }
    </div>

    <div class="invoice-signature-footer">
      <div class="signature-block">
        <div class="signature-line"></div>
        <div class="signature-issuer-name">${escapeHtml(invoice.issuedByName)}</div>
        <div class="signature-issuer-role">Authorized Signature • Generated by ${escapeHtml(orgName)}</div>
      </div>
      <div style="text-align:right;font-size:0.8rem;color:#64748b;">
        <div>Thank you for your business!</div>
      </div>
    </div>
  `;

  invoicePrintModal.classList.remove("hidden");
}

document.getElementById("closeInvoiceModalBtn").addEventListener("click", () => {
  invoicePrintModal.classList.add("hidden");
});

document.getElementById("printInvoiceNowBtn").addEventListener("click", () => {
  window.print();
});

// ==========================================
// 9. EXPENSES TAB (RECORD & EDIT FOR ALL, INCLUDING SALESMAN)
// ==========================================
const editingExpenseIdInput = document.getElementById("editingExpenseId");
const expenseFormTitle = document.getElementById("expenseFormTitle");
const saveExpenseSubmitBtn = document.getElementById("saveExpenseSubmitBtn");
const cancelExpenseEditBtn = document.getElementById("cancelExpenseEditBtn");

document.getElementById("expDate").value = todayIso;

function resetExpenseForm() {
  editingExpenseIdInput.value = "";
  expenseFormTitle.textContent = "Record Expense";
  saveExpenseSubmitBtn.textContent = "Save Expense";
  cancelExpenseEditBtn.classList.add("hidden");
  document.getElementById("expenseForm").reset();
  document.getElementById("expDate").value = todayIso;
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
    if (existing) {
      existing.date = date;
      existing.category = category;
      existing.amount = amount;
      existing.paymentMethod = paymentMethod;
      existing.description = description;
      existing.reference = reference;
    }
    await pushWorkspaceToCloud();
    resetExpenseForm();
    renderExpensesTable();
    renderDashboard();
    showToast("expenseToast", `Updated expense (${formatNaira(amount)}).`);
  } else {
    workspace.expenses.unshift({
      id: "exp_" + Date.now(),
      date,
      category,
      amount,
      paymentMethod,
      description,
      reference
    });
    await pushWorkspaceToCloud();
    resetExpenseForm();
    renderExpensesTable();
    renderDashboard();
    showToast("expenseToast", `Recorded expense of ${formatNaira(amount)}.`);
  }
});

function renderExpensesTable() {
  const tbody = document.getElementById("expensesTableBody");
  const showFinance = canViewFinancials();
  const isSA = hasEffectiveRole("Super Admin");

  const totalExp = workspace.expenses.reduce((sum, e) => sum + (e.amount || 0), 0);
  document.getElementById("expensesTabTotal").textContent = formatNaira(totalExp);

  tbody.innerHTML = workspace.expenses.length === 0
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
          <td class="super-admin-col ${isSA ? "" : "hidden"}">
            <button type="button" class="btn-danger-sm" data-del-exp="${exp.id}">Delete</button>
          </td>
        </tr>
      `).join("");

  tbody.querySelectorAll("[data-edit-exp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const exp = workspace.expenses.find((e) => e.id === btn.dataset.editExp);
      if (!exp) return;
      editingExpenseIdInput.value = exp.id;
      document.getElementById("expDate").value = exp.date;
      document.getElementById("expCategory").value = exp.category;
      document.getElementById("expAmount").value = exp.amount;
      document.getElementById("expPaymentMethod").value = exp.paymentMethod;
      document.getElementById("expDescription").value = exp.description;
      document.getElementById("expReference").value = exp.reference || "";
      expenseFormTitle.textContent = "Edit Expense";
      saveExpenseSubmitBtn.textContent = "Update Expense";
      cancelExpenseEditBtn.classList.remove("hidden");
      document.getElementById("expenseFormCard").scrollIntoView({ behavior: "smooth" });
    });
  });

  if (isSA) {
    tbody.querySelectorAll("[data-del-exp]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        workspace.expenses = workspace.expenses.filter((e) => e.id !== btn.dataset.delExp);
        await pushWorkspaceToCloud();
        renderExpensesTable();
        renderDashboard();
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
  const date = document.getElementById("credDate").value || todayIso;
  const customer = document.getElementById("credCustomer").value.trim();
  const channel = document.getElementById("credChannel").value;
  const type = document.getElementById("credType").value;
  const totalOrder = Math.max(0, parseFloat(document.getElementById("credTotalOrder").value) || 0);
  const amountPaid = Math.max(0, parseFloat(document.getElementById("credAmountPaid").value) || 0);
  const notes = document.getElementById("credNotes").value.trim();

  if (!customer) return;

  workspace.creditEntries.unshift({
    id: "cred_" + Date.now(),
    date,
    customer,
    channel,
    type,
    totalOrder,
    amountPaid,
    balanceDue: Math.max(0, totalOrder - amountPaid),
    notes
  });

  await pushWorkspaceToCloud();
  formRef.reset();
  document.getElementById("credDate").value = todayIso;
  renderCreditSummary();
  showToast("creditToast", `Saved ${type} entry for ${customer}.`);
});

function renderCreditSummary() {
  const showFinance = canViewFinancials();
  const totalPaid = workspace.creditEntries.reduce((s, c) => s + (c.amountPaid || 0), 0);
  const totalBal = workspace.creditEntries.reduce((s, c) => s + (c.balanceDue || 0), 0);

  document.getElementById("creditTotalPaidKpi").textContent = formatNaira(totalPaid);
  document.getElementById("creditTotalBalanceKpi").textContent = formatNaira(totalBal);

  const tbody = document.getElementById("creditSummaryTableBody");
  tbody.innerHTML = workspace.creditEntries.length === 0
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
          <td>
            ${
              entry.balanceDue > 0
                ? `<button type="button" class="btn-edit-sm" data-pay-credit="${entry.id}">+ Add Payment</button>`
                : `<span class="muted">Cleared</span>`
            }
          </td>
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
      await pushWorkspaceToCloud();
      renderCreditSummary();
    });
  });
}

// ==========================================
// 11. DASHBOARD (2026–2050, TOP 10 & FINANCIAL STATEMENT EXCEL DOWNLOAD)
// ==========================================
const dashboardYearSelect = document.getElementById("dashboardYearSelect");
const topSellingPeriodSelect = document.getElementById("topSellingPeriodSelect");
const topRevenuePeriodSelect = document.getElementById("topRevenuePeriodSelect");
const financialStatementPeriodSelect = document.getElementById("financialStatementPeriodSelect");

function populateYearSelector() {
  dashboardYearSelect.innerHTML = "";
  for (let yr = 2026; yr <= 2050; yr++) {
    const opt = document.createElement("option");
    opt.value = String(yr);
    opt.textContent = String(yr);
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
    if (period === "weekly") {
      const diff = (refDate - d) / (1000 * 60 * 60 * 24);
      return diff >= 0 && diff <= 7;
    }
    if (period === "monthly") {
      return d.getFullYear() === refDate.getFullYear() && d.getMonth() === refDate.getMonth();
    }
    if (period === "quarterly") {
      return d.getFullYear() === refDate.getFullYear() && Math.floor(d.getMonth() / 3) === Math.floor(refDate.getMonth() / 3);
    }
    if (period === "half-yearly") {
      return d.getFullYear() === refDate.getFullYear() && Math.floor(d.getMonth() / 6) === Math.floor(refDate.getMonth() / 6);
    }
    return d.getFullYear() === year;
  });
}

document.getElementById("downloadFinancialExcelBtn").addEventListener("click", () => {
  if (!canViewFinancials()) return;

  const period = financialStatementPeriodSelect.value;
  const year = parseInt(dashboardYearSelect.value || "2026", 10);
  const refDate = new Date((salesDateInput.value || todayIso) + "T00:00:00");
  const orgName = workspace.organization.name || "Organization";

  const allSales = Object.values(workspace.dailySalesByDate);
  const periodSales = filterRecordsByPeriod(allSales, period, year, refDate)
    .sort((a, b) => a.date.localeCompare(b.date));
  const periodExpenses = filterRecordsByPeriod(workspace.expenses, period, year, refDate)
    .sort((a, b) => a.date.localeCompare(b.date));

  let totalUnits = 0;
  let totalDiscount = 0;
  let totalRevenue = 0;
  let totalGrossProfit = 0;

  periodSales.forEach((rec) => {
    totalUnits += Number(rec.totalUnits || 0);
    totalDiscount += Number(rec.totalDiscount || 0);
    totalRevenue += Number(rec.totalRevenue || 0);
    totalGrossProfit += Number(rec.totalProfit || 0);
  });

  const totalCOGS = Math.max(0, totalRevenue - totalGrossProfit);
  const totalExpenses = periodExpenses.reduce((s, e) => s + Number(e.amount || 0), 0);
  const netProfit = totalGrossProfit - totalExpenses;

  const periodLabelMap = {
    weekly: `Weekly (Ending ${salesDateInput.value || todayIso})`,
    monthly: `Monthly (${MONTH_NAMES[refDate.getMonth()]} ${refDate.getFullYear()})`,
    quarterly: `Quarterly (Q${Math.floor(refDate.getMonth() / 3) + 1} ${refDate.getFullYear()})`,
    "half-yearly": `Half-Yearly (H${Math.floor(refDate.getMonth() / 6) + 1} ${refDate.getFullYear()})`,
    yearly: `Yearly (${year})`
  };
  const readablePeriod = periodLabelMap[period] || period;

  const statementSheetRows = [
    [`${orgName} — FINANCIAL STATEMENT`],
    [`Reporting Period: ${readablePeriod}`],
    [`Generated Date: ${todayIso}`],
    [],
    ["Line Item", "Amount / Value (NGN)"],
    ["Total Units Sold", totalUnits],
    ["Total Discounts Given (NGN)", totalDiscount],
    ["Net Sales Revenue (NGN)", totalRevenue],
    ["Cost of Goods Sold (COGS) (NGN)", totalCOGS],
    ["Gross Profit (NGN)", totalGrossProfit],
    ["Total Operating Expenses (NGN)", totalExpenses],
    ["NET PROFIT / (LOSS) (NGN)", netProfit]
  ];

  const salesSheetRows = [
    [`${orgName} — Sales Record (${readablePeriod})`],
    [],
    ["Date", "Recorded By", "Units Sold", "Discount (NGN)", "Revenue (NGN)", "Gross Profit (NGN)"]
  ];
  periodSales.forEach((s) => {
    salesSheetRows.push([
      s.date,
      s.recordedBy || "Staff",
      Number(s.totalUnits || 0),
      Number(s.totalDiscount || 0),
      Number(s.totalRevenue || 0),
      Number(s.totalProfit || 0)
    ]);
  });
  salesSheetRows.push([]);
  salesSheetRows.push(["TOTAL", "", totalUnits, totalDiscount, totalRevenue, totalGrossProfit]);

  const expenseSheetRows = [
    [`${orgName} — Expenses Breakdown (${readablePeriod})`],
    [],
    ["Date", "Category", "Description", "Payment Method", "Reference", "Amount (NGN)"]
  ];
  periodExpenses.forEach((e) => {
    expenseSheetRows.push([
      e.date,
      e.category,
      e.description,
      e.paymentMethod,
      e.reference || "—",
      Number(e.amount || 0)
    ]);
  });
  expenseSheetRows.push([]);
  expenseSheetRows.push(["TOTAL EXPENSES", "", "", "", "", totalExpenses]);

  downloadExcelWorkbook(`${orgName}_Financial_Statement_${period}_${todayIso}`, [
    { name: "Financial Statement", rows: statementSheetRows },
    { name: "Sales Record", rows: salesSheetRows },
    { name: "Expenses Breakdown", rows: expenseSheetRows }
  ]);
});

function aggregateItemStats(records, prodMap) {
  const stats = {};
  records.forEach((rec) => {
    if (!rec.items) return;
    Object.entries(rec.items).forEach(([pid, valObj]) => {
      const prod = prodMap[pid];
      if (!prod) return;
      const qty = typeof valObj === "object" ? Number(valObj.qty || 0) : Number(valObj || 0);
      const disc = typeof valObj === "object" ? Number(valObj.discount || 0) : 0;
      const rev = Math.max(0, qty * prod.sellingPrice - disc);
      if (!stats[pid]) stats[pid] = { name: prod.name, units: 0, revenue: 0 };
      stats[pid].units += qty;
      stats[pid].revenue += rev;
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

  let yrUnits = 0;
  let yrRevenue = 0;
  let yrExp = 0;
  let yrNetProfit = 0;

  for (let m = 0; m < 12; m++) {
    const prefix = `${year}-${String(m + 1).padStart(2, "0")}`;
    const mSales = yearSales.filter((r) => r.date.startsWith(prefix));
    const mExpList = yearExpenses.filter((e) => e.date.startsWith(prefix));

    let mUnits = 0;
    let mRev = 0;
    let mGrossProfit = 0;
    const itemCounts = {};

    mSales.forEach((rec) => {
      mUnits += rec.totalUnits || 0;
      mRev += rec.totalRevenue || 0;
      mGrossProfit += rec.totalProfit || 0;
      if (rec.items) {
        Object.entries(rec.items).forEach(([pid, valObj]) => {
          const q = typeof valObj === "object" ? Number(valObj.qty || 0) : Number(valObj || 0);
          itemCounts[pid] = (itemCounts[pid] || 0) + q;
        });
      }
    });

    const mExp = mExpList.reduce((s, e) => s + (e.amount || 0), 0);
    const mNetProfit = mGrossProfit - mExp;

    yrUnits += mUnits;
    yrRevenue += mRev;
    yrExp += mExp;
    yrNetProfit += mNetProfit;

    let topLabel = "—";
    const sorted = Object.entries(itemCounts).sort((a, b) => b[1] - a[1]);
    if (sorted.length > 0 && sorted[0][1] > 0) {
      const pName = prodMap[sorted[0][0]] ? prodMap[sorted[0][0]].name : "Item";
      topLabel = `${pName} (${sorted[0][1]})`;
    }

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${MONTH_NAMES[m]}</strong></td>
      <td class="num">${mUnits}</td>
      <td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(mRev)}</td>
      <td class="num finance-restricted ${showFinance ? "" : "hidden"}" style="color:#dc2626;">${formatNaira(mExp)}</td>
      <td class="num finance-restricted ${showFinance ? "" : "hidden"}" style="color:${mNetProfit >= 0 ? "#059669" : "#dc2626"};"><strong>${formatNaira(mNetProfit)}</strong></td>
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
  const sellingPeriod = topSellingPeriodSelect.value;
  const revenuePeriod = topRevenuePeriodSelect.value;
  const year = parseInt(dashboardYearSelect.value || "2026", 10);
  const showFinance = canViewFinancials();
  const prodMap = Object.fromEntries(workspace.products.map((p) => [p.id, p]));
  const allRecs = Object.values(workspace.dailySalesByDate);
  const refDate = new Date((salesDateInput.value || todayIso) + "T00:00:00");

  const sellingRecs = filterRecordsByPeriod(allRecs, sellingPeriod, year, refDate);
  const sellingStats = aggregateItemStats(sellingRecs, prodMap);
  const topSelling = Object.values(sellingStats)
    .filter((i) => i.units > 0)
    .sort((a, b) => b.units - a.units)
    .slice(0, 10);

  document.getElementById("topSellingTableBody").innerHTML = topSelling.length === 0
    ? `<tr><td colspan="4" style="text-align:center;color:#64748b;">No sales for this period.</td></tr>`
    : topSelling.map((item, i) => `
        <tr>
          <td><strong>#${i + 1}</strong></td>
          <td>${escapeHtml(item.name)}</td>
          <td class="num"><strong>${item.units}</strong></td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(item.revenue)}</td>
        </tr>
      `).join("");

  const revenueRecs = filterRecordsByPeriod(allRecs, revenuePeriod, year, refDate);
  const revenueStats = aggregateItemStats(revenueRecs, prodMap);
  const topRevenue = Object.values(revenueStats)
    .filter((i) => i.revenue > 0)
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 10);

  document.getElementById("topRevenueTableBody").innerHTML = topRevenue.length === 0
    ? `<tr><td colspan="4" style="text-align:center;color:#64748b;">No money data for this period.</td></tr>`
    : topRevenue.map((item, i) => `
        <tr>
          <td><strong>#${i + 1}</strong></td>
          <td>${escapeHtml(item.name)}</td>
          <td class="num">${item.units}</td>
          <td class="num"><strong>${formatNaira(item.revenue)}</strong></td>
        </tr>
      `).join("");
}

// ==========================================
// 12. TEAM, SERVICES (AUTO-LINKED TO PURCHASE STOCK), DUAL ROLES & ORG SETTINGS
// ==========================================
const orgSettingsForm = document.getElementById("orgSettingsForm");
const orgLogoInput = document.getElementById("orgLogoInput");
const settingsLogoPreview = document.getElementById("settingsLogoPreview");
const settingsLogoPlaceholder = document.getElementById("settingsLogoPlaceholder");

function syncOrganizationUI() {
  applyWorkspaceTheme();
  document.getElementById("orgNameInput").value = workspace.organization.name;
  document.getElementById("orgEmailInput").value = workspace.organization.email;
  document.getElementById("sidebarOrgName").textContent = workspace.organization.name || "Organization";
  document.getElementById("sidebarOrgEmail").textContent = workspace.organization.email || "email@org.com";

  const defLogo = document.getElementById("sidebarDefaultLogo");
  const custLogo = document.getElementById("sidebarCustomLogo");

  if (workspace.organization.logoDataUrl) {
    custLogo.src = workspace.organization.logoDataUrl;
    custLogo.classList.remove("hidden");
    defLogo.classList.add("hidden");
    settingsLogoPreview.src = workspace.organization.logoDataUrl;
    settingsLogoPreview.classList.remove("hidden");
    settingsLogoPlaceholder.classList.add("hidden");
  } else {
    custLogo.classList.add("hidden");
    defLogo.classList.remove("hidden");
    settingsLogoPreview.classList.add("hidden");
    settingsLogoPlaceholder.classList.remove("hidden");
  }
}

orgLogoInput.addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    const dataUrl = reader.result;
    settingsLogoPreview.src = dataUrl;
    settingsLogoPreview.classList.remove("hidden");
    settingsLogoPlaceholder.classList.add("hidden");
    settingsLogoPreview.dataset.pendingLogo = dataUrl;
    const extractedTheme = await extractThemeFromImageDataUrl(dataUrl);
    settingsLogoPreview.dataset.pendingTheme = JSON.stringify(extractedTheme);
  };
  reader.readAsDataURL(file);
});

document.getElementById("clearCustomLogoBtn").addEventListener("click", async () => {
  if (!hasEffectiveRole("Super Admin")) return;
  delete settingsLogoPreview.dataset.pendingLogo;
  delete settingsLogoPreview.dataset.pendingTheme;
  workspace.organization.logoDataUrl = "";
  workspace.organization.theme = { ...DEFAULT_THEME };
  orgLogoInput.value = "";
  await pushWorkspaceToCloud();
  syncOrganizationUI();
  showToast("orgToast", "Reverted to default Sales View emblem & colors.");
});

orgSettingsForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!hasEffectiveRole("Super Admin")) return;
  workspace.organization.name = document.getElementById("orgNameInput").value.trim() || workspace.organization.name;
  workspace.organization.email = document.getElementById("orgEmailInput").value.trim().toLowerCase() || workspace.organization.email;
  if (settingsLogoPreview.dataset.pendingLogo) {
    workspace.organization.logoDataUrl = settingsLogoPreview.dataset.pendingLogo;
    if (settingsLogoPreview.dataset.pendingTheme) {
      workspace.organization.theme = JSON.parse(settingsLogoPreview.dataset.pendingTheme);
    } else {
      workspace.organization.theme = await extractThemeFromImageDataUrl(workspace.organization.logoDataUrl);
    }
    delete settingsLogoPreview.dataset.pendingLogo;
    delete settingsLogoPreview.dataset.pendingTheme;
  }
  await pushWorkspaceToCloud();
  syncOrganizationUI();
  showToast("orgToast", "Saved organization profile, logo & theme colors.");
});

function renderServicesTable() {
  const tbody = document.getElementById("servicesTableBody");

  tbody.innerHTML = workspace.services.length === 0
    ? `<tr><td colspan="3" style="text-align:center;color:#64748b;">No items in Purchase Records yet. Add items in Purchase Records to populate Services Rendered automatically.</td></tr>`
    : workspace.services.map((srv) => {
        const price = Number(srv.sellingPrice ?? srv.defaultAmount ?? 0);
        return `
          <tr>
            <td><strong>${escapeHtml(srv.name)}</strong></td>
            <td class="num">${formatNaira(price)}</td>
            <td><span class="role-pill status-synced">Purchase Records Stock</span></td>
          </tr>
        `;
      }).join("");
}

document.getElementById("teamMemberForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!hasEffectiveRole("Super Admin")) return;

  const formRef = e.currentTarget;
  const name = document.getElementById("memberName").value.trim();
  const email = document.getElementById("memberEmail").value.trim().toLowerCase();
  const checkedRoles = Array.from(formRef.querySelectorAll('input[name="memberRoles"]:checked')).map((cb) => cb.value);

  if (!name || !email) return;
  if (checkedRoles.length === 0) {
    showToast("teamToast", "Select at least one role responsibility.", true);
    return;
  }

  const newMember = {
    id: "usr_" + Date.now(),
    name,
    email,
    roles: checkedRoles,
    status: "Active"
  };

  workspace.teamMembers.push(newMember);
  recordKnownUserSession(workspace.organization.email, newMember);

  await pushWorkspaceToCloud();
  formRef.reset();
  renderTeamTable();
  showToast("teamToast", `Authorized ${email} with ${checkedRoles.join(" + ")}.`);
});

function renderTeamTable() {
  const tbody = document.getElementById("teamTableBody");
  const isSA = hasEffectiveRole("Super Admin");
  const allRoles = ["Super Admin", "Accountant", "Salesman"];

  tbody.innerHTML = workspace.teamMembers.map((m) => {
    const rolesHtml = isSA
      ? `<div class="inline-role-checks">${allRoles.map((r) => `
          <label class="inline-check-label">
            <input type="checkbox" data-uid="${m.id}" data-r="${r}" ${m.roles.includes(r) ? "checked" : ""} />
            <span>${r}</span>
          </label>
        `).join("")}</div>`
      : m.roles.map((r) => `<span class="role-pill">${escapeHtml(r)}</span>`).join(" ");

    return `
      <tr>
        <td><strong>${escapeHtml(m.name)}</strong></td>
        <td>${escapeHtml(m.email)}</td>
        <td>${rolesHtml}</td>
        <td>${escapeHtml(m.status)}</td>
        <td class="${isSA ? "" : "hidden"}">
          ${m.id === activeUserId ? `<span class="muted">Active</span>` : `<button type="button" class="btn-danger-sm" data-del-usr="${m.id}">Revoke</button>`}
        </td>
      </tr>
    `;
  }).join("");

  if (isSA) {
    tbody.querySelectorAll('input[type="checkbox"][data-uid]').forEach((cb) => {
      cb.addEventListener("change", async (e) => {
        const m = workspace.teamMembers.find((u) => u.id === e.target.dataset.uid);
        const r = e.target.dataset.r;
        if (!m) return;
        if (e.target.checked) {
          if (!m.roles.includes(r)) m.roles.push(r);
        } else {
          if (m.roles.length <= 1) {
            e.target.checked = true;
            showToast("teamToast", "At least one role must remain assigned.", true);
            return;
          }
          m.roles = m.roles.filter((x) => x !== r);
        }
        recordKnownUserSession(workspace.organization.email, m);
        await pushWorkspaceToCloud();
        applyRolePermissionsUI();
        renderDailySalesSheet();
        renderDashboard();
        showToast("teamToast", `Updated roles for ${m.name}: ${m.roles.join(" + ")}.`);
      });
    });

    tbody.querySelectorAll("[data-del-usr]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        workspace.teamMembers = workspace.teamMembers.filter((u) => u.id !== btn.dataset.delUsr);
        await pushWorkspaceToCloud();
        renderTeamTable();
      });
    });
  }
}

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
        if (cached) {
          workspace = cached;
        }
        activeUserId = sess.activeUserId || "";
        const fresh = await fetchWorkspaceFromCloud(sess.orgEmail);
        if (fresh) {
          workspace = fresh;
          saveLocalSession();
        }
      }
    }
  } catch (err) {
    console.warn("Initial cloud hydration check:", err);
  }

  syncAppGate();
}

initApp();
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
const reportPrintModal = document.getElementById("reportPrintModal");
const reportSheetContainer = document.getElementById("reportSheetContainer");
const reportPrintTitleLabel = document.getElementById("reportPrintTitleLabel");

function openReportPdfModal(title, subtitle, headers, rows, totalsCells = []) {
  const orgName = workspace.organization.name || "Organization";
  const orgEmail = workspace.organization.email || "";

  const headerHtml = headers
    .map((h) => `<th class="${h.num ? "num" : ""}">${escapeHtml(h.label)}</th>`)
    .join("");

  const bodyHtml = rows.length === 0
    ? `<tr><td colspan="${headers.length}" style="text-align:center;color:#64748b;">No records available for this report.</td></tr>`
    : rows
        .map(
          (row) => `
            <tr>
              ${row
                .map((cell, idx) => {
                  const isNum = Boolean(headers[idx]?.num);
                  return `<td class="${isNum ? "num" : ""}">${escapeHtml(cell)}</td>`;
                })
                .join("")}
            </tr>
          `
        )
        .join("");

  const footHtml = totalsCells.length > 0
    ? `<tfoot><tr class="summary-row">${totalsCells
        .map((cell, idx) => {
          const isNum = Boolean(headers[idx]?.num);
          return `<td class="${isNum ? "num" : ""}"><strong>${escapeHtml(cell)}</strong></td>`;
        })
        .join("")}</tr></tfoot>`
    : "";

  reportPrintTitleLabel.textContent = `${title} — PDF Preview`;
  reportSheetContainer.innerHTML = `
    <div class="report-pdf-header">
      <div>
        <div class="report-pdf-org">${escapeHtml(orgName)}</div>
        ${orgEmail ? `<div class="report-pdf-meta">${escapeHtml(orgEmail)}</div>` : ""}
      </div>
      <div style="text-align:right;">
        <div class="report-pdf-title">${escapeHtml(title)}</div>
        <div class="report-pdf-meta">${escapeHtml(subtitle)}</div>
      </div>
    </div>
    <table class="report-pdf-table">
      <thead><tr>${headerHtml}</tr></thead>
      <tbody>${bodyHtml}</tbody>
      ${footHtml}
    </table>
    <div class="report-pdf-footer">
      <span>Generated: ${todayIso}</span>
      <span>Sales View Cloud</span>
    </div>
  `;
  reportPrintModal.classList.remove("hidden");
}

document.getElementById("closeReportModalBtn").addEventListener("click", () => {
  reportPrintModal.classList.add("hidden");
});

document.getElementById("printReportNowBtn").addEventListener("click", () => {
  window.print();
});