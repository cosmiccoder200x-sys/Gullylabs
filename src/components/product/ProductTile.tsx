import { cn } from "@/lib/utils";

export function ProductTile({
  name,
  imageUrl,
  className,
}: {
  name: string;
  imageUrl?: string | null;
  className?: string;
}) {
  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt={name}
        loading="lazy"
        className={cn("h-full w-full object-cover", className)}
      />
    );
  }
  const initials = name
    .split(" ")
    .slice(0, 2)
    .map((w) => w[0])
    .join("");
  return (
    <div
      className={cn(
        "flex h-full w-full flex-col items-center justify-center gap-2 bg-brand-soft",
        className,
      )}
    >
      <span className="font-display text-3xl font-semibold text-brand/60">{initials}</span>
      <span className="text-xs text-muted-foreground">Image unavailable</span>
    </div>
  );
}
