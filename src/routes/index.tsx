import { ArrowRight, Layers3, Package, ShieldCheck, Sparkles } from "lucide-react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { ProductGrid } from "@/components/product/ProductGrid";
import { type ProductCardData } from "@/components/product/ProductCard";
import { SectionHeader } from "@/components/common/SectionHeader";
import { Button } from "@/components/ui/button";
import { useSellingMode } from "@/lib/digital";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Gullylabs — Everyday essentials and digital resources" },
      { name: "description", content: "Explore the Gullylabs product collection." },
    ],
  }),
  component: Index,
});

const productCols =
  "id, name, slug, short_description, price, mrp, image_url, rating, review_count, badge, stock, is_bestseller, is_featured";

function Index() {
  const mode = useSellingMode();
  const featured = useQuery({
    queryKey: ["home-featured"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("products")
        .select(productCols)
        .eq("is_featured", true)
        .eq("is_active", true)
        .order("rating", { ascending: false })
        .limit(6);
      if (error) throw error;
      return (data ?? []) as ProductCardData[];
    },
  });
  const bestsellers = useQuery({
    queryKey: ["home-bestsellers"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("products")
        .select(productCols)
        .eq("is_bestseller", true)
        .eq("is_active", true)
        .order("review_count", { ascending: false })
        .limit(8);
      if (error) throw error;
      return (data ?? []) as ProductCardData[];
    },
  });
  const categories = useQuery({
    queryKey: ["categories"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("categories")
        .select("name, slug")
        .eq("is_active", true)
        .order("sort_order");
      if (error) throw error;
      return data ?? [];
    },
  });

  return (
    <div className="mx-auto max-w-7xl space-y-12 px-4 pb-16 pt-6 sm:space-y-16 sm:px-6">
      <section className="premium-hero grid items-center gap-8 rounded-3xl p-6 sm:p-10 lg:grid-cols-2 lg:p-14">
        <div className="space-y-5">
          <p className="premium-eyebrow">The Gullylabs collection</p>
          <h1 className="font-display text-4xl font-bold tracking-tight sm:text-6xl">
            Upgrade the everyday.
            <span className="block text-brand">Live smarter.</span>
          </h1>
          <p className="max-w-md text-lg text-muted-foreground">
            Discover useful home, workspace and lifestyle essentials in one place.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button asChild size="lg" className="rounded-full">
              <Link to="/products">
                Explore products <ArrowRight className="ml-2 size-4" />
              </Link>
            </Button>
            {mode.data === "hybrid" && !mode.isError && (
              <Button asChild size="lg" variant="outline" className="rounded-full">
                <Link to="/digital">Digital collection</Link>
              </Button>
            )}
          </div>
        </div>
        <img
          src="/assets/hero-cooler.jpg"
          alt="Home gadget collection"
          className="aspect-[4/3] w-full rounded-2xl object-cover"
          loading="eager"
          fetchPriority="high"
        />
      </section>
      <section aria-label="Shopping information" className="grid gap-3 sm:grid-cols-3">
        {[
          { icon: Package, title: "Delivery information", to: "/shipping" },
          { icon: ShieldCheck, title: "Purchase policies", to: "/returns" },
          { icon: Layers3, title: "Help and support", to: "/contact" },
        ].map((item) => (
          <Link key={item.to} to={item.to} className="premium-surface flex items-center gap-3 p-4">
            <item.icon className="size-5 text-brand" />
            <span className="font-medium">{item.title}</span>
            <ArrowRight className="ml-auto size-4 text-muted-foreground" />
          </Link>
        ))}
      </section>
      <section aria-labelledby="collections-heading">
        <p className="premium-eyebrow">Find your essentials</p>
        <h2 id="collections-heading" className="mt-2 font-display text-3xl">
          Explore by category
        </h2>
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {categories.isPending &&
            Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="h-24 animate-pulse rounded-2xl bg-muted" />
            ))}
          {(categories.data ?? []).map((cat) => (
            <Link
              key={cat.slug}
              to="/products"
              search={{ category: cat.slug }}
              className="premium-surface flex min-h-24 flex-col justify-between gap-3 p-4 hover:border-brand/40"
            >
              <Sparkles className="size-5 text-brand" />
              <span className="flex items-center justify-between gap-2 font-medium">
                {cat.name}
                <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
              </span>
            </Link>
          ))}
        </div>
        {categories.isError && (
          <Button variant="outline" onClick={() => void categories.refetch()}>
            Retry categories
          </Button>
        )}
        {categories.isSuccess && !categories.data.length && (
          <p className="text-sm text-muted-foreground">No categories available yet.</p>
        )}
      </section>
      <section>
        <SectionHeader title="Featured collection" subtitle="Explore selected products" />
        <ProductGrid
          products={featured.data}
          loading={featured.isPending}
          error={featured.isError}
          onRetry={() => void featured.refetch()}
          emptyMessage="No featured products yet"
        />
      </section>
      <section>
        <SectionHeader title="Bestsellers" subtitle="Discover the bestseller collection" />
        <ProductGrid
          products={bestsellers.data}
          loading={bestsellers.isPending}
          error={bestsellers.isError}
          onRetry={() => void bestsellers.refetch()}
          emptyMessage="No bestsellers yet"
        />
      </section>
      <section className="premium-surface flex flex-wrap items-center justify-between gap-5 p-6">
        <div>
          <h2 className="font-display text-xl">Need help choosing?</h2>
          <p className="text-sm text-muted-foreground">Find answers about orders and products.</p>
        </div>
        <Button asChild variant="outline">
          <Link to="/faq">Frequently asked questions</Link>
        </Button>
      </section>
    </div>
  );
}
