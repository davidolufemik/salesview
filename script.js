// ==========================================
// 1. CLOUDFLARE WORKER + EMAILJS CONFIG
// ==========================================
const API_BASE_URL = "[https://salesview-api.davidolufemik.workers.dev](https://salesview-api.davidolufemik.workers.dev)";
const APPROVAL_EMAIL = "salesview31@gmail.com";

const EMAILJS_PUBLIC_KEY = "SuO--k8QzvcLgu_Yj";
const EMAILJS_SERVICE_ID = "service_y5mvw33";
const EMAILJS_VERIFY_TEMPLATE_ID = "template_jco2o8r";
const EMAILJS_ORDER_TEMPLATE_ID = "template_1nwb5a5";

if (window.emailjs && EMAILJS_PUBLIC_KEY) {
  emailjs.init({ publicKey: EMAILJS_PUBLIC_KEY });
}

const SESSION_KEY = "sales_view_d1_session_v2";
const DEVICE_ID_KEY = "sales_view_d1_device_id_v1";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

function getDeviceInfo() {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = "dev_" + Math.random().toString(36).slice(2, 10) + "_" + Date.now().toString(36);
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  const platform = navigator.platform || "Web";
  const ua = navigator.userAgent || "";
  let deviceName = "Browser Device";
  if (/iPhone/i.test(ua)) deviceName = "iPhone";
  else if (/iPad/i.test(ua)) deviceName = "iPad";
  else if (/Android/i.test(ua)) deviceName = "Android Device";
  else if (/Mac/i.test(ua)) deviceName = "Mac Laptop/Desktop";
  else if (/Win/i.test(ua)) deviceName = "Windows PC";
  return { deviceId: id, deviceName, platform };
}

function createEmptyWorkspace(orgEmail = "", orgName = "", orgId = "") {
  return {
    organization: {
      organization_id: orgId,
      name: orgName,
      email: orgEmail.trim().toLowerCase(),
      logoDataUrl: "",
      periodicVerifyDays: 7
    },
    purchases: [],
    products: [],
    dailySalesByDate: {},
    payments: [],
    invoices: [],
    services: [],
    customServices: [],
    expenses: [],
    creditEntries: [],
    teamMembers: []
  };
}

let currentUser = null;
let workspace = createEmptyWorkspace();
let registeredDevices = [];
let orderApprovals = [];
let rolePreviewOverride = "Full";
let pendingPaymentDraft = null;
let pendingSignUpPayload = null;
let pendingSignUpCode = "";
let currentPaymentCart = [];
let currentInvoiceCart = [];
let activeReceiptForPrint = null;
let salesSearchQuery = "";

function setCloudStatus(text, isError = false) {
  const el = document.getElementById("cloudSyncBadge");
  if (!el) return;
  el.textContent = text;
  el.style.color = isError ? "#f87171" : "#2dd4bf";
}

function saveLocalSession() {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ currentUser, rolePreviewOverride }));
}

async function apiRequest(path, method = "GET", body = null) {
  const opts = { method, headers: { "Content-Type": "application/json" } };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(`${API_BASE_URL}${path}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
function formatErrorMessage(err) {
  if (!err) return "Unknown error";
  if (typeof err === "string") return err;
  if (err.text) return `${err.status || ""} ${err.text}`.trim();
  if (err.message) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
async function sendEmailJsVerification(toEmail, username, code, purpose) {
  if (!window.emailjs) throw new Error("Email service unavailable.");
  await emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_VERIFY_TEMPLATE_ID, {
    to_email: toEmail,
    email: toEmail,
    name: username || "Sales View",
    username: username || "",
    code,
    purpose,
    message: `${purpose} code for ${username} (${toEmail}): ${code}`
  });
}

async function sendEmailJsOrderApproval({ orderId, requestedBy, summary, amount }) {
  if (!window.emailjs) return false;
  try {
    await emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_ORDER_TEMPLATE_ID, {
      to_email: APPROVAL_EMAIL,
      email: APPROVAL_EMAIL,
      name: requestedBy || "Staff",
      order_id: orderId,
      requested_by: requestedBy,
      summary,
      amount: formatNaira(amount),
      message: `Order ${orderId} from ${requestedBy} for ${formatNaira(amount)} — ${summary}`
    });
    return true;
  } catch (err) {
    console.warn("EmailJS order approval failed:", err);
    return false;
  }
}

async function pushWorkspaceToD1() {
  if (!currentUser?.orgId) return;
  setCloudStatus("Saving...");
  try {
    await apiRequest("/api/workspace", "PUT", { orgId: currentUser.orgId, workspace });
    setCloudStatus("D1 Synced");
  } catch (err) {
    console.error(err);
    setCloudStatus("Sync Error", true);
  }
}

async function refreshWorkspaceFromD1() {
  if (!currentUser?.orgId) return;
  setCloudStatus("Syncing...");
  try {
    const data = await apiRequest(`/api/workspace?orgId=${encodeURIComponent(currentUser.orgId)}`);
    if (data.workspace) {
      const prevLogo = workspace.organization?.logoDataUrl;
      workspace = { ...createEmptyWorkspace(), ...data.workspace };
      if (!workspace.organization?.logoDataUrl && prevLogo) {
        workspace.organization.logoDataUrl = prevLogo;
      }
    }
    registeredDevices = data.devices || [];
    orderApprovals = data.approvals || [];
    setCloudStatus("D1 Synced");
  } catch (err) {
    console.error(err);
    setCloudStatus("Sync Error", true);
  }
}

function formatNaira(amount) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(Number(amount) || 0);
}

function showToast(elementId, message, isError = false) {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.style.color = isError ? "#dc2626" : "#059669";
  el.textContent = message;
  setTimeout(() => { el.textContent = ""; }, 4500);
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
// PASSWORD SHOW/HIDE & PREVIEW
// ==========================================
document.querySelectorAll(".toggle-pw-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const input = document.getElementById(btn.dataset.target);
    if (!input) return;
    const isHidden = input.type === "password";
    input.type = isHidden ? "text" : "password";
    btn.textContent = isHidden ? "Hide" : "Show";
    if (btn.dataset.target === "regAdminPassword") updateRegPasswordPreview();
  });
});

function updateRegPasswordPreview() {
  const pwInput = document.getElementById("regAdminPassword");
  const previewEl = document.getElementById("regPasswordPreviewText");
  if (!pwInput || !previewEl) return;
  if (!pwInput.value) previewEl.textContent = "(empty)";
  else if (pwInput.type === "text") previewEl.textContent = pwInput.value;
  else previewEl.textContent = "•".repeat(pwInput.value.length) + " (click Show to view)";
}
document.getElementById("regAdminPassword").addEventListener("input", updateRegPasswordPreview);

// ==========================================
// AUTH & MANDATORY SIGN-UP VERIFICATION
// ==========================================
const authGateScreen = document.getElementById("authGateScreen");
const appShell = document.getElementById("appShell");
const modeSignInBtn = document.getElementById("modeSignInBtn");
const modeSignUpBtn = document.getElementById("modeSignUpBtn");
const modeActivateBtn = document.getElementById("modeActivateBtn");
const signInForm = document.getElementById("signInForm");
const signUpContainer = document.getElementById("signUpContainer");
const superAdminRegForm = document.getElementById("superAdminRegForm");
const signUpVerifyForm = document.getElementById("signUpVerifyForm");
const activateContainer = document.getElementById("activateContainer");
const forgotPwContainer = document.getElementById("forgotPwContainer");

function setAuthMode(mode) {
  modeSignInBtn.classList.toggle("active", mode === "signin");
  modeSignUpBtn.classList.toggle("active", mode === "signup");
  modeActivateBtn.classList.toggle("active", mode === "activate");
  signInForm.classList.toggle("hidden", mode !== "signin");
  signUpContainer.classList.toggle("hidden", mode !== "signup");
  activateContainer.classList.toggle("hidden", mode !== "activate");
  forgotPwContainer.classList.add("hidden");
  document.getElementById("authTitle").textContent = {
    signin: "Sign In to Sales View",
    signup: "Super Admin Sign Up",
    activate: "Activate Assigned Staff Account"
  }[mode] || "Sales View";
}

modeSignInBtn.addEventListener("click", () => setAuthMode("signin"));
modeSignUpBtn.addEventListener("click", () => setAuthMode("signup"));
modeActivateBtn.addEventListener("click", () => setAuthMode("activate"));
errEl.textContent = `Could not send verification email to ${email}: ${formatErrorMessage(err)}`;
superAdminRegForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("regError");
  errEl.classList.add("hidden");

  const orgName = document.getElementById("regOrgName").value.trim();
  const orgEmail = document.getElementById("regOrgEmail").value.trim().toLowerCase();
  const username = document.getElementById("regUsername").value.trim();
  const email = document.getElementById("regAdminEmail").value.trim().toLowerCase();
  const password = document.getElementById("regAdminPassword").value;
  const confirm = document.getElementById("regAdminPasswordConfirm").value;

  if (password !== confirm) {
    errEl.textContent = "Passwords do not match.";
    errEl.classList.remove("hidden");
    return;
  }

  const dev = getDeviceInfo();
  const btn = document.getElementById("sendSignUpBtn");
  btn.disabled = true;
  btn.textContent = "Sending verification code...";

  try {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await sendEmailJsVerification(email, username, code, "Super Admin Email Verification");
    pendingSignUpPayload = { orgName, orgEmail, username, email, password, ...dev };
    pendingSignUpCode = code;

    superAdminRegForm.classList.add("hidden");
    signUpVerifyForm.classList.remove("hidden");
    document.getElementById("signUpVerifyNotice").textContent =
      `A 6-digit verification code was sent to ${email}. Enter it below to complete registration.`;
  } catch (err) {
    errEl.textContent = `Could not send verification email to ${email}: ${err.message || err}`;
    errEl.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "Send Verification Code to Email";
  }
});

document.getElementById("resendSignUpCodeBtn").addEventListener("click", async () => {
  if (!pendingSignUpPayload) return;
  const errEl = document.getElementById("signUpVerifyError");
  errEl.classList.add("hidden");
  try {
    pendingSignUpCode = String(Math.floor(100000 + Math.random() * 900000));
    await sendEmailJsVerification(
      pendingSignUpPayload.email,
      pendingSignUpPayload.username,
      pendingSignUpCode,
      "Super Admin Email Verification"
    );
    document.getElementById("signUpVerifyNotice").textContent =
      `New code sent to ${pendingSignUpPayload.email}.`;
  } catch (err) {
    errEl.textContent = err.message || "Failed to resend code.";
    errEl.classList.remove("hidden");
  }
});

document.getElementById("cancelSignUpVerifyBtn").addEventListener("click", () => {
  pendingSignUpCode = "";
  signUpVerifyForm.classList.add("hidden");
  superAdminRegForm.classList.remove("hidden");
});

signUpVerifyForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("signUpVerifyError");
  errEl.classList.add("hidden");
  const enteredCode = document.getElementById("signUpVerifyCode").value.trim();

  if (!pendingSignUpPayload || enteredCode !== pendingSignUpCode) {
    errEl.textContent = "Invalid verification code. Check your email and try again.";
    errEl.classList.remove("hidden");
    return;
  }

  const btn = document.getElementById("confirmSignUpVerifyBtn");
  btn.disabled = true;
  btn.textContent = "Creating account...";

  try {
    const data = await apiRequest("/api/auth/signup", "POST", pendingSignUpPayload);
    pendingSignUpPayload = null;
    pendingSignUpCode = "";
    signUpVerifyForm.reset();
    signUpVerifyForm.classList.add("hidden");
    superAdminRegForm.reset();
    superAdminRegForm.classList.remove("hidden");

    currentUser = data.user;
    workspace = { ...createEmptyWorkspace(), ...(data.workspace || {}) };
    rolePreviewOverride = "Full";
    saveLocalSession();
    await refreshWorkspaceFromD1();
    syncAppGate();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "Verify & Create Account";
  }
});

// Forgot Password
document.getElementById("openForgotPwBtn").addEventListener("click", () => {
  signInForm.classList.add("hidden");
  forgotPwContainer.classList.remove("hidden");
  document.getElementById("forgotPwResetForm").classList.add("hidden");
});
document.getElementById("cancelForgotPwBtn").addEventListener("click", () => {
  forgotPwContainer.classList.add("hidden");
  signInForm.classList.remove("hidden");
});
document.getElementById("forgotPwRequestForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("forgotError");
  errEl.classList.add("hidden");
  const email = document.getElementById("forgotEmail").value.trim().toLowerCase();
  try {
    const res = await apiRequest("/api/auth/forgot-password", "POST", { email });
    await sendEmailJsVerification(res.email, res.username, res.resetCode, "Password Reset");
    document.getElementById("forgotPwResetForm").classList.remove("hidden");
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove("hidden");
  }
});
document.getElementById("forgotPwResetForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("resetError");
  errEl.classList.add("hidden");
  const email = document.getElementById("forgotEmail").value.trim().toLowerCase();
  const code = document.getElementById("resetCodeInput").value.trim();
  const newPassword = document.getElementById("newResetPassword").value;
  try {
    await apiRequest("/api/auth/reset-password", "POST", { email, code, newPassword });
    forgotPwContainer.classList.add("hidden");
    signInForm.classList.remove("hidden");
    document.getElementById("signInIdentifier").value = email;
    document.getElementById("signInPassword").value = newPassword;
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove("hidden");
  }
});

// Sign In
signInForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("signInError");
  errEl.classList.add("hidden");
  const identifier = document.getElementById("signInIdentifier").value.trim();
  const password = document.getElementById("signInPassword").value;
  const dev = getDeviceInfo();
  const btn = document.getElementById("signInSubmitBtn");
  btn.disabled = true;
  btn.textContent = "Signing in...";
  try {
    const data = await apiRequest("/api/auth/login", "POST", { identifier, password, ...dev });
    currentUser = data.user;
    workspace = { ...createEmptyWorkspace(), ...(data.workspace || {}) };
    registeredDevices = data.devices || [];
    rolePreviewOverride = "Full";
    saveLocalSession();
    await refreshWorkspaceFromD1();
    syncAppGate();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "Sign In";
  }
});

// Staff Activate
document.getElementById("staffActivateForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("actError");
  errEl.classList.add("hidden");
  const email = document.getElementById("actEmail").value.trim().toLowerCase();
  const username = document.getElementById("actUsername").value.trim();
  const password = document.getElementById("actPassword").value;
  const dev = getDeviceInfo();
  const btn = document.getElementById("activateSubmitBtn");
  btn.disabled = true;
  btn.textContent = "Activating...";
  try {
    const data = await apiRequest("/api/auth/staff-activate", "POST", { email, username, password, ...dev });
    currentUser = data.user;
    workspace = { ...createEmptyWorkspace(), ...(data.workspace || {}) };
    rolePreviewOverride = "Full";
    saveLocalSession();
    await refreshWorkspaceFromD1();
    syncAppGate();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "Activate & Sign In";
  }
});

function syncAppGate() {
  if (currentUser && currentUser.orgId) {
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
  currentUser = null;
  workspace = createEmptyWorkspace();
  rolePreviewOverride = "Full";
  saveLocalSession();
  closeMobileDrawer();
  syncAppGate();
}
document.getElementById("logoutSwitchUserBtn").addEventListener("click", handleSignOut);
document.getElementById("mobileSignOutBtn").addEventListener("click", handleSignOut);
document.getElementById("refreshCloudBtn").addEventListener("click", async () => {
  await refreshWorkspaceFromD1();
  refreshAllViews();
});

// ==========================================
// ROLES & NAVIGATION
// ==========================================
function isActualSuperAdmin() { return Boolean(currentUser?.roles?.includes("Super Admin")); }
function getEffectiveRoles() {
  if (!currentUser) return [];
  const actual = currentUser.roles || [];
  if (actual.includes("Super Admin") && rolePreviewOverride !== "Full") return [rolePreviewOverride];
  return actual;
}
function hasEffectiveRole(r) { return getEffectiveRoles().includes(r); }
function isPureSalesman() {
  const r = getEffectiveRoles();
  return r.includes("Salesman") && !r.includes("Super Admin") && !r.includes("Accountant");
}
function canViewFinancials() { return hasEffectiveRole("Super Admin") || hasEffectiveRole("Accountant"); }
function canGiveDiscount() { return hasEffectiveRole("Super Admin") || hasEffectiveRole("Accountant"); }

const sidebar = document.getElementById("sidebar");
const sidebarBackdrop = document.getElementById("sidebarBackdrop");
function closeMobileDrawer() { sidebar.classList.remove("open"); sidebarBackdrop.classList.add("hidden"); }
document.getElementById("mobileMenuToggle").addEventListener("click", () => {
  sidebar.classList.toggle("open");
  sidebarBackdrop.classList.toggle("hidden", !sidebar.classList.contains("open"));
});
sidebarBackdrop.addEventListener("click", closeMobileDrawer);

document.getElementById("copyOrgEmailBtn").addEventListener("click", async () => {
  const email = workspace.organization?.email;
  if (!email) return;
  try { await navigator.clipboard.writeText(email); } catch {}
  document.getElementById("copyEmailStatus").textContent = "Copied!";
  setTimeout(() => { document.getElementById("copyEmailStatus").textContent = "Copy"; }, 1800);
});

function activateTab(tabName) {
  document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  const navBtn = document.querySelector(`.nav-btn[data-tab="${tabName}"]`);
  const panel = document.getElementById(`tab-${tabName}`);
  if (navBtn && !navBtn.classList.contains("hidden") && panel) {
    navBtn.classList.add("active");
    panel.classList.add("active");
  }
}
document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => { if (!btn.classList.contains("hidden")) { activateTab(btn.dataset.tab); closeMobileDrawer(); } });
});

const activeRoleSelect = document.getElementById("activeRoleSelect");
activeRoleSelect.addEventListener("change", (e) => {
  if (!isActualSuperAdmin()) return;
  rolePreviewOverride = e.target.value;
  saveLocalSession();
  refreshAllViews();
});

function applyRolePermissionsUI() {
  if (!currentUser) return;
  document.getElementById("sidebarUserName").textContent = currentUser.username;
  document.getElementById("sidebarUserEmail").textContent = currentUser.email;
  document.getElementById("mobileOrgLabel").textContent = `${workspace.organization?.name || "Sales View"} • ${currentUser.username}`;
  document.getElementById("sidebarUserRoles").innerHTML = (currentUser.roles || []).map((r) => `<span class="sidebar-role-chip">${escapeHtml(r)}</span>`).join("");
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

  let firstVisible = null;
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    const ok = allowedTabs.has(btn.dataset.tab);
    btn.classList.toggle("hidden", !ok);
    if (ok && !firstVisible) firstVisible = btn.dataset.tab;
  });
  const curPanel = document.querySelector(".tab-panel.active");
  const curTab = curPanel ? curPanel.id.replace("tab-", "") : "";
  if (!allowedTabs.has(curTab) && firstVisible) activateTab(firstVisible);

  document.querySelectorAll(".finance-restricted").forEach((el) => el.classList.toggle("hidden", !showFinance));
  document.querySelectorAll(".super-admin-col").forEach((el) => el.classList.toggle("hidden", !isSA));
  document.getElementById("servicesSetupCard").classList.toggle("hidden", !isSA);
}

// ==========================================
// LOGO UPLOAD (COMPRESSED + NO RE-LOGIN LOOP)
// ==========================================
let pendingLogoDataUrl = null;

function readCompressedLogo(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const maxSide = 220;
        const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/png", 0.85));
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function applyLogoBranding() {
  const logoUrl = workspace.organization?.logoDataUrl || "";
  const sideImg = document.getElementById("sidebarCustomLogo");
  const sideSvg = document.getElementById("sidebarDefaultLogo");
  const prevImg = document.getElementById("settingsLogoPreview");
  const prevPlaceholder = document.getElementById("settingsLogoPlaceholder");
  if (logoUrl) {
    sideImg.src = logoUrl;
    sideImg.classList.remove("hidden");
    sideSvg.classList.add("hidden");
    prevImg.src = logoUrl;
    prevImg.classList.remove("hidden");
    prevPlaceholder.classList.add("hidden");
  } else {
    sideImg.classList.add("hidden");
    sideSvg.classList.remove("hidden");
    prevImg.classList.add("hidden");
    prevPlaceholder.classList.remove("hidden");
  }
}

document.getElementById("orgLogoInput").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    pendingLogoDataUrl = await readCompressedLogo(file);
    const prevImg = document.getElementById("settingsLogoPreview");
    prevImg.src = pendingLogoDataUrl;
    prevImg.classList.remove("hidden");
    document.getElementById("settingsLogoPlaceholder").classList.add("hidden");
    showToast("orgToast", "Logo ready — click Save Settings to persist.");
  } catch {
    showToast("orgToast", "Could not process that image file.", true);
  }
});

document.getElementById("clearCustomLogoBtn").addEventListener("click", async () => {
  pendingLogoDataUrl = null;
  workspace.organization.logoDataUrl = "";
  document.getElementById("orgLogoInput").value = "";
  applyLogoBranding();
  await pushWorkspaceToD1();
  showToast("orgToast", "Reverted to default Sales View emblem.");
});

document.getElementById("orgSettingsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!hasEffectiveRole("Super Admin")) return;
  const btn = document.getElementById("saveOrgSettingsBtn");
  btn.disabled = true;
  workspace.organization.name = document.getElementById("orgNameInput").value.trim();
  workspace.organization.email = document.getElementById("orgEmailInput").value.trim().toLowerCase();
  if (pendingLogoDataUrl !== null) {
    workspace.organization.logoDataUrl = pendingLogoDataUrl;
    pendingLogoDataUrl = null;
  }
  applyLogoBranding();
  document.getElementById("sidebarOrgName").textContent = workspace.organization.name;
  document.getElementById("sidebarOrgEmail").textContent = workspace.organization.email;
  await pushWorkspaceToD1();
  btn.disabled = false;
  showToast("orgToast", "Organization settings & logo saved.");
});

// ==========================================
// TEAM & SERVICES RENDERED
// ==========================================
document.getElementById("teamMemberForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!hasEffectiveRole("Super Admin") || !currentUser?.orgId) return;
  const formRef = e.currentTarget;
  const name = document.getElementById("memberName").value.trim();
  const email = document.getElementById("memberEmail").value.trim().toLowerCase();
  const roles = Array.from(formRef.querySelectorAll('input[name="memberRoles"]:checked')).map((cb) => cb.value);
  if (!name || !email || !roles.length) return showToast("teamToast", "Fill name, email, and role.", true);
  try {
    const res = await apiRequest("/api/team/invite", "POST", { orgId: currentUser.orgId, name, email, roles });
    const existing = workspace.teamMembers.find((m) => m.email.toLowerCase() === email);
    if (existing) Object.assign(existing, { name, roles, status: res.status || "Active" });
    else workspace.teamMembers.push({ id: res.id, name, email, roles, status: res.status || "Invited" });
    await pushWorkspaceToD1();
    formRef.reset();
    renderTeamTable();
    showToast("teamToast", `Assigned ${email}.`);
  } catch (err) {
    showToast("teamToast", err.message, true);
  }
});

function renderTeamTable() {
  const tbody = document.getElementById("teamTableBody");
  const isSA = hasEffectiveRole("Super Admin");
  tbody.innerHTML = !(workspace.teamMembers || []).length
    ? `<tr><td colspan="5" style="text-align:center;color:#64748b;">No staff assigned yet.</td></tr>`
    : workspace.teamMembers.map((m) => `
        <tr>
          <td><strong>${escapeHtml(m.name)}</strong></td>
          <td>${escapeHtml(m.email)}</td>
          <td>${(m.roles || []).map((r) => `<span class="role-pill">${escapeHtml(r)}</span>`).join(" ")}</td>
          <td><span class="role-pill ${m.status === "Active" ? "status-synced" : "status-pending"}">${escapeHtml(m.status || "Invited")}</span></td>
          <td class="${isSA ? "" : "hidden"}">${m.email === currentUser?.email ? `<span class="muted">Active</span>` : `<button type="button" class="btn-danger-sm" data-del-usr="${escapeHtml(m.email)}">Remove</button>`}</td>
        </tr>
      `).join("");
  if (isSA) {
    tbody.querySelectorAll("[data-del-usr]").forEach((btn) => btn.addEventListener("click", async () => {
      workspace.teamMembers = workspace.teamMembers.filter((u) => u.email !== btn.dataset.delUsr);
      await pushWorkspaceToD1();
      renderTeamTable();
    }));
  }
}

function renderDevicesTable() {
  const tbody = document.getElementById("devicesTableBody");
  tbody.innerHTML = !registeredDevices.length
    ? `<tr><td colspan="3" style="text-align:center;color:#64748b;">No devices logged yet.</td></tr>`
    : registeredDevices.map((d) => `
        <tr>
          <td><strong>${escapeHtml(d.device_name || "Device")}</strong></td>
          <td>${escapeHtml(d.platform || "Web")}</td>
          <td>${escapeHtml(d.last_seen_at ? new Date(d.last_seen_at).toLocaleString() : "—")}</td>
        </tr>
      `).join("");
}

function renderApprovalsTable() {
  const tbody = document.getElementById("approvalsTableBody");
  const showFinance = canViewFinancials();
  tbody.innerHTML = !orderApprovals.length
    ? `<tr><td colspan="5" style="text-align:center;color:#64748b;">No order approval requests yet.</td></tr>`
    : orderApprovals.map((a) => `
        <tr>
          <td><strong>${escapeHtml(a.id)}</strong></td>
          <td>${escapeHtml(a.requested_by)}</td>
          <td>${escapeHtml(a.summary)}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}"><strong>${formatNaira(a.amount)}</strong></td>
          <td><span class="role-pill status-pending">${escapeHtml(a.status)}</span></td>
        </tr>
      `).join("");
}

function syncPurchasesToProductsAndServices() {
  const agg = new Map();
  [...(workspace.purchases || [])].reverse().forEach((pur) => {
    const key = pur.itemName.trim().toLowerCase();
    if (!agg.has(key)) {
      agg.set(key, {
        id: "prod_" + btoa(unescape(encodeURIComponent(key))).replace(/=/g, ""),
        name: pur.itemName.trim(),
        unitType: pur.unitType || "pcs",
        quantity: 0,
        costPrice: Number(pur.unitCost || 0),
        sellingPrice: Number(pur.sellingPrice || 0),
        minLevel: Number(pur.minLevel ?? 5),
        reorderLevel: Number(pur.reorderLevel ?? 15),
        maxLevel: Number(pur.maxLevel ?? 100)
      });
    }
    const e = agg.get(key);
    e.quantity += Number(pur.remainingToStock ?? pur.quantity ?? 0);
    e.costPrice = Number(pur.unitCost || 0);
    e.sellingPrice = Number(pur.sellingPrice || 0);
  });
  workspace.products = Array.from(agg.values());
  const stockServices = workspace.products.map((p) => ({ id: "srv_" + p.id, name: p.name, sellingPrice: p.sellingPrice, source: "Purchase Stock" }));
  const custom = (workspace.customServices || []).map((c) => ({ ...c, source: "Custom Service" }));
  workspace.services = [...stockServices, ...custom];
}

document.getElementById("addCustomServiceForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("customServiceName").value.trim();
  const sellingPrice = Math.max(0, parseFloat(document.getElementById("customServicePrice").value) || 0);
  if (!name) return;
  workspace.customServices = workspace.customServices || [];
  workspace.customServices.push({ id: "csrv_" + Date.now(), name, sellingPrice });
  syncPurchasesToProductsAndServices();
  await pushWorkspaceToD1();
  e.currentTarget.reset();
  renderServicesTable();
  populateServiceSelect();
  populateInvoiceServiceSelect();
});

function renderServicesTable() {
  const tbody = document.getElementById("servicesTableBody");
  tbody.innerHTML = !(workspace.services || []).length
    ? `<tr><td colspan="3" style="text-align:center;color:#64748b;">No services yet. Add purchase stock or custom services above.</td></tr>`
    : workspace.services.map((s) => `<tr><td>${escapeHtml(s.name)}</td><td class="num">${formatNaira(s.sellingPrice)}</td><td>${escapeHtml(s.source || "Purchase Stock")}</td></tr>`).join("");
}

// ==========================================
// PAYMENTS, INVOICES & THERMAL RECEIPT
// ==========================================
const payDateInput = document.getElementById("payDate");
const payServiceSelect = document.getElementById("payServiceSelect");
const payItemQtyInput = document.getElementById("payItemQtyInput");
const payItemUnitPriceInput = document.getElementById("payItemUnitPriceInput");
const payAmountInput = document.getElementById("payAmount");
const paymentSummaryDateInput = document.getElementById("paymentSummaryDateInput");
payDateInput.value = todayIso;
paymentSummaryDateInput.value = todayIso;

document.getElementById("subTabPaymentBtn").addEventListener("click", () => {
  document.getElementById("subTabPaymentBtn").classList.add("active");
  document.getElementById("subTabInvoiceBtn").classList.remove("active");
  document.getElementById("paymentSubPanel").classList.remove("hidden");
  document.getElementById("invoiceSubPanel").classList.add("hidden");
});
document.getElementById("subTabInvoiceBtn").addEventListener("click", () => {
  document.getElementById("subTabInvoiceBtn").classList.add("active");
  document.getElementById("subTabPaymentBtn").classList.remove("active");
  document.getElementById("invoiceSubPanel").classList.remove("hidden");
  document.getElementById("paymentSubPanel").classList.add("hidden");
  populateInvoiceServiceSelect();
  renderSelectedInvoiceItems();
  renderInvoicesHistory();
});

function populateServiceSelect() {
  payServiceSelect.innerHTML = `<option value="">-- Select an item / service --</option>`;
  (workspace.services || []).forEach((srv) => {
    const opt = document.createElement("option");
    opt.value = srv.id;
    opt.dataset.name = srv.name;
    opt.dataset.sellingPrice = String(srv.sellingPrice || 0);
    opt.textContent = `${srv.name} — ${formatNaira(srv.sellingPrice)}`;
    payServiceSelect.appendChild(opt);
  });
}
payServiceSelect.addEventListener("change", () => {
  const opt = payServiceSelect.options[payServiceSelect.selectedIndex];
  payItemUnitPriceInput.value = opt?.dataset.sellingPrice ? Number(opt.dataset.sellingPrice).toFixed(2) : "";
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
    const line = item.qty * item.sellingPrice;
    total += line;
    return `<tr><td><strong>${escapeHtml(item.name)}</strong></td><td class="num">${item.qty}</td><td class="num">${formatNaira(item.sellingPrice)}</td><td class="num"><strong>${formatNaira(line)}</strong></td><td><button type="button" class="btn-danger-sm" data-rm-pay="${idx}">Remove</button></td></tr>`;
  }).join("");
  payAmountInput.value = total.toFixed(2);
  tbody.querySelectorAll("[data-rm-pay]").forEach((b) => b.addEventListener("click", () => {
    currentPaymentCart.splice(Number(b.dataset.rmPay), 1);
    renderSelectedPaymentItems();
  }));
}

document.getElementById("addPaymentItemBtn").addEventListener("click", () => {
  const opt = payServiceSelect.options[payServiceSelect.selectedIndex];
  if (!opt?.value) return showToast("paymentToast", "Select an item first.", true);
  const qty = Math.max(1, parseInt(payItemQtyInput.value, 10) || 1);
  const sellingPrice = Math.max(0, parseFloat(payItemUnitPriceInput.value) || Number(opt.dataset.sellingPrice || 0));
  currentPaymentCart.push({ serviceId: opt.value, name: opt.dataset.name, qty, sellingPrice });
  payServiceSelect.value = "";
  payItemQtyInput.value = 1;
  payItemUnitPriceInput.value = "";
  renderSelectedPaymentItems();
});

const paymentConfirmModal = document.getElementById("paymentConfirmModal");
document.getElementById("paymentEntryForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const customerName = document.getElementById("payCustomerName").value.trim();
  const amount = Math.max(0, parseFloat(payAmountInput.value) || 0);
  if (!customerName || !currentPaymentCart.length || amount <= 0) {
    return showToast("paymentToast", "Fill customer name, add items, and verify amount.", true);
  }
  pendingPaymentDraft = {
    id: "pay_" + Date.now(),
    receiptNo: "RCP-" + String(Date.now()).slice(-6),
    date: payDateInput.value || todayIso,
    customerName,
    items: currentPaymentCart.map((i) => ({ ...i })),
    serviceName: currentPaymentCart.map((i) => `${i.name} (x${i.qty})`).join(", "),
    amount,
    modeOfPayment: document.getElementById("payMode").value,
    statusOfPayment: document.getElementById("payStatus").value,
    recordedBy: currentUser?.username || "Staff"
  };
  document.getElementById("paymentConfirmSummaryBox").innerHTML = `
    <div><strong>Customer:</strong> ${escapeHtml(pendingPaymentDraft.customerName)}</div>
    <div><strong>Items:</strong> ${escapeHtml(pendingPaymentDraft.serviceName)}</div>
    <div><strong>Amount:</strong> ${formatNaira(pendingPaymentDraft.amount)}</div>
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
  renderPaymentsSummary();
  await pushWorkspaceToD1();

  try {
    const approvalRes = await apiRequest("/api/orders/request-approval", "POST", {
      orgId: currentUser.orgId,
      requestedBy: `${finalized.recordedBy} (Customer: ${finalized.customerName})`,
      summary: finalized.serviceName,
      amount: finalized.amount
    });
    await sendEmailJsOrderApproval({
      orderId: approvalRes.id,
      requestedBy: `${finalized.recordedBy} (${finalized.customerName})`,
      summary: finalized.serviceName,
      amount: finalized.amount
    });
    await refreshWorkspaceFromD1();
  } catch (err) {
    console.warn(err);
  }

  document.getElementById("paymentEntryForm").reset();
  payDateInput.value = todayIso;
  currentPaymentCart = [];
  renderSelectedPaymentItems();
  renderPaymentsSummary();
  renderApprovalsTable();
  showToast("paymentToast", `Saved & sent approval alert to ${APPROVAL_EMAIL}.`);
});

paymentSummaryDateInput.addEventListener("change", renderPaymentsSummary);

function renderPaymentsSummary() {
  const target = paymentSummaryDateInput.value || todayIso;
  document.getElementById("paymentDayLabel").textContent = target;
  document.getElementById("paymentSummaryDateTitle").textContent = target;
  const showFinance = canViewFinancials();
  const list = (workspace.payments || []).filter((p) => p.date === target);
  const total = list.reduce((s, p) => s + Number(p.amount || 0), 0);
  document.getElementById("paymentDayCountKpi").textContent = String(list.length);
  document.getElementById("paymentDayTotalKpi").textContent = formatNaira(total);
  document.getElementById("paymentsSummaryFooterTotal").textContent = formatNaira(total);
  const tbody = document.getElementById("paymentsSummaryTableBody");
  tbody.innerHTML = !list.length
    ? `<tr><td colspan="7" style="text-align:center;color:#64748b;">No payments for ${escapeHtml(target)}.</td></tr>`
    : list.map((p) => `
        <tr>
          <td>${escapeHtml(p.date)}</td>
          <td><strong>${escapeHtml(p.customerName)}</strong></td>
          <td>${escapeHtml(p.serviceName)}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}"><strong>${formatNaira(p.amount)}</strong></td>
          <td>${escapeHtml(p.modeOfPayment)}</td>
          <td>${escapeHtml(p.statusOfPayment)}</td>
          <td><button type="button" class="btn-edit-sm" data-print-rcp="${p.id}">Print Receipt</button></td>
        </tr>
      `).join("");
  tbody.querySelectorAll("[data-print-rcp]").forEach((b) => b.addEventListener("click", () => {
    const pay = workspace.payments.find((x) => x.id === b.dataset.printRcp);
    if (pay) openReceiptPrintModal(pay);
  }));
}

// Invoices
const invServiceSelect = document.getElementById("invServiceSelect");
document.getElementById("invDate").value = todayIso;
document.getElementById("invDueDate").value = todayIso;

function populateInvoiceServiceSelect() {
  invServiceSelect.innerHTML = `<option value="">-- Select an item from Services Rendered --</option>`;
  (workspace.services || []).forEach((srv) => {
    const opt = document.createElement("option");
    opt.value = srv.id;
    opt.dataset.name = srv.name;
    opt.dataset.sellingPrice = String(srv.sellingPrice || 0);
    opt.textContent = `${srv.name} — ${formatNaira(srv.sellingPrice)}`;
    invServiceSelect.appendChild(opt);
  });
}
invServiceSelect.addEventListener("change", () => {
  const opt = invServiceSelect.options[invServiceSelect.selectedIndex];
  document.getElementById("invItemUnitPriceInput").value = opt?.dataset.sellingPrice ? Number(opt.dataset.sellingPrice).toFixed(2) : "";
});

function renderSelectedInvoiceItems() {
  const tbody = document.getElementById("selectedInvoiceItemsBody");
  if (!currentInvoiceCart.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#64748b;">No invoice items added yet.</td></tr>`;
    document.getElementById("invoiceDraftTotalLabel").textContent = formatNaira(0);
    return;
  }
  let total = 0;
  tbody.innerHTML = currentInvoiceCart.map((item, i) => {
    const line = item.qty * item.unitPrice;
    total += line;
    return `<tr><td><strong>${escapeHtml(item.name)}</strong></td><td class="num">${item.qty}</td><td class="num">${formatNaira(item.unitPrice)}</td><td class="num"><strong>${formatNaira(line)}</strong></td><td><button type="button" class="btn-danger-sm" data-rm-inv="${i}">Remove</button></td></tr>`;
  }).join("");
  document.getElementById("invoiceDraftTotalLabel").textContent = formatNaira(total);
  tbody.querySelectorAll("[data-rm-inv]").forEach((b) => b.addEventListener("click", () => {
    currentInvoiceCart.splice(Number(b.dataset.rmInv), 1);
    renderSelectedInvoiceItems();
  }));
}

document.getElementById("addInvoiceItemBtn").addEventListener("click", () => {
  const opt = invServiceSelect.options[invServiceSelect.selectedIndex];
  if (!opt?.value) return showToast("invoiceToast", "Pick a service first.", true);
  const qty = Math.max(1, parseInt(document.getElementById("invItemQtyInput").value, 10) || 1);
  const unitPrice = Math.max(0, parseFloat(document.getElementById("invItemUnitPriceInput").value) || Number(opt.dataset.sellingPrice || 0));
  currentInvoiceCart.push({ name: opt.dataset.name, qty, unitPrice });
  renderSelectedInvoiceItems();
});

document.getElementById("invoiceEntryForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentInvoiceCart.length) return showToast("invoiceToast", "Add at least one item.", true);
  const total = currentInvoiceCart.reduce((s, i) => s + i.qty * i.unitPrice, 0);
  const inv = {
    id: "inv_" + Date.now(),
    invoiceNo: "INV-" + String(Date.now()).slice(-6),
    date: document.getElementById("invDate").value || todayIso,
    dueDate: document.getElementById("invDueDate").value || todayIso,
    customerName: document.getElementById("invCustomerName").value.trim(),
    customerContact: document.getElementById("invCustomerContact").value.trim(),
    notes: document.getElementById("invNotes").value.trim(),
    items: currentInvoiceCart.map((i) => ({ ...i })),
    total,
    issuedBy: currentUser?.username || "Staff"
  };
  workspace.invoices = workspace.invoices || [];
  workspace.invoices.unshift(inv);
  currentInvoiceCart = [];
  renderSelectedInvoiceItems();
  renderInvoicesHistory();
  await pushWorkspaceToD1();
  openInvoicePrintModal(inv);
});

function renderInvoicesHistory() {
  const tbody = document.getElementById("invoicesHistoryTableBody");
  const list = workspace.invoices || [];
  tbody.innerHTML = !list.length
    ? `<tr><td colspan="8" style="text-align:center;color:#64748b;">No invoices generated yet.</td></tr>`
    : list.map((inv) => `
        <tr>
          <td><strong>${escapeHtml(inv.invoiceNo)}</strong></td>
          <td>${escapeHtml(inv.date)}</td>
          <td>${escapeHtml(inv.dueDate)}</td>
          <td>${escapeHtml(inv.customerName)}</td>
          <td>${escapeHtml((inv.items || []).map((i) => `${i.name} x${i.qty}`).join(", "))}</td>
          <td class="num"><strong>${formatNaira(inv.total)}</strong></td>
          <td>${escapeHtml(inv.issuedBy)}</td>
          <td><button type="button" class="btn-edit-sm" data-open-inv="${inv.id}">View / Print</button></td>
        </tr>
      `).join("");
  tbody.querySelectorAll("[data-open-inv]").forEach((b) => b.addEventListener("click", () => {
    const inv = (workspace.invoices || []).find((x) => x.id === b.dataset.openInv);
    if (inv) openInvoicePrintModal(inv);
  }));
}

function openInvoicePrintModal(inv) {
  const org = workspace.organization || {};
  document.getElementById("invoiceSheetContainer").innerHTML = `
    <div class="invoice-top">
      <div>
        <h2 style="margin:0;">${escapeHtml(org.name || "Sales View")}</h2>
        <div class="muted">${escapeHtml(org.email || "")}</div>
      </div>
      <div style="text-align:right;">
        <strong>INVOICE ${escapeHtml(inv.invoiceNo)}</strong>
        <div>Date: ${escapeHtml(inv.date)}</div>
        <div>Due: ${escapeHtml(inv.dueDate)}</div>
      </div>
    </div>
    <p><strong>Bill To:</strong> ${escapeHtml(inv.customerName)} ${inv.customerContact ? `(${escapeHtml(inv.customerContact)})` : ""}</p>
    <table>
      <thead><tr><th>Item / Service</th><th class="num">Qty</th><th class="num">Unit Price</th><th class="num">Total</th></tr></thead>
      <tbody>
        ${(inv.items || []).map((i) => `<tr><td>${escapeHtml(i.name)}</td><td class="num">${i.qty}</td><td class="num">${formatNaira(i.unitPrice)}</td><td class="num">${formatNaira(i.qty * i.unitPrice)}</td></tr>`).join("")}
      </tbody>
      <tfoot><tr class="summary-row"><td colspan="3"><strong>Grand Total</strong></td><td class="num"><strong>${formatNaira(inv.total)}</strong></td></tr></tfoot>
    </table>
    ${inv.notes ? `<p style="margin-top:1rem;"><strong>Notes:</strong> ${escapeHtml(inv.notes)}</p>` : ""}
  `;
  document.getElementById("invoicePrintModal").classList.remove("hidden");
}
document.getElementById("closeInvoiceModalBtn").addEventListener("click", () => document.getElementById("invoicePrintModal").classList.add("hidden"));
document.getElementById("printInvoiceNowBtn").addEventListener("click", () => window.print());

// Thermal Receipt
const receiptPrintModal = document.getElementById("receiptPrintModal");
const receiptPaperFormatSelect = document.getElementById("receiptPaperFormatSelect");

function renderReceiptSheet() {
  const payment = activeReceiptForPrint;
  if (!payment) return;
  const format = receiptPaperFormatSelect.value;
  const container = document.getElementById("receiptSheetContainer");
  const orgName = workspace.organization?.name || "Sales View";
  const logoUrl = workspace.organization?.logoDataUrl || "";

  if (format === "thermal") {
    container.className = "receipt-thermal-80mm";
    container.innerHTML = `
      <div class="thermal-center">
        ${logoUrl ? `<img src="${logoUrl}" class="thermal-logo" alt="Logo" />` : ""}
        <div class="thermal-bold">${escapeHtml(orgName)}</div>
        <div>RECEIPT: ${escapeHtml(payment.receiptNo)}</div>
        <div>${escapeHtml(payment.date)}</div>
      </div>
      <div class="thermal-divider"></div>
      <div>Customer: ${escapeHtml(payment.customerName)}</div>
      <div>Mode: ${escapeHtml(payment.modeOfPayment)} (${escapeHtml(payment.statusOfPayment)})</div>
      <div class="thermal-divider"></div>
      ${(payment.items || [{ name: payment.serviceName, qty: 1, sellingPrice: payment.amount }]).map((i) => `
        <div class="thermal-row"><span>${escapeHtml(i.name)} x${i.qty}</span><span>${formatNaira(i.qty * i.sellingPrice)}</span></div>
      `).join("")}
      <div class="thermal-divider"></div>
      <div class="thermal-row thermal-bold"><span>TOTAL PAID</span><span>${formatNaira(payment.amount)}</span></div>
      <div class="thermal-divider"></div>
      <div class="thermal-center">Served by: ${escapeHtml(payment.recordedBy)}<br/>Thank you for your patronage!</div>
    `;
  } else {
    container.className = "receipt-a4-portrait";
    container.innerHTML = `
      <h2 style="margin-top:0;">${escapeHtml(orgName)} — Official Receipt</h2>
      <p><strong>Receipt No:</strong> ${escapeHtml(payment.receiptNo)} | <strong>Date:</strong> ${escapeHtml(payment.date)}</p>
      <p><strong>Customer:</strong> ${escapeHtml(payment.customerName)} | <strong>Mode:</strong> ${escapeHtml(payment.modeOfPayment)} (${escapeHtml(payment.statusOfPayment)})</p>
      <p><strong>Items:</strong> ${escapeHtml(payment.serviceName)}</p>
      <p><strong>Total Paid:</strong> ${formatNaira(payment.amount)}</p>
      <p class="muted">Issued by: ${escapeHtml(payment.recordedBy)}</p>
    `;
  }
}

function openReceiptPrintModal(payment) {
  activeReceiptForPrint = payment;
  renderReceiptSheet();
  receiptPrintModal.classList.remove("hidden");
}
receiptPaperFormatSelect.addEventListener("change", renderReceiptSheet);
document.getElementById("closeReceiptModalBtn").addEventListener("click", () => receiptPrintModal.classList.add("hidden"));
document.getElementById("printReceiptNowBtn").addEventListener("click", () => window.print());

// ==========================================
// PURCHASES, DAILY SALES, MONTH AUTO-CALC & TOP 10
// ==========================================
const purchDateInput = document.getElementById("purchDate");
const purchQtyInput = document.getElementById("purchQty");
const purchUnitCostInput = document.getElementById("purchUnitCost");
const purchSellingPriceInput = document.getElementById("purchSellingPrice");
purchDateInput.value = todayIso;

function updatePurchasePreview() {
  const q = parseFloat(purchQtyInput.value) || 0;
  const c = parseFloat(purchUnitCostInput.value) || 0;
  const s = parseFloat(purchSellingPriceInput.value) || 0;
  document.getElementById("livePurchaseTotal").textContent = formatNaira(q * c);
  document.getElementById("livePurchaseExpectedSales").textContent = `Amount to make: ${formatNaira(q * s)}`;
}
[purchQtyInput, purchUnitCostInput, purchSellingPriceInput].forEach((i) => i.addEventListener("input", updatePurchasePreview));

document.getElementById("purchaseForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const itemName = document.getElementById("purchItemName").value.trim();
  const supplier = document.getElementById("purchSupplier").value.trim();
  const unitType = document.getElementById("purchUnitType").value.trim();
  const quantity = Math.max(1, parseInt(purchQtyInput.value, 10) || 0);
  const unitCost = Math.max(0, parseFloat(purchUnitCostInput.value) || 0);
  const sellingPrice = Math.max(0, parseFloat(purchSellingPriceInput.value) || 0);
  workspace.purchases.unshift({
    id: "pur_" + Date.now(), date: purchDateInput.value || todayIso, supplier, itemName, unitType,
    quantity, remainingToStock: quantity, unitCost, sellingPrice,
    minLevel: Number(document.getElementById("purchMinLevel").value || 5),
    reorderLevel: Number(document.getElementById("purchReorderLevel").value || 15),
    maxLevel: Number(document.getElementById("purchMaxLevel").value || 100)
  });
  syncPurchasesToProductsAndServices();
  renderPurchaseTable();
  loadDraftFromDayRecord(salesDateInput.value || todayIso);
  renderDailySalesSheet();
  renderServicesTable();
  populateServiceSelect();
  populateInvoiceServiceSelect();
  await pushWorkspaceToD1();
  e.currentTarget.reset();
  purchDateInput.value = todayIso;
  updatePurchasePreview();
  showToast("purchaseToast", `Saved ${itemName}.`);
});

function getFilteredPurchases() {
  const mode = document.getElementById("purchaseFilterMode").value;
  const list = workspace.purchases || [];
  if (mode === "day") {
    const v = document.getElementById("purchaseFilterDay").value;
    return v ? list.filter((p) => p.date === v) : list;
  }
  if (mode === "month") {
    const v = document.getElementById("purchaseFilterMonth").value;
    return v ? list.filter((p) => p.date.startsWith(v)) : list;
  }
  return list;
}

["purchaseFilterMode", "purchaseFilterDay", "purchaseFilterWeek", "purchaseFilterMonth"].forEach((id) => {
  document.getElementById(id).addEventListener("change", () => {
    const mode = document.getElementById("purchaseFilterMode").value;
    document.getElementById("purchaseFilterDay").classList.toggle("hidden", mode !== "day");
    document.getElementById("purchaseFilterWeek").classList.toggle("hidden", mode !== "week");
    document.getElementById("purchaseFilterMonth").classList.toggle("hidden", mode !== "month");
    renderPurchaseTable();
  });
});

function renderPurchaseTable() {
  const tbody = document.getElementById("purchaseTableBody");
  const showFinance = canViewFinancials();
  const list = getFilteredPurchases();
  document.getElementById("totalPurchasesValue").textContent = formatNaira(list.reduce((s, p) => s + p.quantity * p.unitCost, 0));
  document.getElementById("totalPurchasesSalesValue").textContent = formatNaira(list.reduce((s, p) => s + p.quantity * p.sellingPrice, 0));
  tbody.innerHTML = !list.length
    ? `<tr><td colspan="11" style="text-align:center;color:#64748b;">No purchase records yet.</td></tr>`
    : list.map((p) => `
        <tr>
          <td>${escapeHtml(p.date)}</td>
          <td>${escapeHtml(p.supplier)}</td>
          <td><strong>${escapeHtml(p.itemName)}</strong></td>
          <td>${escapeHtml(p.unitType)}</td>
          <td class="num">${p.quantity}</td>
          <td class="num"><span class="stock-badge">${p.remainingToStock ?? p.quantity}</span></td>
          <td class="num"><small class="muted">${p.minLevel}/${p.reorderLevel}/${p.maxLevel}</small></td>
          <td class="num">${formatNaira(p.unitCost)}</td>
          <td class="num">${formatNaira(p.sellingPrice)}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(p.quantity * p.unitCost)}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(p.quantity * p.sellingPrice)}</td>
        </tr>
      `).join("");
}

const salesDateInput = document.getElementById("salesDateInput");
salesDateInput.value = todayIso;
let draftSalesItems = {};

function loadDraftFromDayRecord(d) {
  const saved = workspace.dailySalesByDate?.[d];
  draftSalesItems = {};
  (workspace.products || []).forEach((p) => {
    const e = saved?.items?.[p.id];
    draftSalesItems[p.id] = { qty: e ? Number(e.qty || 0) : 0, discount: e ? Number(e.discount || 0) : 0 };
  });
}

function renderSelectedMonthSales() {
  const d = salesDateInput.value || todayIso;
  const ym = d.slice(0, 7);
  const [y, m] = ym.split("-");
  document.getElementById("selectedMonthLabel").textContent = `${MONTH_NAMES[Number(m) - 1] || ""} ${y}`;
  const monthSales = Object.values(workspace.dailySalesByDate || {})
    .filter((r) => r.date && r.date.startsWith(ym))
    .reduce((s, r) => s + Number(r.totalRevenue || 0), 0);
  document.getElementById("monthlySalesTotal").textContent = formatNaira(monthSales);
}

salesDateInput.addEventListener("change", () => {
  loadDraftFromDayRecord(salesDateInput.value || todayIso);
  renderDailySalesSheet();
  renderSelectedMonthSales();
});

document.getElementById("dailySalesSearchInput").addEventListener("input", (e) => {
  salesSearchQuery = e.target.value.trim().toLowerCase();
  renderDailySalesSheet();
});
document.getElementById("clearSalesSearchBtn").addEventListener("click", () => {
  salesSearchQuery = "";
  document.getElementById("dailySalesSearchInput").value = "";
  renderDailySalesSheet();
});

function renderDailySalesSheet() {
  const d = salesDateInput.value || todayIso;
  document.getElementById("salesDateDisplay").textContent = d;
  document.querySelectorAll(".sales-date-label").forEach((el) => (el.textContent = d));
  const saved = workspace.dailySalesByDate?.[d];
  const badge = document.getElementById("salesDayStatusBadge");
  badge.textContent = saved ? `Saved (${saved.savedTime || ""}) by ${saved.recordedBy || "Staff"}` : "New Day Entry (Starts at 0)";
  badge.className = `role-pill ${saved ? "status-synced" : "status-pending"}`;

  const tbody = document.getElementById("dailySalesTableBody");
  const showFinance = canViewFinancials();
  const allowDisc = canGiveDiscount();
  const products = (workspace.products || []).filter((p) =>
    !salesSearchQuery || p.name.toLowerCase().includes(salesSearchQuery) || (p.unitType || "").toLowerCase().includes(salesSearchQuery)
  );

  if (!products.length) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:#64748b;">Add items in Purchase Records first.</td></tr>`;
    return;
  }

  let units = 0, discSum = 0, totalSum = 0, profSum = 0;
  tbody.innerHTML = products.map((p) => {
    const draft = draftSalesItems[p.id] || { qty: 0, discount: 0 };
    const lineTotal = Math.max(0, draft.qty * p.sellingPrice - draft.discount);
    const lineProf = lineTotal - draft.qty * p.costPrice;
    units += draft.qty; discSum += draft.discount; totalSum += lineTotal; profSum += lineProf;
    return `
      <tr>
        <td><strong>${escapeHtml(p.name)}</strong></td>
        <td class="num">${formatNaira(p.sellingPrice)}</td>
        <td class="num">${p.quantity}</td>
        <td class="num"><input type="number" class="qty-sale-input" min="0" value="${draft.qty}" data-sq="${p.id}" /></td>
        <td class="num">${Math.max(0, p.quantity - draft.qty)}</td>
        <td class="num"><input type="number" class="discount-sale-input" min="0" step="0.01" value="${draft.discount}" data-sd="${p.id}" ${allowDisc ? "" : "disabled"} /></td>
        <td class="num"><strong>${formatNaira(lineTotal)}</strong></td>
        <td class="num ${showFinance ? "" : "hidden"}">${formatNaira(lineProf)}</td>
      </tr>
    `;
  }).join("");

  document.getElementById("liveTotalUnitsSold").textContent = units;
  document.getElementById("liveSheetUnitsBadge").textContent = units;
  document.getElementById("footerTotalDiscount").textContent = formatNaira(discSum);
  document.getElementById("footerGrandTotal").textContent = formatNaira(totalSum);
  document.getElementById("footerGrossProfit").textContent = formatNaira(profSum);
  document.getElementById("liveSheetGrandTotal").textContent = formatNaira(totalSum);
  document.getElementById("liveSheetGrossProfit").textContent = formatNaira(profSum);

  tbody.querySelectorAll("[data-sq]").forEach((inp) => inp.addEventListener("input", () => {
    draftSalesItems[inp.dataset.sq] = { ...(draftSalesItems[inp.dataset.sq] || { discount: 0 }), qty: Math.max(0, parseInt(inp.value, 10) || 0) };
    renderDailySalesSheet();
  }));
  tbody.querySelectorAll("[data-sd]").forEach((inp) => inp.addEventListener("input", () => {
    draftSalesItems[inp.dataset.sd] = { ...(draftSalesItems[inp.dataset.sd] || { qty: 0 }), discount: Math.max(0, parseFloat(inp.value) || 0) };
    renderDailySalesSheet();
  }));
}

document.getElementById("submitDailySalesBtn").addEventListener("click", async () => {
  const d = salesDateInput.value || todayIso;
  let totalUnits = 0, totalDiscount = 0, totalRevenue = 0, totalProfit = 0;
  (workspace.products || []).forEach((p) => {
    const draft = draftSalesItems[p.id] || { qty: 0, discount: 0 };
    const net = Math.max(0, draft.qty * p.sellingPrice - draft.discount);
    totalUnits += draft.qty; totalDiscount += draft.discount; totalRevenue += net; totalProfit += net - draft.qty * p.costPrice;
  });
  workspace.dailySalesByDate[d] = {
    date: d, savedTime: getCurrentTimeLabel(), recordedBy: currentUser?.username || "Staff",
    items: { ...draftSalesItems }, totalUnits, totalDiscount, totalRevenue, totalProfit
  };
  renderDailySalesSheet();
  renderSelectedMonthSales();
  renderSalesHistoryTable();
  renderDashboard();
  await pushWorkspaceToD1();
  showToast("salesToast", `Saved sales for ${d}.`);
});

function renderSalesHistoryTable() {
  const tbody = document.getElementById("salesHistoryTableBody");
  const showFinance = canViewFinancials();
  const rows = Object.values(workspace.dailySalesByDate || {}).sort((a, b) => b.date.localeCompare(a.date));
  tbody.innerHTML = !rows.length
    ? `<tr><td colspan="8" style="text-align:center;color:#64748b;">No saved daily sales yet.</td></tr>`
    : rows.map((r) => `
        <tr>
          <td><strong>${escapeHtml(r.date)}</strong></td>
          <td>${escapeHtml(r.savedTime || "—")}</td>
          <td>${escapeHtml(r.recordedBy || "Staff")}</td>
          <td class="num">${r.totalUnits || 0}</td>
          <td class="num">${formatNaira(r.totalDiscount || 0)}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}"><strong>${formatNaira(r.totalRevenue || 0)}</strong></td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(r.totalProfit || 0)}</td>
          <td><button type="button" class="btn-edit-sm" data-load-day="${escapeHtml(r.date)}">Load</button></td>
        </tr>
      `).join("");
  tbody.querySelectorAll("[data-load-day]").forEach((b) => b.addEventListener("click", () => {
    salesDateInput.value = b.dataset.loadDay;
    loadDraftFromDayRecord(b.dataset.loadDay);
    renderDailySalesSheet();
    renderSelectedMonthSales();
    activateTab("daily-sales");
  }));
}

// Expenses (immutable)
document.getElementById("expDate").value = todayIso;
document.getElementById("expenseForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const amount = Math.max(0, parseFloat(document.getElementById("expAmount").value) || 0);
  const description = document.getElementById("expDescription").value.trim();
  if (!description || amount <= 0) return;
  workspace.expenses.unshift({
    id: "exp_" + Date.now(),
    date: document.getElementById("expDate").value || todayIso,
    category: document.getElementById("expCategory").value,
    amount,
    paymentMethod: document.getElementById("expPaymentMethod").value,
    description,
    reference: document.getElementById("expReference").value.trim(),
    recordedBy: currentUser?.username || "Staff"
  });
  renderExpensesTable();
  renderDashboard();
  await pushWorkspaceToD1();
  e.currentTarget.reset();
  document.getElementById("expDate").value = todayIso;
  showToast("expenseToast", "Expense saved and locked.");
});

function renderExpensesTable() {
  const tbody = document.getElementById("expensesTableBody");
  const showFinance = canViewFinancials();
  const list = workspace.expenses || [];
  document.getElementById("expensesTabTotal").textContent = formatNaira(list.reduce((s, e) => s + Number(e.amount || 0), 0));
  tbody.innerHTML = !list.length
    ? `<tr><td colspan="7" style="text-align:center;color:#64748b;">No expenses recorded yet.</td></tr>`
    : list.map((e) => `
        <tr>
          <td>${escapeHtml(e.date)}</td>
          <td>${escapeHtml(e.category)}</td>
          <td>${escapeHtml(e.description)}</td>
          <td>${escapeHtml(e.paymentMethod)}</td>
          <td>${escapeHtml(e.reference || "—")}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}"><strong>${formatNaira(e.amount)}</strong></td>
          <td>${escapeHtml(e.recordedBy || "Staff")}</td>
        </tr>
      `).join("");
}

// Credit & Part Payment
document.getElementById("credDate").value = todayIso;
document.getElementById("creditEntryForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const customer = document.getElementById("credCustomer").value.trim();
  const totalOrder = Math.max(0, parseFloat(document.getElementById("credTotalOrder").value) || 0);
  const amountPaid = Math.max(0, parseFloat(document.getElementById("credAmountPaid").value) || 0);
  workspace.creditEntries.unshift({
    id: "cred_" + Date.now(),
    date: document.getElementById("credDate").value || todayIso,
    customer,
    channel: document.getElementById("credChannel").value,
    type: document.getElementById("credType").value,
    totalOrder,
    amountPaid,
    balanceDue: Math.max(0, totalOrder - amountPaid),
    notes: document.getElementById("credNotes").value.trim()
  });
  renderCreditSummary();
  await pushWorkspaceToD1();
  e.currentTarget.reset();
  document.getElementById("credDate").value = todayIso;
  showToast("creditToast", "Credit / Part Payment saved.");
});

function renderCreditSummary() {
  const showFinance = canViewFinancials();
  const list = workspace.creditEntries || [];
  document.getElementById("creditTotalPaidKpi").textContent = formatNaira(list.reduce((s, c) => s + Number(c.amountPaid || 0), 0));
  document.getElementById("creditTotalBalanceKpi").textContent = formatNaira(list.reduce((s, c) => s + Number(c.balanceDue || 0), 0));
  const tbody = document.getElementById("creditSummaryTableBody");
  tbody.innerHTML = !list.length
    ? `<tr><td colspan="8" style="text-align:center;color:#64748b;">No credit entries yet.</td></tr>`
    : list.map((c) => `
        <tr>
          <td><strong>${escapeHtml(c.customer)}</strong></td>
          <td>${escapeHtml(c.type)}</td>
          <td>${escapeHtml(c.channel)}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(c.totalOrder)}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(c.amountPaid)}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}"><strong>${formatNaira(c.balanceDue)}</strong></td>
          <td>${escapeHtml(c.notes || "—")}</td>
          <td>${c.balanceDue > 0 ? `<button type="button" class="btn-edit-sm" data-topup="${c.id}">+ Part Pay</button>` : `<span class="muted">Settled</span>`}</td>
        </tr>
      `).join("");

  tbody.querySelectorAll("[data-topup]").forEach((btn) => btn.addEventListener("click", async () => {
    const entry = workspace.creditEntries.find((x) => x.id === btn.dataset.topup);
    if (!entry) return;
    const raw = prompt(`Balance due for ${entry.customer}: ${formatNaira(entry.balanceDue)}. Enter additional payment (₦):`);
    const addAmt = parseFloat(raw);
    if (!Number.isFinite(addAmt) || addAmt <= 0) return;
    entry.amountPaid = Number(entry.amountPaid || 0) + addAmt;
    entry.balanceDue = Math.max(0, Number(entry.totalOrder || 0) - entry.amountPaid);
    entry.type = entry.balanceDue === 0 ? "Part Payment (Settled)" : "Part Payment";
    renderCreditSummary();
    await pushWorkspaceToD1();
  }));
}

// Dashboard & Top 10
function populateYearSelector() {
  const sel = document.getElementById("dashboardYearSelect");
  sel.innerHTML = "";
  for (let y = 2026; y <= 2050; y++) {
    const o = document.createElement("option"); o.value = String(y); o.textContent = String(y); sel.appendChild(o);
  }
  sel.value = String(Math.max(2026, new Date().getFullYear()));
}

function getPeriodCutoff(period) {
  const now = new Date();
  const days = { weekly: 7, monthly: 31, quarterly: 92, "half-yearly": 183, yearly: 366 }[period] || 31;
  return new Date(now.getTime() - days * 86400000).toISOString().split("T")[0];
}

function renderTopItemsTables() {
  const sellPeriod = document.getElementById("topSellingPeriodSelect").value;
  const revPeriod = document.getElementById("topRevenuePeriodSelect").value;
  const sellCut = getPeriodCutoff(sellPeriod);
  const revCut = getPeriodCutoff(revPeriod);

  const productMap = new Map((workspace.products || []).map((p) => [p.id, p]));
  const sellAgg = new Map();
  const revAgg = new Map();

  Object.values(workspace.dailySalesByDate || {}).forEach((day) => {
    Object.entries(day.items || {}).forEach(([pid, item]) => {
      const qty = Number(item.qty || 0);
      if (qty <= 0) return;
      const prod = productMap.get(pid);
      const name = prod?.name || pid;
      const net = Math.max(0, qty * Number(prod?.sellingPrice || 0) - Number(item.discount || 0));

      if (day.date >= sellCut) {
        const cur = sellAgg.get(name) || { name, qty: 0, amount: 0 };
        cur.qty += qty; cur.amount += net;
        sellAgg.set(name, cur);
      }
      if (day.date >= revCut) {
        const cur = revAgg.get(name) || { name, qty: 0, amount: 0 };
        cur.qty += qty; cur.amount += net;
        revAgg.set(name, cur);
      }
    });
  });

  const showFinance = canViewFinancials();
  const topSell = Array.from(sellAgg.values()).sort((a, b) => b.qty - a.qty).slice(0, 10);
  const topRev = Array.from(revAgg.values()).sort((a, b) => b.amount - a.amount).slice(0, 10);

  document.getElementById("topSellingTableBody").innerHTML = !topSell.length
    ? `<tr><td colspan="4" style="text-align:center;color:#64748b;">No sales in this period yet.</td></tr>`
    : topSell.map((r, i) => `<tr><td>${i + 1}</td><td><strong>${escapeHtml(r.name)}</strong></td><td class="num">${r.qty}</td><td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(r.amount)}</td></tr>`).join("");

  document.getElementById("topRevenueTableBody").innerHTML = !topRev.length
    ? `<tr><td colspan="4" style="text-align:center;color:#64748b;">No sales in this period yet.</td></tr>`
    : topRev.map((r, i) => `<tr><td>${i + 1}</td><td><strong>${escapeHtml(r.name)}</strong></td><td class="num">${r.qty}</td><td class="num">${formatNaira(r.amount)}</td></tr>`).join("");
}

function renderDashboard() {
  const year = document.getElementById("dashboardYearSelect").value || "2026";
  document.querySelectorAll(".dash-year-label").forEach((el) => (el.textContent = year));
  const showFinance = canViewFinancials();
  const sales = Object.values(workspace.dailySalesByDate || {}).filter((r) => r.date.startsWith(year + "-"));
  const exps = (workspace.expenses || []).filter((e) => e.date.startsWith(year + "-"));
  let yrU = 0, yrR = 0, yrE = 0, yrP = 0;

  document.getElementById("annualMonthlyTableBody").innerHTML = MONTH_NAMES.map((mName, idx) => {
    const pref = `${year}-${String(idx + 1).padStart(2, "0")}`;
    const mS = sales.filter((r) => r.date.startsWith(pref));
    const mE = exps.filter((e) => e.date.startsWith(pref)).reduce((s, e) => s + Number(e.amount || 0), 0);
    const mU = mS.reduce((s, r) => s + Number(r.totalUnits || 0), 0);
    const mR = mS.reduce((s, r) => s + Number(r.totalRevenue || 0), 0);
    const mG = mS.reduce((s, r) => s + Number(r.totalProfit || 0), 0);
    const mNet = mG - mE;
    yrU += mU; yrR += mR; yrE += mE; yrP += mNet;
    return `<tr><td><strong>${mName}</strong></td><td class="num">${mU}</td><td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(mR)}</td><td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(mE)}</td><td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(mNet)}</td><td class="num">—</td></tr>`;
  }).join("");

  document.getElementById("dashTotalUnits").textContent = yrU;
  document.getElementById("dashTotalRevenue").textContent = formatNaira(yrR);
  document.getElementById("dashTotalExpenses").textContent = formatNaira(yrE);
  document.getElementById("dashNetProfit").textContent = formatNaira(yrP);
  document.getElementById("dashFooterUnits").textContent = yrU;
  document.getElementById("dashFooterRevenue").textContent = formatNaira(yrR);
  document.getElementById("dashFooterExpenses").textContent = formatNaira(yrE);
  document.getElementById("dashFooterNetProfit").textContent = formatNaira(yrP);
  renderTopItemsTables();
}

document.getElementById("dashboardYearSelect").addEventListener("change", renderDashboard);
document.getElementById("topSellingPeriodSelect").addEventListener("change", renderTopItemsTables);
document.getElementById("topRevenuePeriodSelect").addEventListener("change", renderTopItemsTables);

// ==========================================
// EXCEL & PDF EXPORTS
// ==========================================
function downloadExcelTable(filename, headers, rows) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = [headers.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\r\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "application/vnd.ms-excel;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function openReportPdf(title, headers, rows) {
  document.getElementById("reportPrintTitleLabel").textContent = title;
  document.getElementById("reportSheetContainer").innerHTML = `
    <h2 style="margin-top:0;">${escapeHtml(workspace.organization?.name || "Sales View")} — ${escapeHtml(title)}</h2>
    <p class="muted">Generated: ${new Date().toLocaleString()}</p>
    <table>
      <thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody>
    </table>
  `;
  document.getElementById("reportPrintModal").classList.remove("hidden");
}
document.getElementById("closeReportModalBtn").addEventListener("click", () => document.getElementById("reportPrintModal").classList.add("hidden"));
document.getElementById("printReportNowBtn").addEventListener("click", () => window.print());

document.getElementById("downloadFinancialExcelBtn").addEventListener("click", () => {
  const year = document.getElementById("dashboardYearSelect").value || "2026";
  const rows = Array.from(document.querySelectorAll("#annualMonthlyTableBody tr")).map((tr) =>
    Array.from(tr.children).map((td) => td.textContent.trim())
  );
  downloadExcelTable(`salesview_ledger_${year}`, ["Month", "Items Sold", "Amount Made", "Expenses", "Net Profit", "Top Item"], rows);
});
document.getElementById("downloadFinancialPdfBtn").addEventListener("click", () => {
  const year = document.getElementById("dashboardYearSelect").value || "2026";
  const rows = Array.from(document.querySelectorAll("#annualMonthlyTableBody tr")).map((tr) =>
    Array.from(tr.children).map((td) => td.textContent.trim())
  );
  openReportPdf(`Annual Ledger (${year})`, ["Month", "Items Sold", "Amount Made", "Expenses", "Net Profit", "Top Item"], rows);
});

document.getElementById("downloadPurchasesExcelBtn").addEventListener("click", () => {
  const rows = getFilteredPurchases().map((p) => [p.date, p.supplier, p.itemName, p.unitType, p.quantity, p.remainingToStock ?? p.quantity, p.unitCost, p.sellingPrice]);
  downloadExcelTable("salesview_purchases", ["Date", "Supplier", "Item", "Unit", "Bought", "Remaining", "Cost", "Selling"], rows);
});
document.getElementById("downloadPurchasesPdfBtn").addEventListener("click", () => {
  const rows = getFilteredPurchases().map((p) => [p.date, p.supplier, p.itemName, p.unitType, p.quantity, p.remainingToStock ?? p.quantity, formatNaira(p.unitCost), formatNaira(p.sellingPrice)]);
  openReportPdf("Purchase Records", ["Date", "Supplier", "Item", "Unit", "Bought", "Remaining", "Cost", "Selling"], rows);
});

document.getElementById("downloadSalesExcelBtn").addEventListener("click", () => {
  const d = salesDateInput.value || todayIso;
  const rows = (workspace.products || []).map((p) => {
    const draft = draftSalesItems[p.id] || { qty: 0, discount: 0 };
    return [p.name, p.sellingPrice, p.quantity, draft.qty, Math.max(0, p.quantity - draft.qty), draft.discount, Math.max(0, draft.qty * p.sellingPrice - draft.discount)];
  });
  downloadExcelTable(`salesview_daily_sales_${d}`, ["Item", "Price", "Bal B/F", "Qty Sold", "Bal After", "Discount", "Line Total"], rows);
});
document.getElementById("downloadSalesPdfBtn").addEventListener("click", () => {
  const d = salesDateInput.value || todayIso;
  const rows = (workspace.products || []).map((p) => {
    const draft = draftSalesItems[p.id] || { qty: 0, discount: 0 };
    return [p.name, formatNaira(p.sellingPrice), p.quantity, draft.qty, Math.max(0, p.quantity - draft.qty), formatNaira(draft.discount), formatNaira(Math.max(0, draft.qty * p.sellingPrice - draft.discount))];
  });
  openReportPdf(`Daily Sales (${d})`, ["Item", "Price", "Bal B/F", "Qty Sold", "Bal After", "Discount", "Line Total"], rows);
});

document.getElementById("downloadAllSalesHistoryExcelBtn").addEventListener("click", () => {
  const rows = Object.values(workspace.dailySalesByDate || {}).map((r) => [r.date, r.savedTime, r.recordedBy, r.totalUnits, r.totalDiscount, r.totalRevenue, r.totalProfit]);
  downloadExcelTable("salesview_sales_history", ["Date", "Time", "Recorded By", "Units", "Discount", "Revenue", "Profit"], rows);
});
document.getElementById("downloadAllSalesHistoryPdfBtn").addEventListener("click", () => {
  const rows = Object.values(workspace.dailySalesByDate || {}).map((r) => [r.date, r.savedTime, r.recordedBy, r.totalUnits, formatNaira(r.totalDiscount), formatNaira(r.totalRevenue), formatNaira(r.totalProfit)]);
  openReportPdf("Daily Sales History", ["Date", "Time", "Recorded By", "Units", "Discount", "Revenue", "Profit"], rows);
});

// ==========================================
// REFRESH & INIT
// ==========================================
function refreshAllViews() {
  syncPurchasesToProductsAndServices();
  document.getElementById("sidebarOrgName").textContent = workspace.organization?.name || "Organization";
  document.getElementById("sidebarOrgEmail").textContent = workspace.organization?.email || "";
  document.getElementById("orgNameInput").value = workspace.organization?.name || "";
  document.getElementById("orgEmailInput").value = workspace.organization?.email || "";
  applyLogoBranding();
  applyRolePermissionsUI();
  populateServiceSelect();
  populateInvoiceServiceSelect();
  renderServicesTable();
  renderPurchaseTable();
  loadDraftFromDayRecord(salesDateInput.value || todayIso);
  renderDailySalesSheet();
  renderSelectedMonthSales();
  renderSalesHistoryTable();
  renderPaymentsSummary();
  renderApprovalsTable();
  renderExpensesTable();
  renderCreditSummary();
  renderDashboard();
  renderTeamTable();
  renderDevicesTable();
}

async function initApp() {
  populateYearSelector();
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      currentUser = s.currentUser || null;
      rolePreviewOverride = s.rolePreviewOverride || "Full";
      if (currentUser?.orgId) await refreshWorkspaceFromD1();
    }
  } catch (err) {
    console.warn(err);
  }
  syncAppGate();
}

initApp();
