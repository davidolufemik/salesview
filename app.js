(() => {
  "use strict";

  // =========================================================================
  // CONFIG: Cloudflare Worker API + EmailJS
  // =========================================================================
  const API_BASE = "[https://salesview-api.davidolufemik.workers.dev](https://salesview-api.davidolufemik.workers.dev)";
  const DEFAULT_ORG_EMAIL = "salesview31@gmail.com";
  const DEFAULT_ORG_NAME = "Salesview";
  const OWNER_ALERT_EMAIL = DEFAULT_ORG_EMAIL;

  const EMAILJS_CONFIG = {
    publicKey: "SuO--k8QzvcLgu_Yj",
    serviceId: "service_y5mvw33",
    verificationTemplateId: "template_jco2o8r"
  };

  // =========================================================================
  // STORAGE KEYS & STATE
  // =========================================================================
  const SESSION_STORAGE_KEY = "salesview_session_v1";
  const USERS_STORAGE_KEY = "salesview_users_v1";
  const RESET_CODES_KEY = "salesview_reset_codes_v1";
  const LOCAL_CACHE_PREFIX = "salesview_cache_v1_";

  const state = {
    sessionToken: null,
    currentUser: null,
    rolePreview: "Full",
    org: {
      orgName: DEFAULT_ORG_NAME,
      orgEmail: DEFAULT_ORG_EMAIL,
      logoDataUrl: "",
      themeColor: "#1d5bbf",
      themeAccent: "#14b8a6"
    },
    purchases: [],
    salesSheets: {},
    salesPreviewItems: [],
    payments: [],
    invoices: [],
    expenses: [],
    credits: [],
    team: [],
    devices: [],
    customServices: [],
    approvals: [],
    activeSalesDate: todayISO(),
    activePaymentSummaryDate: todayISO(),
    activeLedgerYear: String(new Date().getFullYear()),
    pendingPaymentDraft: null,
    pendingSignUpData: null,
    pendingResetEmail: null,
    selectedPaymentItems: [],
    selectedInvoiceItems: [],
    lastReceiptData: null,
    lastInvoiceData: null,
    lastReportHtml: "",
    lastReportTitle: "Report Preview"
  };

  // =========================================================================
  // DOM HELPERS
  // =========================================================================
  const $ = (id) => document.getElementById(id);
  const esc = (str) =>
    String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  function todayISO() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function nowTimeStr() {
    return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function formatMoney(val) {
    const num = Number(val || 0);
    return (
      "₦" +
      num.toLocaleString("en-NG", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      })
    );
  }

  function showToast(elId, msg, isError = false) {
    const el = $(elId);
    if (!el) return;
    el.textContent = msg;
    el.style.color = isError ? "#b91c1c" : "#0f766e";
    clearTimeout(el._timer);
    el._timer = setTimeout(() => {
      el.textContent = "";
    }, 4500);
  }

  function setBannerMessage(elId, msg, isSuccess = false) {
    const el = $(elId);
    if (!el) return;
    if (!msg) {
      el.textContent = "";
      el.classList.add("hidden");
      return;
    }
    el.textContent = msg;
    el.style.color = isSuccess ? "#0f766e" : "#b91c1c";
    el.classList.remove("hidden");
  }

  function setButtonBusy(btnId, busy, busyLabel) {
    const btn = $(btnId);
    if (!btn) return;
    if (busy) {
      if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = busyLabel;
    } else {
      btn.disabled = false;
      if (btn.dataset.origLabel) btn.textContent = btn.dataset.origLabel;
    }
  }

  // =========================================================================
  // CRYPTO & LOCAL AUTH STORE (Fallback when Worker auth is unreachable)
  // =========================================================================
  async function hashPassword(password, salt = "salesview_salt_v1") {
    try {
      if (window.crypto && window.crypto.subtle) {
        const enc = new TextEncoder().encode(`${salt}:${password}`);
        const buf = await window.crypto.subtle.digest("SHA-256", enc);
        return Array.from(new Uint8Array(buf))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
      }
    } catch (_) {}
    return `fallback_${btoa(unescape(encodeURIComponent(password)))}`;
  }

  function loadLocalUsers() {
    try {
      const raw = localStorage.getItem(USERS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveLocalUsers(users) {
    try {
      localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(users));
    } catch (_) {}
  }

  function loadResetCodes() {
    try {
      return JSON.parse(localStorage.getItem(RESET_CODES_KEY) || "{}");
    } catch (_) {
      return {};
    }
  }

  function saveResetCodes(map) {
    try {
      localStorage.setItem(RESET_CODES_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  function recordDevice() {
    const info = {
      device: navigator.userAgent.slice(0, 48) || "Browser",
      platform: navigator.platform || "Web",
      lastSeen: todayISO()
    };
    const idx = state.devices.findIndex((d) => d.device === info.device);
    if (idx >= 0) state.devices[idx] = info;
    else state.devices.unshift(info);
    state.devices = state.devices.slice(0, 10);
  }

  // =========================================================================
  // API CLIENT (Cloudflare Worker + Local Cache Fallback)
  // =========================================================================
  function getCacheKey(orgEmail) {
    return LOCAL_CACHE_PREFIX + String(orgEmail || "default").toLowerCase();
  }

  function saveLocalCache() {
    try {
      const key = getCacheKey(state.org.orgEmail);
      localStorage.setItem(
        key,
        JSON.stringify({
          org: state.org,
          purchases: state.purchases,
          salesSheets: state.salesSheets,
          payments: state.payments,
          invoices: state.invoices,
          expenses: state.expenses,
          credits: state.credits,
          team: state.team,
          devices: state.devices,
          customServices: state.customServices,
          approvals: state.approvals
        })
      );
    } catch (_) {}
  }

  function loadLocalCache(orgEmail) {
    try {
      const raw = localStorage.getItem(getCacheKey(orgEmail));
      if (!raw) return false;
      const data = JSON.parse(raw);
      hydrateStateFromPayload(data);
      return true;
    } catch (_) {
      return false;
    }
  }

  function hydrateStateFromPayload(data) {
    if (!data || typeof data !== "object") return;
    if (data.org) state.org = { ...state.org, ...data.org };
    if (Array.isArray(data.purchases)) state.purchases = data.purchases;
    if (data.salesSheets && typeof data.salesSheets === "object") state.salesSheets = data.salesSheets;
    if (Array.isArray(data.payments)) state.payments = data.payments;
    if (Array.isArray(data.invoices)) state.invoices = data.invoices;
    if (Array.isArray(data.expenses)) state.expenses = data.expenses;
    if (Array.isArray(data.credits)) state.credits = data.credits;
    if (Array.isArray(data.team)) state.team = data.team;
    if (Array.isArray(data.devices)) state.devices = data.devices;
    if (Array.isArray(data.customServices)) state.customServices = data.customServices;
    if (Array.isArray(data.approvals)) state.approvals = data.approvals;
  }

  async function apiRequest(path, options = {}, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (state.sessionToken) {
      headers.Authorization = `Bearer ${state.sessionToken}`;
    }
    try {
      const res = await fetch(`${API_BASE}${path}`, {
        ...options,
        headers,
        signal: controller.signal
      });
      const text = await res.text();
      let json = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch (_) {
        json = { error: text || "Invalid server response" };
      }
      if (!res.ok) {
        const err = new Error(json.error || json.message || `HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  function isNetworkOrRouteUnavailable(err) {
    if (!err) return false;
    if (err.name === "AbortError" || err instanceof TypeError) return true;
    return [404, 405, 500, 502, 503, 504].includes(Number(err.status));
  }

  async function syncFromCloud() {
    if (!state.sessionToken || String(state.sessionToken).startsWith("local_")) return;
    try {
      const data = await apiRequest("/api/state", { method: "GET" });
      hydrateStateFromPayload(data);
      recordDevice();
      saveLocalCache();
      applyBrandingTheme();
      renderAll();
    } catch (err) {
      console.warn("Cloud sync warning:", err.message);
    }
  }

  async function pushPatchToCloud(section, payload) {
    saveLocalCache();
    if (!state.sessionToken || String(state.sessionToken).startsWith("local_")) return;
    try {
      await apiRequest("/api/state", {
        method: "POST",
        body: JSON.stringify({ section, payload })
      });
    } catch (err) {
      console.warn("Cloud push warning:", err.message);
    }
  }

  // =========================================================================
  // EMAILJS VERIFICATION & RESET SENDER
  // =========================================================================
  async function sendVerificationEmail(toEmail, code, purpose = "verification", orgName = "") {
    if (
      !EMAILJS_CONFIG.publicKey ||
      !EMAILJS_CONFIG.serviceId ||
      !EMAILJS_CONFIG.verificationTemplateId ||
      EMAILJS_CONFIG.publicKey.startsWith("YOUR_") ||
      EMAILJS_CONFIG.serviceId.startsWith("YOUR_") ||
      EMAILJS_CONFIG.verificationTemplateId.startsWith("YOUR_")
    ) {
      console.info(`[EmailJS Dev Fallback] ${purpose} code for ${toEmail}: ${code}`);
      return { devFallback: true };
    }

    try {
      const res = await fetch("[https://api.emailjs.com/api/v1.0/email/send](https://api.emailjs.com/api/v1.0/email/send)", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          service_id: EMAILJS_CONFIG.serviceId,
          template_id: EMAILJS_CONFIG.verificationTemplateId,
          user_id: EMAILJS_CONFIG.publicKey,
          template_params: {
            to_email: OWNER_ALERT_EMAIL,
            applicant_email: toEmail,
            code,
            purpose,
            org_name: orgName || DEFAULT_ORG_NAME
          }
        })
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(text || `EmailJS failed (${res.status})`);
      }
      return { sent: true };
    } catch (err) {
      console.warn("EmailJS send error:", err);
      throw err;
    }
  }

  // =========================================================================
  // ROLE & PERMISSIONS
  // =========================================================================
  function getEffectiveRole() {
    const roles = state.currentUser?.roles || [];
    const isSuper = roles.includes("Super Admin");
    if (isSuper && state.rolePreview !== "Full") {
      return state.rolePreview;
    }
    if (isSuper) return "Super Admin";
    if (roles.includes("Accountant")) return "Accountant";
    return "Salesman";
  }

  function canViewFinance() {
    const role = getEffectiveRole();
    return role === "Super Admin" || role === "Accountant";
  }

  function isSuperAdmin() {
    const roles = state.currentUser?.roles || [];
    return roles.includes("Super Admin") && getEffectiveRole() === "Super Admin";
  }

  function isTabAllowedForRole(tab, role) {
    if (role === "Super Admin") return true;
    const t = String(tab || "").toLowerCase();
    if (role === "Accountant") {
      return !["settings", "team", "team-settings"].includes(t);
    }
    return [
      "sales",
      "daily-sales",
      "payments",
      "payment",
      "expenses",
      "expense",
      "credits",
      "credit"
    ].includes(t);
  }

  function applyRoleVisibility() {
    const role = getEffectiveRole();
    const showFinance = canViewFinance();
    document.querySelectorAll(".finance-restricted").forEach((el) => {
      el.classList.toggle("hidden", !showFinance);
    });

    const superCol = isSuperAdmin();
    document.querySelectorAll(".super-admin-col").forEach((el) => {
      el.classList.toggle("hidden", !superCol);
    });

    const switcherBox = $("superAdminRoleSwitcherBox");
    if (switcherBox) {
      const hasSuper = (state.currentUser?.roles || []).includes("Super Admin");
      switcherBox.classList.toggle("hidden", !hasSuper);
    }

    let firstAllowedBtn = null;
    let activeBtnIsAllowed = false;
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      const allowed = isTabAllowedForRole(btn.dataset.tab, role);
      btn.classList.toggle("hidden", !allowed);
      if (allowed && !firstAllowedBtn) firstAllowedBtn = btn;
      if (allowed && btn.classList.contains("active")) activeBtnIsAllowed = true;
    });

    if (!activeBtnIsAllowed && firstAllowedBtn) {
      const tab = firstAllowedBtn.dataset.tab;
      document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b === firstAllowedBtn));
      document.querySelectorAll(".tab-panel").forEach((p) => {
        p.classList.toggle("active", p.id === `tab-${tab}`);
      });
    }
  }

  // =========================================================================
  // BRANDING & COLOR EXTRACTION FROM LOGO
  // =========================================================================
  function applyBrandingTheme() {
    const primary = state.org.themeColor || "#1d5bbf";
    const accent = state.org.themeAccent || "#14b8a6";
    document.documentElement.style.setProperty("--brand-primary", primary);
    document.documentElement.style.setProperty("--brand-accent", accent);

    $("sidebarOrgName").textContent = state.org.orgName || DEFAULT_ORG_NAME;
    $("sidebarOrgEmail").textContent = state.org.orgEmail || DEFAULT_ORG_EMAIL;
    $("mobileOrgLabel").textContent = state.org.orgName || DEFAULT_ORG_NAME;

    const logoUrl = state.org.logoDataUrl || "";
    const sidebarImg = $("sidebarCustomLogo");
    const sidebarSvg = $("sidebarDefaultLogo");
    const previewImg = $("settingsLogoPreview");
    const placeholder = $("settingsLogoPlaceholder");

    if (logoUrl) {
      sidebarImg.src = logoUrl;
      sidebarImg.classList.remove("hidden");
      sidebarSvg.classList.add("hidden");
      previewImg.src = logoUrl;
      previewImg.classList.remove("hidden");
      placeholder.classList.add("hidden");
    } else {
      sidebarImg.classList.add("hidden");
      sidebarSvg.classList.remove("hidden");
      previewImg.classList.add("hidden");
      placeholder.classList.remove("hidden");
    }
  }

  function extractLogoColors(dataUrl) {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = 32;
          canvas.height = 32;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, 32, 32);
          const data = ctx.getImageData(0, 0, 32, 32).data;
          let rSum = 0, gSum = 0, bSum = 0, count = 0;
          for (let i = 0; i < data.length; i += 4) {
            const a = data[i + 3];
            const r = data[i], g = data[i + 1], b = data[i + 2];
            if (a > 180 && !(r > 240 && g > 240 && b > 240)) {
              rSum += r; gSum += g; bSum += b; count++;
            }
          }
          if (!count) return resolve({ primary: "#1d5bbf", accent: "#14b8a6" });
          const r = Math.round(rSum / count);
          const g = Math.round(gSum / count);
          const b = Math.round(bSum / count);
          const toHex = (n) => n.toString(16).padStart(2, "0");
          const primary = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
          const accent = `#${toHex(Math.min(255, g + 25))}${toHex(Math.min(255, b + 35))}${toHex(Math.max(40, r - 20))}`;
          resolve({ primary, accent });
        } catch (_) {
          resolve({ primary: "#1d5bbf", accent: "#14b8a6" });
        }
      };
      img.onerror = () => resolve({ primary: "#1d5bbf", accent: "#14b8a6" });
      img.src = dataUrl;
    });
  }

  // =========================================================================
  // AUTH GATE & SESSION
  // =========================================================================
  function setAuthMode(mode) {
    $("modeSignInBtn").classList.toggle("active", mode === "signin");
    $("modeSignUpBtn").classList.toggle("active", mode === "signup");
    $("modeActivateBtn").classList.toggle("active", mode === "activate");

    $("signInForm").classList.toggle("hidden", mode !== "signin");
    $("forgotPwContainer").classList.add("hidden");
    $("signUpContainer").classList.toggle("hidden", mode !== "signup");
    $("activateContainer").classList.toggle("hidden", mode !== "activate");

    setBannerMessage("signInError", "");
    setBannerMessage("regError", "");
    setBannerMessage("actError", "");

    const titles = {
      signin: "Sign In to Sales View",
      signup: "Create Super Admin Account",
      activate: "Activate Staff Account"
    };
    $("authTitle").textContent = titles[mode] || "Sales View";
  }

  function enterAppShell(sessionPayload) {
    state.sessionToken = sessionPayload.token || `local_${Date.now()}`;
    state.currentUser = sessionPayload.user || null;
    if (sessionPayload.org) {
      state.org = { ...state.org, ...sessionPayload.org };
    }
    try {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(sessionPayload));
    } catch (_) {}

    loadLocalCache(state.org.orgEmail);
    recordDevice();
    saveLocalCache();

    $("authGateScreen").classList.add("hidden");
    $("appShell").classList.remove("hidden");

    $("sidebarUserName").textContent = state.currentUser?.username || state.currentUser?.email || "User";
    $("sidebarUserEmail").textContent = state.currentUser?.email || "";
    const rolesWrap = $("sidebarUserRoles");
    rolesWrap.innerHTML = (state.currentUser?.roles || [])
      .map((r) => `<span class="role-pill">${esc(r)}</span>`)
      .join("");

    applyBrandingTheme();
    applyRoleVisibility();
    initDateDefaults();
    renderAll();
    syncFromCloud();
  }

  function signOut() {
    state.sessionToken = null;
    state.currentUser = null;
    state.rolePreview = "Full";
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch (_) {}
    $("appShell").classList.add("hidden");
    $("authGateScreen").classList.remove("hidden");
    setAuthMode("signin");
  }

  function initAuthListeners() {
    $("modeSignInBtn").addEventListener("click", () => setAuthMode("signin"));
    $("modeSignUpBtn").addEventListener("click", () => setAuthMode("signup"));
    $("modeActivateBtn").addEventListener("click", () => setAuthMode("activate"));

    document.querySelectorAll(".toggle-pw-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = $(btn.dataset.target);
        if (!input) return;
        const isPw = input.type === "password";
        input.type = isPw ? "text" : "password";
        btn.textContent = isPw ? "Hide" : "Show";
      });
    });

    $("regAdminPassword").addEventListener("input", (e) => {
      const v = e.target.value;
      $("regPasswordPreviewText").textContent = v ? `${v.length} chars` : "(empty)";
    });

    $("signInForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const identifier = $("signInIdentifier").value.trim().toLowerCase();
      const password = $("signInPassword").value;
      setBannerMessage("signInError", "");
      setButtonBusy("signInSubmitBtn", true, "Signing In...");

      try {
        try {
          const res = await apiRequest("/api/auth/login", {
            method: "POST",
            body: JSON.stringify({ identifier, password })
          });
          enterAppShell(res);
          return;
        } catch (err) {
          if (!isNetworkOrRouteUnavailable(err)) throw err;
        }

        const users = loadLocalUsers();
        const pwHash = await hashPassword(password);
        const match = users.find(
          (u) =>
            String(u.email || "").toLowerCase() === identifier ||
            String(u.username || "").toLowerCase() === identifier
        );

        if (!match) {
          throw new Error(
            "Account not found. Switch to 'Super Admin Sign Up' to create an account or 'Activate Staff' to activate."
          );
        }
        if (match.passwordHash !== pwHash) {
          throw new Error("Incorrect password.");
        }

        enterAppShell({
          token: `local_sess_${Date.now()}`,
          user: {
            username: match.username,
            email: match.email,
            roles: match.roles || ["Super Admin"]
          },
          org: {
            orgName: match.orgName || DEFAULT_ORG_NAME,
            orgEmail: match.orgEmail || DEFAULT_ORG_EMAIL
          }
        });
      } catch (err) {
        setBannerMessage("signInError", err.message || "Sign in failed.");
      } finally {
        setButtonBusy("signInSubmitBtn", false);
      }
    });

    $("openForgotPwBtn").addEventListener("click", () => {
      $("signInForm").classList.add("hidden");
      $("forgotPwContainer").classList.remove("hidden");
      $("forgotPwRequestForm").classList.remove("hidden");
      $("forgotPwResetForm").classList.add("hidden");
      setBannerMessage("forgotError", "");
      setBannerMessage("resetError", "");
    });
    $("cancelForgotPwBtn").addEventListener("click", () => {
      $("forgotPwContainer").classList.add("hidden");
      $("signInForm").classList.remove("hidden");
    });

    $("forgotPwRequestForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = $("forgotEmail").value.trim().toLowerCase();
      setBannerMessage("forgotError", "");
      let code = String(Math.floor(100000 + Math.random() * 900000));

      try {
        try {
          const res = await apiRequest("/api/auth/forgot-password", {
            method: "POST",
            body: JSON.stringify({ email })
          });
          if (res.code) code = String(res.code);
        } catch (err) {
          if (!isNetworkOrRouteUnavailable(err)) throw err;
        }

        const codes = loadResetCodes();
        codes[email] = { code, expiresAt: Date.now() + 15 * 60 * 1000 };
        saveResetCodes(codes);

        state.pendingResetEmail = email;
        const sent = await sendVerificationEmail(email, code, "password_reset");
        $("forgotPwRequestForm").classList.add("hidden");
        $("forgotPwResetForm").classList.remove("hidden");
        if (sent.devFallback) {
          setBannerMessage("resetError", `Offline/Dev reset code: ${code}`, true);
        }
      } catch (err) {
        setBannerMessage("forgotError", err.message);
      }
    });

    $("forgotPwResetForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = $("resetCodeInput").value.trim();
      const newPassword = $("newResetPassword").value;
      const email = state.pendingResetEmail;
      setBannerMessage("resetError", "");

      try {
        try {
          await apiRequest("/api/auth/reset-password", {
            method: "POST",
            body: JSON.stringify({ email, code, newPassword })
          });
        } catch (err) {
          if (!isNetworkOrRouteUnavailable(err)) throw err;
          const codes = loadResetCodes();
          const saved = codes[email];
          if (!saved || saved.code !== code || Date.now() > saved.expiresAt) {
            throw new Error("Invalid or expired reset code.");
          }
          delete codes[email];
          saveResetCodes(codes);
        }

        const users = loadLocalUsers();
        const pwHash = await hashPassword(newPassword);
        const idx = users.findIndex((u) => String(u.email).toLowerCase() === email);
        if (idx >= 0) {
          users[idx].passwordHash = pwHash;
          saveLocalUsers(users);
        }

        $("forgotPwContainer").classList.add("hidden");
        $("signInForm").classList.remove("hidden");
        $("signInIdentifier").value = email || "";
        setBannerMessage("signInError", "Password updated. Sign in now.", true);
      } catch (err) {
        setBannerMessage("resetError", err.message);
      }
    });

    $("superAdminRegForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pw = $("regAdminPassword").value;
      const pw2 = $("regAdminPasswordConfirm").value;
      if (pw !== pw2) {
        setBannerMessage("regError", "Passwords do not match.");
        return;
      }
      setBannerMessage("regError", "");
      setButtonBusy("sendSignUpBtn", true, "Sending Code...");

      const payload = {
        orgName: $("regOrgName").value.trim(),
        orgEmail: $("regOrgEmail").value.trim().toLowerCase(),
        username: $("regUsername").value.trim(),
        adminEmail: $("regAdminEmail").value.trim().toLowerCase(),
        password: pw
      };

      let code = String(Math.floor(100000 + Math.random() * 900000));

      try {
        try {
          const res = await apiRequest("/api/auth/register-init", {
            method: "POST",
            body: JSON.stringify(payload)
          });
          if (res.code) code = String(res.code);
        } catch (err) {
          if (!isNetworkOrRouteUnavailable(err)) throw err;
        }

        state.pendingSignUpData = { ...payload, code };
        const sent = await sendVerificationEmail(payload.adminEmail, code, "signup", payload.orgName);

        $("superAdminRegForm").classList.add("hidden");
        $("signUpVerifyForm").classList.remove("hidden");
        $("signUpVerifyNotice").textContent = sent.devFallback
          ? `Dev/Offline mode: Enter verification code ${code} (also logged in console).`
          : `A 6-digit verification code has been sent to the administrator (${OWNER_ALERT_EMAIL}).`;
      } catch (err) {
        setBannerMessage("regError", err.message);
      } finally {
        setButtonBusy("sendSignUpBtn", false);
      }
    });

    $("resendSignUpCodeBtn").addEventListener("click", async () => {
      if (!state.pendingSignUpData) return;
      const code = String(Math.floor(100000 + Math.random() * 900000));
      state.pendingSignUpData.code = code;
      setBannerMessage("signUpVerifyError", "");
      try {
        const sent = await sendVerificationEmail(
          state.pendingSignUpData.adminEmail,
          code,
          "signup",
          state.pendingSignUpData.orgName
        );
        $("signUpVerifyNotice").textContent = sent.devFallback
          ? `Dev/Offline mode: New code is ${code}.`
          : `Resent verification code to the administrator (${OWNER_ALERT_EMAIL}).`;
      } catch (err) {
        setBannerMessage("signUpVerifyError", err.message || "Failed to resend code.");
      }
    });

    $("cancelSignUpVerifyBtn").addEventListener("click", () => {
      $("signUpVerifyForm").classList.add("hidden");
      $("superAdminRegForm").classList.remove("hidden");
    });

    $("signUpVerifyForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const enteredCode = $("signUpVerifyCode").value.trim();
      const pending = state.pendingSignUpData;
      if (!pending) {
        setBannerMessage("signUpVerifyError", "Registration session expired. Please start again.");
        return;
      }
      setBannerMessage("signUpVerifyError", "");
      setButtonBusy("confirmSignUpVerifyBtn", true, "Creating...");

      try {
        try {
          const res = await apiRequest("/api/auth/register-verify", {
            method: "POST",
            body: JSON.stringify({ ...pending, code: enteredCode })
          });
          enterAppShell(res);
          return;
        } catch (err) {
          if (!isNetworkOrRouteUnavailable(err)) throw err;
        }

        if (enteredCode !== String(pending.code)) {
          throw new Error("Invalid 6-digit verification code.");
        }

        const users = loadLocalUsers();
        const pwHash = await hashPassword(pending.password);
        const existingIdx = users.findIndex(
          (u) => String(u.email).toLowerCase() === pending.adminEmail
        );
        const account = {
          username: pending.username,
          email: pending.adminEmail,
          passwordHash: pwHash,
          roles: ["Super Admin"],
          orgName: pending.orgName,
          orgEmail: pending.orgEmail
        };
        if (existingIdx >= 0) users[existingIdx] = account;
        else users.push(account);
        saveLocalUsers(users);

        state.org.orgName = pending.orgName;
        state.org.orgEmail = pending.orgEmail;
        state.team = [
          {
            name: pending.username,
            email: pending.adminEmail,
            roles: ["Super Admin"],
            status: "Active"
          }
        ];
        saveLocalCache();

        enterAppShell({
          token: `local_sess_${Date.now()}`,
          user: {
            username: pending.username,
            email: pending.adminEmail,
            roles: ["Super Admin"]
          },
          org: {
            orgName: pending.orgName,
            orgEmail: pending.orgEmail
          }
        });
      } catch (err) {
        setBannerMessage("signUpVerifyError", err.message);
      } finally {
        setButtonBusy("confirmSignUpVerifyBtn", false);
      }
    });

    $("staffActivateForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = $("actEmail").value.trim().toLowerCase();
      const username = $("actUsername").value.trim();
      const password = $("actPassword").value;
      setBannerMessage("actError", "");
      setButtonBusy("activateSubmitBtn", true, "Activating...");

      try {
        try {
          const res = await apiRequest("/api/auth/activate-staff", {
            method: "POST",
            body: JSON.stringify({ email, username, password })
          });
          enterAppShell(res);
          return;
        } catch (err) {
          if (!isNetworkOrRouteUnavailable(err)) throw err;
        }

        let assignedRoles = ["Salesman"];
        let matchedOrgName = DEFAULT_ORG_NAME;
        let matchedOrgEmail = DEFAULT_ORG_EMAIL;

        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (!k || !k.startsWith(LOCAL_CACHE_PREFIX)) continue;
          try {
            const cached = JSON.parse(localStorage.getItem(k) || "{}");
            const member = (cached.team || []).find(
              (m) => String(m.email || "").toLowerCase() === email
            );
            if (member) {
              assignedRoles = member.roles?.length ? member.roles : ["Salesman"];
              matchedOrgName = cached.org?.orgName || DEFAULT_ORG_NAME;
              matchedOrgEmail = cached.org?.orgEmail || DEFAULT_ORG_EMAIL;
              member.status = "Active";
              localStorage.setItem(k, JSON.stringify(cached));
              break;
            }
          } catch (_) {}
        }

        const users = loadLocalUsers();
        const pwHash = await hashPassword(password);
        const existingIdx = users.findIndex((u) => String(u.email).toLowerCase() === email);
        const staffUser = {
          username,
          email,
          passwordHash: pwHash,
          roles: assignedRoles,
          orgName: matchedOrgName,
          orgEmail: matchedOrgEmail
        };
        if (existingIdx >= 0) users[existingIdx] = staffUser;
        else users.push(staffUser);
        saveLocalUsers(users);

        enterAppShell({
          token: `local_sess_${Date.now()}`,
          user: { username, email, roles: assignedRoles },
          org: { orgName: matchedOrgName, orgEmail: matchedOrgEmail }
        });
      } catch (err) {
        setBannerMessage("actError", err.message);
      } finally {
        setButtonBusy("activateSubmitBtn", false);
      }
    });
  }

  // =========================================================================
  // NAVIGATION & SIDEBAR
  // =========================================================================
  function initNavListeners() {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab;
        if (!isTabAllowedForRole(tab, getEffectiveRole())) return;
        document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".tab-panel").forEach((p) => {
          p.classList.toggle("active", p.id === `tab-${tab}`);
        });
        closeMobileSidebar();
      });
    });

    $("mobileMenuToggle").addEventListener("click", () => {
      $("sidebar").classList.add("open");
      $("sidebarBackdrop").classList.remove("hidden");
    });
    $("sidebarBackdrop").addEventListener("click", closeMobileSidebar);

    $("mobileSignOutBtn").addEventListener("click", signOut);
    $("logoutSwitchUserBtn").addEventListener("click", signOut);
    $("refreshCloudBtn").addEventListener("click", syncFromCloud);

    $("activeRoleSelect").addEventListener("change", (e) => {
      state.rolePreview = e.target.value;
      applyRoleVisibility();
      renderAll();
    });

    $("copyOrgEmailBtn").addEventListener("click", async () => {
      const email = state.org.orgEmail || DEFAULT_ORG_EMAIL;
      try {
        await navigator.clipboard.writeText(email);
        $("copyEmailStatus").textContent = "Copied";
        setTimeout(() => { $("copyEmailStatus").textContent = "Copy"; }, 1800);
      } catch (_) {}
    });
  }

  function closeMobileSidebar() {
    $("sidebar").classList.remove("open");
    $("sidebarBackdrop").classList.add("hidden");
  }

  // =========================================================================
  // CATALOG & STOCK AGGREGATION
  // =========================================================================
  function getCatalogItems() {
    const map = new Map();
    for (const p of state.purchases) {
      const key = String(p.itemName || "").trim().toLowerCase();
      if (!key) continue;
      const existing = map.get(key) || {
        name: p.itemName,
        unit: p.unitType || "pcs",
        bought: 0,
        sold: 0,
        costPrice: Number(p.unitCost || 0),
        sellingPrice: Number(p.sellingPrice || 0),
        minLevel: Number(p.minLevel ?? 5),
        reorderLevel: Number(p.reorderLevel ?? 15),
        maxLevel: Number(p.maxLevel ?? 100),
        source: "Purchase"
      };
      existing.bought += Number(p.qty || 0);
      existing.costPrice = Number(p.unitCost || existing.costPrice);
      existing.sellingPrice = Number(p.sellingPrice || existing.sellingPrice);
      map.set(key, existing);
    }

    for (const sheet of Object.values(state.salesSheets)) {
      for (const row of sheet.items || []) {
        const key = String(row.itemName || "").trim().toLowerCase();
        const existing = map.get(key);
        if (existing) existing.sold += Number(row.qtySold || 0);
      }
    }

    for (const svc of state.customServices) {
      const key = String(svc.name || "").trim().toLowerCase();
      if (!key || map.has(key)) continue;
      map.set(key, {
        name: svc.name,
        unit: "service",
        bought: 0,
        sold: 0,
        costPrice: 0,
        sellingPrice: Number(svc.price || 0),
        minLevel: 0,
        reorderLevel: 0,
        maxLevel: 0,
        source: "Custom Service"
      });
    }

    return Array.from(map.values()).map((item) => ({
      ...item,
      remaining: Math.max(0, item.bought - item.sold)
    }));
  }

  // =========================================================================
  // 1. DASHBOARD & ANNUAL LEDGER
  // =========================================================================
  function initYearSelector() {
    const sel = $("dashboardYearSelect");
    const years = new Set([String(new Date().getFullYear())]);
    state.purchases.forEach((p) => p.date && years.add(p.date.slice(0, 4)));
    Object.keys(state.salesSheets).forEach((d) => years.add(d.slice(0, 4)));
    state.expenses.forEach((e) => e.date && years.add(e.date.slice(0, 4)));
    const sorted = Array.from(years).sort().reverse();
    sel.innerHTML = sorted.map((y) => `<option value="${y}">${y}</option>`).join("");
    if (!sorted.includes(state.activeLedgerYear)) state.activeLedgerYear = sorted[0];
    sel.value = state.activeLedgerYear;
  }

  function getPeriodCutoff(period) {
    const now = new Date();
    const cutoff = new Date(now);
    if (period === "weekly") cutoff.setDate(now.getDate() - 7);
    else if (period === "monthly") cutoff.setMonth(now.getMonth() - 1);
    else if (period === "quarterly") cutoff.setMonth(now.getMonth() - 3);
    else if (period === "half-yearly") cutoff.setMonth(now.getMonth() - 6);
    else cutoff.setFullYear(now.getFullYear() - 1);
    return cutoff.toISOString().slice(0, 10);
  }

  function renderDashboard() {
    initYearSelector();
    const yr = state.activeLedgerYear;
    document.querySelectorAll(".dash-year-label").forEach((el) => (el.textContent = yr));

    const monthNames = [
      "January", "February", "March", "April", "May", "June",
      "July", "August", "September", "October", "November", "December"
    ];

    const monthlyStats = Array.from({ length: 12 }, (_, m) => ({
      monthIndex: m,
      label: monthNames[m],
      units: 0,
      revenue: 0,
      expenses: 0,
      itemMap: new Map()
    }));

    for (const [dateStr, sheet] of Object.entries(state.salesSheets)) {
      if (!dateStr.startsWith(yr + "-")) continue;
      const mIdx = Number(dateStr.slice(5, 7)) - 1;
      if (mIdx < 0 || mIdx > 11) continue;
      for (const row of sheet.items || []) {
        const qty = Number(row.qtySold || 0);
        const lineTotal = Number(row.lineTotal || 0);
        monthlyStats[mIdx].units += qty;
        monthlyStats[mIdx].revenue += lineTotal;
        monthlyStats[mIdx].itemMap.set(row.itemName, (monthlyStats[mIdx].itemMap.get(row.itemName) || 0) + qty);
      }
    }

    for (const exp of state.expenses) {
      if (!exp.date || !exp.date.startsWith(yr + "-")) continue;
      const mIdx = Number(exp.date.slice(5, 7)) - 1;
      if (mIdx >= 0 && mIdx <= 11) monthlyStats[mIdx].expenses += Number(exp.amount || 0);
    }

    let yearUnits = 0, yearRevenue = 0, yearExpenses = 0;

    $("annualMonthlyTableBody").innerHTML = monthlyStats
      .map((s) => {
        const net = s.revenue - s.expenses;
        yearUnits += s.units;
        yearRevenue += s.revenue;
        yearExpenses += s.expenses;
        let topItem = "—", maxQty = 0;
        for (const [name, q] of s.itemMap.entries()) {
          if (q > maxQty) { maxQty = q; topItem = `${name} (${q})`; }
        }
        return `
          <tr>
            <td>${s.label}</td>
            <td class="num">${s.units}</td>
            <td class="num finance-restricted">${formatMoney(s.revenue)}</td>
            <td class="num finance-restricted">${formatMoney(s.expenses)}</td>
            <td class="num finance-restricted">${formatMoney(net)}</td>
            <td class="num">${esc(topItem)}</td>
          </tr>
        `;
      })
      .join("");

    $("dashTotalUnits").textContent = String(yearUnits);
    $("dashTotalRevenue").textContent = formatMoney(yearRevenue);
    $("dashTotalExpenses").textContent = formatMoney(yearExpenses);
    $("dashNetProfit").textContent = formatMoney(yearRevenue - yearExpenses);
    $("dashFooterUnits").textContent = String(yearUnits);
    $("dashFooterRevenue").textContent = formatMoney(yearRevenue);
    $("dashFooterExpenses").textContent = formatMoney(yearExpenses);
    $("dashFooterNetProfit").textContent = formatMoney(yearRevenue - yearExpenses);

    renderTopItems("topSellingPeriodSelect", "topSellingTableBody", "qty");
    renderTopItems("topRevenuePeriodSelect", "topRevenueTableBody", "revenue");
    applyRoleVisibility();
  }

  function renderTopItems(selectId, tbodyId, sortBy) {
    const cutoff = getPeriodCutoff($(selectId).value);
    const agg = new Map();
    for (const [dateStr, sheet] of Object.entries(state.salesSheets)) {
      if (dateStr < cutoff) continue;
      for (const row of sheet.items || []) {
        const prev = agg.get(row.itemName) || { name: row.itemName, qty: 0, revenue: 0 };
        prev.qty += Number(row.qtySold || 0);
        prev.revenue += Number(row.lineTotal || 0);
        agg.set(row.itemName, prev);
      }
    }
    const list = Array.from(agg.values())
      .sort((a, b) => (sortBy === "qty" ? b.qty - a.qty : b.revenue - a.revenue))
      .slice(0, 10);

    const showFinance = canViewFinance();
    $(tbodyId).innerHTML = list.length
      ? list
          .map(
            (r, i) => `
          <tr>
            <td>${i + 1}</td>
            <td>${esc(r.name)}</td>
            <td class="num">${r.qty}</td>
            <td class="num ${sortBy === "revenue" ? "" : "finance-restricted"}">${showFinance || sortBy === "revenue" ? formatMoney(r.revenue) : "—"}</td>
          </tr>
        `
          )
          .join("")
      : `<tr><td colspan="4" class="muted">No sales recorded in this period.</td></tr>`;
  }

  // =========================================================================
  // 2. PURCHASE RECORDS & STOCK CONTROL
  // =========================================================================
  function updateLivePurchasePreview() {
    const qty = Number($("purchQty").value || 0);
    const cost = Number($("purchUnitCost").value || 0);
    const sell = Number($("purchSellingPrice").value || 0);
    $("livePurchaseTotal").textContent = formatMoney(qty * cost);
    $("livePurchaseExpectedSales").textContent = `Amount to make: ${formatMoney(qty * sell)}`;
  }

  function getFilteredPurchases() {
    const mode = $("purchaseFilterMode").value;
    if (mode === "day") {
      const d = $("purchaseFilterDay").value;
      return d ? state.purchases.filter((p) => p.date === d) : state.purchases;
    }
    if (mode === "week") {
      const w = $("purchaseFilterWeek").value;
      if (!w) return state.purchases;
      const [yr, wk] = w.split("-W").map(Number);
      return state.purchases.filter((p) => {
        if (!p.date) return false;
        const dt = new Date(p.date + "T00:00:00");
        const start = new Date(yr, 0, 1 + (wk - 1) * 7);
        const end = new Date(start);
        end.setDate(start.getDate() + 7);
        return dt >= start && dt < end;
      });
    }
    if (mode === "month") {
      const m = $("purchaseFilterMonth").value;
      return m ? state.purchases.filter((p) => p.date && p.date.startsWith(m)) : state.purchases;
    }
    return state.purchases;
  }

  function renderPurchases() {
    const catalog = getCatalogItems();
    const remMap = new Map(catalog.map((c) => [c.name.toLowerCase(), c.remaining]));
    const filtered = getFilteredPurchases();
    let totalCost = 0, totalExpected = 0;

    $("purchaseTableBody").innerHTML = filtered.length
      ? filtered
          .map((p) => {
            const qty = Number(p.qty || 0);
            const cost = Number(p.unitCost || 0);
            const sell = Number(p.sellingPrice || 0);
            totalCost += qty * cost;
            totalExpected += qty * sell;
            const rem = remMap.get(String(p.itemName || "").toLowerCase()) ?? qty;
            return `
              <tr>
                <td>${esc(p.date)}</td>
                <td>${esc(p.supplier)}</td>
                <td>${esc(p.itemName)}</td>
                <td>${esc(p.unitType || "pcs")}</td>
                <td class="num">${qty}</td>
                <td class="num">${rem}</td>
                <td class="num">${p.minLevel ?? 5}/${p.reorderLevel ?? 15}/${p.maxLevel ?? 100}</td>
                <td class="num">${formatMoney(cost)}</td>
                <td class="num">${formatMoney(sell)}</td>
                <td class="num finance-restricted">${formatMoney(qty * cost)}</td>
                <td class="num finance-restricted">${formatMoney(qty * sell)}</td>
              </tr>
            `;
          })
          .join("")
      : `<tr><td colspan="11" class="muted">No purchase records found.</td></tr>`;

    $("totalPurchasesValue").textContent = formatMoney(totalCost);
    $("totalPurchasesSalesValue").textContent = formatMoney(totalExpected);
    applyRoleVisibility();
  }

  function initPurchaseListeners() {
    ["purchQty", "purchUnitCost", "purchSellingPrice"].forEach((id) => {
      $(id).addEventListener("input", updateLivePurchasePreview);
    });
    $("purchaseFilterMode").addEventListener("change", (e) => {
      const m = e.target.value;
      $("purchaseFilterDay").classList.toggle("hidden", m !== "day");
      $("purchaseFilterWeek").classList.toggle("hidden", m !== "week");
      $("purchaseFilterMonth").classList.toggle("hidden", m !== "month");
      renderPurchases();
    });
    ["purchaseFilterDay", "purchaseFilterWeek", "purchaseFilterMonth"].forEach((id) => {
      $(id).addEventListener("change", renderPurchases);
    });
    $("purchaseForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const record = {
        id: "PUR-" + Date.now(),
        date: $("purchDate").value || todayISO(),
        supplier: $("purchSupplier").value.trim(),
        itemName: $("purchItemName").value.trim(),
        unitType: $("purchUnitType").value.trim() || "pcs",
        qty: Number($("purchQty").value || 0),
        unitCost: Number($("purchUnitCost").value || 0),
        sellingPrice: Number($("purchSellingPrice").value || 0),
        minLevel: Number($("purchMinLevel").value ?? 5),
        reorderLevel: Number($("purchReorderLevel").value ?? 15),
        maxLevel: Number($("purchMaxLevel").value ?? 100),
        createdBy: state.currentUser?.username || "Admin"
      };
      state.purchases.unshift(record);
      await pushPatchToCloud("purchases", state.purchases);
      e.target.reset();
      $("purchDate").value = todayISO();
      updateLivePurchasePreview();
      showToast("purchaseToast", "Purchase saved & stock synced.");
      renderAll();
    });
  }

  // =========================================================================
  // 3. DAILY SALES SHEET (Add Purchases Log Preview + Locked Sheet)
  // =========================================================================
  function getPurchaseCatalogForSales() {
    return getCatalogItems().filter((c) => c.source !== "Custom Service");
  }

  function populateSalesPurchaseDatalist() {
    const dl = $("salesPurchaseItemsList");
    if (!dl) return;
    const items = getPurchaseCatalogForSales();
    dl.innerHTML = items
      .map((c) => `<option value="${esc(c.name)}">${esc(c.unit)} • Stock: ${c.remaining}</option>`)
      .join("");
  }

  function renderSalesPreviewTable() {
    const tbody = $("salesPreviewTableBody");
    if (!tbody) return;
    if (!state.salesPreviewItems.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="muted">No items in preview yet. Search a purchased item above and click + Add to Preview.</td></tr>`;
      if ($("salesPreviewTotalQtyFooter")) $("salesPreviewTotalQtyFooter").innerHTML = "<strong>0</strong>";
      if ($("salesPreviewTotalDiscountFooter")) $("salesPreviewTotalDiscountFooter").innerHTML = "<strong>₦0.00</strong>";
      if ($("salesPreviewGrandTotalFooter")) $("salesPreviewGrandTotalFooter").innerHTML = "<strong>₦0.00</strong>";
      return;
    }

    let totalQty = 0;
    let totalDiscount = 0;
    let grandTotal = 0;

    tbody.innerHTML = state.salesPreviewItems
      .map((it, idx) => {
        const lineTotalQty = Number(it.qty || 0);
        const discount = Math.max(0, Number(it.discount || 0));
        const unitPrice = Math.max(0, Number(it.sellingPrice || 0));
        const lineTotal = Math.max(0, lineTotalQty * unitPrice - discount);

        totalQty += lineTotalQty;
        totalDiscount += discount;
        grandTotal += lineTotal;

        return `
          <tr>
            <td>${idx + 1}</td>
            <td><strong>${esc(it.itemName)}</strong> <span class="muted">(${esc(it.unit)})</span></td>
            <td class="num">${lineTotalQty}</td>
            <td class="num">${formatMoney(unitPrice)}</td>
            <td class="num">${lineTotalQty}</td>
            <td class="num">${formatMoney(discount)}</td>
            <td class="num"><strong>${formatMoney(lineTotal)}</strong></td>
            <td><button type="button" class="btn btn-secondary remove-sales-preview-btn" data-idx="${idx}">Remove</button></td>
          </tr>
        `;
      })
      .join("");

    if ($("salesPreviewTotalQtyFooter")) $("salesPreviewTotalQtyFooter").innerHTML = `<strong>${totalQty}</strong>`;
    if ($("salesPreviewTotalDiscountFooter")) $("salesPreviewTotalDiscountFooter").innerHTML = `<strong>${formatMoney(totalDiscount)}</strong>`;
    if ($("salesPreviewGrandTotalFooter")) $("salesPreviewGrandTotalFooter").innerHTML = `<strong>${formatMoney(grandTotal)}</strong>`;

    tbody.querySelectorAll(".remove-sales-preview-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.salesPreviewItems.splice(Number(btn.dataset.idx), 1);
        renderSalesPreviewTable();
      });
    });
  }

  function buildSalesRowsForDate(dateStr) {
    const catalog = getPurchaseCatalogForSales();
    const savedSheet = state.salesSheets[dateStr];
    const savedMap = new Map((savedSheet?.items || []).map((r) => [String(r.itemName).toLowerCase(), r]));
    return catalog.map((item) => {
      const saved = savedMap.get(item.name.toLowerCase());
      const balBefore = saved ? Number(saved.balBefore ?? item.remaining) : item.remaining;
      const qtySold = saved ? Number(saved.qtySold || 0) : 0;
      const discount = saved ? Number(saved.discount || 0) : 0;
      const balAfter = Math.max(0, balBefore - qtySold);
      const lineTotal = Math.max(0, qtySold * item.sellingPrice - discount);
      const grossProfit = Math.max(0, qtySold * (item.sellingPrice - item.costPrice) - discount);
      return {
        itemName: item.name,
        unit: item.unit,
        sellingPrice: item.sellingPrice,
        costPrice: item.costPrice,
        balBefore,
        qtySold,
        balAfter,
        discount,
        lineTotal,
        grossProfit
      };
    });
  }

  function renderDailySales() {
    const dateStr = state.activeSalesDate || todayISO();
    $("salesDateInput").value = dateStr;
    $("salesDateDisplay").textContent = dateStr;
    document.querySelectorAll(".sales-date-label").forEach((el) => (el.textContent = dateStr));
    $("salesDayStatusBadge").textContent = state.salesSheets[dateStr] ? "Saved Day" : "New Day Entry";

    populateSalesPurchaseDatalist();
    renderSalesPreviewTable();

    const search = ($("dailySalesSearchInput").value || "").trim().toLowerCase();
    const rows = buildSalesRowsForDate(dateStr).filter(
      (r) => !search || r.itemName.toLowerCase().includes(search) || r.unit.toLowerCase().includes(search)
    );

    let totalUnits = 0, totalDiscount = 0, grandTotal = 0, grossProfit = 0;

    $("dailySalesTableBody").innerHTML = rows.length
      ? rows
          .map((r) => {
            totalUnits += r.qtySold;
            totalDiscount += r.discount;
            grandTotal += r.lineTotal;
            grossProfit += r.grossProfit;
            return `
              <tr data-item="${esc(r.itemName)}">
                <td><strong>${esc(r.itemName)}</strong> <span class="muted">(${esc(r.unit)})</span></td>
                <td class="num">${formatMoney(r.sellingPrice)}</td>
                <td class="num">${r.balBefore}</td>
                <td class="num"><strong>${r.qtySold}</strong></td>
                <td class="num sales-bal-after">${r.balAfter}</td>
                <td class="num">${formatMoney(r.discount)}</td>
                <td class="num sales-line-total">${formatMoney(r.lineTotal)}</td>
                <td class="num finance-restricted sales-line-profit">${formatMoney(r.grossProfit)}</td>
              </tr>
            `;
          })
          .join("")
      : `<tr><td colspan="8" class="muted">No items available. Add purchases in Purchase Records first.</td></tr>`;

    $("liveTotalUnitsSold").textContent = String(totalUnits);
    $("liveSheetUnitsBadge").textContent = String(totalUnits);
    $("liveSheetGrandTotal").textContent = formatMoney(grandTotal);
    $("liveSheetGrossProfit").textContent = formatMoney(grossProfit);
    $("footerTotalDiscount").textContent = formatMoney(totalDiscount);
    $("footerGrandTotal").textContent = formatMoney(grandTotal);
    $("footerGrossProfit").textContent = formatMoney(grossProfit);

    const monthPrefix = dateStr.slice(0, 7);
    $("selectedMonthLabel").textContent = monthPrefix;
    let monthTotal = 0;
    for (const [d, sh] of Object.entries(state.salesSheets)) {
      if (d.startsWith(monthPrefix)) {
        for (const it of sh.items || []) monthTotal += Number(it.lineTotal || 0);
      }
    }
    $("monthlySalesTotal").textContent = formatMoney(monthTotal);

    const historyDates = Object.keys(state.salesSheets).sort().reverse();
    $("salesHistoryTableBody").innerHTML = historyDates.length
      ? historyDates
          .map((d) => {
            const sh = state.salesSheets[d];
            const items = sh.items || [];
            return `
              <tr>
                <td>${esc(d)}</td>
                <td>${esc(sh.savedAt || "—")}</td>
                <td>${esc(sh.savedBy || "—")}</td>
                <td class="num">${items.reduce((s, x) => s + Number(x.qtySold || 0), 0)}</td>
                <td class="num">${formatMoney(items.reduce((s, x) => s + Number(x.discount || 0), 0))}</td>
                <td class="num finance-restricted">${formatMoney(items.reduce((s, x) => s + Number(x.lineTotal || 0), 0))}</td>
                <td class="num finance-restricted">${formatMoney(items.reduce((s, x) => s + Number(x.grossProfit || 0), 0))}</td>
                <td><button type="button" class="btn btn-secondary load-sales-day-btn" data-date="${esc(d)}">Open</button></td>
              </tr>
            `;
          })
          .join("")
      : `<tr><td colspan="8" class="muted">No saved daily sales sheets yet.</td></tr>`;

    document.querySelectorAll(".load-sales-day-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeSalesDate = btn.dataset.date;
        renderDailySales();
      });
    });

    applyRoleVisibility();
  }

  function initDailySalesListeners() {
    $("salesDateInput").addEventListener("change", (e) => {
      state.activeSalesDate = e.target.value || todayISO();
      renderDailySales();
    });
    $("dailySalesSearchInput").addEventListener("input", renderDailySales);
    $("clearSalesSearchBtn").addEventListener("click", () => {
      $("dailySalesSearchInput").value = "";
      renderDailySales();
    });

    $("addSalesPreviewItemBtn").addEventListener("click", () => {
      const query = ($("salesBuilderSearchInput").value || "").trim().toLowerCase();
      const qty = Math.max(1, Math.floor(Number($("salesBuilderQtyInput").value || 1)));
      const discount = Math.max(0, Number($("salesBuilderDiscountInput").value || 0));

      const catalog = getPurchaseCatalogForSales();
      const match = catalog.find((c) => c.name.toLowerCase() === query)
        || catalog.find((c) => c.name.toLowerCase().includes(query));

      if (!query || !match) {
        showToast("salesPreviewToast", "Pick a valid item from Purchase Records.", true);
        return;
      }

      const existing = state.salesPreviewItems.find((x) => x.itemName.toLowerCase() === match.name.toLowerCase());
      if (existing) {
        existing.qty += qty;
        existing.discount = Number(existing.discount || 0) + discount;
      } else {
        state.salesPreviewItems.push({
          itemName: match.name,
          unit: match.unit,
          sellingPrice: match.sellingPrice,
          costPrice: match.costPrice,
          qty,
          discount
        });
      }

      $("salesBuilderSearchInput").value = "";
      $("salesBuilderQtyInput").value = "1";
      $("salesBuilderDiscountInput").value = "0";
      showToast("salesPreviewToast", `Added ${match.name} (${qty}) to preview.`);
      renderSalesPreviewTable();
    });

    $("addPreviewToDailySalesBtn").addEventListener("click", async () => {
      if (!state.salesPreviewItems.length) {
        showToast("salesPreviewToast", "Add at least one item to preview first.", true);
        return;
      }

      const dateStr = state.activeSalesDate || todayISO();
      const currentRows = buildSalesRowsForDate(dateStr);
      const rowMap = new Map(currentRows.map((r) => [r.itemName.toLowerCase(), { ...r }]));

      for (const pItem of state.salesPreviewItems) {
        const key = pItem.itemName.toLowerCase();
        const target = rowMap.get(key);
        if (!target) continue;
        const maxAddable = Math.max(0, target.balBefore - target.qtySold);
        const addQty = Math.min(maxAddable, Number(pItem.qty || 0));
        target.qtySold = Number(target.qtySold || 0) + addQty;
        target.discount = Number(target.discount || 0) + Number(pItem.discount || 0);
        target.balAfter = Math.max(0, target.balBefore - target.qtySold);
        target.lineTotal = Math.max(0, target.qtySold * target.sellingPrice - target.discount);
        target.grossProfit = Math.max(0, target.qtySold * (target.sellingPrice - target.costPrice) - target.discount);
      }

      const updatedItems = Array.from(rowMap.values());
      state.salesSheets[dateStr] = {
        date: dateStr,
        savedAt: nowTimeStr(),
        savedBy: state.currentUser?.username || state.currentUser?.email || "Staff",
        items: updatedItems
      };

      state.salesPreviewItems = [];
      await pushPatchToCloud("salesSheets", state.salesSheets);
      showToast("salesToast", `Preview added to Daily Sales for ${dateStr}.`);
      renderAll();
    });

    $("submitDailySalesBtn").addEventListener("click", async () => {
      const dateStr = state.activeSalesDate || todayISO();
      const items = buildSalesRowsForDate(dateStr);
      state.salesSheets[dateStr] = {
        date: dateStr,
        savedAt: nowTimeStr(),
        savedBy: state.currentUser?.username || state.currentUser?.email || "Staff",
        items
      };
      await pushPatchToCloud("salesSheets", state.salesSheets);
      showToast("salesToast", `Daily sales saved for ${dateStr}.`);
      renderAll();
    });
  }

  // =========================================================================
  // 4. PAYMENTS, RECEIPTS & COMMERCIAL INVOICES
  // =========================================================================
  function populateServiceSelects() {
    const catalog = getCatalogItems();
    const opts = `<option value="">-- Select an item / service --</option>` + catalog
      .map((c) => `<option value="${esc(c.name)}" data-price="${c.sellingPrice}">${esc(c.name)} (${formatMoney(c.sellingPrice)})</option>`)
      .join("");
    $("payServiceSelect").innerHTML = opts;
    $("invServiceSelect").innerHTML = opts;
  }

  function renderSelectedPaymentItems() {
    const tbody = $("selectedPaymentItemsBody");
    tbody.innerHTML = state.selectedPaymentItems.length
      ? state.selectedPaymentItems.map((it, idx) => `
          <tr><td>${esc(it.name)}</td><td class="num">${it.qty}</td><td class="num">${formatMoney(it.unitPrice)}</td><td class="num">${formatMoney(it.qty * it.unitPrice)}</td><td><button type="button" class="btn btn-secondary remove-pay-item" data-idx="${idx}">Remove</button></td></tr>
        `).join("")
      : `<tr><td colspan="5" class="muted">No items added yet.</td></tr>`;
    tbody.querySelectorAll(".remove-pay-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedPaymentItems.splice(Number(btn.dataset.idx), 1);
        recalcPaymentTotal();
        renderSelectedPaymentItems();
      });
    });
  }

  function recalcPaymentTotal() {
    const sub = state.selectedPaymentItems.reduce((s, it) => s + it.qty * it.unitPrice, 0);
    const disc = Math.max(0, Number($("payDiscount").value || 0));
    $("payAmount").value = Math.max(0, sub - disc).toFixed(2);
  }

  function renderPayments() {
    const day = state.activePaymentSummaryDate || todayISO();
    $("paymentSummaryDateInput").value = day;
    $("paymentSummaryDateTitle").textContent = day;
    $("paymentDayLabel").textContent = day;

    const dayList = state.payments.filter((p) => p.date === day);
    let dayTotal = 0;
    $("paymentsSummaryTableBody").innerHTML = dayList.length
      ? dayList.map((p) => {
          dayTotal += Number(p.grandTotal || 0);
          return `<tr><td>${esc(p.date)}</td><td>${esc((p.items || []).map((i) => `${i.name} x${i.qty}`).join(", "))}</td><td class="num">${formatMoney(p.discount)}</td><td class="num finance-restricted">${formatMoney(p.grandTotal)}</td><td>${esc(p.mode)}</td><td>${esc(p.status)}</td><td><button type="button" class="btn btn-secondary open-receipt-btn" data-id="${esc(p.id)}">Receipt</button></td></tr>`;
        }).join("")
      : `<tr><td colspan="7" class="muted">No payments recorded for ${esc(day)}.</td></tr>`;

    $("paymentDayCountKpi").textContent = String(dayList.length);
    $("paymentDayTotalKpi").textContent = formatMoney(dayTotal);
    $("paymentsSummaryFooterTotal").textContent = formatMoney(dayTotal);

    document.querySelectorAll(".open-receipt-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rec = state.payments.find((p) => p.id === btn.dataset.id);
        if (rec) openReceiptModal(rec);
      });
    });

    $("approvalsTableBody").innerHTML = state.approvals.length
      ? state.approvals.map((a) => `<tr><td>${esc(a.id)}</td><td>${esc(a.staff)}</td><td>${esc(a.itemsSummary)}</td><td class="num finance-restricted">${formatMoney(a.amount)}</td><td>${esc(a.status)}</td></tr>`).join("")
      : `<tr><td colspan="5" class="muted">No pending approval requests.</td></tr>`;

    applyRoleVisibility();
  }

  function renderSelectedInvoiceItems() {
    const tbody = $("selectedInvoiceItemsBody");
    tbody.innerHTML = state.selectedInvoiceItems.length
      ? state.selectedInvoiceItems.map((it, idx) => `
          <tr><td>${esc(it.name)}</td><td class="num">${it.qty}</td><td class="num">${formatMoney(it.unitPrice)}</td><td class="num">${formatMoney(it.qty * it.unitPrice)}</td><td><button type="button" class="btn btn-secondary remove-inv-item" data-idx="${idx}">Remove</button></td></tr>
        `).join("")
      : `<tr><td colspan="5" class="muted">No invoice line items added.</td></tr>`;
    tbody.querySelectorAll(".remove-inv-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedInvoiceItems.splice(Number(btn.dataset.idx), 1);
        recalcInvoiceTotals();
        renderSelectedInvoiceItems();
      });
    });
  }

  function recalcInvoiceTotals() {
    const sub = state.selectedInvoiceItems.reduce((s, it) => s + it.qty * it.unitPrice, 0);
    const disc = Math.max(0, Number($("invDiscount").value || 0));
    $("invoiceDraftSubtotalLabel").textContent = formatMoney(sub);
    $("invoiceDraftDiscountLabel").textContent = formatMoney(disc);
    $("invoiceDraftTotalLabel").textContent = formatMoney(Math.max(0, sub - disc));
  }

  function renderInvoices() {
    $("invoicesHistoryTableBody").innerHTML = state.invoices.length
      ? state.invoices.map((inv) => `
          <tr><td>${esc(inv.invoiceNo)}</td><td>${esc(inv.date)}</td><td>${esc(inv.dueDate)}</td><td>${esc((inv.items || []).map((i) => `${i.name} x${i.qty}`).join(", "))}</td><td class="num">${formatMoney(inv.subtotal)}</td><td class="num">${formatMoney(inv.discount)}</td><td class="num">${formatMoney(inv.total)}</td><td>${esc(inv.issuedBy)}</td><td><button type="button" class="btn btn-secondary open-inv-btn" data-no="${esc(inv.invoiceNo)}">Open</button></td></tr>
        `).join("")
      : `<tr><td colspan="9" class="muted">No invoices generated yet.</td></tr>`;

    document.querySelectorAll(".open-inv-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const inv = state.invoices.find((x) => x.invoiceNo === btn.dataset.no);
        if (inv) openInvoiceModal(inv);
      });
    });
  }

  function initPaymentListeners() {
    $("subTabPaymentBtn").addEventListener("click", () => {
      $("subTabPaymentBtn").classList.add("active");
      $("subTabInvoiceBtn").classList.remove("active");
      $("paymentSubPanel").classList.remove("hidden");
      $("invoiceSubPanel").classList.add("hidden");
    });
    $("subTabInvoiceBtn").addEventListener("click", () => {
      $("subTabInvoiceBtn").classList.add("active");
      $("subTabPaymentBtn").classList.remove("active");
      $("invoiceSubPanel").classList.remove("hidden");
      $("paymentSubPanel").classList.add("hidden");
    });

    $("payServiceSelect").addEventListener("change", (e) => {
      const opt = e.target.selectedOptions[0];
      if (opt && opt.dataset.price) $("payItemUnitPriceInput").value = opt.dataset.price;
    });
    $("addPaymentItemBtn").addEventListener("click", () => {
      const name = $("payServiceSelect").value;
      const qty = Math.max(1, Number($("payItemQtyInput").value || 1));
      const unitPrice = Math.max(0, Number($("payItemUnitPriceInput").value || 0));
      if (!name) return;
      state.selectedPaymentItems.push({ name, qty, unitPrice });
      renderSelectedPaymentItems();
      recalcPaymentTotal();
    });
    $("payDiscount").addEventListener("input", recalcPaymentTotal);

    $("paymentEntryForm").addEventListener("submit", (e) => {
      e.preventDefault();
      if (!state.selectedPaymentItems.length) {
        showToast("paymentToast", "Add at least one item first.", true);
        return;
      }
      const subtotal = state.selectedPaymentItems.reduce((s, i) => s + i.qty * i.unitPrice, 0);
      const discount = Math.max(0, Number($("payDiscount").value || 0));
      const grandTotal = Math.max(0, subtotal - discount);
      state.pendingPaymentDraft = {
        id: "RCT-" + Date.now(), date: $("payDate").value || todayISO(),
        mode: $("payMode").value, status: $("payStatus").value,
        items: [...state.selectedPaymentItems], subtotal, discount, grandTotal,
        recordedBy: state.currentUser?.username || state.currentUser?.email || "Staff"
      };
      $("paymentConfirmSummaryBox").innerHTML = `
        <p><strong>Date:</strong> ${esc(state.pendingPaymentDraft.date)}</p>
        <p><strong>Mode:</strong> ${esc(state.pendingPaymentDraft.mode)} (${esc(state.pendingPaymentDraft.status)})</p>
        <p><strong>Items:</strong> ${esc(state.pendingPaymentDraft.items.map((i) => `${i.name} x${i.qty}`).join(", "))}</p>
        <p><strong>Grand Total:</strong> ${formatMoney(grandTotal)}</p>
      `;
      $("paymentConfirmModal").classList.remove("hidden");
    });

    $("cancelPaymentConfirmBtn").addEventListener("click", () => {
      $("paymentConfirmModal").classList.add("hidden");
      state.pendingPaymentDraft = null;
    });

    $("confirmProcessPaymentBtn").addEventListener("click", async () => {
      if (!state.pendingPaymentDraft) return;
      const rec = state.pendingPaymentDraft;
      state.payments.unshift(rec);
      if (rec.status === "Pending") {
        state.approvals.unshift({
          id: "APR-" + Date.now(), staff: rec.recordedBy,
          itemsSummary: rec.items.map((i) => `${i.name} x${i.qty}`).join(", "),
          amount: rec.grandTotal, status: "Sent to " + (state.org.orgEmail || DEFAULT_ORG_EMAIL)
        });
      }
      await pushPatchToCloud("payments", state.payments);
      await pushPatchToCloud("approvals", state.approvals);
      state.selectedPaymentItems = [];
      state.pendingPaymentDraft = null;
      $("paymentConfirmModal").classList.add("hidden");
      renderSelectedPaymentItems();
      recalcPaymentTotal();
      showToast("paymentToast", "Payment saved.");
      renderPayments();
      openReceiptModal(rec);
    });

    $("paymentSummaryDateInput").addEventListener("change", (e) => {
      state.activePaymentSummaryDate = e.target.value || todayISO();
      renderPayments();
    });

    $("invServiceSelect").addEventListener("change", (e) => {
      const opt = e.target.selectedOptions[0];
      if (opt && opt.dataset.price) $("invItemUnitPriceInput").value = opt.dataset.price;
    });
    $("addInvoiceItemBtn").addEventListener("click", () => {
      const name = $("invServiceSelect").value;
      const qty = Math.max(1, Number($("invItemQtyInput").value || 1));
      const unitPrice = Math.max(0, Number($("invItemUnitPriceInput").value || 0));
      if (!name) return;
      state.selectedInvoiceItems.push({ name, qty, unitPrice });
      renderSelectedInvoiceItems();
      recalcInvoiceTotals();
    });
    $("invDiscount").addEventListener("input", recalcInvoiceTotals);

    $("invoiceEntryForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.selectedInvoiceItems.length) {
        showToast("invoiceToast", "Add at least one invoice line item.", true);
        return;
      }
      const subtotal = state.selectedInvoiceItems.reduce((s, i) => s + i.qty * i.unitPrice, 0);
      const discount = Math.max(0, Number($("invDiscount").value || 0));
      const inv = {
        invoiceNo: "INV-" + String(state.invoices.length + 1001),
        date: $("invDate").value || todayISO(), dueDate: $("invDueDate").value || todayISO(),
        contact: $("invContact").value.trim(), notes: $("invNotes").value.trim(),
        items: [...state.selectedInvoiceItems], subtotal, discount, total: Math.max(0, subtotal - discount),
        issuedBy: state.currentUser?.username || state.currentUser?.email || "Staff"
      };
      state.invoices.unshift(inv);
      await pushPatchToCloud("invoices", state.invoices);
      state.selectedInvoiceItems = [];
      renderSelectedInvoiceItems();
      recalcInvoiceTotals();
      showToast("invoiceToast", `Invoice ${inv.invoiceNo} saved.`);
      renderInvoices();
      openInvoiceModal(inv);
    });
  }

  // =========================================================================
  // 5. EXPENSES (IMMUTABLE)
  // =========================================================================
  function renderExpenses() {
    let total = 0;
    $("expensesTableBody").innerHTML = state.expenses.length
      ? state.expenses.map((x) => {
          total += Number(x.amount || 0);
          return `<tr><td>${esc(x.date)}</td><td>${esc(x.category)}</td><td>${esc(x.description)}</td><td>${esc(x.paymentMethod)}</td><td>${esc(x.reference || "—")}</td><td class="num finance-restricted">${formatMoney(x.amount)}</td><td>${esc(x.recordedBy || "—")}</td></tr>`;
        }).join("")
      : `<tr><td colspan="7" class="muted">No expenses recorded yet.</td></tr>`;
    $("expensesTabTotal").textContent = formatMoney(total);
    applyRoleVisibility();
  }

  function initExpenseListeners() {
    $("expenseForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      state.expenses.unshift({
        id: "EXP-" + Date.now(), date: $("expDate").value || todayISO(),
        category: $("expCategory").value, amount: Number($("expAmount").value || 0),
        paymentMethod: $("expPaymentMethod").value, description: $("expDescription").value.trim(),
        reference: $("expReference").value.trim(),
        recordedBy: state.currentUser?.username || state.currentUser?.email || "Staff"
      });
      await pushPatchToCloud("expenses", state.expenses);
      e.target.reset();
      $("expDate").value = todayISO();
      showToast("expenseToast", "Expense locked & saved.");
      renderAll();
    });
  }

  // =========================================================================
  // 6. CREDIT & PART PAYMENT
  // =========================================================================
  function renderCredits() {
    let totalPaid = 0, totalBalance = 0;
    $("creditSummaryTableBody").innerHTML = state.credits.length
      ? state.credits.map((c, idx) => {
          const totalOrder = Number(c.totalOrder || 0);
          const paid = Number(c.amountPaid || 0);
          const bal = Math.max(0, totalOrder - paid);
          totalPaid += paid; totalBalance += bal;
          return `<tr><td>${esc(c.customer)}</td><td>${esc(c.type)}</td><td>${esc(c.channel)}</td><td class="num finance-restricted">${formatMoney(totalOrder)}</td><td class="num finance-restricted">${formatMoney(paid)}</td><td class="num finance-restricted">${formatMoney(bal)}</td><td>${esc(c.notes || "—")}</td><td>${bal > 0 ? `<button type="button" class="btn btn-secondary settle-credit-btn" data-idx="${idx}">Record Pay</button>` : `<span class="role-pill">Settled</span>`}</td></tr>`;
        }).join("")
      : `<tr><td colspan="8" class="muted">No credit or part payment records.</td></tr>`;

    $("creditTotalPaidKpi").textContent = formatMoney(totalPaid);
    $("creditTotalBalanceKpi").textContent = formatMoney(totalBalance);

    document.querySelectorAll(".settle-credit-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const item = state.credits[Number(btn.dataset.idx)];
        if (!item) return;
        const bal = Math.max(0, Number(item.totalOrder || 0) - Number(item.amountPaid || 0));
        const input = prompt(`Enter payment received for ${item.customer} (Balance: ${formatMoney(bal)}):`, String(bal));
        if (input === null) return;
        item.amountPaid = Number(item.amountPaid || 0) + Math.max(0, Math.min(bal, Number(input || 0)));
        await pushPatchToCloud("credits", state.credits);
        renderCredits();
      });
    });
    applyRoleVisibility();
  }

  function initCreditListeners() {
    $("creditEntryForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      state.credits.unshift({
        id: "CRD-" + Date.now(), date: $("credDate").value || todayISO(),
        customer: $("credCustomer").value.trim(), channel: $("credChannel").value,
        type: $("credType").value, totalOrder: Number($("credTotalOrder").value || 0),
        amountPaid: Number($("credAmountPaid").value || 0), notes: $("credNotes").value.trim()
      });
      await pushPatchToCloud("credits", state.credits);
      e.target.reset();
      $("credDate").value = todayISO();
      showToast("creditToast", "Credit entry saved.");
      renderCredits();
    });
  }

  // =========================================================================
  // 7. TEAM, BRANDING & SERVICES SETTINGS
  // =========================================================================
  function renderTeamAndSettings() {
    $("orgNameInput").value = state.org.orgName || DEFAULT_ORG_NAME;
    $("orgEmailInput").value = state.org.orgEmail || DEFAULT_ORG_EMAIL;

    const showRemove = isSuperAdmin();
    $("teamTableBody").innerHTML = state.team.length
      ? state.team.map((m, i) => `
          <tr><td>${esc(m.name)}</td><td>${esc(m.email)}</td><td>${(m.roles || []).map((r) => `<span class="role-pill">${esc(r)}</span>`).join(" ")}</td><td>${esc(m.status || "Pending Activation")}</td><td class="super-admin-col ${showRemove ? "" : "hidden"}"><button type="button" class="btn btn-secondary remove-member-btn" data-idx="${i}">Remove</button></td></tr>
        `).join("")
      : `<tr><td colspan="5" class="muted">No staff assigned yet.</td></tr>`;

    document.querySelectorAll(".remove-member-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        state.team.splice(Number(btn.dataset.idx), 1);
        await pushPatchToCloud("team", state.team);
        renderTeamAndSettings();
      });
    });

    $("devicesTableBody").innerHTML = state.devices.length
      ? state.devices.map((d) => `<tr><td>${esc(d.device || "Browser")}</td><td>${esc(d.platform || "Web")}</td><td>${esc(d.lastSeen || todayISO())}</td></tr>`).join("")
      : `<tr><td colspan="3" class="muted">Current device will appear after cloud sync.</td></tr>`;

    const catalog = getCatalogItems();
    $("servicesTableBody").innerHTML = catalog.length
      ? catalog.map((c) => `<tr><td>${esc(c.name)}</td><td class="num">${formatMoney(c.sellingPrice)}</td><td>${esc(c.source)}</td></tr>`).join("")
      : `<tr><td colspan="3" class="muted">No services or items yet.</td></tr>`;

    applyRoleVisibility();
  }

  function initSettingsListeners() {
    $("orgLogoInput").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        const dataUrl = String(reader.result || "");
        const colors = await extractLogoColors(dataUrl);
        state.org.logoDataUrl = dataUrl;
        state.org.themeColor = colors.primary;
        state.org.themeAccent = colors.accent;
        applyBrandingTheme();
      };
      reader.readAsDataURL(file);
    });
    $("clearCustomLogoBtn").addEventListener("click", async () => {
      state.org.logoDataUrl = "";
      state.org.themeColor = "#1d5bbf";
      state.org.themeAccent = "#14b8a6";
      $("orgLogoInput").value = "";
      applyBrandingTheme();
      await pushPatchToCloud("org", state.org);
    });
    $("orgSettingsForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      state.org.orgName = $("orgNameInput").value.trim() || DEFAULT_ORG_NAME;
      state.org.orgEmail = $("orgEmailInput").value.trim() || DEFAULT_ORG_EMAIL;
      applyBrandingTheme();
      await pushPatchToCloud("org", state.org);
      showToast("orgToast", "Organization settings saved.");
    });
    $("teamMemberForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const roles = Array.from(document.querySelectorAll('input[name="memberRoles"]:checked')).map((cb) => cb.value);
      if (!roles.length) roles.push("Salesman");
      state.team.push({ name: $("memberName").value.trim(), email: $("memberEmail").value.trim(), roles, status: "Pending Activation" });
      await pushPatchToCloud("team", state.team);
      e.target.reset();
      showToast("teamToast", "Staff member assigned.");
      renderTeamAndSettings();
    });
    $("addCustomServiceForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("customServiceName").value.trim();
      const price = Number($("customServicePrice").value || 0);
      if (!name) return;
      state.customServices.push({ name, price });
      await pushPatchToCloud("customServices", state.customServices);
      $("customServiceName").value = "";
      $("customServicePrice").value = "";
      populateServiceSelects();
      renderTeamAndSettings();
    });
  }

  // =========================================================================
  // PRINT MODALS & CSV EXPORT
  // =========================================================================
  function openReceiptModal(rec) {
    state.lastReceiptData = rec;
    renderReceiptSheet();
    $("receiptPrintModal").classList.remove("hidden");
  }

  function renderReceiptSheet() {
    const rec = state.lastReceiptData;
    if (!rec) return;
    const fmt = $("receiptPaperFormatSelect").value;
    const logoHtml = state.org.logoDataUrl ? `<img src="${esc(state.org.logoDataUrl)}" alt="Logo" style="max-height:48px;margin:0 auto 6px;display:block;" />` : "";
    const rowsHtml = (rec.items || []).map((i) => `<tr><td>${esc(i.name)}</td><td class="num">${i.qty}</td><td class="num">${formatMoney(i.unitPrice)}</td><td class="num">${formatMoney(i.qty * i.unitPrice)}</td></tr>`).join("");
    $("receiptSheetContainer").innerHTML = `
      <div class="receipt-sheet ${fmt === "a4" ? "receipt-a4" : "receipt-thermal"}">
        ${logoHtml}
        <h3 style="text-align:center;margin:0;">${esc(state.org.orgName)}</h3>
        <p style="text-align:center;margin:2px 0 10px;font-size:0.85rem;">${esc(state.org.orgEmail)}</p>
        <p><strong>Receipt:</strong> ${esc(rec.id)} | <strong>Date:</strong> ${esc(rec.date)}</p>
        <p><strong>Mode:</strong> ${esc(rec.mode)} | <strong>Status:</strong> ${esc(rec.status)}</p>
        <table style="width:100%;border-collapse:collapse;margin:10px 0;"><thead><tr><th style="text-align:left;">Item</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Total</th></tr></thead><tbody>${rowsHtml}</tbody></table>
        <p><strong>Discount:</strong> ${formatMoney(rec.discount)}</p>
        <p style="font-size:1.05rem;"><strong>Grand Total:</strong> ${formatMoney(rec.grandTotal)}</p>
      </div>
    `;
  }

  function openInvoiceModal(inv) {
    state.lastInvoiceData = inv;
    const logoHtml = state.org.logoDataUrl ? `<img src="${esc(state.org.logoDataUrl)}" alt="Logo" style="max-height:56px;" />` : "";
    const rowsHtml = (inv.items || []).map((i) => `<tr><td>${esc(i.name)}</td><td class="num">${i.qty}</td><td class="num">${formatMoney(i.unitPrice)}</td><td class="num">${formatMoney(i.qty * i.unitPrice)}</td></tr>`).join("");
    $("invoiceSheetContainer").innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid ${esc(state.org.themeColor)};padding-bottom:12px;">
        <div>${logoHtml}<h2 style="margin:4px 0;">${esc(state.org.orgName)}</h2><div>${esc(state.org.orgEmail)}</div></div>
        <div style="text-align:right;"><h2 style="margin:0;color:${esc(state.org.themeColor)};">COMMERCIAL INVOICE</h2><div><strong>${esc(inv.invoiceNo)}</strong></div><div>Date: ${esc(inv.date)}</div><div>Due: ${esc(inv.dueDate)}</div></div>
      </div>
      <table style="width:100%;border-collapse:collapse;margin:16px 0;"><thead><tr><th style="text-align:left;">Description</th><th class="num">Qty</th><th class="num">Unit Price</th><th class="num">Amount</th></tr></thead><tbody>${rowsHtml}</tbody></table>
      <div style="text-align:right;"><p>Subtotal: <strong>${formatMoney(inv.subtotal)}</strong></p><p>Discount: <strong>${formatMoney(inv.discount)}</strong></p><p style="font-size:1.2rem;color:${esc(state.org.themeColor)};">Total: <strong>${formatMoney(inv.total)}</strong></p></div>
      <p style="margin-top:16px;font-size:0.9rem;">${esc(inv.notes || "")}</p>
    `;
    $("invoicePrintModal").classList.remove("hidden");
  }

  function openReportModal(title, htmlBody) {
    state.lastReportTitle = title;
    state.lastReportHtml = htmlBody;
    $("reportPrintTitleLabel").textContent = title;
    $("reportSheetContainer").innerHTML = `<h2 style="color:${esc(state.org.themeColor)};margin-top:0;">${esc(state.org.orgName)} — ${esc(title)}</h2><p class="muted">Generated ${esc(todayISO())}</p>${htmlBody}`;
    $("reportPrintModal").classList.remove("hidden");
  }

  function downloadCsv(filename, headers, rows) {
    const csv = [headers, ...rows].map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename; a.click();
    URL.revokeObjectURL(url);
  }

  function initExportListeners() {
    $("receiptPaperFormatSelect").addEventListener("change", renderReceiptSheet);
    $("printReceiptNowBtn").addEventListener("click", () => window.print());
    $("closeReceiptModalBtn").addEventListener("click", () => $("receiptPrintModal").classList.add("hidden"));
    $("printInvoiceNowBtn").addEventListener("click", () => window.print());
    $("closeInvoiceModalBtn").addEventListener("click", () => $("invoicePrintModal").classList.add("hidden"));
    $("printReportNowBtn").addEventListener("click", () => window.print());
    $("closeReportModalBtn").addEventListener("click", () => $("reportPrintModal").classList.add("hidden"));

    $("downloadFinancialExcelBtn").addEventListener("click", () => {
      const rows = Array.from(document.querySelectorAll("#annualMonthlyTableBody tr")).map((tr) => Array.from(tr.children).map((td) => td.textContent.trim()));
      downloadCsv(`ledger-${state.activeLedgerYear}.csv`, ["Month", "Items Sold", "Amount Made", "Expenses", "Net Profit", "Top Item"], rows);
    });
    $("downloadFinancialPdfBtn").addEventListener("click", () => openReportModal(`Financial Ledger ${state.activeLedgerYear}`, $("annualMonthlyTableBody").parentElement.outerHTML));

    $("downloadPurchasesExcelBtn").addEventListener("click", () => {
      const rows = getFilteredPurchases().map((p) => [p.date, p.supplier, p.itemName, p.unitType, p.qty, p.unitCost, p.sellingPrice]);
      downloadCsv("purchases.csv", ["Date", "Supplier", "Item", "Unit", "Qty", "Cost", "Selling"], rows);
    });
    $("downloadPurchasesPdfBtn").addEventListener("click", () => openReportModal("Purchase Records", $("purchaseTableBody").parentElement.outerHTML));

    $("downloadSalesExcelBtn").addEventListener("click", () => {
      const d = state.activeSalesDate || todayISO();
      const rows = buildSalesRowsForDate(d).map((r) => [r.itemName, r.sellingPrice, r.balBefore, r.qtySold, r.balAfter, r.discount, r.lineTotal]);
      downloadCsv(`sales-${d}.csv`, ["Item", "Price", "Bal B/F", "Qty Sold", "Bal After", "Discount", "Line Total"], rows);
    });
    $("downloadSalesPdfBtn").addEventListener("click", () => openReportModal(`Daily Sales ${state.activeSalesDate}`, $("dailySalesTableBody").parentElement.outerHTML));

    $("downloadAllSalesHistoryExcelBtn").addEventListener("click", () => {
      const rows = [];
      for (const [d, sh] of Object.entries(state.salesSheets)) {
        for (const r of sh.items || []) rows.push([d, r.itemName, r.qtySold, r.discount, r.lineTotal, r.grossProfit]);
      }
      downloadCsv("sales-history.csv", ["Date", "Item", "Qty Sold", "Discount", "Revenue", "Profit"], rows);
    });
    $("downloadAllSalesHistoryPdfBtn").addEventListener("click", () => openReportModal("Sales History", $("salesHistoryTableBody").parentElement.outerHTML));
  }

  // =========================================================================
  // INIT
  // =========================================================================
  function initDateDefaults() {
    const t = todayISO();
    if (!$("purchDate").value) $("purchDate").value = t;
    if (!$("payDate").value) $("payDate").value = t;
    if (!$("invDate").value) $("invDate").value = t;
    const due = new Date();
    due.setDate(due.getDate() + 7);
    if (!$("invDueDate").value) $("invDueDate").value = due.toISOString().slice(0, 10);
    if (!$("expDate").value) $("expDate").value = t;
    if (!$("credDate").value) $("credDate").value = t;
  }

  function renderAll() {
    populateServiceSelects();
    renderDashboard();
    renderPurchases();
    renderDailySales();
    renderPayments();
    renderInvoices();
    renderExpenses();
    renderCredits();
    renderTeamAndSettings();
  }

  function boot() {
    initAuthListeners();
    initNavListeners();
    initPurchaseListeners();
    initDailySalesListeners();
    initPaymentListeners();
    initExpenseListeners();
    initCreditListeners();
    initSettingsListeners();
    initExportListeners();

    $("dashboardYearSelect").addEventListener("change", (e) => {
      state.activeLedgerYear = e.target.value;
      renderDashboard();
    });
    $("topSellingPeriodSelect").addEventListener("change", () => renderTopItems("topSellingPeriodSelect", "topSellingTableBody", "qty"));
    $("topRevenuePeriodSelect").addEventListener("change", () => renderTopItems("topRevenuePeriodSelect", "topRevenueTableBody", "revenue"));

    try {
      const saved = localStorage.getItem(SESSION_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.user) {
          enterAppShell(parsed);
          return;
        }
      }
    } catch (_) {}

    setAuthMode("signin");
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
