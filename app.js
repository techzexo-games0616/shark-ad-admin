import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc,
  collection, onSnapshot, query, orderBy, where, getDocs, increment, serverTimestamp, runTransaction,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
import { computeKycMoney, kycMoneyHtml, paidOrderFor, rs as kycMoney, stamp as kycStamp } from "./kyc-stats.js";
import { collectEvents, feedHtml, unreadCount, markSeen } from "./notifications.js";

// Public client config for the Shark Ad Firebase project. Safe to ship: it only
// identifies the project. All access is enforced by Firestore security rules.
const firebaseConfig = {
  apiKey: "AIzaSyCCoDk7LcxulO_aRvIlDoVBdA29b1jGi-A",
  authDomain: "shark-ad.firebaseapp.com",
  projectId: "shark-ad",
  storageBucket: "shark-ad.firebasestorage.app",
  messagingSenderId: "677362113285",
  appId: "1:677362113285:web:815d5f6e72e931e31ef56c",
};

const app = initializeApp(firebaseConfig);
const ADMIN_EMAIL = 'panel-admin@sharkad.app';
const auth = getAuth(app);
const db = getFirestore(app);

const $ = (id) => document.getElementById(id);
const num = (v) => (v === "" || v === null || v === undefined ? 0 : Number(v));
const money = (v) => "Rs " + (Number(v) || 0).toFixed(2);

let CFG = {};
let bannerUnsub = null;
let wdFilter = "pending";
let usersCache = [];
let wdCache = [];

function toast(text) {
  let t = document.querySelector(".toast");
  if (!t) {
    t = document.createElement("div");
    t.className = "toast";
    document.body.appendChild(t);
  }
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), 2400);
}

// ---------- auth ----------
// The code is a curtain in front of a real Firebase session: the database
// rules still decide what the panel can read or write. The unlock lives in
// memory only, so a refresh, a new tab or a new window asks for the code
// again instead of walking straight into a saved session.
// The unlock lives in memory only, so a refresh, a new tab or a new window
// asks for the code again. Nothing about it is written to disk or to the session.
let unlocked = false;
function isUnlocked() { return unlocked; }
function unlock() { unlocked = true; }
function lock() { unlocked = false; }

function openPanel(user) {
  $("login").classList.add("hidden");
  $("app").classList.remove("hidden");
  $("who").textContent = user.email || "";
  boot();
  // Fees can only be read with a signed-in admin token, so this waits until the
  // session is actually there - on boot alone the call would run before auth.
  loadKycOrders();
}

function showGate(message) {
  $("app").classList.add("hidden");
  $("login").classList.remove("hidden");
  $("login-msg").textContent = message || "";
}

$("creds-btn").addEventListener("click", async () => {
  const btn = $("creds-btn");
  btn.disabled = true;
  $("login-msg").textContent = "";
  try {
    const c = await signInWithEmailAndPassword(auth, $("email").value.trim(), $("password").value);
    const admins = await loadAdmins();
    if (!admins.includes((c.user.email || "").toLowerCase())) {
      $("login-msg").textContent = "This account is not an admin for Shark Ad.";
      await signOut(auth);
      return;
    }
    $("password").value = "";
    unlock();
    openPanel(c.user);
  } catch (err) {
    $("login-msg").textContent = "Sign in failed: " + (err.code || err.message);
  } finally {
    btn.disabled = false;
  }
});

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("login-btn");
  btn.disabled = true;
  $("login-msg").textContent = "";
  try {
    if ($("code").value.trim() !== "0616") { $("login-msg").textContent = "Galat code."; return; }
    if (!auth.currentUser) {
      $("creds").classList.remove("hidden");
      $("login-msg").textContent = "Pehle ek baar admin account se sign in karo.";
      return;
    }
    const admins = await loadAdmins();
    if (!admins.includes((auth.currentUser.email || "").toLowerCase())) {
      $("login-msg").textContent = "This account is not an admin for Shark Ad.";
      await signOut(auth);
      return;
    }
    $("code").value = "";
    unlock();
    openPanel(auth.currentUser);
  } catch (err) {
    $("login-msg").textContent = "Sign in failed: " + (err.code || err.message);
  } finally {
    btn.disabled = false;
  }
});

$("logout").addEventListener("click", async () => {
  lock();
  await signOut(auth);
});

async function loadAdmins() {
  const snap = await getDoc(doc(db, "config", "admin"));
  const list = snap.exists() ? snap.data().emails || [] : [];
  return list.map((e) => String(e).toLowerCase());
}

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    $("app").classList.add("hidden");
    $("login").classList.remove("hidden");
    if (bannerUnsub) { bannerUnsub(); bannerUnsub = null; }
    return;
  }
  const admins = await loadAdmins();
  if (!admins.includes((user.email || "").toLowerCase())) return;
  if (!isUnlocked()) { showGate(""); return; }
  openPanel(user);
});

// ---------- notifications ----------
// Every item is a real record (a KYC request, a paid order, a withdrawal), so
// the feed cannot announce something that did not happen. Unread is "newer than
// the last time this browser opened the feed".
let notifEvents = [];

function refreshNotifications() {
  // A notification must never be able to break the panel: everything here is
  // wrapped, and a failure leaves the bell at its last good state.
  try {
  notifEvents = collectEvents(usersCache, wdCache, kycStats.orders);
  const badge = $("bell-count");
  if (badge) {
    const n = unreadCount(notifEvents);
    badge.textContent = n > 99 ? "99+" : String(n);
    badge.classList.toggle("hidden", n === 0);
  }
  const feed = $("notif-feed");
  const list = $("notif-list");
  if (feed && list && !feed.classList.contains("hidden")) {
    list.innerHTML = feedHtml(notifEvents);
    $("notif-sub").textContent = notifEvents.length ? notifEvents.length + " events" : "";
  }
  } catch (e) { console.error("notifications failed", e); }
}

$("bell").addEventListener("click", (e) => {
  e.stopPropagation();
  const feed = $("notif-feed");
  const opening = feed.classList.contains("hidden");
  if (opening) {
    $("notif-list").innerHTML = feedHtml(notifEvents);
    $("notif-sub").textContent = notifEvents.length ? notifEvents.length + " events" : "";
    feed.classList.remove("hidden");
    markSeen(notifEvents);
  } else {
    feed.classList.add("hidden");
  }
});

document.addEventListener("click", (e) => {
  const feed = $("notif-feed");
  if (feed && !feed.classList.contains("hidden") && !e.target.closest(".bell-wrap")) feed.classList.add("hidden");
});

$("notif-list").addEventListener("click", (e) => {
  const item = e.target.closest(".notif");
  if (!item) return;
  $("notif-feed").classList.add("hidden");
  markSeen(notifEvents);
  refreshNotifications();
  const view = item.dataset.view || "overview";
  const match = decodeURIComponent(item.dataset.match || "");
  show(view);
  if (match) {
    // The target view loads its data asynchronously, so keep looking for the row
    // for a few seconds instead of assuming it is there on the first tick.
    highlightMatch = match;
    let tries = 0;
    const find = () => {
      tries += 1;
      if (applyHighlight()) return;
      if (tries < 15) setTimeout(find, 400);
    };
    setTimeout(find, 300);
  }
});

// Keep the bell fresh while the panel is open: a new KYC or withdrawal shows up
// without a reload.
setInterval(() => {
  if (!$("app").classList.contains("hidden")) {
    loadUsers();
    loadWd();
    loadKycOrders();
  }
}, 60000);

// ---------- phone alerts (web push) ----------
// The panel subscribes this browser once, and the Worker pushes to it from a
// cron, so an alert arrives with the panel closed. The private VAPID key stays
// in a Worker secret; only the public key is here.
const VAPID_PUBLIC = "BE_SOkVk_Pa1eIPH9W5itWiPDn-yl4QzXjxzL8JgEqbO9dT15OsxWqtrhpL5vQ-oZwDUgPGoasztOcQ_SRjIsnk";

function urlB64ToBytes(base64) {
  const pad = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

async function enableAlerts() {
  const btn = $("alerts-btn");
  const say = (t) => { if (btn) btn.textContent = t; };
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    say("Alerts need Chrome");
    toast("This browser cannot take phone alerts. Open the panel in Chrome on the phone.");
    return;
  }
  try {
    say("Asking...");
    const perm = await Notification.requestPermission();
    if (perm !== "granted") { say("Alerts blocked"); toast("Notifications are blocked for this site in Chrome settings."); return; }
    const reg = await navigator.serviceWorker.register("./sw.js");
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64ToBytes(VAPID_PUBLIC),
      });
    }
    const base = (CFG.kycPayUrl || "").trim().replace(/\/+$/, "");
    const token = await getAuth().currentUser.getIdToken();
    const res = await fetch(base + "/admin/push-subscribe", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ subscription: sub.toJSON() }),
    });
    const j = await res.json().catch(() => ({}));
    if (j.ok) { say("Alerts on"); toast("Phone alerts are on" + (j.test && String(j.test).startsWith("2") ? " - a test notification was sent." : ".")); }
    else { say("Alerts failed"); toast("Could not save the subscription: " + (j.error || res.status)); }
  } catch (e) {
    say("Alerts failed");
    toast("Alerts failed: " + (e.message || e));
  }
}

$("alerts-btn").addEventListener("click", enableAlerts);

// ---------- navigation ----------
const titles = {
  overview: "Overview", rates: "Rates & limits", banners: "Banners", howto: "How to earn",
  users: "Users", withdrawals: "Withdrawals", money: "Money settings",
  referrals: "Referrals", faq: "FAQ", announcements: "Announcements",
  support: "Support tickets", settings: "Unity & support", demo: "Demo & channels",
  kyc: "KYC", kycpay: "KYC payments", codes: "Codes", gateway: "WatchPays", push: "Push notification", gate: "App gate",
  legal: "Legal pages",
};
document.querySelectorAll(".nav-item").forEach((b) => {
  b.addEventListener("click", () => show(b.dataset.view));
});
function show(view) {
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("hidden", v.id !== "view-" + view));
  $("view-title").textContent = titles[view];
  // Re-fetch when a view opens so a request that arrived while the panel was
  // open shows up without a page reload.
  if (view === "users") { renderUsers(); loadUsers(); }
  if (view === "withdrawals") { renderWd(); loadWd(); }
  if (view === "overview") { renderOverview(); loadUsers(); loadWd(); loadKycOrders(); }
  if (view === "referrals") loadReferrals();
  if (view === "faq") renderFaq();
  if (view === "legal") loadLegal();
  if (view === "announcements") loadAnnouncements();
  if (view === "support") loadTickets();
  if (view === "kyc") { fillKycForm(); loadKyc(); loadKycOrders(); }
  if (view === "kycpay") { renderKycPayments(); loadKycOrders().then(renderKycPayments); }
  if (view === "codes") loadCodes();
  if (view === "gateway") loadGateway();
}

// ---------- config ----------
async function boot() {
  const snap = await getDoc(doc(db, "config", "app"));
  CFG = snap.exists() ? snap.data() : {};
  fillForms();
  renderOverview();
  watchBanners();
  loadUsers();
  loadWd();
  loadKycOrders();
}

function fillForms() {
  const r = CFG.rates || {};
  $("rate-bronze").value = r.bronze ?? 3.2;
  $("rate-silver").value = r.silver ?? 3.4;
  $("rate-gold").value = r.gold ?? 3.6;
  $("rate-diamond").value = r.diamond ?? 4;
  $("dailyAdCap").value = CFG.dailyAdCap ?? 25;
  $("minWithdrawal").value = CFG.minWithdrawal ?? 500;
  $("reviewHours").value = CFG.reviewHours ?? 24;
  $("bannerSlots").value = CFG.bannerSlots ?? 3;
  $("checkinDaily").value = CFG.checkinDaily ?? 2;
  $("checkinDay7").value = CFG.checkinDay7 ?? 25;
  const tb = CFG.taskBonus || {};
  $("bonus-small").value = tb.small ?? 10;
  $("bonus-medium").value = tb.medium ?? 15;
  $("bonus-large").value = tb.large ?? 20;
  $("howToVideoUrl").value = CFG.howToVideoUrl || "";
  $("howToImageUrl").value = CFG.howToImageUrl || "";
  $("howToSteps").value = (CFG.howToSteps || []).join("\n");
  $("unityGameId").value = CFG.unityGameId || "";
  $("unityRewardedId").value = CFG.unityRewardedId || "";
  $("live-game-id").value = CFG.unityGameId || "";
  $("live-ad-id").value = CFG.unityRewardedId || "";
  renderLiveState();
  $("telegramUrl").value = CFG.telegramUrl || "";
  $("whatsappUrl").value = CFG.whatsappUrl || "";
  $("gate-maint").value = CFG.maintenance === true ? "true" : "false";
  $("gate-minver").value = CFG.minVersion || "";
  $("gate-maint-msg").value = CFG.maintenanceMessage || "";
  $("gate-update-msg").value = CFG.updateMessage || "";
  $("gate-update-url").value = CFG.updateUrl || "";
  $("demoWithdrawToasts").value = CFG.demoWithdrawToasts === false ? "false" : "true";
  $("demoWithdrawMinGap").value = CFG.demoWithdrawMinGap ?? 90;
  $("demoWithdrawMaxGap").value = CFG.demoWithdrawMaxGap ?? 180;
  $("demoKycNotices").value = CFG.demoKycNotices === false ? "false" : "true";
  $("demoLeaderboard").value = CFG.demoLeaderboard === false ? "false" : "true";
  $("supportEmail").value = CFG.supportEmail || "";
  $("kycUrl").value = CFG.kycUrl || "";
  $("ref-referrer").value = CFG.referralBonusReferrer ?? 0;
  $("ref-referee").value = CFG.referralBonusReferee ?? 0;
  $("ref-cap").value = CFG.referralCap ?? 0;
  $("pointsPerAd").value = CFG.pointsPerAd ?? 20;
  $("spinCost").value = CFG.spinCost ?? 100;
  $("spinAdsRequired").value = CFG.spinAdsRequired ?? 5;
  $("spinPrizes").value = (CFG.spinPrizes || [20, 50, 100, 200, 500]).join(", ");
  $("pointsPerRupee").value = CFG.pointsPerRupee ?? 1000;
  $("kycPrice").value = CFG.kycPrice ?? 0;
  $("kycVideoUrl").value = CFG.kycVideoUrl || "";
}

// Escape Firestore data before inserting fields into fixed markup.
function textHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, (c) => entities[c]);
}
function safeImageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

function renderOverview() {
  const r = CFG.rates || {};
  const tb = CFG.taskBonus || {};
  const rows = [
    ["Bronze / Silver / Gold / Diamond", `${r.bronze ?? 3.2} / ${r.silver ?? 3.4} / ${r.gold ?? 3.6} / ${r.diamond ?? 4}`],
    ["Ads per level per day", CFG.dailyAdCap ?? 25],
    ["Minimum withdrawal", money(CFG.minWithdrawal ?? 500)],
    ["Check-in", `${money(CFG.checkinDaily ?? 2)} daily, ${money(CFG.checkinDay7 ?? 25)} on day 7`],
    ["Task bonuses", `${tb.small ?? 10} / ${tb.medium ?? 15} / ${tb.large ?? 20}`],
    ["Support email", CFG.supportEmail || "not set"],
    ["Unity game id", CFG.unityGameId || "test mode"],
    ["KYC link", CFG.kycUrl || "not set"],
    ["Telegram channel", CFG.telegramUrl || "not set"],
    ["WhatsApp channel", CFG.whatsappUrl || "not set"],
    ["Demo withdrawal notices", CFG.demoWithdrawToasts === false ? "off" : `on, every ${CFG.demoWithdrawMinGap ?? 90}-${CFG.demoWithdrawMaxGap ?? 180}s`],
    ["Demo KYC notices", CFG.demoKycNotices === false ? "off" : "on"],
    ["Leaderboard sample rows", CFG.demoLeaderboard === false ? "off" : "on"],
  ];
  $("overview-config").innerHTML = rows.map(([k, v]) => `<div><span class="muted">${textHtml(k)}</span><b>${textHtml(v)}</b></div>`).join("");
}

async function saveConfig(patch, msg) {
  $("save-state").textContent = "Saving...";
  try {
    await setDoc(doc(db, "config", "app"), patch, { merge: true });
    CFG = { ...CFG, ...patch };
    renderOverview();
    $("save-state").textContent = "Saved " + new Date().toLocaleTimeString();
    toast(msg);
  } catch (e) {
    $("save-state").textContent = "Save failed";
    toast("Save failed: " + (e.code || e.message));
  }
}

$("save-rates").addEventListener("click", () => saveConfig({
  rates: {
    bronze: num($("rate-bronze").value), silver: num($("rate-silver").value),
    gold: num($("rate-gold").value), diamond: num($("rate-diamond").value),
  },
  dailyAdCap: num($("dailyAdCap").value),
  minWithdrawal: num($("minWithdrawal").value),
  reviewHours: num($("reviewHours").value),
  bannerSlots: num($("bannerSlots").value),
  checkinDaily: num($("checkinDaily").value),
  checkinDay7: num($("checkinDay7").value),
  taskBonus: {
    small: num($("bonus-small").value), medium: num($("bonus-medium").value), large: num($("bonus-large").value),
  },
}, "Rates and limits saved"));

$("save-howto").addEventListener("click", () => saveConfig({
  howToVideoUrl: $("howToVideoUrl").value.trim(),
  howToImageUrl: $("howToImageUrl").value.trim(),
  howToSteps: $("howToSteps").value.split("\n").map((s) => s.trim()).filter(Boolean),
}, "How to earn saved"));

function cleanUrl(value) {
  const v = (value || "").trim();
  if (!v) return { ok: true, url: "" };
  if (!/^https?:\/\//i.test(v)) return { ok: false, url: v };
  try {
    const u = new URL(v);
    if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, url: v };
    return { ok: true, url: u.href };
  } catch (_) {
    return { ok: false, url: v };
  }
}

$("save-demo").addEventListener("click", () => {
  const tg = cleanUrl($("telegramUrl").value);
  const wa = cleanUrl($("whatsappUrl").value);
  if (!tg.ok) { toast("Telegram link must start with https:// (or http://). Nothing saved."); return; }
  if (!wa.ok) { toast("WhatsApp link must start with https:// (or http://). Nothing saved."); return; }
  const lo = Math.max(20, num($("demoWithdrawMinGap").value) || 90);
  const hi = Math.max(lo + 10, num($("demoWithdrawMaxGap").value) || 180);
  saveConfig({
    telegramUrl: tg.url,
    whatsappUrl: wa.url,
    demoWithdrawToasts: $("demoWithdrawToasts").value === "true",
    demoWithdrawMinGap: lo,
    demoWithdrawMaxGap: hi,
    demoKycNotices: $("demoKycNotices").value === "true",
    demoLeaderboard: $("demoLeaderboard").value === "true",
  }, "Demo and channel settings saved");
});

$("save-settings").addEventListener("click", () => saveConfig({
  unityGameId: $("unityGameId").value.trim(),
  unityRewardedId: $("unityRewardedId").value.trim(),
  supportEmail: $("supportEmail").value.trim(),
  kycUrl: $("kycUrl").value.trim(),
}, "Settings saved"));

// ---------- banners ----------
function watchBanners() {
  if (bannerUnsub) bannerUnsub();
  bannerUnsub = onSnapshot(query(collection(db, "banners"), orderBy("order")), (snap) => {
    const list = $("banner-list");
    list.innerHTML = "";
    if (snap.empty) list.innerHTML = '<div class="empty">No banners yet. Add the first one.</div>';
    snap.forEach((d) => list.appendChild(bannerRow(d.id, d.data())));
  });
}

function bannerRow(id, b) {
  const row = document.createElement("div");
  row.className = "banner-row";
  row.innerHTML = `
    <input data-f="imageUrl" placeholder="Image URL (16:9, https://...)" value="${textHtml(b.imageUrl || "")}" />
    <input data-f="link" placeholder="Tap link (https://...)" value="${textHtml(b.link || "")}" />
    <input data-f="title" placeholder="Title (optional)" value="${textHtml(b.title || "")}" />
    <input data-f="subtitle" placeholder="Subtitle (optional)" value="${textHtml(b.subtitle || "")}" />
    <input data-f="colorFrom" placeholder="#4F46E5" value="${textHtml(b.colorFrom || "#4F46E5")}" />
    <input data-f="colorTo" placeholder="#7C3AED" value="${textHtml(b.colorTo || "#7C3AED")}" />
    <select data-f="active">
      <option value="true"${b.active !== false ? " selected" : ""}>Live</option>
      <option value="false"${b.active === false ? " selected" : ""}>Hidden</option>
    </select>
    <button class="btn no sm" title="Delete">×</button>
    `;
  const preview = safeImageUrl(b.imageUrl);
  if (preview) {
    const holder = document.createElement('div');
    holder.className = 'thumb';
    const img = document.createElement('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => holder.remove(), { once: true });
    img.src = preview;
    holder.append(img);
    row.append(holder);
  }
  row.querySelectorAll("input,select").forEach((el) => {
    el.addEventListener("change", async () => {
      const f = el.dataset.f;
      const val = f === "active" ? el.value === "true" : el.value;
      await updateDoc(doc(db, "banners", id), { [f]: val });
      toast("Banner updated");
    });
  });
  row.querySelector("button").addEventListener("click", async () => {
    await deleteDoc(doc(db, "banners", id));
    toast("Banner deleted");
  });
  return row;
}

$("add-banner").addEventListener("click", async () => {
  const count = document.querySelectorAll(".banner-row").length;
  if (count >= 3) {
    toast("3 banners is the limit - delete one first");
    return;
  }
  const order = count + 1;
  await addDoc(collection(db, "banners"), {
    title: "", subtitle: "", link: "", imageUrl: "",
    colorFrom: "#4F46E5", colorTo: "#7C3AED", order, active: false,
  });
  toast("Banner added - paste the image URL and the tap link, then set it Live");
});

// ---------- users ----------
async function loadUsers() {
  const snap = await getDocs(collection(db, "users"));
  usersCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  $("stat-users").textContent = usersCache.length;
  renderStats();
  renderUsers();
}

$("user-search").addEventListener("input", renderUsers);

function renderUsers() {
  const q = ($("user-search").value || "").toLowerCase();
  const body = $("users-table").querySelector("tbody");
  const list = usersCache.filter((u) =>
    !q || [u.name, u.email, u.mobile].some((v) => String(v || "").toLowerCase().includes(q)));
  body.innerHTML = "";
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="8" class="empty">No users yet.</td></tr>';
    return;
  }
  list.forEach((u) => {
    const balance = (u.totalEarned || 0) - (u.withdrawn || 0);
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${textHtml(u.name || "-")}</td>
      <td class="muted">${textHtml(u.email || "-")}</td>
      <td class="muted">${textHtml(u.mobile || "-")}</td>
      <td><select data-act="level">${["bronze", "silver", "gold", "diamond"].map((l) => `<option${u.level === l ? " selected" : ""}>${l}</option>`).join("")}</select></td>
      <td>${textHtml(money(u.totalEarned))}</td>
      <td>${textHtml(money(balance))}</td>
      <td><span class="pill ${kycStateOf(u) === "success" ? "verified" : kycStateOf(u)}">${textHtml(kycStateOf(u))}</span></td>
      <td><button class="btn ghost sm" data-a="kyc">KYC</button>
        <button class="btn ghost sm" data-a="credit">Give money</button>
        <button class="btn ghost sm" data-a="freeze">${u.frozen ? "Unfreeze" : "Freeze"}</button>
        <button class="btn ${u.banned ? "no" : "ghost"} sm" data-a="ban">${u.banned ? "Unban" : "Ban"}</button>
        <button class="btn ghost sm" data-a="del">Delete</button></td>`;
    tr.querySelector('[data-act="level"]').addEventListener("change", async (e) => {
      await updateDoc(doc(db, "users", u.id), { level: e.target.value });
      u.level = e.target.value;
      toast("Level updated");
    });
    // KYC is decided only on the KYC page, so this is a shortcut to it rather
    // than a second, quieter way to verify somebody.
    tr.querySelector('[data-a="kyc"]').addEventListener("click", () => show("kyc"));
    tr.querySelector('[data-a="credit"]').addEventListener("click", async () => {
      const raw = window.prompt("Rupees to credit " + (u.name || u.email || u.id) + ":", "50");
      if (raw === null) return;
      const amount = Number(raw);
      if (!Number.isFinite(amount) || amount <= 0) { toast("Type an amount above 0"); return; }
      await updateDoc(doc(db, "users", u.id), { totalEarned: increment(amount) });
      await loadUsers();
      toast("Credited " + money(amount));
    });
    tr.querySelector('[data-a="del"]').addEventListener("click", async () => {
      const who = u.name || u.email || u.id;
      if (!window.confirm("Delete " + who + "? This removes their account, their earnings records and their withdrawals. It cannot be undone.")) return;
      const typed = window.prompt("Type DELETE to confirm removing " + who + ".", "");
      if ((typed || "").trim().toUpperCase() !== "DELETE") { toast("Delete cancelled"); return; }
      const base = (CFG.kycPayUrl || "").trim().replace(/\/+$/, "");
      if (!base) { toast("Worker URL is not set (WatchPays tab)"); return; }
      try {
        const token = await getAuth().currentUser.getIdToken();
        const res = await fetch(base + "/admin/delete-user", {
          method: "POST",
          headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: JSON.stringify({ uid: u.id }),
        });
        const j = await res.json().catch(() => ({}));
        if (j.ok) { toast("User deleted"); await loadUsers(); }
        else toast("Delete failed: " + (j.error || res.status));
      } catch (e) {
        toast("Delete failed: " + (e.message || e));
      }
    });
    tr.querySelector('[data-a="freeze"]').addEventListener("click", async () => {
      const next = !u.frozen;
      await updateDoc(doc(db, "users", u.id), { frozen: next });
      u.frozen = next;
      renderUsers();
      toast(next ? "Account frozen" : "Account unfrozen");
    });
    tr.querySelector('[data-a="ban"]').addEventListener("click", async () => {
      const next = !u.banned;
      if (next && !window.confirm("Ban " + (u.name || u.email || u.id) + "? The app will refuse to open on their phone.")) return;
      await updateDoc(doc(db, "users", u.id), { banned: next });
      u.banned = next;
      renderUsers();
      toast(next ? "Account banned" : "Account unbanned");
    });
    body.appendChild(tr);
  });
}

// ---------- withdrawals ----------
async function loadWd() {
  const snap = await getDocs(collection(db, "withdrawals"));
  wdCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  wdCache.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  $("stat-pending").textContent = wdCache.filter((w) => w.status === "pending").length;
  $("stat-paid").textContent = money(wdCache.filter((w) => w.status === "approved").reduce((s, w) => s + (w.amount || 0), 0));
  renderStats();
  renderWd();
}

document.querySelectorAll(".tab").forEach((t) => {
  t.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === t));
    wdFilter = t.dataset.filter;
    renderWd();
  });
});

// What the request actually asked to be paid to. Older rows were UPI only.
function methodLabel(m) {
  if (m === "bank") return "Bank transfer";
  if (m === "code") return "Redeem code";
  return "UPI";
}

function payoutDetail(w) {
  if (w.method === "bank") {
    const parts = [w.accountName, w.bankAccount, w.bankIfsc].filter(Boolean);
    return parts.length ? parts.join(" · ") : (w.upiId || "-");
  }
  if (w.method === "code") return w.redeemCode || w.upiId || "-";
  return w.upiId || "-";
}

function renderWd() {
  const body = $("wd-table").querySelector("tbody");
  const list = wdCache.filter((w) => wdFilter === "all" || w.status === "pending");
  body.innerHTML = "";
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty">Nothing here.</td></tr>';
    return;
  }
  list.forEach((w) => {
    const when = w.createdAt?.seconds ? new Date(w.createdAt.seconds * 1000).toLocaleString() : "-";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${textHtml(w.name || w.uid?.slice(0, 8) || "-")}</td>
      <td><b>${textHtml(money(w.amount))}</b></td>
      <td class="muted">${textHtml(methodLabel(w.method))}<div>${textHtml(payoutDetail(w))}</div></td>
      <td class="muted">${textHtml(when)}</td>
      <td><span class="pill ${["approved", "rejected", "pending"].includes(w.status) ? w.status : ""}">${textHtml(w.status)}</span></td>
      <td>${w.status === "pending"
        ? '<button class="btn ok sm" data-a="approve">Approve</button> <button class="btn no sm" data-a="reject">Reject</button>'
        : ""}</td>`;
    tr.querySelector('[data-a="approve"]')?.addEventListener("click", () => {
      // The reference is the real transfer: the UPI or bank reference of the
      // money that has already left the account. Without one, nothing is marked
      // paid, so the record cannot claim a payout that did not happen.
      const ref = window.prompt("UPI / bank reference of the transfer you actually sent to " + (w.upiId || w.name || "this user") + ":");
      if (ref === null) return;
      const clean = ref.trim();
      if (clean.length < 4) { toast("A transfer reference is needed before this is marked paid"); return; }
      decide(w, "approved", clean);
    });
    tr.querySelector('[data-a="reject"]')?.addEventListener("click", () => decide(w, "rejected"));
    body.appendChild(tr);
  });
  refreshNotifications();
}

async function decide(w, status, reference) {
  try {
    // One transaction: the request and the ledger settle together, and an
    // approval can never pay out more than the user has actually earned.
    await runTransaction(db, async (tx) => {
      const wRef = doc(db, "withdrawals", w.id);
      const uRef = doc(db, "users", w.uid);
      const wSnap = await tx.get(wRef);
      const uSnap = await tx.get(uRef);
      if (!wSnap.exists()) throw new Error("Request is gone");
      if (wSnap.data().status !== "pending") throw new Error("Already " + wSnap.data().status);
      const amount = wSnap.data().amount || 0;
      if (status === "approved" && uSnap.exists()) {
        const u = uSnap.data();
        const available = (u.totalEarned || 0) - (u.withdrawn || 0);
        if (amount > available + 0.001) throw new Error("Only Rs " + available.toFixed(2) + " available");
      }
      tx.update(wRef, {
        status,
        reviewedAt: serverTimestamp(),
        reviewedBy: auth.currentUser.email,
        ...(reference ? { reference: reference, transferredAt: serverTimestamp() } : {}),
      });
      if (status === "approved") tx.update(uRef, { withdrawn: increment(amount) });
    });
    w.status = status;
    await loadUsers();
    await loadWd();
    toast(status === "approved" ? "Withdrawal approved" : "Withdrawal rejected");
  } catch (e) {
    toast("Could not update: " + (e.code || e.message));
  }
}

// ---------- money settings ----------
$("save-money").addEventListener("click", async () => {
  const prizes = ($("spinPrizes").value || "")
    .split(",").map((s) => parseInt(s.trim(), 10)).filter((n) => Number.isFinite(n) && n > 0);
  if (!prizes.length) { toast("Spin prizes: type at least one number, like 20, 50, 100"); return; }
  if (num($("spinCost").value) <= 0) { toast("Spin cost must be more than 0 points"); return; }
  if (num($("pointsPerAd").value) <= 0) { toast("Points per ad must be more than 0"); return; }
  await saveConfig({
    referralBonusReferrer: num($("ref-referrer").value),
    referralBonusReferee: num($("ref-referee").value),
    referralCap: Math.max(0, Math.floor(num($("ref-cap").value))),
    pointsPerAd: Math.floor(num($("pointsPerAd").value)),
    spinCost: Math.floor(num($("spinCost").value)),
    spinAdsRequired: Math.max(1, Math.floor(num($("spinAdsRequired").value))),
    spinPrizes: prizes,
    pointsPerRupee: Math.max(1, Math.floor(num($("pointsPerRupee").value))),
  }, "Money settings saved");
});

// ---------- referrals ----------
// The app files one document per friend, keyed by their own uid, carrying the
// code they typed. A code is the first six characters of the referrer's uid, so
// the referrer is found by computing every account's code once.
let refRows = [];
let refByCode = {};

function codeFor(uid) {
  const clean = String(uid || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (!clean) return "SHARK";
  return clean.length <= 6 ? clean : clean.slice(0, 6);
}

function adsWatchedOf(u) {
  const m = (u && u.adsWatched) || {};
  return Object.keys(m).reduce((s, k) => s + (Number(m[k]) || 0), 0);
}

function paidCountFor(code) {
  return refRows.filter((r) => r.code === code && r.status === "settled").length;
}

async function loadReferrals() {
  const body = $("ref-table").querySelector("tbody");
  body.innerHTML = '<tr><td colspan="7" class="empty">Loading...</td></tr>';
  try {
    const [rSnap, uSnap] = await Promise.all([
      getDocs(collection(db, "referrals")),
      getDocs(collection(db, "users")),
    ]);
    const byId = {};
    refByCode = {};
    uSnap.forEach((d) => {
      const u = { id: d.id, ...d.data() };
      byId[u.id] = u;
      refByCode[codeFor(u.id)] = u;
    });
    refRows = rSnap.docs.map((d) => ({ id: d.id, ...d.data(), friend: byId[d.id] || null }));
    renderReferrals();
  } catch (e) {
    body.innerHTML = '<tr><td colspan="7" class="empty">' + textHtml(e.code || e.message) + "</td></tr>";
  }
}

function renderReferrals() {
  const body = $("ref-table").querySelector("tbody");
  const bR = num(CFG.referralBonusReferrer);
  const bF = num(CFG.referralBonusReferee);
  const cap = num(CFG.referralCap);
  $("ref-rules").textContent =
    "Referrer " + money(bR) + ", friend " + money(bF) + ", cap " +
    (cap > 0 ? cap + " paid referrals per person" : "none");
  body.innerHTML = "";
  if (!refRows.length) {
    body.innerHTML = '<tr><td colspan="7" class="empty">No referrals filed yet.</td></tr>';
    return;
  }
  const list = refRows.slice().sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  list.forEach((r) => {
    const referrer = refByCode[r.code] || null;
    const watched = adsWatchedOf(r.friend);
    const when = r.createdAt?.seconds ? new Date(r.createdAt.seconds * 1000).toLocaleString() : "-";
    const capLeft = cap <= 0 || paidCountFor(r.code) < cap;
    const canSettle = r.status === "pending" && !!referrer && watched > 0 && capLeft;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${textHtml(r.friend?.name || r.id.slice(0, 8))}</td>
      <td class="muted">${textHtml(r.code || "-")}</td>
      <td>${textHtml(referrer?.name || "no account has this code")}</td>
      <td>${watched}</td>
      <td class="muted">${textHtml(when)}</td>
      <td><span class="pill ${["pending", "settled", "rejected"].includes(r.status) ? r.status : ""}">${textHtml(r.status || "pending")}</span></td>
      <td>${r.status === "pending"
        ? `<button class="btn ok sm" data-a="settle"${canSettle ? "" : " disabled"} title="${canSettle ? "" : textHtml(watched < 1 ? "Friend has not watched an ad yet" : (!referrer ? "No account owns this code" : "Cap reached"))}">Pay ${textHtml(money(bR + bF))}</button> <button class="btn no sm" data-a="reject">Reject</button>`
        : ""}</td>`;
    tr.querySelector('[data-a="settle"]')?.addEventListener("click", () => settleReferral(r));
    tr.querySelector('[data-a="reject"]')?.addEventListener("click", () => rejectReferral(r));
    body.appendChild(tr);
  });
}

async function settleReferral(r) {
  const referrer = refByCode[r.code];
  if (!referrer) { toast("No account owns the code " + r.code); return; }
  if (referrer.id === r.id) { toast("A friend cannot be their own referrer"); return; }
  const bR = num(CFG.referralBonusReferrer);
  const bF = num(CFG.referralBonusReferee);
  try {
    // One transaction: both balances and the referral status move together, so a
    // referral can never be paid twice and a friend cannot be paid for nothing.
    await runTransaction(db, async (tx) => {
      const refRef = doc(db, "referrals", r.id);
      const friendRef = doc(db, "users", r.id);
      const referrerRef = doc(db, "users", referrer.id);
      const refSnap = await tx.get(refRef);
      const friendSnap = await tx.get(friendRef);
      const referrerSnap = await tx.get(referrerRef);
      if (!refSnap.exists()) throw new Error("Referral is gone");
      if (refSnap.data().status !== "pending") throw new Error("Already " + refSnap.data().status);
      if (!friendSnap.exists()) throw new Error("Friend account is gone");
      if (!referrerSnap.exists()) throw new Error("Referrer account is gone");
      if (adsWatchedOf(friendSnap.data()) < 1) throw new Error("Friend has not watched an ad yet");
      if (bR > 0) tx.update(referrerRef, { totalEarned: increment(bR) });
      if (bF > 0) tx.update(friendRef, { totalEarned: increment(bF) });
      tx.update(refRef, {
        status: "settled",
        referrerUid: referrer.id,
        referrerBonus: bR,
        refereeBonus: bF,
        settledAt: serverTimestamp(),
        settledBy: auth.currentUser.email,
      });
    });
    toast("Referral paid to both accounts");
    await loadReferrals();
    await loadUsers();
  } catch (e) {
    toast("Could not settle: " + (e.code || e.message));
  }
}

async function rejectReferral(r) {
  try {
    await updateDoc(doc(db, "referrals", r.id), {
      status: "rejected",
      rejectedAt: serverTimestamp(),
      rejectedBy: auth.currentUser.email,
    });
    toast("Referral rejected");
    await loadReferrals();
  } catch (e) {
    toast("Could not reject: " + (e.code || e.message));
  }
}

$("ref-reload").addEventListener("click", loadReferrals);

// ---------- FAQ ----------
let faqRows = [];

function renderFaq() {
  faqRows = (CFG.faq || []).map((f) => ({ q: f.q || f.question || "", a: f.a || f.answer || "" }));
  paintFaq();
}

function paintFaq() {
  const wrap = $("faq-list");
  wrap.innerHTML = "";
  if (!faqRows.length) {
    wrap.innerHTML = '<div class="empty">No questions yet. The app tells the user the FAQ is empty until you write one.</div>';
  }
  faqRows.forEach((row, i) => {
    const box = document.createElement("div");
    box.className = "banner-row";
    box.innerHTML = `
      <input data-f="q" placeholder="Question" value="${textHtml(row.q)}" />
      <textarea data-f="a" rows="2" placeholder="Answer">${textHtml(row.a)}</textarea>
      <button class="btn no sm" title="Remove">x</button>`;
    box.querySelectorAll("[data-f]").forEach((el) => {
      el.addEventListener("input", () => { faqRows[i][el.dataset.f] = el.value; });
    });
    box.querySelector("button").addEventListener("click", () => { faqRows.splice(i, 1); paintFaq(); });
    wrap.appendChild(box);
  });
}

$("add-faq").addEventListener("click", () => { faqRows.push({ q: "", a: "" }); paintFaq(); });

$("save-faq").addEventListener("click", async () => {
  const rows = faqRows.filter((r) => r.q.trim()).map((r) => ({ q: r.q.trim(), a: r.a.trim() }));
  if (!rows.length) { toast("Write at least one question"); return; }
  await saveConfig({ faq: rows }, "FAQ saved");
});

// ---------- announcements ----------
async function loadAnnouncements() {
  const list = $("ann-list");
  list.innerHTML = '<div class="empty">Loading...</div>';
  try {
    const snap = await getDocs(collection(db, "announcements"));
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    rows.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    list.innerHTML = "";
    if (!rows.length) list.innerHTML = '<div class="empty">No announcements yet.</div>';
    rows.forEach((a) => list.appendChild(annRow(a)));
  } catch (e) {
    list.innerHTML = '<div class="empty">' + textHtml(e.code || e.message) + "</div>";
  }
}

function annRow(a) {
  const box = document.createElement("div");
  box.className = "banner-row";
  box.innerHTML = `
    <input data-f="title" placeholder="Title" value="${textHtml(a.title || "")}" />
    <textarea data-f="body" rows="2" placeholder="Message">${textHtml(a.body || "")}</textarea>
    <select data-f="active">
      <option value="true"${a.active !== false ? " selected" : ""}>Live</option>
      <option value="false"${a.active === false ? " selected" : ""}>Hidden</option>
    </select>
    <button class="btn ok sm" data-a="save">Save</button>
    <button class="btn no sm" data-a="del" title="Delete">x</button>`;
  box.querySelector('[data-a="save"]').addEventListener("click", async () => {
    const title = box.querySelector('[data-f="title"]').value.trim();
    const body = box.querySelector('[data-f="body"]').value.trim();
    const active = box.querySelector('[data-f="active"]').value === "true";
    if (!title || !body) { toast("Title and message are both needed"); return; }
    try {
      await updateDoc(doc(db, "announcements", a.id), { title, body, active });
      toast(active ? "Announcement is live" : "Announcement saved, hidden");
    } catch (e) { toast("Could not save: " + (e.code || e.message)); }
  });
  box.querySelector('[data-a="del"]').addEventListener("click", async () => {
    try {
      await deleteDoc(doc(db, "announcements", a.id));
      toast("Announcement deleted");
      loadAnnouncements();
    } catch (e) { toast("Could not delete: " + (e.code || e.message)); }
  });
  return box;
}

$("add-ann").addEventListener("click", async () => {
  try {
    await addDoc(collection(db, "announcements"), {
      title: "", body: "", active: false, createdAt: serverTimestamp(),
    });
    toast("Draft added - write it, then set it Live");
    loadAnnouncements();
  } catch (e) { toast("Could not add: " + (e.code || e.message)); }
});

// ---------- support tickets ----------
async function loadTickets() {
  const list = $("ticket-list");
  list.innerHTML = '<div class="empty">Loading...</div>';
  try {
    const snap = await getDocs(collection(db, "tickets"));
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    rows.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    list.innerHTML = "";
    if (!rows.length) list.innerHTML = '<div class="empty">No tickets yet.</div>';
    rows.forEach((t) => list.appendChild(ticketRow(t)));
  } catch (e) {
    list.innerHTML = '<div class="empty">' + textHtml(e.code || e.message) + "</div>";
  }
}

function ticketRow(t) {
  const box = document.createElement("div");
  box.className = "banner-row";
  const when = t.createdAt?.seconds ? new Date(t.createdAt.seconds * 1000).toLocaleString() : "-";
  box.innerHTML = `
    <div class="tiny muted">${textHtml(t.name || "")} - ${textHtml(t.email || "")} - ${textHtml(when)} - <b>${textHtml(t.status || "open")}</b></div>
    <input data-f="subject" value="${textHtml(t.subject || "(no subject)")}" readonly />
    <textarea rows="2" readonly>${textHtml(t.message || "")}</textarea>
    <textarea rows="2" data-f="reply" placeholder="Reply to this user">${textHtml(t.reply || "")}</textarea>
    <button class="btn ok sm">Send reply</button>`;
  box.querySelector("button").addEventListener("click", async () => {
    const reply = box.querySelector('[data-f="reply"]').value.trim();
    if (!reply) { toast("Write the reply first"); return; }
    try {
      await updateDoc(doc(db, "tickets", t.id), {
        reply, status: "answered", repliedAt: serverTimestamp(), repliedBy: auth.currentUser.email,
      });
      toast("Reply saved - it shows on the user's ticket in the app");
      loadTickets();
    } catch (e) { toast("Could not reply: " + (e.code || e.message)); }
  });
  return box;
}

$("ticket-reload").addEventListener("click", loadTickets);

// ---------- live mode ----------
// Two locks, on purpose. This panel switch is one; the build flag
// (--dart-define=ALLOW_LIVE_ADS=true) is the other, and every delivered APK is
// built without it. Saving a Unity id above never turns live mode on.
function renderLiveState() {
  const on = CFG.liveModeEnabled === true;
  const when = CFG.liveModeActivatedAt ? new Date(CFG.liveModeActivatedAt).toLocaleString() : "";
  const by = CFG.liveModeActivatedBy || "";
  $("live-state").innerHTML =
    `<div><span class="muted">Live mode</span><b>${on ? "ON" : "OFF"}</b></div>` +
    `<div><span class="muted">Switched on</span><b>${on && when ? textHtml(when) : "never"}</b></div>` +
    `<div><span class="muted">By</span><b>${on && by ? textHtml(by) : "-"}</b></div>`;
}

$("live-on").addEventListener("click", async () => {
  if ($("live-phrase").value.trim() !== "ENABLE LIVE MODE") {
    toast("Type ENABLE LIVE MODE exactly, in capitals");
    return;
  }
  const gid = ($("live-game-id").value || "").trim();
  const aid = ($("live-ad-id").value || "").trim();
  if (!gid || !aid) { toast("Both Unity ids are needed before live mode can be on"); return; }
  const ok = confirm("This turns on the only path that can serve a real ad and move real money. Unity prohibits rewarding ad views with cash or real-world value. Continue?");
  if (!ok) return;
  await saveConfig({
    unityGameId: gid,
    unityRewardedId: aid,
    liveModeEnabled: true,
    liveModeActivatedAt: new Date().toISOString(),
    liveModeActivatedBy: auth.currentUser ? auth.currentUser.email : "",
  }, "Live mode is ON");
  $("live-phrase").value = "";
  renderLiveState();
});

$("live-off").addEventListener("click", async () => {
  await saveConfig({
    liveModeEnabled: false,
    liveModeDeactivatedAt: new Date().toISOString(),
  }, "Live mode is off");
  renderLiveState();
});

// ---------- business numbers ----------
// KYC money comes from the Worker, which counts paid orders with its own
// service account. The panel never reads payment orders itself, so no Firestore
// rule has to open them to the browser.
let kycStats = { paidCount: 0, feesCollected: 0, orders: [], error: "" };

async function loadKycOrders() {
  const base = (CFG.kycPayUrl || "").trim().replace(/\/+$/, "");
  if (!base || !getAuth().currentUser) { renderStats(); return; }
  try {
    const token = await getAuth().currentUser.getIdToken();
    const res = await fetch(base + "/admin/stats", { headers: { authorization: "Bearer " + token } });
    const j = await res.json();
    kycStats = j.ok
      ? {
          paidCount: Number(j.paidCount || 0),
          feesCollected: Number(j.feesCollected || 0),
          orders: Array.isArray(j.orders) ? j.orders : [],
          error: "",
        }
      : { ...kycStats, error: j.error || String(res.status) };
  } catch (e) {
    // Keep the last good numbers: a network blip must never make the KYC total
    // look like it dropped. The error is shown on its own line instead.
    kycStats = { ...kycStats, error: e.message || String(e) };
  }
  renderStats();
  renderKycMoney();
  if (document.getElementById("kyc-table")) renderKyc();
  if (document.getElementById("kycpay-table")) renderKycPayments();
}

// The KYC dashboard. Every number comes from the paid order records plus the
// KYC request on each account, so a paid fee can never hide inside a count.
// Every confirmed KYC payment, straight from the payment records. A row keeps
// the name and email stamped on it when the account was deleted, so removing a
// user never blanks a payment or shrinks the total.
function renderKycPayments() {
  const table = document.getElementById("kycpay-table");
  if (!table) return;
  const body = table.querySelector("tbody");
  const orders = Array.isArray(kycStats.orders) ? kycStats.orders.slice() : [];
  const byUid = new Map();
  for (const u of usersCache) byUid.set(u.id, u);
  orders.sort((a, b) => (Date.parse(b.paidAt || 0) || 0) - (Date.parse(a.paidAt || 0) || 0));
  const count = document.getElementById("kycpay-count");
  if (count) count.textContent = orders.length ? orders.length + " payments" : "";
  const total = orders.reduce((s, o) => s + (Number(o.paidAmount != null ? o.paidAmount : o.amount) || 0), 0);
  const summary = document.getElementById("kycpay-summary");
  if (summary) {
    summary.innerHTML = `
      <div class="grid3">
        <div class="card stat"><div class="tiny">Payments</div><div class="big">${orders.length}</div><div class="muted tiny">confirmed by WatchPays</div></div>
        <div class="card stat"><div class="tiny">Total collected</div><div class="big">${kycMoney(total)}</div><div class="muted tiny">never decreases</div></div>
        <div class="card stat"><div class="tiny">Users deleted</div><div class="big">${orders.filter((o) => o.userDeleted).length}</div><div class="muted tiny">payments kept</div></div>
      </div>`;
  }
  body.innerHTML = "";
  if (!orders.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty">No confirmed KYC payments yet.</td></tr>';
    return;
  }
  for (const o of orders) {
    const u = byUid.get(o.uid);
    const who = (u && (u.name || u.email)) || o.userName || o.userEmail || (o.uid ? o.uid.slice(0, 8) + "..." : "-");
    const mail = (u && u.email) || o.userEmail || "";
    const amount = Number(o.paidAmount != null ? o.paidAmount : o.amount) || 0;
    const paymentId = o.gatewayOrderNo || "";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${textHtml(kycStamp(o.paidAt))}</td>
      <td>${textHtml(who)}<div class="muted tiny">${textHtml(mail || "-")}</div>${o.userDeleted ? '<div class="muted tiny">account deleted - payment kept</div>' : ""}</td>
      <td>${textHtml(kycMoney(amount))}</td>
      <td>${paymentId ? `<code>${textHtml(paymentId)}</code>` : '<span class="muted tiny">not recorded</span>'}</td>
      <td class="muted tiny">${textHtml(o.orderNo || "-")}</td>
      <td><span class="pill verified">${textHtml(o.status || "paid")}</span></td>`;
    body.appendChild(tr);
  }
}

function renderKycMoney() {
  const el = $("kyc-money");
  if (!el) return;
  if (kycStats.error) {
    el.innerHTML = '<p class="muted tiny">Could not read the payment records: ' +
      textHtml(kycStats.error) + ". The figures below are blank rather than guessed.</p>";
    return;
  }
  const s = computeKycMoney(usersCache, kycStats.orders);
  el.innerHTML = kycMoneyHtml(
    s,
    "Source: WatchPays orders (gatewayOrders) confirmed paid by the Worker callback, " +
    "matched to users by uid. Unmatched means a KYC request carries a paid order number " +
    "that has no paid record behind it, or a paid record has no user account.",
  );
}

function renderStats() {
  const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  const verified = usersCache.filter((u) => u.kycStatus === "verified").length;
  const waiting = usersCache.filter((u) => u.kycRequest && (u.kycRequest.status || "pending") === "pending").length;
  const rejected = usersCache.filter((u) => u.kycRequest && u.kycRequest.status === "rejected").length;
  const fees = kycStats.feesCollected;
  const earned = usersCache.reduce((s, u) => s + Number(u.totalEarned || 0), 0);
  const payouts = wdCache.filter((w) => w.status === "approved").reduce((s, w) => s + Number(w.amount || 0), 0);
  const pendingAmt = wdCache.filter((w) => w.status === "pending").reduce((s, w) => s + Number(w.amount || 0), 0);
  const banned = usersCache.filter((u) => u.banned).length;
  set("stat-kyc", verified);
  set("stat-kyc-money", money(fees));
  set("stat-kyc-paid", kycStats.paidCount);
  set("stat-kyc-pending", waiting);
  set("stat-earned", money(earned));
  set("stat-net", money(fees - payouts));
  set("stat-kyc-rejected", rejected);
  refreshNotifications();
  set("stat-pending-amt", money(pendingAmt));
  set("stat-banned", banned);
}

// ---------- KYC ----------
// A KYC moves in one direction, and only the admin moves it:
//   pending -> approved -> success
// with rejected available from pending or approved. The app shows the same
// word the panel shows, and withdrawal opens only on success.
const KYC_STATES = ["pending", "approved", "success", "rejected"];

/** The word the panel and the app both use for a request. */
function kycStateOf(u) {
  const k = u && typeof u.kycRequest === "object" ? u.kycRequest : null;
  const raw = String((k && k.status) || "").toLowerCase();
  if (KYC_STATES.includes(raw)) return raw;
  // Accounts verified before the three-step flow carry no request status.
  return u && u.kycStatus === "verified" ? "success" : "pending";
}

/** users/{uid}.kycStatus is what the app's withdrawal gate reads: only a
 *  successful KYC opens it. Everything before that reads as pending. */
function kycStatusFor(state) {
  if (state === "success") return "verified";
  if (state === "rejected") return "none";
  return "pending";
}

async function setKycState(u, next, extra) {
  const k = u.kycRequest && typeof u.kycRequest === "object" ? u.kycRequest : {};
  await updateDoc(doc(db, "users", u.id), {
    kycStatus: kycStatusFor(next),
    kycRequest: { ...k, status: next, decidedAt: serverTimestamp(), ...(extra || {}) },
  });
}

function fillKycForm() {
  $("kycPrice").value = CFG.kycPrice ?? 0;
  $("kycVideoUrl").value = CFG.kycVideoUrl || "";
}

$("save-kyc").addEventListener("click", () => saveConfig({
  kycPrice: num($("kycPrice").value),
  kycVideoUrl: $("kycVideoUrl").value.trim(),
}, "KYC settings saved"));

function openSelfie(src, who) {
  const back = document.createElement("div");
  back.className = "selfie-back";
  const box = document.createElement("div");
  box.className = "selfie-box";
  const img = document.createElement("img");
  img.src = src;
  const cap = document.createElement("div");
  cap.className = "muted tiny";
  cap.textContent = who + " - KYC selfie";
  box.appendChild(img);
  box.appendChild(cap);
  back.appendChild(box);
  back.addEventListener("click", () => back.remove());
  document.body.appendChild(back);
}

async function loadKyc() {
  await loadUsers();
  renderKyc();
}

const KYC_UNPAID_HIDE_MS = 24 * 3600 * 1000;

function kycSubmittedMs(u) {
  const v = u.kycRequest?.submittedAt;
  if (!v) return 0;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  if (typeof v === "string") return Date.parse(v) || 0;
  if (typeof v.seconds === "number") return v.seconds * 1000;
  return 0;
}

/** A user belongs in the review queue only when a CONFIRMED paid order backs them.
 *  A request that merely carries an order number is not paid: the user may have
 *  opened the payment page and walked away. That case is its own state. */
function kycIsPaid(u) {
  return Boolean(paidOrderFor(kycStats.orders, u.id));
}

/** Opened a payment but no confirmed paid record behind it. */
function kycHasPendingOrder(u) {
  const k = u.kycRequest;
  return Boolean(k && typeof k === "object" && k.paidOrder && !kycIsPaid(u));
}

// A row that a notification pointed at stays highlighted across the async
// re-renders that follow, instead of losing the class to the next render.
let highlightMatch = "";

function applyHighlight() {
  if (!highlightMatch) return false;
  let row = null;
  for (const id of ["kyc-table", "kyc-unpaid-table", "wd-table"]) {
    const el = $(id);
    if (!el) continue;
    row = [...el.querySelectorAll("tbody tr")].find((r) => r.innerText.includes(highlightMatch));
    if (row) break;
  }
  if (!row) return false;
  row.classList.add("hl");
  row.scrollIntoView({ block: "center" });
  // The target row is often re-rendered a moment later by the view's own data
  // load, so the match is kept for a few seconds and re-applied on every render
  // instead of being used up on the first one.
  if (!applyHighlight.armed) {
    applyHighlight.armed = true;
    setTimeout(() => {
      highlightMatch = "";
      applyHighlight.armed = false;
      document.querySelectorAll("tr.hl").forEach((r) => r.classList.remove("hl"));
    }, 8000);
  }
  return true;
}

function renderKycUnpaid() {
  const body = $("kyc-unpaid-table") ? $("kyc-unpaid-table").querySelector("tbody") : null;
  if (!body) return;
  const now = Date.now();
  const all = usersCache.filter((u) => u.kycRequest && typeof u.kycRequest === "object" && !kycIsPaid(u));
  const fresh = all
    .filter((u) => {
      const at = kycSubmittedMs(u);
      return at && now - at < KYC_UNPAID_HIDE_MS;
    })
    .sort((a, b) => kycSubmittedMs(b) - kycSubmittedMs(a));
  const expired = all.filter((u) => {
    const at = kycSubmittedMs(u);
    return at && now - at >= KYC_UNPAID_HIDE_MS;
  }).length;
  $("kyc-unpaid-count").textContent = fresh.length
    ? fresh.length + " waiting" + (expired ? " · " + expired + " hidden after 24h" : "")
    : (expired ? "none · " + expired + " hidden after 24h" : "none");
  if (!fresh.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty">No unpaid submissions.</td></tr>';
    return;
  }
  body.innerHTML = "";
  for (const u of fresh) {
    const k = u.kycRequest || {};
    const at = kycSubmittedMs(u);
    const left = Math.max(0, KYC_UNPAID_HIDE_MS - (now - at));
    const h = Math.floor(left / 3600000);
    const m = Math.floor((left % 3600000) / 60000);
    const tr = document.createElement("tr");
    const payState = kycHasPendingOrder(u)
      ? '<span class="pill pending">payment started, not paid</span>'
      : '<span class="muted tiny">no payment</span>';
    tr.innerHTML = `
      <td>${textHtml(u.name || k.name || "-")}<div class="muted tiny">${textHtml(u.email || "-")}</div></td>
      <td class="muted">${textHtml(k.phone || "-")}</td>
      <td class="muted">${textHtml(k.address || "-")}</td>
      <td>${payState}</td>
      <td class="muted">${textHtml(kycStamp(new Date(at).toISOString()))}</td>
      <td class="muted">${h > 0 ? h + "h " + m + "m" : m + "m"}</td>`;
    body.appendChild(tr);
  }
  applyHighlight();
}

function renderKyc() {
  const body = $("kyc-table").querySelector("tbody");
  const list = usersCache
    .filter((u) => u.kycRequest && typeof u.kycRequest === "object")
    .filter(kycIsPaid)
    .sort((a, b) => (b.kycRequest?.submittedAt?.seconds || 0) - (a.kycRequest?.submittedAt?.seconds || 0));
  if ($("kyc-queue-count")) {
    const waiting = list.filter((u) => kycStateOf(u) === "pending").length;
    const approved = list.filter((u) => kycStateOf(u) === "approved").length;
    $("kyc-queue-count").textContent = list.length
      ? list.length + " paid" +
        (waiting ? " · " + waiting + " waiting for Approve" : "") +
        (approved ? " · " + approved + " approved, press Success to open withdrawal" : "")
      : "none paid yet";
  }
  renderKycUnpaid();
  body.innerHTML = "";
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="7" class="empty">No paid KYC requests yet.</td></tr>';
    return;
  }
  list.forEach((u) => {
    const k = u.kycRequest || {};
    const status = kycStateOf(u);
    // The app sends the selfie as a small base64 JPEG inside the request, so the
    // panel can show the face without any other service.
    const selfie = typeof k.selfie === "string" && k.selfie.length > 200 ? k.selfie : "";
    // What this user actually paid, from the paid order record, never from the
    // configured price. A request that names an order with no record behind it
    // says so instead of showing a number.
    const paidOrder = paidOrderFor(kycStats.orders, u.id);
    const feeCell = paidOrder
      ? `${textHtml(kycMoney(paidOrder.paidAmount != null ? paidOrder.paidAmount : paidOrder.amount))}<div class="muted tiny">${textHtml(kycStamp(paidOrder.paidAt))}</div>`
      : k.paidOrder
        ? '<span class="muted tiny">unmatched</span>'
        : '<span class="muted tiny">-</span>';
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${textHtml(u.name || k.name || "-")}<div class="muted tiny">${textHtml(u.email || "-")}</div></td>
      <td>${selfie
        ? `<img class="selfie" src="data:image/jpeg;base64,${selfie}" alt="KYC selfie" />`
        : '<span class="muted tiny">none</span>'}</td>
      <td>${textHtml(k.age || "-")}</td>
      <td class="muted">${textHtml(k.phone || "-")}</td>
      <td class="muted">${textHtml(k.address || "-")}</td>
      <td>${feeCell}</td>
      <td><span class="pill ${status === "success" ? "verified" : status}">${textHtml(status)}</span>
        ${k.paidOrder ? `<div class="muted tiny">paid ${textHtml(k.paidOrder)}</div>` : ""}
        ${u.banned ? '<div class="muted tiny">banned</div>' : ""}</td>
      <td>
        ${status === "pending" ? '<button class="btn ok sm" data-a="approve">Approve</button>' : ""}
        ${status === "approved" ? '<button class="btn ok sm" data-a="success">Success</button>' : ""}
        ${status === "success" ? '<button class="btn ghost sm" data-a="unapprove">Back to Approved</button>' : ""}
        ${status === "rejected" ? '<button class="btn ghost sm" data-a="reopen">Reopen</button>' : ""}
        ${status === "pending" || status === "approved" ? '<button class="btn ghost sm" data-a="reject">Reject</button>' : ""}
        <button class="btn ${u.banned ? "no" : "ghost"} sm" data-a="ban">${u.banned ? "Unban" : "Ban"}</button>
      </td>`;
    const who = u.name || u.email || u.id;
    const on = (action, run) => {
      const b = tr.querySelector(`[data-a="${action}"]`);
      if (b) b.addEventListener("click", run);
    };
    // pending -> approved. The account stays unverified here: the app keeps
    // saying Pending and withdrawal stays closed until Success.
    on("approve", async () => {
      await setKycState(u, "approved", { approvedAt: serverTimestamp() });
      toast("Approved. The user still sees Pending until you press Success.");
      loadKyc();
    });
    // approved -> success: this is the step that opens withdrawal.
    on("success", async () => {
      if (!window.confirm("Mark " + who + "'s KYC successful? This opens withdrawal for the account and shows Verified in the app.")) return;
      await setKycState(u, "success", { successAt: serverTimestamp() });
      toast("KYC successful - withdrawal is open for this account");
      loadKyc();
    });
    on("unapprove", async () => {
      if (!window.confirm("Move " + who + " back to Approved? Their withdrawal closes again until you press Success.")) return;
      await setKycState(u, "approved");
      toast("Moved back to Approved");
      loadKyc();
    });
    on("reopen", async () => {
      await setKycState(u, "pending", { rejectReason: "" });
      toast("KYC reopened as Pending");
      loadKyc();
    });
    const shot = tr.querySelector("img.selfie");
    if (shot) shot.addEventListener("click", () => openSelfie(shot.src, u.name || u.email || u.id));
    on("reject", async () => {
      const reason = window.prompt("Reason for rejecting " + who + " (shown in the panel only):", "");
      if (reason === null) return;
      await setKycState(u, "rejected", { rejectReason: reason.trim() });
      toast("KYC rejected");
      loadKyc();
    });
    tr.querySelector('[data-a="ban"]').addEventListener("click", async () => {
      const next = !u.banned;
      await updateDoc(doc(db, "users", u.id), { banned: next });
      u.banned = next;
      toast(next ? "User banned" : "User unbanned");
      loadKyc();
    });
    body.appendChild(tr);
  });
  applyHighlight();
}

// ---------- legal pages ----------
// One document, config/legal, read by the app when a legal page is opened.
// Saving an empty box clears that page back to the text the app was built with
// instead of showing a blank screen.
async function loadLegal() {
  const state = $("legal-state");
  if (state) state.textContent = "Loading...";
  try {
    const snap = await getDoc(doc(db, "config", "legal"));
    const d = snap.exists() ? snap.data() : {};
    $("legal-terms").value = d.terms || "";
    $("legal-privacy").value = d.privacy || "";
    $("legal-community").value = d.community || "";
    if (state) {
      state.textContent = d.updatedAt
        ? "Last saved " + kycStamp(d.updatedAt)
        : "Nothing saved yet - the app is showing the text it was built with.";
    }
  } catch (e) {
    if (state) state.textContent = "Could not load: " + (e.code || e.message);
  }
}

$("save-legal").addEventListener("click", async () => {
  const state = $("legal-state");
  const terms = $("legal-terms").value;
  const privacy = $("legal-privacy").value;
  const community = $("legal-community").value;
  const empty = [
    ["Terms & Conditions", terms],
    ["Privacy Policy", privacy],
    ["Community Guidelines", community],
  ].filter(([, v]) => !v.trim()).map(([n]) => n);
  const msg = empty.length
    ? empty.join(", ") + " will show the app's built-in text (the box is empty). Save anyway?"
    : "Save these three pages? The app shows the new text the next time a user opens the page.";
  if (!window.confirm(msg)) return;
  if (state) state.textContent = "Saving...";
  try {
    await setDoc(doc(db, "config", "legal"), {
      terms, privacy, community, updatedAt: serverTimestamp(),
    }, { merge: true });
    if (state) state.textContent = "Saved " + new Date().toLocaleTimeString();
    toast("Legal pages saved");
  } catch (e) {
    if (state) state.textContent = "Save failed: " + (e.code || e.message);
    toast("Save failed: " + (e.code || e.message));
  }
});

// ---------- codes ----------
async function loadCodes() {
  const snap = await getDocs(collection(db, "codes"));
  const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  list.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  const body = $("codes-table").querySelector("tbody");
  body.innerHTML = "";
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty">No codes yet. Create the first one.</td></tr>';
    return;
  }
  list.forEach((c) => {
    const used = Array.isArray(c.usedBy) ? c.usedBy.length : 0;
    const max = Number(c.maxUses) || 0;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><b>${textHtml(c.id)}</b></td>
      <td>${textHtml(String(c.coins || 0))}</td>
      <td class="muted">${used}${max ? " / " + max : " (unlimited)"}</td>
      <td><button class="btn ${c.active === false ? "no" : "ok"} sm" data-a="toggle">${c.active === false ? "Off" : "On"}</button></td>
      <td><button class="btn no sm" data-a="del">Delete</button></td>`;
    tr.querySelector('[data-a="toggle"]').addEventListener("click", async () => {
      await updateDoc(doc(db, "codes", c.id), { active: c.active === false });
      toast(c.active === false ? "Code turned on" : "Code turned off");
      loadCodes();
    });
    tr.querySelector('[data-a="del"]').addEventListener("click", async () => {
      if (!window.confirm("Delete code " + c.id + "? It stops working immediately.")) return;
      await deleteDoc(doc(db, "codes", c.id));
      toast("Code deleted");
      loadCodes();
    });
    body.appendChild(tr);
  });
}

$("add-code").addEventListener("click", async () => {
  const code = ($("new-code").value || "").trim().toUpperCase();
  const coins = Math.floor(num($("new-code-coins").value));
  const maxUses = Math.max(0, Math.floor(num($("new-code-max").value)));
  if (!/^[A-Z0-9]{4,16}$/.test(code)) { toast("Code: 4 to 16 letters or numbers"); return; }
  if (coins <= 0) { toast("Coins must be more than 0"); return; }
  const existing = await getDoc(doc(db, "codes", code));
  if (existing.exists()) { toast("That code already exists"); return; }
  await setDoc(doc(db, "codes", code), {
    code, coins, maxUses, active: true, usedBy: [], createdAt: serverTimestamp(),
  });
  $("new-code").value = "";
  $("new-code-coins").value = "";
  $("new-code-max").value = "";
  toast("Code " + code + " created");
  loadCodes();
});

// ---------- WatchPays gateway ----------
async function loadGateway() {
  $("gw-state").textContent = "Loading...";
  try {
    const snap = await getDoc(doc(db, "config", "gateway"));
    const g = snap.exists() ? snap.data() : {};
    $("gw-merchant").value = g.merchantId || "";
    $("gw-key").value = "";
    $("gw-callback").value = g.callbackBaseUrl || "";
    $("gw-payurl").value = CFG.kycPayUrl || "";
    $("gw-unit").value = g.amountUnit === "paise" ? "paise" : "rupees";
    $("gw-key").placeholder = g.payinKey ? "saved (write-only, type to replace)" : "payin key from WatchPays";
    $("gw-state").textContent = g.updatedAt ? "Last saved " + new Date(g.updatedAt.seconds * 1000).toLocaleString() : "Nothing saved yet.";
  } catch (e) {
    $("gw-state").textContent = "Could not read the gateway document: " + (e.code || e.message);
  }
}

$("save-gateway").addEventListener("click", async () => {
  const merchantId = ($("gw-merchant").value || "").trim();
  const payinKey = ($("gw-key").value || "").trim();
  const callbackBaseUrl = ($("gw-callback").value || "").trim();
  const payUrl = ($("gw-payurl").value || "").trim();
  const amountUnit = ($("gw-unit").value || "rupees") === "paise" ? "paise" : "rupees";
  if (!merchantId) { toast("Merchant id is needed"); return; }
  if (callbackBaseUrl && !/^https:\/\//.test(callbackBaseUrl)) { toast("Callback URL must start with https://"); return; }
  try {
    const patch = { merchantId, callbackBaseUrl, amountUnit, updatedAt: serverTimestamp() };
    if (payinKey) patch.payinKey = payinKey;
    await setDoc(doc(db, "config", "gateway"), patch, { merge: true });
    await saveConfig({ kycPayUrl: payUrl }, "Gateway settings saved");
    $("gw-key").value = "";
    $("gw-key").placeholder = "saved (write-only, type to replace)";
    $("gw-state").textContent = "Saved " + new Date().toLocaleTimeString();
    toast("Gateway settings saved");
  } catch (e) {
    toast("Save failed: " + (e.code || e.message));
  }
});

// ---------- app gate ----------
$("save-gate").addEventListener("click", async () => {
  // The form can be hours old, and this page's copy of CFG came with it. Saving
  // a stale form is how a live minimum version got reverted once: the panel
  // still had 1.7.7 while the server had 1.8.1. So read the server first and
  // refuse to write over a gate this page never saw.
  const gateKeys = ["minVersion", "updateUrl", "maintenance", "maintenanceMessage", "updateMessage"];
  try {
    const fresh = await getDoc(doc(db, "config", "app"));
    if (fresh.exists()) {
      const srv = fresh.data() || {};
      const changed = gateKeys.filter((k) => String(srv[k] ?? "") !== String(CFG[k] ?? ""));
      if (changed.length) {
        CFG = { ...CFG, ...srv };
        fillForms();
        toast("This panel was out of date: " + changed.join(", ") + " changed on the server. The new values are loaded - check them and press Save again.");
        $("gate-state").textContent = "Reloaded from the server, nothing was saved.";
        return;
      }
    }
  } catch (e) {
    toast("Could not read the server value, so nothing was saved: " + (e.message || e));
    return;
  }
  const minVer = ($("gate-minver").value || "").trim();
  if (minVer && !/^\d+(\.\d+){0,2}$/.test(minVer)) {
    toast("Minimum version must look like 1.6.0");
    return;
  }
  const updateUrl = cleanUrl($("gate-update-url").value);
  if (!updateUrl.ok) { toast("Update link must start with https:// (or http://)."); return; }
  const previous = (CFG.minVersion || "").trim();
  await saveConfig({
    maintenance: $("gate-maint").value === "true",
    maintenanceMessage: ($("gate-maint-msg").value || "").trim(),
    minVersion: minVer,
    updateMessage: ($("gate-update-msg").value || "").trim(),
    updateUrl: updateUrl.url,
  }, "App gate saved");
  $("gate-state").textContent = "Saved " + new Date().toLocaleTimeString();

  // A raised minimum version is the moment to tell everyone, and this is the one
  // path that reaches a closed app: the Worker sends it through FCM, so the
  // notice arrives on the phone even when Shark Ad is not running.
  const notifyBox = $("gate-notify");
  if (minVer && minVer !== previous && (!notifyBox || notifyBox.checked)) {
    const base = (CFG.kycPayUrl || "").trim().replace(/\/+$/, "");
    if (!base) {
      $("gate-state").textContent += " · push skipped: Worker URL is not set";
      return;
    }
    try {
      const token = await getAuth().currentUser.getIdToken();
      const res = await fetch(base + "/push", {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({
          title: "New update available",
          body: "Shark Ad needs an update. Open the app and tap Download update.",
        }),
      });
      const j = await res.json().catch(() => ({}));
      $("gate-state").textContent += j.ok
        ? ` · update notice sent to ${j.sent ?? 0} device(s)`
        : " · update notice failed: " + (j.error || res.status);
    } catch (e) {
      $("gate-state").textContent += " · update notice failed: " + (e.message || e);
    }
  }
});

// ---------- push ----------
$("push-send").addEventListener("click", async () => {
  const title = ($("push-title").value || "").trim();
  const body = ($("push-body").value || "").trim();
  const audience = $("push-audience").value;
  const uid = ($("push-uid").value || "").trim();
  if (!title || !body) { toast("Title and message are both needed"); return; }
  if (audience === "one" && !uid) { toast("Paste the user id, or choose Everyone"); return; }
  const worker = (CFG.kycPayUrl || "").trim().replace(/\/+$/, "");
  if (!worker) { toast("Set the Worker URL in the WatchPays card first"); return; }
  $("push-state").textContent = "Sending...";
  try {
    const token = await auth.currentUser.getIdToken();
    const res = await fetch(worker + "/push", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify({ title, body, uid: audience === "one" ? uid : "" }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok !== true) {
      $("push-state").textContent = "Not sent: " + (data.error || res.status);
      toast("Notification not sent");
      return;
    }
    $("push-state").textContent =
      "Sent to " + data.sent + " of " + data.attempted + " device(s)" +
      (data.failed && data.failed.length ? " (" + data.failed.length + " failed)" : "");
    toast("Notification sent");
  } catch (e) {
    $("push-state").textContent = "Not sent: " + (e.message || e);
    toast("Notification not sent");
  }
});
