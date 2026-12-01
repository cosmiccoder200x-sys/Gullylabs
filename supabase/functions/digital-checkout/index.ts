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
} from "../_shared/payment-http.ts";
import {
  assertEvidence,
  evidence,
  PaymentError,
  providerId,
  providerJson,
  record,
  uuid,
  verifyHmac,
} from "../_shared/payment-core.ts";
import { digitalMode, digitalSettle } from "../_shared/digital-payment.ts";

serve(async (req) => {
  const headers = cors(req);
  if (!checkoutOriginAllowed(req)) return json({ error: "Origin not permitted" }, 403, headers);
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
  try {
    const mode = digitalMode();
    const user = await authenticated(req);
    const input = record(await body(req));
    const db = service();
    const key = paymentKeyId();
    const secret = env("RAZORPAY_KEY_SECRET");
    let id: string;
    if (input.action === "start") {
      const { data, error } = await db.rpc("digital_begin_order", {
        p_user: user.id,
        p_product: uuid(input.product_id),
        p_mode: mode,
      });
      if (error || !data) throw new PaymentError(409, "Product unavailable");
      id = uuid(data);
    } else if (input.action === "retry" || input.action === "verify") {
      id = uuid(input.order_id);
    } else {
      throw new PaymentError(400, "Invalid action");
    }
    const { data: o, error: lookupError } = await db
      .from("digital_orders")
      .select("*")
      .eq("id", id)
      .eq("user_id", user.id)
      .eq("mode", mode)
      .maybeSingle();
    if (lookupError) throw new PaymentError(503, "Order lookup failed");
    if (!o) throw new PaymentError(404, "Order not found");
    if (o.status === "paid") return json({ paid: true, order_id: id }, 200, headers);
    if (!["pending", "failed"].includes(o.status)) {
      throw new PaymentError(409, "Order cannot accept payment");
    }
    const amount = Number(o.amount_paise);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new PaymentError(409, "Invalid order total");
    }
    if (input.action === "verify") {
      const orderId = providerId(o.provider_order_id, "order");
      const paymentId = providerId(input.razorpay_payment_id, "pay");
      if (
        input.razorpay_order_id !== orderId ||
        !(await verifyHmac(orderId + "|" + paymentId, input.razorpay_signature, secret))
      ) {
        throw new PaymentError(400, "Invalid payment signature");
      }
      const p = evidence(await providerJson("/payments/" + paymentId, key, secret), "captured");
      assertEvidence(p, { orderId, paymentId, amount, currency: "INR" });
      await digitalSettle(db, p, mode, id, user.id);
      return json({ paid: true, order_id: id }, 200, headers);
    }
    let providerOrder = o.provider_order_id
      ? await providerJson("/orders/" + providerId(o.provider_order_id, "order"), key, secret)
      : await providerJson("/orders", key, secret, {
          method: "POST",
          body: JSON.stringify({ amount, currency: "INR", receipt: id, partial_payment: false }),
        });
    let provider = providerId(providerOrder.id, "order");
    if (
      providerOrder.amount !== amount ||
      providerOrder.currency !== "INR" ||
      (o.provider_order_id && provider !== o.provider_order_id)
    ) {
      throw new PaymentError(409, "Provider order mismatch");
    }
    if (!o.provider_order_id) {
      const { data, error } = await db.rpc("digital_bind_order", {
        p_order: id,
        p_user: user.id,
        p_provider: provider,
        p_amount: amount,
        p_mode: mode,
      });
      if (error || !data) throw new PaymentError(503, "Payment binding unavailable; retry");
      if (data !== provider) {
        provider = providerId(data, "order");
        providerOrder = await providerJson("/orders/" + provider, key, secret);
      }
    }
    if (
      providerOrder.id !== provider ||
      providerOrder.amount !== amount ||
      providerOrder.currency !== "INR"
    ) {
      throw new PaymentError(409, "Canonical order mismatch");
    }
    if (providerOrder.status === "paid") {
      const list = await providerJson("/orders/" + provider + "/payments", key, secret);
      const captured = Array.isArray(list.items)
        ? list.items.filter((item) => record(item).status === "captured")
        : [];
      if (captured.length !== 1) throw new PaymentError(503, "Payment requires reconciliation");
      const p = evidence(captured[0], "captured");
      assertEvidence(p, { orderId: provider, paymentId: p.paymentId, amount, currency: "INR" });
      await digitalSettle(db, p, mode, id, user.id);
      return json({ paid: true, order_id: id }, 200, headers);
    }
    if (!["created", "attempted"].includes(String(providerOrder.status))) {
      throw new PaymentError(409, "Provider order cannot accept payment");
    }
    return json(
      { order_id: id, razorpay_order_id: provider, amount, currency: "INR", key_id: key },
      200,
      headers,
    );
  } catch (error) {
    return failure(error, headers);
  }
});
