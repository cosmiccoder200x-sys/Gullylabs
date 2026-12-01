// Provider evidence and webhook processing, shared by the Edge Functions.
// No credentials or database client in this module; dependencies can be mocked.
export class PaymentError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Evidence = {
  orderId: string;
  paymentId: string;
  amount: number;
  currency: string;
  state: "captured" | "failed";
};

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PaymentError(400, "Invalid payment payload");
  }
  return value as Record<string, unknown>;
}

export function providerId(value: unknown, kind: "order" | "pay"): string {
  if (typeof value !== "string" || !new RegExp("^" + kind + "_[A-Za-z0-9]+$").test(value)) {
    throw new PaymentError(400, "Invalid provider identifier");
  }
  return value;
}

export function uuid(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)
  ) {
    throw new PaymentError(400, "Invalid internal order identifier");
  }
  return value;
}

export function paise(total: unknown): number {
  const n = Number(total);
  const amount = Math.round(n * 100);
  if (
    total == null ||
    !Number.isFinite(n) ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    Math.abs(n * 100 - amount) > 0.00001
  ) {
    throw new PaymentError(409, "Invalid order total");
  }
  return amount;
}

export async function verifyHmac(
  body: string,
  signature: unknown,
  secret: string,
): Promise<boolean> {
  if (!secret || typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const bytes = Uint8Array.from(signature.match(/../g)!, (hex) => parseInt(hex, 16));
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify("HMAC", key, bytes, encoder.encode(body));
}

export function evidence(value: unknown, state: Evidence["state"]): Evidence {
  const p = record(value);
  const orderId = providerId(p.order_id, "order");
  const paymentId = providerId(p.id, "pay");
  if (p.status !== state || (state === "captured" && p.captured === false)) {
    throw new PaymentError(409, "Payment is not in the required state");
  }
  if (
    typeof p.amount !== "number" ||
    !Number.isSafeInteger(p.amount) ||
    p.amount <= 0 ||
    p.currency !== "INR"
  ) {
    throw new PaymentError(409, "Invalid payment amount or currency");
  }
  return { orderId, paymentId, amount: p.amount, currency: p.currency, state };
}

export function assertEvidence(
  e: Evidence,
  expected: {
    orderId: string;
    paymentId: string;
    amount: number;
    currency: string;
  },
): void {
  if (
    e.orderId !== expected.orderId ||
    e.paymentId !== expected.paymentId ||
    e.amount !== expected.amount ||
    e.currency !== expected.currency ||
    e.state !== "captured"
  ) {
    throw new PaymentError(409, "Payment does not match this order");
  }
}

export async function providerJson(
  path: string,
  keyId: string,
  secret: string,
  init: RequestInit = {},
  request: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  if (!keyId || !secret) throw new PaymentError(503, "Payment provider is not configured");
  try {
    const response = await request("https://api.razorpay.com/v1" + path, {
      ...init,
      headers: {
        Authorization: "Basic " + btoa(keyId + ":" + secret),
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new PaymentError(503, "Payment provider unavailable");
    return record(await response.json());
  } catch {
    throw new PaymentError(503, "Payment provider verification unavailable; retry later");
  }
}

export async function processWebhook(
  raw: string,
  signature: string | null,
  secret: string,
  settle: (payment: Evidence) => Promise<unknown>,
): Promise<void> {
  if (!secret) throw new PaymentError(503, "Webhook not configured");
  if (!(await verifyHmac(raw, signature, secret))) throw new PaymentError(400, "Invalid signature");
  let event: Record<string, unknown>;
  try {
    event = record(JSON.parse(raw));
  } catch {
    throw new PaymentError(400, "Invalid webhook JSON");
  }
  if (!["payment.captured", "payment.failed", "order.paid"].includes(String(event.event))) return;
  const payload = record(event.payload);
  const payment = evidence(
    record(payload.payment).entity,
    event.event === "payment.failed" ? "failed" : "captured",
  );
  if (event.event === "order.paid") {
    const order = record(record(payload.order).entity);
    if (
      order.id !== payment.orderId ||
      order.status !== "paid" ||
      order.amount !== payment.amount ||
      order.currency !== payment.currency
    ) {
      throw new PaymentError(409, "Order webhook does not match captured payment");
    }
  }
  // Database settlement is idempotent and atomic. Never acknowledge a persistence failure.
  try {
    await settle(payment);
  } catch {
    throw new PaymentError(503, "Payment persistence failed; retry");
  }
}

/** Only explicitly configured HTTPS origins (or local development HTTP) are allowed. */
export function allowedCheckoutOrigin(
  origin: string | null,
  configured: string | undefined,
): boolean {
  if (!configured?.trim()) return false;
  if (!origin) return true;
  return configured.split(",").some((entry) => {
    const candidate = entry.trim();
    try {
      const url = new URL(candidate);
      return (
        url.origin === candidate &&
        (url.protocol === "https:" ||
          (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) &&
        origin === candidate
      );
    } catch {
      return false;
    }
  });
}

/** Test keys are the safe default. Live requires a separate explicit switch. */
export function assertPaymentMode(keyId: string, mode: string | undefined): void {
  const required = mode ?? "test";
  if (
    (required !== "test" && required !== "live") ||
    !new RegExp("^rzp_" + required + "_[A-Za-z0-9]+$").test(keyId)
  ) {
    throw new PaymentError(503, "Payment mode is not configured");
  }
}
