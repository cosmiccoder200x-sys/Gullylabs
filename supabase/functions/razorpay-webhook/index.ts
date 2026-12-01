import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { env, failure, json, paymentKeyId, service, settle } from "../_shared/payment-http.ts";
import { evidence, PaymentError, processWebhook, providerJson } from "../_shared/payment-core.ts";

import { digitalSettle } from "../_shared/digital-payment.ts";

serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const raw = await req.text();
    await processWebhook(
      raw,
      req.headers.get("x-razorpay-signature"),
      env("RAZORPAY_WEBHOOK_SECRET"),
      async (payment) => {
        const db = service();
        const { data, error } = await db
          .from("digital_orders")
          .select("id, mode")
          .eq("provider_order_id", payment.orderId)
          .maybeSingle();
        if (error) throw new PaymentError(503, "Order lookup unavailable");
        if (!data) return settle(db, payment);
        // Confirm digital payment in the configured test account, even for signed webhooks.
        const key = paymentKeyId();
        if (data.mode !== "test" || !key.startsWith("rzp_test_")) {
          throw new PaymentError(503, "Digital payment mode mismatch");
        }
        const verified = evidence(
          await providerJson("/payments/" + payment.paymentId, key, env("RAZORPAY_KEY_SECRET")),
          payment.state,
        );
        if (verified.orderId !== payment.orderId || verified.amount !== payment.amount) {
          throw new PaymentError(409, "Digital webhook evidence mismatch");
        }
        return digitalSettle(db, verified, "test");
      },
    );
    return json({ received: true });
  } catch (error) {
    return failure(error);
  }
});
