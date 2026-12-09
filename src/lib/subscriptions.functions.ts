import { createServerFn } from "@tanstack/react-start";

export const PLAN_PRICES = { monthly: 49, yearly: 299 } as const;
export type Plan = keyof typeof PLAN_PRICES;

/** Active subscription of the signed-in student (Hostinger MySQL). */
export const getMySubscription = createServerFn({ method: "GET" }).handler(async () => {
  try {
    const { currentUser } = await import("@/lib/payments.server");
    const user = await currentUser();
    if (!user) return { subscription: null, isPremium: false };
    const { queryOne } = await import("@/lib/db/mysql.server");
    const row = await queryOne<{ id: string; plan: string; status: string; started_at: any; expires_at: any }>(
      `SELECT id, plan, status, started_at, expires_at FROM subscriptions
        WHERE user_id = ? AND status = 'active' AND expires_at > NOW()
        ORDER BY expires_at DESC LIMIT 1`,
      [user.id],
    );
    const subscription = row
      ? { ...row, started_at: row.started_at ? new Date(row.started_at).toISOString() : null, expires_at: new Date(row.expires_at).toISOString() }
      : null;
    return { subscription, isPremium: !!subscription };
  } catch {
    return { subscription: null, isPremium: false };
  }
});
