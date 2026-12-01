import { createClient } from "https://esm.sh/@supabase/supabase-js@2.108.1";
import {
  allowedCheckoutOrigin,
  assertPaymentMode,
  PaymentError,
  type Evidence,
} from "./payment-core.ts";

export function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new PaymentError(503, "Service not configured");
  return value;
}

export function cors(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin");
  const allowed = allowedCheckoutOrigin(origin, Deno.env.get("ALLOWED_ORIGIN"));
  return {
    ...(origin && allowed ? { "Access-Control-Allow-Origin": origin } : {}),
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

export function checkoutOriginAllowed(req: Request): boolean {
  return allowedCheckoutOrigin(req.headers.get("Origin"), Deno.env.get("ALLOWED_ORIGIN"));
}

export function paymentKeyId(): string {
  const keyId = env("RAZORPAY_KEY_ID");
  assertPaymentMode(keyId, Deno.env.get("RAZORPAY_MODE"));
  return keyId;
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export function failure(error: unknown, headers: Record<string, string> = {}): Response {
  if (error instanceof PaymentError) return json({ error: error.message }, error.status, headers);
  console.error("Payment processing failed");
  return json({ error: "Payment processing unavailable; retry later" }, 503, headers);
}

export function service() {
  return createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function authenticated(req: Request) {
  const authorization = req.headers.get("Authorization") || "";
  const token = /^Bearer (.+)$/i.exec(authorization)?.[1];
  if (!token) throw new PaymentError(401, "Unauthorized");
  const client = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) throw new PaymentError(401, "Unauthorized");
  return data.user;
}

export async function body(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new PaymentError(400, "Invalid JSON");
  }
}

export async function settle(
  db: ReturnType<typeof service>,
  p: Evidence,
  orderId?: string,
  userId?: string,
) {
  const { data, error } = await db.rpc("settle_razorpay_payment", {
    p_provider_order_id: p.orderId,
    p_provider_payment_id: p.paymentId,
    p_amount_paise: p.amount,
    p_currency: p.currency,
    p_payment_state: p.state,
    p_order_id: orderId ?? null,
    p_user_id: userId ?? null,
  });
  if (error || !data) throw new PaymentError(503, "Payment persistence failed; retry");
  return data;
}
