import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

// Mentorship program plans — server-authoritative pricing (₹).
export const MENTORSHIP_PLANS = {
  "1m":   { label: "1 Month",          price: 1999, days: 30  },
  "6m":   { label: "6 Months",         price: 5499, days: 180 },
  "neet": { label: "Till NEET 2026",   price: 8999, days: 365 },
} as const;
export type MentorshipPlanKey = keyof typeof MENTORSHIP_PLANS;

const PlanSchema = z.object({
  plan: z.enum(["1m", "6m", "neet"]),
  coupon_code: z.string().min(1).max(40).optional().nullable(),
});

export const previewMentorshipCoupon = createServerFn({ method: "POST" })
  .validator((d) => PlanSchema.parse(d))
  .handler(async ({ data }) => {
    const p = await import("@/lib/payments.server");
    const plan = MENTORSHIP_PLANS[data.plan];
    const base = plan.price;
    if (!data.coupon_code) return { base, finalAmount: base, discount: 0, coupon_id: null as string | null };
    const user = await p.requireUser();
    const coupon = await p.findValidCoupon(data.coupon_code, { userId: user.id, program: "mentorship", planKey: data.plan });
    const { finalAmount, discount } = p.applyCoupon(base, coupon);
    return { base, finalAmount, discount, coupon_id: coupon.id as string, code: coupon.code as string };
  });

export const createMentorshipOrder = createServerFn({ method: "POST" })
  .validator((d) => PlanSchema.parse(d))
  .handler(async ({ data }) => {
    const p = await import("@/lib/payments.server");
    const user = await p.requireUser();
    const plan = MENTORSHIP_PLANS[data.plan];
    const coupon = data.coupon_code
      ? await p.findValidCoupon(data.coupon_code, { userId: user.id, program: "mentorship", planKey: data.plan })
      : null;
    const { finalAmount, discount } = p.applyCoupon(plan.price, coupon);
    const order = await p.createPaymentOrder({
      userId: user.id,
      kind: "mentorship",
      itemId: data.plan,
      itemTitle: `Mentorship ${plan.label}`,
      durationDays: plan.days,
      mrp: plan.price,
      discount,
      amountRupees: finalAmount,
      couponId: coupon?.id ?? null,
    });
    return { ...order, finalAmount, discount, coupon_id: coupon?.id ?? null, plan: data.plan };
  });

const VerifySchema = z.object({
  razorpay_order_id: z.string().min(3),
  razorpay_payment_id: z.string().min(3),
  razorpay_signature: z.string().min(3),
  // Accepted for compatibility; the plan and coupon come from the stored order.
  plan: z.enum(["1m", "6m", "neet"]).optional(),
  coupon_id: z.string().nullable().optional(),
});

export const verifyMentorshipPayment = createServerFn({ method: "POST" })
  .validator((d) => VerifySchema.parse(d))
  .handler(async ({ data }) => {
    const p = await import("@/lib/payments.server");
    await p.requireUser();
    const ok = await p.verifyCheckoutSignature(data.razorpay_order_id, data.razorpay_payment_id, data.razorpay_signature);
    if (!ok) throw new Error("Invalid payment signature");
    const res = await p.fulfilPaymentOrder(data.razorpay_order_id);
    if (res.status === "unknown") throw new Error("Order not found");
    if (res.status !== "paid") {
      throw new Error("Payment received but not confirmed yet. Access unlocks automatically within a few minutes.");
    }
    return { ok: true, expires_at: res.expires_at ?? null, plan: `mentorship_${data.plan ?? ""}` };
  });
