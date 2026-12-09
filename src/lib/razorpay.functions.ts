import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

/**
 * Razorpay checkout for batch purchases (Hostinger MySQL).
 * Keys: Admin → App Management → Razorpay Gateway (falls back to
 * RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET env vars).
 */

const CreateSchema = z.object({
  amount: z.number().optional(), // what the page shows (₹); checked, never trusted
  purpose: z.string().optional(),
  batch_id: z.string().min(1),
  coupon_code: z.string().optional().nullable(),
});

export const createRazorpayOrder = createServerFn({ method: "POST" })
  .validator((d) => CreateSchema.parse(d))
  .handler(async ({ data }) => {
    const p = await import("@/lib/payments.server");
    const user = await p.requireUser();
    const batch = await p.getBatch(data.batch_id);
    if (!batch) throw new Error("Batch not found");
    if (!Number(batch.active)) throw new Error("Batch is not available");

    const mrp = Number(batch.price);
    const base = Number(batch.discounted_price ?? batch.price);
    const coupon = data.coupon_code
      ? await p.findValidCoupon(data.coupon_code, { userId: user.id, program: "batch", batchId: batch.id })
      : null;
    const { finalAmount } = p.applyCoupon(base, coupon);

    if (data.amount != null && Math.abs(finalAmount - Number(data.amount)) > 1) {
      throw new Error("The price changed — please reopen the order summary.");
    }

    return p.createPaymentOrder({
      userId: user.id,
      kind: "batch",
      itemId: batch.id,
      itemTitle: batch.title,
      durationDays: Number(batch.duration_days) || 365,
      mrp,
      discount: Math.round((mrp - finalAmount) * 100) / 100,
      amountRupees: finalAmount,
      couponId: coupon?.id ?? null,
    });
  });

const VerifySchema = z.object({
  razorpay_order_id: z.string().min(3),
  razorpay_payment_id: z.string().min(3),
  razorpay_signature: z.string().min(3),
});

/** Called from the Checkout success handler. Works for batches and mentorship. */
export const verifyRazorpayPayment = createServerFn({ method: "POST" })
  .validator((d) => VerifySchema.parse(d))
  .handler(async ({ data }) => {
    const p = await import("@/lib/payments.server");
    const user = await p.requireUser();
    const ok = await p.verifyCheckoutSignature(data.razorpay_order_id, data.razorpay_payment_id, data.razorpay_signature);
    if (!ok) throw new Error("Invalid payment signature");
    const res = await p.fulfilPaymentOrder(data.razorpay_order_id);
    if (res.status === "unknown") throw new Error("Order not found");
    if (res.status !== "paid") {
      throw new Error("Payment received but not confirmed yet. Access unlocks automatically within a few minutes.");
    }
    void user;
    return { ok: true, expires_at: res.expires_at ?? null };
  });

/** Re-check the signed-in student's unpaid orders (closed checkout, UPI app hand-off). */
export const confirmMyPendingPayments = createServerFn({ method: "POST" }).handler(async () => {
  const p = await import("@/lib/payments.server");
  const user = await p.currentUser();
  if (!user) return { activated: 0 };
  try {
    return await p.confirmPendingForUser(user.id);
  } catch {
    return { activated: 0 };
  }
});
