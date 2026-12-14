import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc,
  collection, onSnapshot, query, orderBy, getDocs, increment, serverTimestamp, runTransaction,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";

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
$("creds-btn").addEventListener("click", async () => {
  try {
    const c = await signInWithEmailAndPassword(auth, $("email").value.trim(), $("password").value);
    if (!admins.includes((c.user.email || "").toLowerCase())) { $("login-msg").textContent = "This account is not an admin for Shark Ad."; await signOut(auth); return; }
    $("login").classList.add("hidden");
  } catch (err) { $("login-msg").textContent = "Sign in failed: " + (err.code || err.message); }
});

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("login-btn");
  btn.disabled = true;
  $("login-msg").textContent = "";
  try {
    if ($("code").value.trim() !== "0616") { $("login-msg").textContent = "Galat code."; return; }
    if (!auth.currentUser) { $("creds").classList.remove("hidden"); $("login-msg").textContent = "Pehle ek baar admin account se sign in karo."; return; }
    const cred = { user: auth.currentUser };
    const admins = await loadAdmins();
    if (!admins.includes((cred.user.email || "").toLowerCase())) {
      await signOut(auth);
      $("login-msg").textContent = "This account is not an admin for Shark Ad.";
    }
  } catch (err) {
    $("login-msg").textContent = "Sign in failed: " + (err.code || err.message);
  } finally {
    btn.disabled = false;
  }
});

$("logout").addEventListener("click", () => signOut(auth));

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
  $("login").classList.add("hidden");
  $("app").classList.remove("hidden");
  $("who").textContent = user.email;
  boot();
});

// ---------- navigation ----------
const titles = {
  overview: "Overview", rates: "Rates & limits", banners: "Banners", howto: "How to earn",
  users: "Users", withdrawals: "Withdrawals", settings: "Unity & support",
  demo: "Demo & channels",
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
  if (view === "overview") { renderOverview(); loadUsers(); loadWd(); }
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
  $("howToSteps").value = (CFG.howToSteps || []).join("\n");
  $("unityGameId").value = CFG.unityGameId || "";
  $("unityRewardedId").value = CFG.unityRewardedId || "";
  $("telegramUrl").value = CFG.telegramUrl || "";
  $("whatsappUrl").value = CFG.whatsappUrl || "";
  $("demoWithdrawToasts").value = CFG.demoWithdrawToasts === false ? "false" : "true";
  $("demoWithdrawMinGap").value = CFG.demoWithdrawMinGap ?? 90;
  $("demoWithdrawMaxGap").value = CFG.demoWithdrawMaxGap ?? 180;
  $("demoKycNotices").value = CFG.demoKycNotices === false ? "false" : "true";
  $("demoLeaderboard").value = CFG.demoLeaderboard === false ? "false" : "true";
  $("supportEmail").value = CFG.supportEmail || "";
  $("kycUrl").value = CFG.kycUrl || "";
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
  howToSteps: $("howToSteps").value.split("\n").map((s) => s.trim()).filter(Boolean),
}, "How to earn saved"));

$("save-demo").addEventListener("click", () => {
  const lo = Math.max(20, num($("demoWithdrawMinGap").value) || 90);
  const hi = Math.max(lo + 10, num($("demoWithdrawMaxGap").value) || 180);
  saveConfig({
    telegramUrl: $("telegramUrl").value.trim(),
    whatsappUrl: $("whatsappUrl").value.trim(),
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
      <td><span class="pill ${u.kycStatus === "verified" ? "verified" : "none"}">${textHtml(u.kycStatus || "none")}</span></td>
      <td><button class="btn ${u.kycStatus === "verified" ? "no" : "ok"} sm">${u.kycStatus === "verified" ? "Unverify" : "Verify KYC"}</button></td>`;
    tr.querySelector('[data-act="level"]').addEventListener("change", async (e) => {
      await updateDoc(doc(db, "users", u.id), { level: e.target.value });
      u.level = e.target.value;
      toast("Level updated");
    });
    tr.querySelector("button").addEventListener("click", async () => {
      const next = u.kycStatus === "verified" ? "none" : "verified";
      await updateDoc(doc(db, "users", u.id), { kycStatus: next });
      u.kycStatus = next;
      renderUsers();
      toast("KYC " + next);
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
  renderWd();
}

document.querySelectorAll(".tab").forEach((t) => {
  t.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === t));
    wdFilter = t.dataset.filter;
    renderWd();
  });
});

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
      <td class="muted">${textHtml(w.upiId || "-")}</td>
      <td class="muted">${textHtml(when)}</td>
      <td><span class="pill ${["approved", "rejected", "pending"].includes(w.status) ? w.status : ""}">${textHtml(w.status)}</span></td>
      <td>${w.status === "pending"
        ? '<button class="btn ok sm" data-a="approve">Approve</button> <button class="btn no sm" data-a="reject">Reject</button>'
        : ""}</td>`;
    tr.querySelector('[data-a="approve"]')?.addEventListener("click", () => decide(w, "approved"));
    tr.querySelector('[data-a="reject"]')?.addEventListener("click", () => decide(w, "rejected"));
    body.appendChild(tr);
  });
}

async function decide(w, status) {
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
      tx.update(wRef, { status, reviewedAt: serverTimestamp(), reviewedBy: auth.currentUser.email });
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
