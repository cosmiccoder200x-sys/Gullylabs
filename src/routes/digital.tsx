import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { z } from "zod";
import { toast } from "sonner";
import { Marketplace } from "@/components/digital/Marketplace";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth-store";
import { purchase, rupees, useSellingMode } from "@/lib/digital";

export const Route = createFileRoute("/digital")({
  validateSearch: z.object({ product: z.string().optional() }),
  component: DigitalPage,
});

function DigitalPage() {
  const mode = useSellingMode();
  const { product } = Route.useSearch();
  if (!mode.data) return <p className="p-8">Loading store configuration…</p>;
  if (mode.data === "physical") {
    return (
      <div className="p-8">
        Digital sales are currently paused. <Link to="/account">View prior purchases</Link>
      </div>
    );
  }
  return product ? <DigitalDetail key={product} slug={product} /> : <Marketplace />;
}

function DigitalDetail({ slug }: { slug: string }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const item = useQuery({
    queryKey: ["digital-product", slug],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("digital_products")
        .select("*")
        .eq("slug", slug)
        .eq("published", true)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  if (item.isPending) return <p className="p-8">Loading product…</p>;
  if (item.isError || !item.data) return <p className="p-8">Product unavailable.</p>;
  const p = item.data;
  const pay = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await purchase({ action: "start", product_id: p.id }, (message) => {
        toast.info(message);
        void qc.invalidateQueries({ queryKey: ["digital-orders"] });
        lock.current = false;
        setBusy(false);
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Payment unavailable");
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="mx-auto max-w-5xl space-y-6 px-5 py-12">
      <Link to="/digital">Back to digital catalogue</Link>
      <div className="grid gap-8 md:grid-cols-2">
        {p.cover_url && <img src={p.cover_url} alt={p.title} className="w-full rounded-2xl" />}
        <div className="space-y-4">
          <p className="text-sm text-brand">{p.category}</p>
          <h1 className="font-display text-4xl">{p.title}</h1>
          <p className="text-2xl font-semibold">{rupees(p.price_paise)}</p>
          <p className="whitespace-pre-wrap">{p.description}</p>
          <p className="whitespace-pre-wrap text-sm">Licence: {p.license}</p>
          <p className="text-sm text-muted-foreground">Test payment only · no shipping or COD.</p>
          {user ? (
            <Button disabled={busy} onClick={() => void pay()}>
              {busy ? "Opening checkout…" : "Buy with Razorpay"}
            </Button>
          ) : (
            <Button asChild>
              <Link
                to="/auth"
                search={{ redirect: "/digital?product=" + encodeURIComponent(slug) }}
              >
                Sign in to buy
              </Link>
            </Button>
          )}
          <Button asChild variant="outline">
            <Link to="/account">My downloads</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
