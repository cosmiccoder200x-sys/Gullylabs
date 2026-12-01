import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { env, failure, json, service, settle } from "../_shared/payment-http.ts";
import { processWebhook } from "../_shared/payment-core.ts";

serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const raw = await req.text();
    await processWebhook(
      raw,
      req.headers.get("x-razorpay-signature"),
      env("RAZORPAY_WEBHOOK_SECRET"),
      async (payment) => settle(service(), payment),
    );
    return json({ received: true });
  } catch (error) {
    return failure(error);
  }
});
