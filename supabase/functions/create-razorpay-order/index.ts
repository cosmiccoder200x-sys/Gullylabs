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
    const orderId = uuid(record(await body(req)).order_id);
    const db = service();
    const { data: order, error: orderError } = await db
      .from("orders")
      .select("id,user_id,total,currency,payment_method,payment_status,status,fulfillment_status")
      .eq("id", orderId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (orderError) throw new PaymentError(503, "Order lookup unavailable");
    if (!order) throw new PaymentError(404, "Order not found");
    if (
      order.payment_method !== "online" ||
      order.status === "cancelled" ||
      ["cancelled", "returned", "delivered"].includes(order.fulfillment_status) ||
      !["pending", "failed", "authorized", "processing"].includes(order.payment_status)
    ) {
      throw new PaymentError(409, "Order cannot accept payment");
    }
    const amount = paise(order.total);
    if (order.currency !== "INR") throw new PaymentError(409, "Unsupported order currency");
    const keyId = paymentKeyId();
    const secret = env("RAZORPAY_KEY_SECRET");
    const { data: existing, error: existingError } = await db
      .from("payments")
      .select("provider_order_id,amount,currency,status")
      .eq("order_id", orderId)
      .eq("provider", "razorpay")
      .maybeSingle();
    if (existingError) throw new PaymentError(503, "Payment lookup unavailable");
    let providerOrder: Record<string, unknown>;
    if (existing) {
      if (
        !existing.provider_order_id ||
        paise(existing.amount) !== amount ||
        existing.currency !== order.currency
      ) {
        throw new PaymentError(503, "Payment mapping requires reconciliation");
      }
      providerOrder = await providerJson(
        "/orders/" + providerId(existing.provider_order_id, "order"),
        keyId,
        secret,
      );
    } else {
      providerOrder = await providerJson("/orders", keyId, secret, {
        method: "POST",
        body: JSON.stringify({
          amount,
          currency: order.currency,
          receipt: orderId,
          partial_payment: false,
          notes: { order_id: orderId },
        }),
      });
    }
    let providerOrderId = providerId(providerOrder.id, "order");
    if (
      providerOrder.amount !== amount ||
      providerOrder.currency !== order.currency ||
      (existing && providerOrderId !== existing.provider_order_id)
    ) {
      throw new PaymentError(409, "Provider order amount, currency or identifier mismatch");
    }
    // If a payment succeeded while its callback failed, recover from the provider before reopening checkout.
    if (providerOrder.status === "paid" && existing) {
      const list = await providerJson("/orders/" + providerOrderId + "/payments", keyId, secret);
      const captures = Array.isArray(list.items)
        ? list.items.filter((item) => record(item).status === "captured")
        : [];
      if (captures.length !== 1)
        throw new PaymentError(503, "Captured payment requires reconciliation");
      const payment = evidence(captures[0], "captured");
      assertEvidence(payment, {
        orderId: providerOrderId,
        paymentId: payment.paymentId,
        amount,
        currency: order.currency,
      });
      await settle(db, payment, orderId, user.id);
      return json({ error: "Payment already received. Refresh your order status." }, 409, headers);
    }
    if (!["created", "attempted"].includes(String(providerOrder.status))) {
      throw new PaymentError(409, "Provider order cannot accept payment");
    }
    // Serialize the binding in the database; racing external creations return the canonical mapping.
    const { data: bound, error: bindError } = await db.rpc("bind_razorpay_order", {
      p_order_id: orderId,
      p_user_id: user.id,
      p_provider_order_id: providerOrderId,
      p_amount_paise: amount,
      p_currency: order.currency,
    });
    if (bindError || !bound) throw new PaymentError(503, "Payment mapping unavailable; retry");
    if (bound !== providerOrderId) {
      providerOrderId = providerId(bound, "order");
      providerOrder = await providerJson("/orders/" + providerOrderId, keyId, secret);
      if (
        providerOrder.id !== providerOrderId ||
        providerOrder.amount !== amount ||
        providerOrder.currency !== order.currency ||
        !["created", "attempted"].includes(String(providerOrder.status))
      ) {
        throw new PaymentError(409, "Payment mapping changed; refresh order status");
      }
    }
    return json(
      { razorpay_order_id: providerOrderId, amount, currency: order.currency, key_id: keyId },
      200,
      headers,
    );
  } catch (error) {
    return failure(error, headers);
  }
});
