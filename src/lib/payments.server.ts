// Server-only Razorpay payment core (Hostinger MySQL).
//
// - Keys come from Admin → App Management → Razorpay Gateway (admin_settings
//   row `razorpay_config`), falling back to RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET.
// - Every Razorpay order is recorded in `payment_orders` with the price the
//   server computed, so access is granted from our own record — never from
//   anything the browser sends.
// - fulfilPaymentOrder() is the only code that grants access. It re-reads the
//   order from Razorpay, checks the amount, flips pending → paid in one
//   conditional update and grants access only when that update changed a row,
//   so the checkout handler, page reloads and the webhook can all call it.
import crypto from "node:crypto";
import { getRequestHeader } from "@tanstack/react-start/server";

type Row = Record<string, any>;

async function db() {
  return import("@/lib/db/mysql.server");
}

async function run(sql: string, params: any[] = []): Promise<number> {
  const { getPool } = await db();
  const [res]: any = await getPool().query(sql, params);
  return Number(res?.affectedRows ?? 0);
}

async function one<T = Row>(sql: string, params: any[] = []): Promise<T | null> {
  const { queryOne } = await db();
  return queryOne<T>(sql, params);
}

/* ------------------------------ credentials ------------------------------ */

export type RazorpayCreds = { keyId: string; keySecret: string; source: "admin" | "env" };

let credsCache: { v: RazorpayCreds | null; t: number } | null = null;

export async function getRazorpayCreds(): Promise<RazorpayCreds | null> {
  if (credsCache && Date.now() - credsCache.t < 30_000) return credsCache.v;
  let v: RazorpayCreds | null = null;
  try {
    const row = await one<{ setting_value: string }>(
      "SELECT setting_value FROM admin_settings WHERE setting_key = 'razorpay_config' LIMIT 1",
    );
    const cfg = row ? JSON.parse(row.setting_value || "{}") : null;
    if (cfg?.key_id && cfg?.key_secret) v = { keyId: String(cfg.key_id).trim(), keySecret: String(cfg.key_secret).trim(), source: "admin" };
  } catch {
    /* table missing — fall back to env */
  }
  if (!v && process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
    v = { keyId: process.env.RAZORPAY_KEY_ID, keySecret: process.env.RAZORPAY_KEY_SECRET, source: "env" };
  }
  credsCache = { v, t: Date.now() };
  return v;
}

export async function requireRazorpayCreds(): Promise<RazorpayCreds> {
  const c = await getRazorpayCreds();
  if (!c) throw new Error("Payments are not set up yet. Please try again later.");
  return c;
}

export async function razorpay(path: string, init: { method?: string; body?: unknown } = {}) {
  const { keyId, keySecret } = await requireRazorpayCreds();
  const res = await fetch(`https://api.razorpay.com/v1/${path}`, {
    method: init.method ?? "GET",
    headers: {
      "content-type": "application/json",
      authorization: "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64"),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json?.error?.description ?? `Razorpay ${path} failed (${res.status})`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return json;
}

/* --------------------------------- user ---------------------------------- */

function readCookie(name: string): string | null {
  const raw = getRequestHeader("cookie") ?? "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

/** Signed-in user from the site's nb_session cookie (same session as /api/auth). */
export async function currentUser(): Promise<{ id: string; email: string | null; name: string | null } | null> {
  const token = readCookie("nb_session");
  if (!token) return null;
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const row = await one<{ id: string; email: string | null; full_name: string | null }>(
    `SELECT u.id, u.email, u.full_name FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > NOW() LIMIT 1`,
    [hash],
  );
  return row ? { id: row.id, email: row.email, name: row.full_name } : null;
}

export async function requireUser() {
  const u = await currentUser();
  if (!u) throw new Error("Please log in to continue.");
  return u;
}

/* -------------------------------- orders --------------------------------- */

let tableReady = false;
export async function ensurePaymentTable() {
  if (tableReady) return;
  await run(`CREATE TABLE IF NOT EXISTS payment_orders (
    id VARCHAR(36) PRIMARY KEY,
    user_id VARCHAR(36) NOT NULL,
    kind VARCHAR(20) NOT NULL,
    item_id VARCHAR(64) NOT NULL,
    item_title VARCHAR(255) NULL,
    duration_days INT NOT NULL,
    mrp DECIMAL(10,2) NOT NULL DEFAULT 0,
    discount DECIMAL(10,2) NOT NULL DEFAULT 0,
    amount_paise INT NOT NULL,
    coupon_id VARCHAR(36) NULL,
    rzp_order_id VARCHAR(64) NULL,
    rzp_payment_id VARCHAR(64) NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    paid_at DATETIME NULL,
    UNIQUE KEY uq_rzp_order (rzp_order_id),
    KEY idx_user (user_id, status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  tableReady = true;
}

export type NewOrder = {
  userId: string;
  kind: "batch" | "mentorship";
  itemId: string;
  itemTitle: string;
  durationDays: number;
  mrp: number;
  discount: number;
  amountRupees: number;
  couponId: string | null;
};

/** Record the order, create it at Razorpay, and return what Checkout needs. */
export async function createPaymentOrder(o: NewOrder) {
  const creds = await requireRazorpayCreds();
  await ensurePaymentTable();
  const amountPaise = Math.round(o.amountRupees * 100);
  if (amountPaise < 100) throw new Error("Amount too small");

  // Reuse an unpaid order for the same item & price (double-clicks, retries).
  const existing = await one<Row>(
    `SELECT id, rzp_order_id FROM payment_orders WHERE user_id = ? AND kind = ? AND item_id = ? AND amount_paise = ?
       AND status = 'pending' AND rzp_order_id IS NOT NULL AND created_at > (NOW() - INTERVAL 30 MINUTE)
     ORDER BY created_at DESC LIMIT 1`,
    [o.userId, o.kind, o.itemId, amountPaise],
  );
  if (existing) {
    return { orderId: existing.rzp_order_id as string, keyId: creds.keyId, amount: amountPaise, currency: "INR" };
  }

  const id = crypto.randomUUID();
  await run(
    `INSERT INTO payment_orders (id, user_id, kind, item_id, item_title, duration_days, mrp, discount, amount_paise, coupon_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, o.userId, o.kind, o.itemId, o.itemTitle, o.durationDays, o.mrp, o.discount, amountPaise, o.couponId],
  );
  const rzp = await razorpay("orders", {
    method: "POST",
    body: {
      amount: amountPaise,
      currency: "INR",
      receipt: id.replace(/-/g, "").slice(0, 32),
      notes: { payment_order_id: id, user_id: o.userId, kind: o.kind, item_id: o.itemId },
    },
  });
  await run("UPDATE payment_orders SET rzp_order_id = ? WHERE id = ?", [rzp.id, id]);
  return { orderId: rzp.id as string, keyId: creds.keyId, amount: amountPaise, currency: "INR" };
}

export async function verifyCheckoutSignature(orderId: string, paymentId: string, signature: string) {
  const { keySecret } = await requireRazorpayCreds();
  const expected = crypto.createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export type FulfilResult = { status: "paid" | "pending" | "unknown"; kind?: string; expires_at?: string | null };

/**
 * Confirm a Razorpay order and grant access exactly once.
 * Throws only on Razorpay/DB failures (so the webhook can ask for a retry).
 */
export async function fulfilPaymentOrder(rzpOrderId: string): Promise<FulfilResult> {
  await ensurePaymentTable();
  const order = await one<Row>("SELECT * FROM payment_orders WHERE rzp_order_id = ? LIMIT 1", [rzpOrderId]);
  if (!order) return { status: "unknown" };
  if (order.status === "paid") return { status: "paid", kind: order.kind, expires_at: await latestExpiry(order.user_id) };

  const rzp = await razorpay(`orders/${encodeURIComponent(rzpOrderId)}`);
  let paymentId: string | null = null;
  let paid = rzp.status === "paid" && Number(rzp.amount_paid) >= Number(order.amount_paise);

  if (paid || rzp.status === "attempted") {
    const payments = await razorpay(`orders/${encodeURIComponent(rzpOrderId)}/payments`);
    const items: any[] = payments?.items ?? [];
    const captured = items.find((p) => p.status === "captured");
    if (captured) {
      paymentId = captured.id;
      if (!paid && Number(captured.amount) >= Number(order.amount_paise)) paid = true;
    } else if (!paid) {
      // Manual-capture accounts: capture an authorized payment for the stored amount.
      const authorized = items.find((p) => p.status === "authorized");
      if (authorized) {
        const cap = await razorpay(`payments/${authorized.id}/capture`, {
          method: "POST",
          body: { amount: Number(order.amount_paise), currency: "INR" },
        });
        if (cap?.status === "captured" && Number(cap.amount) === Number(order.amount_paise)) {
          paid = true;
          paymentId = cap.id;
        }
      }
    }
  }
  if (!paid) return { status: "pending", kind: order.kind };

  const changed = await run(
    "UPDATE payment_orders SET status = 'paid', paid_at = NOW(), rzp_payment_id = ? WHERE id = ? AND status = 'pending'",
    [paymentId, order.id],
  );
  if (changed === 1) await grantAccess(order, paymentId);
  return { status: "paid", kind: order.kind, expires_at: await latestExpiry(order.user_id) };
}

async function latestExpiry(userId: string): Promise<string | null> {
  const r = await one<{ e: any }>(
    "SELECT MAX(expires_at) AS e FROM subscriptions WHERE user_id = ? AND status = 'active'",
    [userId],
  );
  return r?.e ? new Date(r.e).toISOString() : null;
}

async function grantAccess(order: Row, paymentId: string | null) {
  const days = Math.max(1, Number(order.duration_days) || 30);
  const isMentorship = order.kind === "mentorship";
  const plan = isMentorship ? `mentorship_${order.item_id}` : String(order.item_title ?? "batch").slice(0, 60);
  const batchId = isMentorship ? null : order.item_id;

  // Stack on top of any time the student still has left.
  const cur = await one<{ e: any }>(
    "SELECT MAX(expires_at) AS e FROM subscriptions WHERE user_id = ? AND status = 'active' AND expires_at > NOW()",
    [order.user_id],
  );
  const base = cur?.e ? new Date(cur.e) : null;
  await run(
    `INSERT INTO subscriptions (id, user_id, plan, status, started_at, expires_at, created_at, source, source_batch_id)
     VALUES (UUID(), ?, ?, 'active', NOW(), DATE_ADD(GREATEST(NOW(), COALESCE(?, NOW())), INTERVAL ? DAY), NOW(), 'razorpay', ?)`,
    [order.user_id, plan, base, days, batchId],
  );

  // Best-effort bookkeeping that older tables expect; never blocks access.
  try {
    await run("UPDATE profiles SET trial_expires_at = NULL WHERE id = ?", [order.user_id]);
  } catch { /* column may not exist */ }
  if (!isMentorship) {
    try {
      await run(
        `INSERT INTO batch_purchases (id, user_id, batch_id, amount_paid, mrp, discount_amount, coupon_id, status, razorpay_order_id, razorpay_payment_id, created_at)
         VALUES (UUID(), ?, ?, ?, ?, ?, ?, 'active', ?, ?, NOW())`,
        [order.user_id, order.item_id, Number(order.amount_paise) / 100, order.mrp, order.discount, order.coupon_id, order.rzp_order_id, paymentId],
      );
    } catch (e) {
      console.warn("[payments] batch_purchases insert skipped:", (e as Error).message);
    }
  }
  if (order.coupon_id) {
    try { await run("UPDATE coupons SET used_count = COALESCE(used_count, 0) + 1 WHERE id = ?", [order.coupon_id]); } catch { /* ignore */ }
    try {
      await run("INSERT INTO coupon_redemptions (id, coupon_id, user_id, program, created_at) VALUES (UUID(), ?, ?, ?, NOW())", [
        order.coupon_id, order.user_id, order.kind,
      ]);
    } catch { /* table may not exist */ }
  }
}

/** Re-check this user's recent unpaid orders (UPI payers often never return to the handler). */
export async function confirmPendingForUser(userId: string) {
  await ensurePaymentTable();
  const { query } = await db();
  const rows = await query<{ rzp_order_id: string }>(
    `SELECT rzp_order_id FROM payment_orders WHERE user_id = ? AND status = 'pending' AND rzp_order_id IS NOT NULL
       AND created_at > (NOW() - INTERVAL 2 DAY) ORDER BY created_at DESC LIMIT 5`,
    [userId],
  );
  let activated = 0;
  for (const r of rows) {
    try {
      const res = await fulfilPaymentOrder(r.rzp_order_id);
      if (res.status === "paid") activated++;
    } catch (e) {
      console.warn("[payments] pending check failed:", (e as Error).message);
    }
  }
  return { activated };
}

/* -------------------------------- coupons -------------------------------- */

export type CouponCtx = { userId: string; program: "batch" | "mentorship"; batchId?: string; planKey?: string };

export async function findValidCoupon(code: string, ctx: CouponCtx): Promise<Row> {
  const coupon = await one<Row>("SELECT * FROM coupons WHERE LOWER(code) = LOWER(?) LIMIT 1", [code.trim()]);
  if (!coupon || !Number(coupon.active)) throw new Error("Invalid coupon");
  if (coupon.expires_at && new Date(coupon.expires_at) < new Date()) throw new Error("Coupon expired");
  if (coupon.max_uses != null && Number(coupon.used_count ?? 0) >= Number(coupon.max_uses)) throw new Error("Coupon usage limit reached");
  if (ctx.program === "batch") {
    if (coupon.batch_id && coupon.batch_id !== ctx.batchId) throw new Error("Coupon not valid for this batch");
    if (coupon.program && coupon.program === "mentorship") throw new Error("Coupon is only valid for mentorship");
  } else {
    if (coupon.program && coupon.program !== "mentorship") throw new Error("Coupon is not valid for mentorship");
    let plans: any = coupon.allowed_plans;
    if (typeof plans === "string") { try { plans = JSON.parse(plans); } catch { plans = null; } }
    if (Array.isArray(plans) && plans.length > 0 && !plans.includes(`mentorship_${ctx.planKey}`)) {
      throw new Error("Coupon is not valid for this plan");
    }
  }
  // One use per student (paid orders are the source of truth).
  try {
    await ensurePaymentTable();
    const used = await one("SELECT 1 AS x FROM payment_orders WHERE coupon_id = ? AND user_id = ? AND status = 'paid' LIMIT 1", [coupon.id, ctx.userId]);
    if (used) throw new Error("Coupon already used");
  } catch (e) {
    if ((e as Error).message === "Coupon already used") throw e;
  }
  return coupon;
}

export function applyCoupon(base: number, coupon: Row | null) {
  if (!coupon) return { finalAmount: base, discount: 0 };
  let d = coupon.kind === "percent" ? (base * Number(coupon.value)) / 100 : Number(coupon.value);
  d = Math.min(Math.max(0, d), base);
  const finalAmount = Math.max(0, Math.round((base - d) * 100) / 100);
  return { finalAmount, discount: Math.round((base - finalAmount) * 100) / 100 };
}

export async function getBatch(batchId: string) {
  return one<Row>("SELECT id, title, price, discounted_price, duration_days, active FROM batches WHERE id = ? LIMIT 1", [batchId]);
}
