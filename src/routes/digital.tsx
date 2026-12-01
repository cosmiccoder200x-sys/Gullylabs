import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { z } from "zod";
import { toast } from "sonner";
import { Download, Layers3, ShieldCheck } from "lucide-react";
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
  if (item.isPending)
    return (
      <div
        role="status"
        aria-label="Loading product"
        className="mx-auto my-8 h-80 max-w-5xl animate-pulse rounded-3xl bg-muted"
      />
    );
  if (item.isError || !item.data) {
    return (
      <div className="mx-auto max-w-xl space-y-4 p-8">
        <h1 className="font-display text-2xl">Product unavailable</h1>
        <Button variant="outline" onClick={() => void item.refetch()}>
          Try again
        </Button>
        <Button asChild variant="ghost">
          <Link to="/digital">Back to catalogue</Link>
        </Button>
      </div>
    );
  }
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
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6 sm:py-12">
      <Link to="/digital">Back to digital catalogue</Link>
      <div className="grid gap-8 md:grid-cols-2">
        <div className="premium-surface grid aspect-[4/3] self-start place-items-center overflow-hidden bg-muted lg:sticky lg:top-24">
          {p.cover_url ? (
            <img src={p.cover_url} alt={p.title} className="h-full w-full object-contain" />
          ) : (
            <Layers3 className="size-16 text-muted-foreground" />
          )}
        </div>
        <div className="space-y-4">
          <p className="premium-eyebrow">{p.category}</p>
          <h1 className="font-display text-4xl">{p.title}</h1>
          <p className="text-2xl font-semibold">{rupees(p.price_paise)}</p>
          <p className="whitespace-pre-wrap">{p.description}</p>
          <section className="premium-surface space-y-3 p-5">
            <h2 className="font-display text-xl">Licence and delivery</h2>
            <p className="whitespace-pre-wrap text-sm">{p.license}</p>
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Download className="size-4 text-brand" /> Download after verified payment
            </p>
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <ShieldCheck className="size-4 text-brand" /> Private purchase library
            </p>
          </section>
          <p className="text-sm text-muted-foreground">Test payment only · no shipping or COD.</p>
          <div className="sticky bottom-0 z-30 grid gap-2 border-t bg-background/95 py-3 sm:static sm:border-0">
            {user ? (
              <Button disabled={busy} onClick={() => void pay()}>
                {busy ? "Opening checkout…" : "Buy now — " + rupees(p.price_paise)}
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
              <Link to="/account" hash="downloads">
                My downloads
              </Link>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
