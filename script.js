// ==========================================
// 1. CLOUDFLARE WORKER + EMAILJS CONFIG
// ==========================================
const API_BASE_URL = "https://salesview-api.davidolufemik.workers.dev";
const APPROVAL_EMAIL = "salesview31@gmail.com";

const EMAILJS_PUBLIC_KEY = "SuO--k8QzvcLgu_Yj";
const EMAILJS_SERVICE_ID = "service_y5mvw33";
const EMAILJS_VERIFY_TEMPLATE_ID = "template_jco2o8r";
const EMAILJS_ORDER_TEMPLATE_ID = "template_1nwb5a5";

if (window.emailjs && EMAILJS_PUBLIC_KEY) {
  emailjs.init({ publicKey: EMAILJS_PUBLIC_KEY });
}

const SESSION_KEY = "sales_view_d1_session_v1";
const DEVICE_ID_KEY = "sales_view_d1_device_id_v1";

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
      periodicVerifyDays: 7,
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

let currentUser = null;
let workspace = createEmptyWorkspace();
let registeredDevices = [];
let orderApprovals = [];
let rolePreviewOverride = "Full";
let pendingPaymentDraft = null;
let currentPaymentCart = [];
let currentInvoiceCart = [];
let activeReceiptForPrint = null;

function setCloudStatus(text, isError = false) {
  const el = document.getElementById("cloudSyncBadge");
  if (!el) return;
  el.textContent = text;
  el.style.color = isError ? "#f87171" : "#2dd4bf";
}

function saveLocalSession() {
  localStorage.setItem(
    SESSION_KEY,
    JSON.stringify({ currentUser, rolePreviewOverride })
  );
}

async function apiRequest(path, method = "GET", body = null) {
  const opts = {
    method,
    headers: { "Content-Type": "application/json" }
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(`${API_BASE_URL}${path}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function sendEmailJsVerification(toEmail, username, code, purpose) {
  if (!window.emailjs) return false;
  try {
    await emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_VERIFY_TEMPLATE_ID, {
      to_email: toEmail,
      email: toEmail,
      name: username || "Sales View",
      username: username || "",
      code,
      purpose,
      message: `${purpose} code for ${username} (${toEmail}): ${code}`
    });
    return true;
  } catch (err) {
    console.warn("EmailJS verification failed:", err);
    return false;
  }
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
    await apiRequest("/api/workspace", "PUT", {
      orgId: currentUser.orgId,
      workspace
    });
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
    if (data.workspace) workspace = { ...createEmptyWorkspace(), ...data.workspace };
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
  setTimeout(() => { el.textContent = ""; }, 4000);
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
// PASSWORD SHOW/HIDE & PREVIEW BEFORE SEND
// ==========================================
document.querySelectorAll(".toggle-pw-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const input = document.getElementById(btn.dataset.target);
    if (!input) return;
    const isHidden = input.type === "password";
    input.type = isHidden ? "text" : "password";
    btn.textContent = isHidden ? "Hide" : "Show";
    if (btn.dataset.target === "regAdminPassword") {
      updateRegPasswordPreview();
    }
  });
});

function updateRegPasswordPreview() {
  const pwInput = document.getElementById("regAdminPassword");
  const previewEl = document.getElementById("regPasswordPreviewText");
  if (!pwInput || !previewEl) return;
  if (!pwInput.value) {
    previewEl.textContent = "(empty)";
  } else if (pwInput.type === "text") {
    previewEl.textContent = pwInput.value;
  } else {
    previewEl.textContent = "•".repeat(pwInput.value.length) + " (click Show to view)";
  }
}

document.getElementById("regAdminPassword").addEventListener("input", updateRegPasswordPreview);

// ==========================================
// AUTH MODES: SIGN IN, SIGN UP, STAFF ACTIVATE, FORGOT PW
// ==========================================
const authGateScreen = document.getElementById("authGateScreen");
const appShell = document.getElementById("appShell");
const modeSignInBtn = document.getElementById("modeSignInBtn");
const modeSignUpBtn = document.getElementById("modeSignUpBtn");
const modeActivateBtn = document.getElementById("modeActivateBtn");
const signInForm = document.getElementById("signInForm");
const signUpContainer = document.getElementById("signUpContainer");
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

  const titleMap = {
    signin: "Sign In to Sales View",
    signup: "Super Admin Sign Up",
    activate: "Activate Assigned Staff Account"
  };
  document.getElementById("authTitle").textContent = titleMap[mode] || "Sales View";
}

modeSignInBtn.addEventListener("click", () => setAuthMode("signin"));
modeSignUpBtn.addEventListener("click", () => setAuthMode("signup"));
modeActivateBtn.addEventListener("click", () => setAuthMode("activate"));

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

// Super Admin Sign Up
document.getElementById("superAdminRegForm").addEventListener("submit", async (e) => {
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
  btn.textContent = "Registering in Cloudflare D1...";

  try {
    const data = await apiRequest("/api/auth/signup", "POST", {
      orgName, orgEmail, username, email, password,
      deviceId: dev.deviceId, deviceName: dev.deviceName, platform: dev.platform
    });
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await sendEmailJsVerification(APPROVAL_EMAIL, username, code, "New Super Admin Sign Up");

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
    btn.textContent = "Create Super Admin Account & Send Verification";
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
    const data = await apiRequest("/api/auth/login", "POST", {
      identifier, password,
      deviceId: dev.deviceId, deviceName: dev.deviceName, platform: dev.platform
    });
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
    const data = await apiRequest("/api/auth/staff-activate", "POST", {
      email, username, password,
      deviceId: dev.deviceId, deviceName: dev.deviceName, platform: dev.platform
    });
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
function isActualSuperAdmin() {
  return Boolean(currentUser && Array.isArray(currentUser.roles) && currentUser.roles.includes("Super Admin"));
}
function getEffectiveRoles() {
  if (!currentUser) return [];
  const actual = Array.isArray(currentUser.roles) ? currentUser.roles : [];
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
  if (navBtn && !navBtn.classList.contains("hidden")) navBtn.classList.add("active");
  if (panel) panel.classList.add("active");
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
// TEAM INVITE & DEVICES RENDER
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
    showToast("teamToast", `Assigned ${email}. Staff can activate on their device.`);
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
    tbody.querySelectorAll("[data-del-usr]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        workspace.teamMembers = workspace.teamMembers.filter((u) => u.email !== btn.dataset.delUsr);
        await pushWorkspaceToD1();
        renderTeamTable();
      });
    });
  }
}

function renderDevicesTable() {
  const tbody = document.getElementById("devicesTableBody");
  if (!tbody) return;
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
  if (!tbody) return;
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

// ==========================================
// PAYMENTS + EMAILJS ORDER APPROVAL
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
  renderInvoicesHistory();
});

function populateServiceSelect() {
  payServiceSelect.innerHTML = `<option value="">-- Select an item / service --</option>`;
  (workspace.services || []).forEach((srv) => {
    const price = Number(srv.sellingPrice ?? 0);
    const opt = document.createElement("option");
    opt.value = srv.id;
    opt.dataset.name = srv.name;
    opt.dataset.sellingPrice = String(price);
    opt.textContent = `${srv.name} — ${formatNaira(price)}`;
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
    console.warn("Approval dispatch error:", err);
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

// ==========================================
// PURCHASES, SALES, EXPENSES, CREDIT, DASHBOARD & PRINT
// ==========================================
const purchDateInput = document.getElementById("purchDate");
const purchQtyInput = document.getElementById("purchQty");
const purchUnitCostInput = document.getElementById("purchUnitCost");
const purchSellingPriceInput = document.getElementById("purchSellingPrice");
purchDateInput.value = todayIso;

function syncPurchasesToProductsAndServices() {
  const agg = new Map();
  [...(workspace.purchases || [])].reverse().forEach((pur) => {
    const key = pur.itemName.trim().toLowerCase();
    if (!agg.has(key)) {
      agg.set(key, {
        id: "prod_" + btoa(key).replace(/=/g, ""),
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
  workspace.services = workspace.products.map((p) => ({ id: "srv_" + p.id, name: p.name, sellingPrice: p.sellingPrice }));
}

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
  await pushWorkspaceToD1();
  e.currentTarget.reset();
  purchDateInput.value = todayIso;
  updatePurchasePreview();
  renderPurchaseTable();
  renderDailySalesSheet();
  renderServicesTable();
  populateServiceSelect();
  showToast("purchaseToast", `Saved ${itemName}.`);
});

function renderPurchaseTable() {
  const tbody = document.getElementById("purchaseTableBody");
  const showFinance = canViewFinancials();
  const list = workspace.purchases || [];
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
          <td class="num"><span class="stock-badge stock-green">${p.remainingToStock ?? p.quantity}</span></td>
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

function renderDailySalesSheet() {
  const d = salesDateInput.value || todayIso;
  document.getElementById("salesDateDisplay").textContent = d;
  document.querySelectorAll(".sales-date-label").forEach((el) => (el.textContent = d));
  const tbody = document.getElementById("dailySalesTableBody");
  const showFinance = canViewFinancials();
  const allowDisc = canGiveDiscount();
  if (!(workspace.products || []).length) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:#64748b;">Add items in Purchase Records first.</td></tr>`;
    return;
  }
  let units = 0, discSum = 0, totalSum = 0, profSum = 0;
  tbody.innerHTML = workspace.products.map((p) => {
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
  await pushWorkspaceToD1();
  renderDashboard();
  showToast("salesToast", `Saved sales for ${d}.`);
});

document.getElementById("expDate").value = todayIso;
document.getElementById("expenseForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const amount = Math.max(0, parseFloat(document.getElementById("expAmount").value) || 0);
  const description = document.getElementById("expDescription").value.trim();
  if (!description || amount <= 0) return;
  workspace.expenses.unshift({
    id: "exp_" + Date.now(), date: document.getElementById("expDate").value || todayIso,
    category: document.getElementById("expCategory").value, amount,
    paymentMethod: document.getElementById("expPaymentMethod").value, description,
    reference: document.getElementById("expReference").value.trim()
  });
  await pushWorkspaceToD1();
  e.currentTarget.reset();
  document.getElementById("expDate").value = todayIso;
  renderExpensesTable();
  renderDashboard();
  showToast("expenseToast", "Saved expense.");
});

function renderExpensesTable() {
  const tbody = document.getElementById("expensesTableBody");
  const showFinance = canViewFinancials();
  const list = workspace.expenses || [];
  document.getElementById("expensesTabTotal").textContent = formatNaira(list.reduce((s, e) => s + Number(e.amount || 0), 0));
  tbody.innerHTML = !list.length
    ? `<tr><td colspan="8" style="text-align:center;color:#64748b;">No expenses recorded yet.</td></tr>`
    : list.map((e) => `
        <tr>
          <td>${escapeHtml(e.date)}</td>
          <td>${escapeHtml(e.category)}</td>
          <td>${escapeHtml(e.description)}</td>
          <td>${escapeHtml(e.paymentMethod)}</td>
          <td>${escapeHtml(e.reference || "—")}</td>
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(e.amount)}</td>
          <td>—</td>
          <td class="super-admin-col">—</td>
        </tr>
      `).join("");
}

document.getElementById("credDate").value = todayIso;
document.getElementById("creditEntryForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const customer = document.getElementById("credCustomer").value.trim();
  const totalOrder = Math.max(0, parseFloat(document.getElementById("credTotalOrder").value) || 0);
  const amountPaid = Math.max(0, parseFloat(document.getElementById("credAmountPaid").value) || 0);
  workspace.creditEntries.unshift({
    id: "cred_" + Date.now(), date: document.getElementById("credDate").value || todayIso, customer,
    channel: document.getElementById("credChannel").value, type: document.getElementById("credType").value,
    totalOrder, amountPaid, balanceDue: Math.max(0, totalOrder - amountPaid),
    notes: document.getElementById("credNotes").value.trim()
  });
  await pushWorkspaceToD1();
  e.currentTarget.reset();
  document.getElementById("credDate").value = todayIso;
  renderCreditSummary();
  showToast("creditToast", "Saved credit entry.");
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
          <td class="num finance-restricted ${showFinance ? "" : "hidden"}">${formatNaira(c.balanceDue)}</td>
          <td>${escapeHtml(c.notes || "—")}</td>
          <td>—</td>
        </tr>
      `).join("");
}

function renderServicesTable() {
  const tbody = document.getElementById("servicesTableBody");
  tbody.innerHTML = !(workspace.services || []).length
    ? `<tr><td colspan="3" style="text-align:center;color:#64748b;">No items yet.</td></tr>`
    : workspace.services.map((s) => `<tr><td>${escapeHtml(s.name)}</td><td class="num">${formatNaira(s.sellingPrice)}</td><td>Purchase Stock</td></tr>`).join("");
}

function populateYearSelector() {
  const sel = document.getElementById("dashboardYearSelect");
  sel.innerHTML = "";
  for (let y = 2026; y <= 2050; y++) {
    const o = document.createElement("option"); o.value = String(y); o.textContent = String(y); sel.appendChild(o);
  }
  sel.value = "2026";
}

function renderDashboard() {
  const year = document.getElementById("dashboardYearSelect").value || "2026";
  document.querySelectorAll(".dash-year-label").forEach((el) => (el.textContent = year));
  const showFinance = canViewFinancials();
  const sales = Object.values(workspace.dailySalesByDate || {}).filter((r) => r.date.startsWith(year + "-"));
  const exps = (workspace.expenses || []).filter((e) => e.date.startsWith(year + "-"));
  let yrU = 0, yrR = 0, yrE = 0, yrP = 0;
  const tbody = document.getElementById("annualMonthlyTableBody");
  tbody.innerHTML = MONTH_NAMES.map((mName, idx) => {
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
}

const receiptPrintModal = document.getElementById("receiptPrintModal");
function openReceiptPrintModal(payment) {
  activeReceiptForPrint = payment;
  document.getElementById("receiptSheetContainer").innerHTML = `
    <div class="receipt-copy-pane">
      <div>
        <div class="receipt-copy-header-top"><span class="receipt-copy-label">Retail Customer Copy</span><span><strong>No:</strong> ${escapeHtml(payment.receiptNo)}</span></div>
        <div class="receipt-header-row"><div><div class="receipt-org-name">${escapeHtml(workspace.organization?.name || "Sales View")}</div><div class="receipt-meta-small">Customer: <strong>${escapeHtml(payment.customerName)}</strong></div></div><div class="receipt-meta-small">${escapeHtml(payment.date)}</div></div>
        <div class="receipt-rows">
          <div class="receipt-line-item"><span>Items:</span><span>${escapeHtml(payment.serviceName)}</span></div>
          <div class="receipt-line-item"><span><strong>Total Paid:</strong></span><span><strong>${formatNaira(payment.amount)}</strong></span></div>
          <div class="receipt-line-item"><span>Mode / Status:</span><span>${escapeHtml(payment.modeOfPayment)} • ${escapeHtml(payment.statusOfPayment)}</span></div>
        </div>
      </div>
      <div class="receipt-footer-bw"><span>Issued by: ${escapeHtml(payment.recordedBy)}</span><span>Thank you!</span></div>
    </div>
  `;
  receiptPrintModal.classList.remove("hidden");
}
document.getElementById("closeReceiptModalBtn").addEventListener("click", () => receiptPrintModal.classList.add("hidden"));
document.getElementById("printReceiptNowBtn").addEventListener("click", () => window.print());

function refreshAllViews() {
  syncPurchasesToProductsAndServices();
  document.getElementById("sidebarOrgName").textContent = workspace.organization?.name || "Organization";
  document.getElementById("sidebarOrgEmail").textContent = workspace.organization?.email || "";
  document.getElementById("orgNameInput").value = workspace.organization?.name || "";
  document.getElementById("orgEmailInput").value = workspace.organization?.email || "";
  applyRolePermissionsUI();
  populateServiceSelect();
  renderServicesTable();
  renderPurchaseTable();
  loadDraftFromDayRecord(salesDateInput.value || todayIso);
  renderDailySalesSheet();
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
