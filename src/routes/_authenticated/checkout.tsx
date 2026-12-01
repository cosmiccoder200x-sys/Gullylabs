import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState, useRef, useCallback } from "react";
import { z } from "zod";
import { useCart, useValidateCart } from "@/lib/cart";
import { useAuth } from "@/lib/auth-store";
import { supabase, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { formatINR } from "@/lib/format";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CreditCard, Banknote, ShieldCheck, Loader2, MapPin } from "lucide-react";

type PaymentMethod = "cod" | "online";

declare global {
  interface Window {
    Razorpay: new (options: RazorpayOptions) => RazorpayInstance;
  }
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  handler: (response: RazorpayResponse) => void;
  prefill: { contact?: string; email?: string };
  theme: { color: string };
  modal?: { ondismiss?: () => void };
}

interface RazorpayInstance {
  open: () => void;
  on: (event: string, handler: (response: { error: { description: string } }) => void) => void;
}

interface RazorpayResponse {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

const schema = z.object({
  full_name: z.string().trim().min(2).max(80),
  phone: z
    .string()
    .trim()
    .min(10)
    .max(15)
    .regex(/^[0-9]{10,15}$/, "Enter 10-15 digits"),
  line1: z.string().trim().min(3).max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(80),
  pincode: z
    .string()
    .trim()
    .regex(/^[0-9]{6}$/, "6-digit pincode"),
});

export const Route = createFileRoute("/_authenticated/checkout")({
  head: () => ({
    meta: [{ title: "Checkout — Gullylabs" }, { name: "robots", content: "noindex, nofollow" }],
  }),
  component: Checkout,
});

function Checkout() {
  const { user } = useAuth();
  const { data: items } = useCart(user?.id);
  const { data: validation } = useValidateCart(user?.id);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [form, setForm] = useState({
    full_name: "",
    phone: "",
    line1: "",
    line2: "",
    city: "",
    state: "",
    pincode: "",
  });
  const [busy, setBusy] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cod");
  const processingRef = useRef(false);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);

  // Fetch saved addresses
  const { data: savedAddresses } = useQuery({
    queryKey: ["addresses", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data } = await supabase
        .from("addresses")
        .select("*")
        .order("is_default", { ascending: false });
      return data ?? [];
    },
  });

  // Shipping config (server authoritative but preview-fetched)
  const {
    data: shippingConfig,
    isError: shippingError,
    isPending: shippingLoading,
  } = useQuery({
    queryKey: ["shipping-config"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("shipping_config")
        .select("base_shipping_charge, free_shipping_threshold, cod_min_order_value")
        .eq("is_active", true)
        .order("updated_at", { ascending: false, nullsFirst: false })
        .order("id")
        .limit(1)
        .maybeSingle();
      if (error || !data) throw new Error("Shipping configuration unavailable");
      return data;
    },
  });

  // Coupon state (preview via validate_coupon RPC)
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; discount: number } | null>(
    null,
  );
  const [couponError, setCouponError] = useState<string | null>(null);
  const [couponBusy, setCouponBusy] = useState(false);

  const subtotal = (items ?? []).reduce((n, i) => {
    const price = i.variant?.price ?? i.product.price;
    return n + price * i.quantity;
  }, 0);
  // Server-calculated preview: use config where available, fallback to legacy
  const shipping = (() => {
    if (subtotal === 0) return 0;
    const base = Number(shippingConfig?.base_shipping_charge ?? 79);
    const threshold = Number(shippingConfig?.free_shipping_threshold ?? 999);
    return subtotal >= threshold ? 0 : base;
  })();
  const codUnavailable =
    paymentMethod === "cod" && subtotal < Number(shippingConfig?.cod_min_order_value ?? 0);
  const discount = appliedCoupon?.discount ?? 0;
  const total = Math.max(0, subtotal + shipping - discount);

  const applyCoupon = async () => {
    const code = couponInput.trim();
    if (!code) {
      setCouponError("Enter a coupon code");
      return;
    }
    setCouponBusy(true);
    setCouponError(null);
    try {
      const { data, error } = await supabase.rpc("validate_coupon", {
        p_code: code,
        p_user_id: user!.id,
        p_subtotal: subtotal,
      });
      if (error) throw error;
      const row = data[0];
      if (!row || row.error) {
        setCouponError(row?.error ?? "Invalid coupon");
        setAppliedCoupon(null);
      } else {
        setAppliedCoupon({
          code: row.coupon_code ?? code.toUpperCase(),
          discount: Number(row.discount),
        });
        setCouponError(null);
        toast.success(`Coupon ${row.coupon_code} applied`);
      }
    } catch (e) {
      setCouponError(e instanceof Error ? e.message : "Failed to validate coupon");
    } finally {
      setCouponBusy(false);
    }
  };
  const removeCoupon = () => {
    setAppliedCoupon(null);
    setCouponInput("");
    setCouponError(null);
  };

  const isEmptyCart = !items || items.length === 0;
  const hasValidationErrors = validation?.some((v) => !v.is_valid);
  const validationError = validation?.find((v) => !v.is_valid)?.error_message;

  const openRazorpay = useCallback(
    async (orderId: string) => {
      // Load Razorpay script (dedup)
      let script = document.querySelector(
        'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
      ) as HTMLScriptElement | null;
      if (!script) {
        script = document.createElement("script");
        script.src = "https://checkout.razorpay.com/v1/checkout.js";
        document.body.appendChild(script);
        await new Promise<void>((resolve, reject) => {
          script!.onload = () => resolve();
          script!.onerror = () => reject(new Error("Failed to load Razorpay SDK"));
        });
      } else if (!window.Razorpay) {
        await new Promise<void>((resolve) => {
          const check = setInterval(() => {
            if (window.Razorpay) {
              clearInterval(check);
              resolve();
            }
          }, 50);
          setTimeout(() => {
            clearInterval(check);
            resolve();
          }, 3000);
        });
      }

      // Create Razorpay order via Edge Function
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Sign in again to continue payment");

      const res = await fetch(`${SUPABASE_URL}/functions/v1/create-razorpay-order`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          apikey: SUPABASE_PUBLISHABLE_KEY,
        },
        body: JSON.stringify({ order_id: orderId }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Failed to create Razorpay order");
      }

      const { razorpay_order_id, amount, currency, key_id } = await res.json();

      // Open Razorpay checkout
      const options: RazorpayOptions = {
        key: key_id,
        amount: amount,
        currency: currency,
        name: "Gullylabs",
        description: `Order #${orderId.slice(0, 8)}`,
        order_id: razorpay_order_id,
        handler: async (response: RazorpayResponse) => {
          // Payment successful — verify server-side
          try {
            const verifyRes = await fetch(`${SUPABASE_URL}/functions/v1/verify-razorpay-payment`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
                apikey: SUPABASE_PUBLISHABLE_KEY,
              },
              body: JSON.stringify({
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
                order_id: orderId,
              }),
            });

            if (!verifyRes.ok) {
              const err = await verifyRes.json();
              throw new Error(err.error || "Payment verification failed");
            }

            qc.invalidateQueries({ queryKey: ["cart"] });
            qc.invalidateQueries({ queryKey: ["orders"] });
            toast.success("Payment successful!");
            navigate({ to: "/order-confirmation/$orderId", params: { orderId } });
          } catch (err) {
            toast.error(
              err instanceof Error
                ? `Payment not yet confirmed: ${err.message}. Check your order status before retrying.`
                : "Payment not yet confirmed. Check your order status before retrying.",
            );
            // Still navigate to confirmation — webhook will handle final status
            navigate({ to: "/order-confirmation/$orderId", params: { orderId } });
          }
        },
        prefill: {
          contact: form.phone,
          email: user?.email ?? "",
        },
        theme: { color: "#0891b2" },
        modal: {
          ondismiss: () => {
            setBusy(false);
            processingRef.current = false;
            toast.info("Payment cancelled. You can retry from your orders.");
            navigate({ to: "/account", hash: "orders" });
          },
        },
      };

      const rzp = new window.Razorpay(options);
      rzp.on("payment.failed", (response: { error: { description: string } }) => {
        toast.error(`Payment failed: ${response.error.description}`);
        setBusy(false);
        processingRef.current = false;
      });
      rzp.open();
    },
    [form.phone, user?.email, qc, navigate],
  );

  const place = async (e: React.FormEvent) => {
    e.preventDefault();

    if (shippingError || shippingLoading || codUnavailable) return;

    // Prevent double submission
    if (processingRef.current || busy) return;

    const parsed = schema.safeParse(form);
    if (!parsed.success) {
      toast.error(parsed.error.issues[0].message);
      return;
    }
    if (!items || items.length === 0) {
      toast.error("Cart is empty");
      return;
    }
    if (hasValidationErrors) {
      toast.error(validationError || "Some items in your cart are no longer available");
      return;
    }

    processingRef.current = true;
    setBusy(true);
    let createdOrderId: string | null = null;

    try {
      const orderItems = items.map((i) => ({
        product_id: i.product_id,
        variant_id: i.variant_id ?? null,
        quantity: i.quantity,
      }));

      const { data: orderId, error } = await supabase.rpc("create_order_with_stock_check", {
        p_user_id: user!.id,
        p_items: orderItems,
        p_shipping_address: parsed.data,
        p_payment_method: paymentMethod === "online" ? "online" : "cod",
        p_coupon_code: appliedCoupon?.code ?? null,
        p_customer_email: user!.email!,
      });

      if (error) throw error;
      createdOrderId = orderId;
      qc.invalidateQueries({ queryKey: ["cart"] });
      qc.invalidateQueries({ queryKey: ["cart-validation"] });
      qc.invalidateQueries({ queryKey: ["orders"] });

      if (paymentMethod === "online") {
        // Open Razorpay checkout
        await openRazorpay(orderId);
        // Don't reset busy here — Razorpay callback will handle it
      } else {
        // COD — order placed successfully
        qc.invalidateQueries({ queryKey: ["cart"] });
        qc.invalidateQueries({ queryKey: ["orders"] });
        toast.success("Order placed! Pay on delivery.");
        navigate({ to: "/order-confirmation/$orderId", params: { orderId } });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Order failed");
      if (createdOrderId) {
        navigate({ to: "/order-confirmation/$orderId", params: { orderId: createdOrderId } });
      }
      setBusy(false);
      processingRef.current = false;
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      <p className="premium-eyebrow">Cart / Checkout</p>
      <h1 className="mb-2 mt-2 font-display text-3xl sm:text-4xl">Checkout</h1>
      <p className="mb-6 text-sm text-muted-foreground">
        Review delivery, payment and order details before placing your order.
      </p>

      {(shippingError || codUnavailable) && (
        <p role="alert" className="mb-4 rounded-xl border p-4 text-destructive">
          {shippingError
            ? "Shipping configuration unavailable. Retry later."
            : "Your cart is below the minimum cash-on-delivery subtotal. Choose online payment or update your cart."}
        </p>
      )}
      {hasValidationErrors && (
        <div className="mb-6 p-4 rounded-xl bg-destructive/10 text-destructive text-sm">
          {validationError ||
            "Some items in your cart are no longer available. Please review your cart."}
        </div>
      )}

      <form
        onSubmit={place}
        className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]"
      >
        <div className="space-y-6">
          {/* Shipping Address */}
          <div className="premium-surface p-4 sm:p-6">
            <h2 className="font-display text-xl mb-4">Shipping Address</h2>

            {/* Saved Addresses */}
            {savedAddresses && savedAddresses.length > 0 && (
              <div className="mb-4 space-y-2">
                <p className="text-sm font-medium text-muted-foreground">Saved Addresses</p>
                {savedAddresses.map((addr) => (
                  <label
                    key={addr.id}
                    className={`flex items-start gap-3 rounded-2xl border-2 p-3 cursor-pointer transition-colors ${
                      selectedAddressId === addr.id
                        ? "border-brand bg-brand-soft"
                        : "border-border hover:border-brand/50"
                    }`}
                  >
                    <input
                      type="radio"
                      name="saved-address"
                      checked={selectedAddressId === addr.id}
                      onChange={() => {
                        setSelectedAddressId(addr.id);
                        setForm({
                          full_name: addr.full_name,
                          phone: addr.phone,
                          line1: addr.line1,
                          line2: addr.line2 ?? "",
                          city: addr.city,
                          state: addr.state,
                          pincode: addr.pincode,
                        });
                      }}
                      className="mt-1"
                    />
                    <div className="text-sm">
                      <p className="font-bold">
                        {addr.full_name}{" "}
                        {addr.is_default && (
                          <span className="text-xs bg-brand-soft text-brand px-2 py-0.5 rounded-full ml-1">
                            Default
                          </span>
                        )}
                      </p>
                      <p className="text-muted-foreground">
                        {addr.line1}
                        {addr.line2 ? `, ${addr.line2}` : ""}
                      </p>
                      <p className="text-muted-foreground">
                        {addr.city}, {addr.state} - {addr.pincode}
                      </p>
                      <p className="text-muted-foreground">Phone: {addr.phone}</p>
                    </div>
                  </label>
                ))}
                <div className="relative my-3">
                  <div className="absolute inset-0 flex items-center">
                    <div className="w-full border-t border-border" />
                  </div>
                  <div className="relative flex justify-center text-xs">
                    <span className="bg-card px-2 text-muted-foreground">or enter new address</span>
                  </div>
                </div>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label>Full Name</Label>
                <Input
                  value={form.full_name}
                  onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                  required
                />
              </div>
              <div>
                <Label>Phone</Label>
                <Input
                  type="tel"
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  required
                />
              </div>
              <div>
                <Label>Address Line 1</Label>
                <Input
                  value={form.line1}
                  onChange={(e) => setForm({ ...form, line1: e.target.value })}
                  required
                />
              </div>
              <div>
                <Label>Line 2 (optional)</Label>
                <Input
                  value={form.line2}
                  onChange={(e) => setForm({ ...form, line2: e.target.value })}
                />
              </div>
              <div>
                <Label>City</Label>
                <Input
                  value={form.city}
                  onChange={(e) => setForm({ ...form, city: e.target.value })}
                  required
                />
              </div>
              <div>
                <Label>State</Label>
                <Input
                  value={form.state}
                  onChange={(e) => setForm({ ...form, state: e.target.value })}
                  required
                />
              </div>
              <div>
                <Label>Pincode</Label>
                <Input
                  value={form.pincode}
                  onChange={(e) => setForm({ ...form, pincode: e.target.value })}
                  required
                />
              </div>
            </div>
          </div>

          {/* Payment Method */}
          <div className="premium-surface p-4 sm:p-6">
            <h2 className="font-display text-xl mb-4">Payment Method</h2>
            <RadioGroup
              value={paymentMethod}
              onValueChange={(v) => setPaymentMethod(v as PaymentMethod)}
              className="space-y-3"
            >
              <label
                htmlFor="online"
                className={`flex items-center gap-3 rounded-2xl border-2 p-4 cursor-pointer transition-colors ${
                  paymentMethod === "online"
                    ? "border-brand bg-brand-soft"
                    : "border-border hover:border-brand/50"
                }`}
              >
                <RadioGroupItem value="online" id="online" />
                <CreditCard className="size-5 text-brand" />
                <div className="flex-1">
                  <p className="font-bold">Online Payment</p>
                  <p className="text-xs text-muted-foreground">
                    UPI / Cards / Net Banking via Razorpay
                  </p>
                </div>
                <ShieldCheck className="size-4 text-muted-foreground" />
              </label>

              <label
                htmlFor="cod"
                className={`flex items-center gap-3 rounded-2xl border-2 p-4 cursor-pointer transition-colors ${
                  paymentMethod === "cod"
                    ? "border-brand bg-brand-soft"
                    : "border-border hover:border-brand/50"
                }`}
              >
                <RadioGroupItem value="cod" id="cod" />
                <Banknote className="size-5 text-success" />
                <div className="flex-1">
                  <p className="font-bold">Cash on Delivery</p>
                  <p className="text-xs text-muted-foreground">Pay when your order arrives</p>
                </div>
              </label>
            </RadioGroup>
          </div>
        </div>

        {/* Order Summary */}
        <aside className="premium-surface p-4 sm:p-6 h-fit lg:sticky lg:top-32">
          <h3 className="font-display text-xl">Summary</h3>
          {/* Coupon */}
          <div className="rounded-2xl border border-border p-3">
            <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground mb-2">
              Coupon
            </p>
            {!appliedCoupon ? (
              <div className="flex gap-2">
                <Input
                  placeholder="Coupon code"
                  value={couponInput}
                  onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                  className="h-9 text-sm"
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={applyCoupon}
                  disabled={couponBusy}
                  className="h-9 rounded-full shrink-0"
                >
                  {couponBusy ? "..." : "Apply"}
                </Button>
              </div>
            ) : (
              <div className="flex items-center justify-between rounded-xl bg-success/10 px-3 py-2">
                <span className="text-sm font-bold">
                  {appliedCoupon.code}{" "}
                  <span className="font-normal text-success">
                    - {formatINR(appliedCoupon.discount)}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={removeCoupon}
                  className="h-7 text-xs"
                >
                  Remove
                </Button>
              </div>
            )}
            {couponError && <p className="mt-2 text-xs text-destructive">{couponError}</p>}
          </div>

          <div className="space-y-2 text-sm">
            {(items ?? []).map((i) => {
              const price = i.variant?.price ?? i.product.price;
              const name = i.variant?.attributes
                ? `${i.product.name} (${Object.values(i.variant.attributes as Record<string, string>).join(", ")})`
                : i.product.name;
              return (
                <div key={i.id} className="flex justify-between">
                  <span className="line-clamp-1">
                    {name} × {i.quantity}
                  </span>
                  <span>{formatINR(price * i.quantity)}</span>
                </div>
              );
            })}
            <div className="border-t border-border pt-2 flex justify-between">
              <span>Subtotal</span>
              <span>{formatINR(subtotal)}</span>
            </div>
            {discount > 0 && (
              <div className="flex justify-between text-success">
                <span>Coupon {appliedCoupon?.code ? `(${appliedCoupon.code})` : ""}</span>
                <span>-{formatINR(discount)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span>Shipping</span>
              <span>{shipping === 0 ? "Free" : formatINR(shipping)}</span>
            </div>
            <div className="flex justify-between font-display text-xl">
              <span>Total</span>
              <span>{formatINR(total)}</span>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Final total is calculated securely on the server. Coupon and shipping are verified at
              checkout.
            </p>
          </div>
          <Button
            type="submit"
            disabled={
              busy ||
              hasValidationErrors ||
              isEmptyCart ||
              shippingError ||
              shippingLoading ||
              codUnavailable
            }
            size="lg"
            className="mt-4 w-full rounded-full bg-brand font-semibold hover:bg-brand/90"
          >
            {busy ? (
              <>
                <Loader2 className="mr-2 size-4 animate-spin" />
                {paymentMethod === "online" ? "Processing…" : "Placing…"}
              </>
            ) : paymentMethod === "online" ? (
              `Pay ${formatINR(total)}`
            ) : (
              "Place COD Order"
            )}
          </Button>
          {paymentMethod === "online" && (
            <p className="mt-2 text-center text-xs text-muted-foreground">
              <ShieldCheck className="inline size-3 mr-1" />
              Secured by Razorpay. Test mode.
            </p>
          )}
          <p className="mt-3 text-center text-xs text-muted-foreground">
            <a href="/shipping" className="underline hover:text-brand">
              Shipping
            </a>{" "}
            ·{" "}
            <a href="/returns" className="underline hover:text-brand">
              Returns
            </a>{" "}
            ·{" "}
            <a href="/privacy" className="underline hover:text-brand">
              Privacy
            </a>{" "}
            ·{" "}
            <a href="/terms" className="underline hover:text-brand">
              Terms
            </a>
          </p>
        </aside>
      </form>
    </div>
  );
}
