import { useQuery } from "@tanstack/react-query";
import { supabase, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";

export const categories = ["Templates", "Learning", "Productivity", "Prompt packs", "Other"];
export type DigitalProduct = Tables<"digital_products">;
export type DigitalOrder = Tables<"digital_orders">;
export const rupees = (paise: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);

export function useDigitalMode() {
  return useQuery({
    queryKey: ["digital-mode"],
    queryFn: async () => {
      const { data, error } = await supabase.from("digital_store_config").select("mode").single();
      if (error) throw error;
      return data.mode;
    },
  });
}

type PaymentResponse = {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
};
type CheckoutResult = {
  paid?: boolean;
  order_id: string;
  key_id?: string;
  amount?: number;
  currency?: string;
  razorpay_order_id?: string;
  error?: string;
};
type RazorpayOptions = {
  key: string;
  amount: number;
  currency: string;
  order_id: string;
  name: string;
  description: string;
  handler: (response: PaymentResponse) => void;
  modal: { ondismiss: () => void };
};
type RazorpayInstance = {
  open: () => void;
  on: (event: string, handler: () => void) => void;
};
type RazorpayWindow = Window & {
  Razorpay?: new (options: RazorpayOptions) => RazorpayInstance;
};
let loading: Promise<void> | undefined;

function loadRazorpay() {
  if ((window as RazorpayWindow).Razorpay) return Promise.resolve();
  if (!loading) {
    loading = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      const timer = window.setTimeout(() => {
        script.remove();
        reject(new Error("Payment service did not load"));
      }, 15000);
      script.onload = () => {
        window.clearTimeout(timer);
        resolve();
      };
      script.onerror = () => {
        window.clearTimeout(timer);
        script.remove();
        reject(new Error("Payment service could not load"));
      };
      document.head.appendChild(script);
    }).catch((error) => {
      loading = undefined;
      throw error;
    });
  }
  return loading;
}

async function request(input: Record<string, unknown>): Promise<CheckoutResult> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error("Sign in to continue");
  const response = await fetch(SUPABASE_URL + "/functions/v1/digital-checkout", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + data.session.access_token,
      apikey: SUPABASE_PUBLISHABLE_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
  const result: CheckoutResult = await response.json();
  if (!response.ok) throw new Error(result.error || "Payment request failed");
  return result;
}

export async function purchase(
  input: { action: "start"; product_id: string } | { action: "retry"; order_id: string },
  done: (message: string) => void,
) {
  const result = await request(input);
  if (result.paid) {
    done("Purchase already verified.");
    return;
  }
  if (!result.key_id || !result.amount || !result.currency || !result.razorpay_order_id) {
    throw new Error("Incomplete payment response");
  }
  await loadRazorpay();
  const Constructor = (window as RazorpayWindow).Razorpay;
  if (!Constructor) throw new Error("Payment service unavailable");
  let finished = false;
  const finish = (message: string) => {
    if (finished) return;
    finished = true;
    done(message);
  };
  const instance = new Constructor({
    key: result.key_id,
    amount: result.amount,
    currency: result.currency,
    order_id: result.razorpay_order_id,
    name: "Gullylabs Digital",
    description: "Digital product purchase",
    handler: async (response) => {
      try {
        await request({ action: "verify", order_id: result.order_id, ...response });
        finish("Payment verified. Your file is available in your library.");
      } catch {
        finish("Payment is not yet confirmed. Check your library before retrying.");
      }
    },
    modal: { ondismiss: () => finish("Checkout closed. You can retry from your library.") },
  });
  // Keep the modal usable for payment retries; dismissal returns to the library.
  instance.open();
}

export async function downloadPurchase(order: DigitalOrder) {
  if (order.status !== "paid") throw new Error("Purchase is not verified");
  const { data, error } = await supabase.storage
    .from("digital-files")
    .createSignedUrl(order.object_path, 60, { download: true });
  if (error || !data) throw new Error("Download unavailable");
  const link = document.createElement("a");
  link.href = data.signedUrl;
  link.rel = "noreferrer";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export type SellingMode = "physical" | "digital" | "hybrid";

export function useSellingMode() {
  return useQuery({
    queryKey: ["selling-mode"],
    queryFn: async (): Promise<SellingMode> => {
      const { data, error } = await supabase
        .from("digital_store_config")
        .select("selling_mode")
        .single();
      if (error) throw error;
      if (!["physical", "digital", "hybrid"].includes(data.selling_mode)) {
        throw new Error("Invalid store configuration");
      }
      return data.selling_mode as SellingMode;
    },
    refetchInterval: 15000,
  });
}
