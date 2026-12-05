// Mock-test entry gate. Mocks live in the Hostinger MySQL `tests` table (the
// same source /api/mocks.php lists from), so the gate checks MySQL — not
// Supabase — and never blocks a student from opening a mock that exists.
import { createServerFn } from "@tanstack/react-start";

export const MOCK_COST_BONUS = 0;

export const startMockAttempt = createServerFn({ method: "POST" })
  .validator((d: { test_id?: string; testId?: string } | undefined) => d ?? {})
  .handler(async ({ data }) => {
    const testId = data.test_id || data.testId;
    if (!testId) {
      return { ok: true as const, charged: 0, reason: "no_id" };
    }

    try {
      const { queryOne } = await import("@/lib/db/mysql.server");
      const test = await queryOne<{ id: string; type: string }>(
        `SELECT id, type FROM tests WHERE id = ? LIMIT 1`,
        [testId],
      );
      if (!test) {
        return { ok: true as const, charged: 0, reason: "not_found_fallback" };
      }
      return { ok: true as const, charged: 0, reason: test.type === "mock" ? "entitled" : "not_mock" };
    } catch (e) {
      // Never block the start flow on a transient DB error; the quiz page
      // loads the test itself (with its own /api/quiz.php fallback).
      console.warn("startMockAttempt non-blocking error:", e);
      return { ok: true as const, charged: 0, reason: "fallback" };
    }
  });
