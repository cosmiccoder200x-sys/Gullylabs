import { Link } from "@tanstack/react-router";
import { Heart, ShoppingBag, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatINR, discountPct } from "@/lib/format";
import { ProductTile } from "./ProductTile";
import { useAddToCart, useToggleWishlist } from "@/lib/cart";

export type ProductCardData = {
  id: string;
  name: string;
  slug: string;
  short_description?: string | null;
  price: number;
  mrp: number | null;
  image_url: string | null;
  rating: number;
  review_count: number;
  badge: string | null;
  stock: number;
  is_bestseller?: boolean;
  is_featured?: boolean;
};

export function ProductCardSkeleton() {
  return (
    <div className="premium-surface flex flex-col animate-pulse p-3">
      <div className="mb-4 aspect-[4/5] rounded-3xl bg-secondary" />
      <div className="h-3 w-16 bg-secondary rounded mb-1" />
      <div className="h-4 w-3/4 bg-secondary rounded mb-1" />
      <div className="h-3 w-1/2 bg-secondary rounded mb-2" />
      <div className="flex items-end justify-between">
        <div className="h-6 w-20 bg-secondary rounded" />
        <div className="h-9 w-9 bg-secondary rounded-full" />
      </div>
    </div>
  );
}

export function ProductCard({ product }: { product: ProductCardData }) {
  const addToCart = useAddToCart();
  const toggleWish = useToggleWishlist();
  const off = discountPct(product.price, product.mrp);

  return (
    <div className="premium-surface group relative flex min-w-0 flex-col p-2 sm:p-3">
      <Link
        to="/products/$slug"
        params={{ slug: product.slug }}
        className="relative mb-3 block aspect-square overflow-hidden rounded-xl bg-muted"
      >
        <div className="absolute inset-0 motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-105">
          <ProductTile name={product.name} imageUrl={product.image_url} />
        </div>
        {product.badge && (
          <span className="absolute left-2 top-2 rounded-full bg-card text-card-foreground px-3 py-1 text-[10px] font-bold uppercase tracking-widest shadow-sm">
            {product.badge}
          </span>
        )}
        {product.stock === 0 && (
          <span className="absolute bottom-2 left-2 rounded-full bg-destructive px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-destructive-foreground shadow-sm">
            Out of stock
          </span>
        )}
        {product.stock > 0 && product.stock <= 5 && (
          <span className="absolute bottom-4 left-4 rounded-full bg-amber-500 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-white shadow-sm">
            Only {product.stock} left
          </span>
        )}
      </Link>
      <button
        aria-label="Add to wishlist"
        onClick={(e) => {
          e.preventDefault();
          toggleWish.mutate({ product_id: product.id });
        }}
        className="absolute right-4 top-4 grid size-9 place-items-center rounded-full border bg-card text-brand shadow-sm transition hover:bg-brand-soft"
      >
        <Heart className="size-4" />
      </button>
      {product.review_count > 0 ? (
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <Star className="size-3 fill-offer text-offer" />
          <span className="font-semibold text-foreground">{product.rating.toFixed(1)}</span>
          <span>({product.review_count})</span>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No reviews yet</p>
      )}
      <Link
        to="/products/$slug"
        params={{ slug: product.slug }}
        className="mt-1 line-clamp-2 font-semibold hover:text-brand"
      >
        {product.name}
      </Link>
      {product.short_description && (
        <p className="mt-0.5 line-clamp-1 text-sm text-muted-foreground">
          {product.short_description}
        </p>
      )}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-3">
        <div className="flex flex-wrap items-baseline gap-1.5">
          <span className="font-display text-lg font-semibold tabular-nums">
            {formatINR(product.price)}
          </span>
          {product.mrp && product.mrp > product.price && (
            <span className="text-xs text-muted-foreground line-through">
              {formatINR(product.mrp)}
            </span>
          )}
          {off > 0 && <span className="text-xs font-bold text-success">{off}% OFF</span>}
        </div>
        <Button
          size="icon"
          variant="default"
          className="rounded-full bg-brand text-brand-foreground hover:bg-accent-cyan disabled:opacity-50"
          aria-label={product.stock === 0 ? "Out of stock" : "Add to cart"}
          onClick={() => addToCart.mutate({ product_id: product.id })}
          disabled={addToCart.isPending || product.stock === 0}
        >
          <ShoppingBag className="size-4" />
        </Button>
      </div>
    </div>
  );
}
