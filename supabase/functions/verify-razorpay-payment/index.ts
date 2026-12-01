import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import {
  authenticated,
  body,
  checkoutOriginAllowed,
  cors,
  env,
  failure,
  json,
  paymentKeyId,
  service,
  settle,
} from "../_shared/payment-http.ts";
import {
  assertEvidence,
  evidence,
  paise,
  PaymentError,
  providerId,
  providerJson,
  record,
  uuid,
  verifyHmac,
} from "../_shared/payment-core.ts";

serve(async (req) => {
  const headers = cors(req);
  if (!checkoutOriginAllowed(req)) {
    return json({ error: "Checkout origin is not configured or permitted" }, 403, headers);
  }
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
  try {
    const user = await authenticated(req);
    const input = record(await body(req));
    const orderId = uuid(input.order_id);
    const suppliedOrderId = providerId(input.razorpay_order_id, "order");
    const paymentId = providerId(input.razorpay_payment_id, "pay");
    const db = service();
    const { data: order, error: orderError } = await db
      .from("orders")
      .select("id,total,currency,payment_method")
      .eq("id", orderId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (orderError) throw new PaymentError(503, "Order lookup unavailable");
    if (!order) throw new PaymentError(404, "Order not found");
    if (order.payment_method !== "online")
      throw new PaymentError(409, "Order is not an online payment");
    const { data: mapping, error: mappingError } = await db
      .from("payments")
      .select("provider_order_id,amount,currency")
      .eq("order_id", orderId)
      .eq("provider", "razorpay")
      .maybeSingle();
    if (mappingError) throw new PaymentError(503, "Payment lookup unavailable");
    if (
      !mapping ||
      mapping.provider_order_id !== suppliedOrderId ||
      paise(mapping.amount) !== paise(order.total) ||
      mapping.currency !== order.currency
    ) {
      throw new PaymentError(409, "Payment is not bound to this order");
    }
    const trustedOrderId = providerId(mapping.provider_order_id, "order");
    const secret = env("RAZORPAY_KEY_SECRET");
    if (!(await verifyHmac(trustedOrderId + "|" + paymentId, input.razorpay_signature, secret))) {
      throw new PaymentError(400, "Invalid payment signature");
    }
    const providerPayment = await providerJson(
      "/payments/" + paymentId,
      paymentKeyId(),
      secret,
    );
    const captured = evidence(providerPayment, "captured");
    assertEvidence(captured, {
      orderId: trustedOrderId,
      paymentId,
      amount: paise(order.total),
      currency: order.currency,
    });
    await settle(db, captured, orderId, user.id);
    return json({ success: true, order_id: orderId, payment_status: "paid" }, 200, headers);
  } catch (error) {
    return failure(error, headers);
  }
});
