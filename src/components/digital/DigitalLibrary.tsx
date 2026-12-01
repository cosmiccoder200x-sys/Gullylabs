import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth-store";
import { supabase } from "@/integrations/supabase/client";
import {
  downloadPurchase,
  purchase,
  rupees,
  useDigitalMode,
  type DigitalOrder,
} from "@/lib/digital";

export function DigitalLibrary() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const mode = useDigitalMode();
  const [busy, setBusy] = useState<string | null>(null);
  const orders = useQuery({
    queryKey: ["digital-orders", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("digital_orders")
        .select("*")
        .eq("user_id", user!.id)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
  const act = async (order: DigitalOrder) => {
    if (busy || order.mode !== mode.data) return;
    setBusy(order.id);
    try {
      if (order.status === "paid") {
        await downloadPurchase(order);
        setBusy(null);
      } else {
        await purchase({ action: "retry", order_id: order.id }, (message) => {
          toast.info(message);
          void qc.invalidateQueries({ queryKey: ["digital-orders"] });
          setBusy(null);
        });
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Request failed");
      setBusy(null);
    }
  };
  return (
    <div className="space-y-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl">My library</h1>
          <p className="mt-2 text-sm text-muted-foreground">{user?.email}</p>
        </div>
        <Button
          variant="outline"
          onClick={async () => {
            const { error } = await supabase.auth.signOut();
            if (error) toast.error(error.message);
            else window.location.assign("/");
          }}
        >
          Sign out
        </Button>
      </div>
      <div className="my-6 flex flex-wrap gap-3">
        <Button asChild variant="outline">
          <Link to="/digital">Explore digital products</Link>
        </Button>
        <Button variant="outline" onClick={() => void orders.refetch()}>
          <RefreshCw className="mr-2 size-4" /> Refresh payments
        </Button>
      </div>
      {orders.isPending && <p>Loading purchases…</p>}
      {orders.isError && <p className="text-destructive">Could not load purchases.</p>}
      {orders.isSuccess && !orders.data.length && (
        <div className="rounded-2xl border p-10 text-center text-muted-foreground">
          Your library is empty. Purchased products will appear here.
        </div>
      )}
      <div className="space-y-3">
        {(orders.data ?? []).map((o) => (
          <div
            key={o.id}
            className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card p-5"
          >
            <div>
              <h2 className="text-lg font-semibold">{o.title}</h2>
              <p className="text-sm text-muted-foreground">
                {rupees(o.amount_paise)} · {o.status} · {o.mode}
              </p>
              {o.status === "paid" && <p className="text-xs text-muted-foreground">{o.filename}</p>}
            </div>
            {o.status !== "refunded" && (
              <Button disabled={!!busy || mode.data !== o.mode} onClick={() => void act(o)}>
                {o.status === "paid" && <Download className="mr-2 size-4" />}
                {busy === o.id
                  ? "Please wait…"
                  : o.status === "paid"
                    ? "Download"
                    : "Retry payment"}
              </Button>
            )}
          </div>
        ))}
      </div>
      <p className="mt-6 text-xs text-muted-foreground">
        Downloads are authorized by your verified purchase. Links expire after 60 seconds.
      </p>
    </div>
  );
}
