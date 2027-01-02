// Admin notifications, built from the records the panel already reads.
//
// Nothing here writes anything: a notification is a view of a real event that
// is already in Firestore (a KYC request submitted, a KYC fee paid, a KYC
// decision, a withdrawal filed or decided). That keeps the feed honest - if a
// record is not there, there is no notification - and it needs no new
// collection and no rule change.

const IST = 5.5 * 60 * 60 * 1000;

/** Firestore timestamps arrive as {seconds}, ISO strings, or numbers. */
export function tsOf(value) {
  if (value == null) return 0;
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string") return Date.parse(value) || 0;
  if (typeof value === "object" && typeof value.seconds === "number") return value.seconds * 1000;
  return 0;
}

export function ago(ms, now = Date.now()) {
  if (!ms) return "";
  const d = Math.max(0, now - ms);
  const m = Math.floor(d / 60000);
  if (m < 1) return "just now";
  if (m < 60) return m + " min ago";
  const h = Math.floor(m / 60);
  if (h < 24) return h + (h === 1 ? " hour ago" : " hours ago");
  const days = Math.floor(h / 24);
  if (days < 7) return days + (days === 1 ? " day ago" : " days ago");
  const dt = new Date(ms + IST);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${dt.getUTCDate()} ${months[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
}

const rs = (v) => "Rs " + (Number(v) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });

/**
 * Every event worth an admin's attention, newest first.
 * @param users       user documents (kycRequest lives here)
 * @param withdrawals withdrawal documents
 * @param orders      paid gatewayOrders from the Worker
 */
export function collectEvents(users, withdrawals, orders) {
  const out = [];
  const nameOf = (u) => u.name || u.email || u.id;

  for (const u of Array.isArray(users) ? users : []) {
    const k = u.kycRequest && typeof u.kycRequest === "object" ? u.kycRequest : null;
    if (!k) continue;
    // Only a paid KYC is a submission. A saved form with no payment is not in
    // the queue and must not ring the phone: it shows in the "Unpaid
    // submissions" table instead.
    const submitted = tsOf(k.submittedAt);
    if (submitted && k.paidOrder) {
      out.push({
        id: "kyc-sub-" + u.id + "-" + submitted,
        kind: "kyc",
        title: "KYC paid, needs review",
        detail: nameOf(u) + (k.phone ? " · " + k.phone : ""),
        at: submitted,
        view: "kyc",
        match: u.email || u.name || u.id,
      });
    }
    const decided = tsOf(k.decidedAt);
    if (decided && (k.status === "approved" || k.status === "rejected")) {
      out.push({
        id: "kyc-dec-" + u.id + "-" + decided,
        kind: k.status === "approved" ? "ok" : "bad",
        title: k.status === "approved" ? "KYC approved" : "KYC rejected",
        detail: nameOf(u) + (k.rejectReason ? " · " + k.rejectReason : ""),
        at: decided,
        view: "kyc",
        match: u.email || u.name || u.id,
      });
    }
  }

  for (const o of Array.isArray(orders) ? orders : []) {
    const at = tsOf(o.paidAt);
    if (!at) continue;
    const amount = Number(o.paidAmount != null ? o.paidAmount : o.amount) || 0;
    out.push({
      id: "kyc-paid-" + (o.orderNo || o.uid) + "-" + at,
      kind: "money",
      title: "KYC fee paid " + rs(amount),
      detail: "Order " + (o.orderNo || "-"),
      at,
      view: "kyc",
      match: o.uid || "",
      uid: o.uid || "",
    });
  }

  for (const w of Array.isArray(withdrawals) ? withdrawals : []) {
    const filed = tsOf(w.createdAt);
    if (filed) {
      out.push({
        id: "wd-new-" + w.id + "-" + filed,
        kind: "money",
        title: "Withdrawal request " + rs(w.amount),
        detail: (w.name || w.upiId || w.uid || "user") + (w.method ? " · " + w.method : ""),
        at: filed,
        view: "withdrawals",
        match: w.upiId || w.name || "",
      });
    }
    const reviewed = tsOf(w.reviewedAt);
    if (reviewed) {
      const paid = w.status === "approved" || w.status === "paid";
      out.push({
        id: "wd-dec-" + w.id + "-" + reviewed,
        kind: paid ? "ok" : "bad",
        title: paid ? "Withdrawal approved " + rs(w.amount) : "Withdrawal rejected " + rs(w.amount),
        detail: w.name || w.upiId || "user",
        at: reviewed,
        view: "withdrawals",
        match: w.upiId || w.name || "",
      });
    }
  }

  return out.sort((a, b) => b.at - a.at);
}

const SEEN_KEY = "sharkad_admin_notif_seen";

export function seenAt() {
  try { return Number(localStorage.getItem(SEEN_KEY) || 0); } catch { return 0; }
}
export function markSeen(events) {
  const newest = (events || []).reduce((m, e) => Math.max(m, e.at), 0);
  if (!newest) return;
  try { localStorage.setItem(SEEN_KEY, String(newest)); } catch { /* private mode */ }
}
export function unreadCount(events) {
  const seen = seenAt();
  return (events || []).filter((e) => e.at > seen).length;
}

const ICONS = { kyc: "K", ok: "✓", bad: "!", money: "₹" };

export function feedHtml(events, now = Date.now()) {
  if (!events.length) return '<p class="muted tiny" style="padding:14px">No activity yet.</p>';
  const seen = seenAt();
  return events.slice(0, 40).map((e) => `
    <button class="notif ${e.at > seen ? "unread" : ""}" data-view="${e.view}" data-match="${encodeURIComponent(e.match || "")}">
      <span class="notif-ic ${e.kind}">${ICONS[e.kind] || "•"}</span>
      <span class="notif-body">
        <b>${escapeHtml(e.title)}</b>
        <span class="muted tiny">${escapeHtml(e.detail || "")}</span>
      </span>
      <span class="muted tiny notif-time">${ago(e.at, now)}</span>
    </button>`).join("");
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
