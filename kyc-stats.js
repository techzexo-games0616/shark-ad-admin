// KYC money, counted from the records that actually hold the money.
//
// The only place a KYC fee is recorded is the Worker's gatewayOrders
// collection, one document per WatchPays order, written when the order is
// created and updated when the gateway callback confirms it. This module takes
// those orders and the user documents, and derives every number the dashboard
// shows. Nothing here estimates, and nothing falls back to "price times count":
// an order that has no record is reported as unmatched instead.

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** The India wall-clock date of a timestamp, as YYYY-MM-DD. */
function istDay(value) {
  if (value == null) return "";
  let ms = null;
  if (typeof value === "number") ms = value < 1e12 ? value * 1000 : value;
  else if (typeof value === "string") ms = Date.parse(value);
  else if (typeof value === "object" && typeof value.seconds === "number") ms = value.seconds * 1000;
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

const amountOf = (o) => {
  const v = Number(o && (o.paidAmount != null ? o.paidAmount : o.amount));
  return Number.isFinite(v) ? v : 0;
};

/**
 * @param users  user documents from Firestore: {id, name, email, kycStatus, kycRequest}
 * @param orders paid gatewayOrders from the Worker: {orderNo, uid, amount, paidAmount, paidAt, status}
 * @param now    Date used to decide "today" and "this month" (defaults to now)
 */
function tsMs(v) {
  if (v == null) return 0;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  if (typeof v === "string") return Date.parse(v) || 0;
  if (typeof v === "object" && typeof v.seconds === "number") return v.seconds * 1000;
  return 0;
}

export function computeKycMoney(users, orders, now = new Date()) {
  const list = Array.isArray(users) ? users : [];
  const paid = (Array.isArray(orders) ? orders : []).filter(
    (o) => o && (o.status === "paid" || o.paidAt),
  );

  const today = istDay(now.getTime());
  const month = today.slice(0, 7);

  const sum = (rows) => rows.reduce((s, o) => s + amountOf(o), 0);
  const thisMonth = paid.filter((o) => istDay(o.paidAt).slice(0, 7) === month);
  const todayRows = paid.filter((o) => istDay(o.paidAt) === today);

  // Which user each paid order belongs to, so a row can show what it paid.
  const byUid = new Map();
  for (const o of paid) {
    if (!o.uid) continue;
    const prev = byUid.get(o.uid);
    if (!prev || (Date.parse(o.paidAt || 0) || 0) > (Date.parse(prev.paidAt || 0) || 0)) {
      byUid.set(o.uid, o);
    }
  }
  const orderNos = new Set(paid.map((o) => o.orderNo).filter(Boolean));

  let waiting = 0;
  let approved = 0;
  let success = 0;
  let rejected = 0;
  let paidUnreviewed = 0;
  let unmatched = 0;
  let unmatchedAmount = 0;

  for (const u of list) {
    const k = u.kycRequest && typeof u.kycRequest === "object" ? u.kycRequest : null;
    if (k) {
      const status = k.status || "pending";
      // approved means "checked, waiting for the final Success press", which is
      // a different queue from success, where withdrawal is already open.
      if (status === "approved") approved += 1;
      else if (status === "success") success += 1;
      else if (status === "rejected") rejected += 1;
      // "Waiting" is the review queue: only a submission with a confirmed
      // payment can be waiting for a decision. Unpaid forms are counted on
      // their own line, so the two never double-count the same person.
      else if (byUid.get(u.id)) waiting += 1;
    }
    const order = byUid.get(u.id);
    if (order) {
      const status = (k && (k.status || "pending")) || "none";
      if (status === "pending") paidUnreviewed += 1;
    }
    // The app records the order number on the request when it pays. If that
    // number has no paid order behind it, the fee is not in the total above.
    if (k && k.paidOrder && !orderNos.has(k.paidOrder)) {
      unmatched += 1;
      unmatchedAmount += 0;
    }
  }

  // Only a paid submission belongs in the verification queue. An unpaid one is
  // kept apart and hides itself after 24 hours; nothing is deleted, and a paid
  // order always keeps its user in the queue even if the form was never filled.
  const DAY = 24 * 3600 * 1000;
  const nowMs = now.getTime();
  let unpaid = 0;
  let unpaidExpired = 0;
  for (const u of list) {
    if (byUid.get(u.id)) continue; // paid: queue, never hidden
    const k = u.kycRequest && typeof u.kycRequest === "object" ? u.kycRequest : null;
    if (!k) continue;
    if (k.paidOrder) continue; // names an order: handled as unmatched above
    const at = tsMs(k.submittedAt);
    if (!at) continue;
    if (nowMs - at >= DAY) unpaidExpired += 1;
    else unpaid += 1;
  }

  const knownUids = new Set(list.map((u) => u.id));
  const ordersWithoutUser = paid.filter((o) => o.uid && !knownUids.has(o.uid)).length;

  return {
    totalCount: paid.length,
    totalFees: sum(paid),
    monthCount: thisMonth.length,
    monthFees: sum(thisMonth),
    todayCount: todayRows.length,
    todayFees: sum(todayRows),
    waiting,
    approved,
    success,
    rejected,
    paidUnreviewed,
    unmatched: unmatched + ordersWithoutUser,
    unpaid,
    unpaidExpired,
    today,
    month,
    todayLabel: prettyDay(today),
    monthLabel: prettyMonth(month),
  };
}

/** The paid order for one user, for the KYC table's fee column. */
export function paidOrderFor(orders, uid) {
  if (!uid) return null;
  const paid = (Array.isArray(orders) ? orders : []).filter((o) => o && o.uid === uid && (o.status === "paid" || o.paidAt));
  if (!paid.length) return null;
  return paid.sort((a, b) => (Date.parse(b.paidAt || 0) || 0) - (Date.parse(a.paidAt || 0) || 0))[0];
}

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12" as "Dec 2026", and "2026-12-20" as "20 Dec 2026". */
export function prettyMonth(ym) {
  if (!ym || ym.length < 7) return ym || "";
  return `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
}
export function prettyDay(ymd) {
  if (!ymd || ymd.length < 10) return ymd || "";
  return `${Number(ymd.slice(8, 10))} ${MONTHS[Number(ymd.slice(5, 7)) - 1]} ${ymd.slice(0, 4)}`;
}

export const rs = (v) => "Rs " + (Number(v) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });

export function stamp(value) {
  const day = istDay(value);
  if (!day) return "";
  const [y, m, d] = day.split("-");
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${Number(d)} ${months[Number(m) - 1]} ${y}`;
}

/** The dashboard markup. One implementation, used by the panel and by previews. */
export function kycMoneyHtml(s, sourceNote) {
  const tile = (label, value, sub) => `
    <div class="card stat">
      <div class="tiny">${label}</div>
      <div class="big">${value}</div>
      <div class="muted tiny">${sub}</div>
    </div>`;
  const chip = (label, value, tone) => `
    <div class="kychip ${tone}"><span>${label}</span><b>${value}</b></div>`;
  return `
    <div class="grid3">
      ${tile("Collected from KYC fees", rs(s.totalFees), `${s.totalCount} paid KYC${s.totalCount === 1 ? "" : "s"}`)}
      ${tile("This month", rs(s.monthFees), `${s.monthCount} paid in ${s.monthLabel || s.month}`)}
      ${tile("Today", rs(s.todayFees), `${s.todayCount} paid on ${s.todayLabel || s.today}`)}
    </div>
    <div class="kychips">
      ${chip("Paid, waiting decision", s.waiting, "pending")}
      ${chip("Approved, waiting Success", s.approved, "pending")}
      ${chip("Successful (withdrawal open)", s.success, "approved")}
      ${chip("Rejected", s.rejected, "rejected")}
      ${chip("Paid, not reviewed", s.paidUnreviewed, "pending")}
      ${chip("Unpaid submissions", s.unpaid, "none")}
      ${chip("Unpaid expired (hidden)", s.unpaidExpired, "none")}
      ${chip("Payment started, not paid", s.unmatched, s.unmatched ? "pending" : "none")}
    </div>
    <p class="muted tiny">${sourceNote}</p>`;
}
