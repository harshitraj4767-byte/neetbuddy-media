import { createFileRoute } from "@tanstack/react-router";

// POST /api/public/razorpay-webhook
// Razorpay Dashboard → Accounts & Settings → Webhooks → Add New Webhook
// Events: payment.captured, payment.authorized, order.paid
//
// The event body is never trusted: we only take the order id from it and
// re-read that order from Razorpay before granting anything.
export const Route = createFileRoute("/api/public/razorpay-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let body: any;
        try {
          body = await request.json();
        } catch {
          return Response.json({ ok: true, ignored: "invalid json" });
        }
        const orderId: string | undefined =
          body?.payload?.payment?.entity?.order_id ?? body?.payload?.order?.entity?.id;
        if (!orderId || typeof orderId !== "string") return Response.json({ ok: true, ignored: "no order" });

        try {
          const { fulfilPaymentOrder } = await import("@/lib/payments.server");
          const res = await fulfilPaymentOrder(orderId);
          return Response.json({ ok: true, status: res.status });
        } catch (e) {
          // Razorpay retries non-2xx deliveries.
          console.error("[razorpay-webhook]", (e as Error).message);
          return Response.json({ ok: false }, { status: 503 });
        }
      },
    },
  },
});
