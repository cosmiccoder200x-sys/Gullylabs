import { service, paymentKeyId } from "./payment-http.ts";
import { PaymentError, type Evidence } from "./payment-core.ts";

export function digitalMode(): string {
  if (Deno.env.get("DIGITAL_STORE_ENABLED") !== "true") {
    throw new PaymentError(503, "Digital payments are not configured");
  }
  if (!paymentKeyId().startsWith("rzp_test_")) {
    throw new PaymentError(503, "Digital checkout is test-only until launch approval");
  }
  return "test";
}

export async function digitalSettle(
  db: ReturnType<typeof service>,
  p: Evidence,
  mode: string,
  orderId?: string,
  userId?: string,
) {
  const { data, error } = await db.rpc("digital_settle_order", {
    p_provider: p.orderId,
    p_payment: p.paymentId,
    p_amount: p.amount,
    p_currency: p.currency,
    p_state: p.state,
    p_mode: mode,
    p_order: orderId ?? null,
    p_user: userId ?? null,
  });
  if (error || !data) throw new PaymentError(503, "Payment settlement unavailable; retry");
  return data;
}
