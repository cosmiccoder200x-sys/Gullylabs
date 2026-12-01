import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Download, Layers3, ShieldCheck, Search } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { categories, rupees, useDigitalMode } from "@/lib/digital";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export function Marketplace() {
  const [category, setCategory] = useState("All");
  const [search, setSearch] = useState("");
  const mode = useDigitalMode();
  const catalog = useQuery({
    queryKey: ["digital-catalog"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("digital_products")
        .select("*")
        .eq("published", true)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
  const results = (catalog.data ?? []).filter(
    (p) =>
      (category === "All" || p.category === category) &&
      (p.title + " " + p.description).toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <div className="mx-auto max-w-7xl px-4 pb-12 pt-6 sm:px-6">
      <section className="premium-hero overflow-hidden rounded-3xl p-6 sm:p-14">
        <div className="mb-5 inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs text-muted-foreground">
          <Layers3 className="size-4" /> Gullylabs Digital
        </div>
        <h1 className="max-w-3xl font-display text-4xl leading-tight tracking-tight sm:text-6xl">
          Build better. <span className="text-brand">Learn faster.</span>
        </h1>
        <p className="mt-5 max-w-xl text-lg leading-relaxed text-muted-foreground">
          Practical digital resources for studying, building software and getting work done.
          Discover templates, guides and tools made to use.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Button asChild>
            <a href="#catalog">
              Explore products <ArrowUpRight className="ml-1 size-4" />
            </a>
          </Button>
          <Button asChild variant="outline">
            <Link to="/account" hash="downloads">
              My library
            </Link>
          </Button>
        </div>
      </section>
      {mode.data === "test" && (
        <div className="mt-5 rounded-xl border border-border p-3 text-sm text-muted-foreground">
          Digital payments are for testing only.
        </div>
      )}
      <div className="my-8 grid gap-4 text-sm sm:grid-cols-2">
        <div className="flex items-center gap-3 rounded-xl border p-4">
          <Download className="size-5 text-brand" />
          Access files after verified payment
        </div>
        <div className="flex items-center gap-3 rounded-xl border p-4">
          <ShieldCheck className="size-5 text-brand" />
          Private purchase library
        </div>
      </div>
      <section id="catalog" className="scroll-mt-24">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs uppercase tracking-widest text-muted-foreground">Marketplace</p>
            <h2 className="mt-1 font-display text-3xl">Explore resources</h2>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="absolute left-3 top-3 size-4 text-muted-foreground" />
            <Input
              className="pl-9"
              aria-label="Search products"
              placeholder="Search resources"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
        <div className="mb-6 flex flex-wrap gap-2">
          {["All", ...categories].map((c) => (
            <Button
              key={c}
              size="sm"
              aria-pressed={c === category}
              variant={c === category ? "default" : "outline"}
              onClick={() => setCategory(c)}
            >
              {c}
            </Button>
          ))}
        </div>
        {catalog.isPending && (
          <div
            role="status"
            aria-label="Loading catalogue"
            className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3"
          >
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="premium-surface animate-pulse p-4">
                <div className="aspect-[16/10] rounded-xl bg-muted" />
                <div className="mt-4 h-4 w-3/4 rounded bg-muted" />
                <div className="mt-3 h-3 w-1/3 rounded bg-muted" />
              </div>
            ))}
          </div>
        )}
        {catalog.isError && (
          <div className="premium-surface space-y-3 p-6" role="alert">
            <p>Catalogue unavailable.</p>
            <Button variant="outline" onClick={() => void catalog.refetch()}>
              Try again
            </Button>
          </div>
        )}
        {catalog.isSuccess && !results.length && (
          <div className="rounded-2xl border p-12 text-center text-muted-foreground">
            No published products match. Check back for new resources.
          </div>
        )}
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {results.map((p) => (
            <Link
              key={p.id}
              to="/digital"
              search={{ product: p.slug }}
              className="premium-surface group overflow-hidden motion-safe:transition hover:border-brand/40"
            >
              <div className="grid aspect-[16/10] place-items-center overflow-hidden bg-muted">
                {p.cover_url ? (
                  <img
                    src={p.cover_url}
                    alt={p.title}
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <Layers3 className="size-14 text-muted-foreground" />
                )}
              </div>
              <div className="space-y-3 p-5">
                <p className="text-xs uppercase tracking-widest text-brand">{p.category}</p>
                <h3 className="font-display text-xl">{p.title}</h3>
                <p className="line-clamp-2 text-sm text-muted-foreground">{p.description}</p>
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{rupees(p.price_paise)}</span>
                  <ArrowUpRight className="size-5 text-muted-foreground group-hover:text-brand" />
                </div>
              </div>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
