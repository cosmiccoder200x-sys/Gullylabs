import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, RefreshCw, FileText, Library } from "lucide-react";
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
  const [search, setSearch] = useState("");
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
  const filtered = (orders.data ?? []).filter((o) =>
    o.title.toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <div className="space-y-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl">My library</h1>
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
      <label className="block text-sm font-medium">
        Search your library
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search purchases"
          className="mt-2 block w-full max-w-sm rounded-xl border bg-card px-3 py-2"
        />
      </label>
      {orders.isPending && (
        <div role="status" aria-label="Loading purchases" className="space-y-3">
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-2xl bg-muted" />
          ))}
        </div>
      )}
      {orders.isError && (
        <div className="premium-surface space-y-3 p-6" role="alert">
          <p>Could not load purchases. The database may still need setup.</p>
          <Button variant="outline" onClick={() => void orders.refetch()}>
            Retry
          </Button>
        </div>
      )}
      {orders.isSuccess && !orders.data.length && (
        <div className="rounded-2xl border p-10 text-center text-muted-foreground">
          <Library className="mx-auto mb-3 size-9 text-brand" />
          Your library is empty. Purchased products will appear here.
        </div>
      )}
      <div className="space-y-3">
        {orders.isSuccess && !!orders.data.length && !filtered.length && (
          <p className="text-sm text-muted-foreground">No purchases match your search.</p>
        )}
        {filtered.map((o) => (
          <div
            key={o.id}
            className="premium-surface flex flex-wrap items-center justify-between gap-4 p-5"
          >
            <div className="min-w-0 flex-1">
              <FileText className="mb-2 size-5 text-brand" />
              <h2 className="text-lg font-semibold">{o.title}</h2>
              <p className="text-sm text-muted-foreground">
                {rupees(o.amount_paise)} · {o.status} · {o.mode}
              </p>
              {o.status === "paid" && (
                <p className="break-all text-xs text-muted-foreground">{o.filename}</p>
              )}
            </div>
            {o.status !== "refunded" && (
              <Button
                disabled={!!busy || mode.isError || mode.data !== o.mode}
                onClick={() => void act(o)}
              >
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
