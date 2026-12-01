import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";

type Product = Database["public"]["Tables"]["products"]["Row"];
type ProductInsert = Database["public"]["Tables"]["products"]["Insert"];
type Media = { url: string; alt: string };

const MAX_IMAGES = 8;
const MAX_BYTES = 5 * 1024 * 1024;
const mimeExtensions: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

function slugify(name: string) {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isHttpsUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function initialImages(product?: Product): Media[] {
  const images: Media[] = [];
  if (product?.image_url) images.push({ url: product.image_url, alt: product.name });
  if (Array.isArray(product?.images)) {
    for (const entry of product.images) {
      if (typeof entry === "string") images.push({ url: entry, alt: product.name });
      else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        if (typeof entry.url === "string") {
          images.push({
            url: entry.url,
            alt: typeof entry.alt === "string" ? entry.alt : product.name,
          });
        }
      }
    }
  }
  return images.filter((image, index) => images.findIndex((m) => m.url === image.url) === index);
}

function money(value: string, label: string) {
  if (!/^\d+(\.\d{1,2})?$/.test(value.trim())) {
    throw new Error(label + " must be a valid INR amount with at most two decimal places.");
  }
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount > 99999999.99) {
    throw new Error(label + " is out of range.");
  }
  return amount;
}

export function ProductEditor({ product, onClose }: { product?: Product; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(product?.name ?? "");
  const [slug, setSlug] = useState(product?.slug ?? "");
  const [manualSlug, setManualSlug] = useState(!!product);
  const [description, setDescription] = useState(product?.description ?? "");
  const [shortDescription, setShortDescription] = useState(product?.short_description ?? "");
  const [price, setPrice] = useState(product ? String(product.price) : "");
  const [mrp, setMrp] = useState(product?.mrp == null ? "" : String(product.mrp));
  const [stock, setStock] = useState(String(product?.stock ?? 0));
  const [category, setCategory] = useState(product?.category_id ?? "");
  const [supplier, setSupplier] = useState(product?.supplier_id ?? "");
  const [sku, setSku] = useState(product?.sku ?? "");
  const [images, setImages] = useState(() => initialImages(product));
  const [imageUrl, setImageUrl] = useState("");
  const [published, setPublished] = useState(product?.is_active ?? false);
  const [featured, setFeatured] = useState(product?.is_featured ?? false);
  const [uploading, setUploading] = useState(false);

  const categories = useQuery({
    queryKey: ["product-editor-categories"],
    queryFn: async () => {
      const { data, error } = await supabase.from("categories").select("id, name").order("name");
      if (error) throw error;
      return data;
    },
  });
  const suppliers = useQuery({
    queryKey: ["product-editor-suppliers"],
    queryFn: async () => {
      const { data, error } = await supabase.from("suppliers").select("id, name").order("name");
      if (error) throw error;
      return data;
    },
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!name.trim() || !slugify(slug))
        throw new Error("Product name and URL slug are required.");
      const sellingPrice = money(price, "Selling price");
      const listPrice = mrp.trim() ? money(mrp, "MRP") : null;
      if (sellingPrice <= 0) throw new Error("Selling price must be greater than zero.");
      if (listPrice !== null && listPrice < sellingPrice) {
        throw new Error("MRP cannot be lower than the selling price.");
      }
      const quantity = Number(stock);
      if (
        !stock.trim() ||
        !Number.isSafeInteger(quantity) ||
        quantity < 0 ||
        quantity > 2147483647
      ) {
        throw new Error("Enter a valid whole-number stock quantity.");
      }
      if (published && (!category || !images.length || !description.trim())) {
        throw new Error("Add a category, image and description before publishing.");
      }
      const payload: ProductInsert = {
        name: name.trim(),
        slug: slugify(slug),
        description: description.trim() || null,
        short_description: shortDescription.trim() || null,
        price: sellingPrice,
        mrp: listPrice,
        stock: quantity,
        category_id: category || null,
        supplier_id: supplier || null,
        sku: sku.trim() || null,
        image_url: images[0]?.url ?? null,
        images,
        is_active: published,
        is_featured: featured,
        currency: "INR",
      };
      const result = product
        ? await supabase.from("products").update(payload).eq("id", product.id).select("id").single()
        : await supabase
            .from("products")
            .insert({ ...payload, rating: 0, review_count: 0 })
            .select("id")
            .single();
      if (result.error) {
        if (result.error.code === "23505") throw new Error("This URL slug or SKU already exists.");
        throw result.error;
      }
      if (!result.data) throw new Error("No product was saved.");
    },
    onSuccess: async () => {
      await qc.invalidateQueries();
      toast.success(published ? "Product saved and published" : "Product saved as unpublished");
      onClose();
    },
    onError: (error: Error) => toast.error(error.message || "Could not save product"),
  });

  const busy = uploading || save.isPending;

  const upload = async (files: FileList | null) => {
    if (!files?.length || busy) return;
    if (images.length + files.length > MAX_IMAGES) {
      toast.error("Add up to 8 images.");
      return;
    }
    for (const file of Array.from(files)) {
      if (!mimeExtensions[file.type] || file.size > MAX_BYTES || file.size === 0) {
        toast.error("Use JPEG, PNG or WebP images up to 5 MB each.");
        return;
      }
    }
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const path = `catalog/${crypto.randomUUID()}.${mimeExtensions[file.type]}`;
        const bucket = supabase.storage.from("product-images");
        const { error } = await bucket.upload(path, file, {
          contentType: file.type,
          upsert: false,
        });
        if (error) throw error;
        const { data } = bucket.getPublicUrl(path);
        setImages((current) => [...current, { url: data.publicUrl, alt: name.trim() }]);
      }
    } catch {
      toast.error("An image upload failed. Check the images below and retry missing files.");
    } finally {
      setUploading(false);
    }
  };

  const addUrl = () => {
    const url = imageUrl.trim();
    if (!isHttpsUrl(url)) return toast.error("Enter a valid HTTPS image URL.");
    if (images.length >= MAX_IMAGES) return toast.error("Add up to 8 images.");
    if (images.some((image) => image.url === url)) return toast.error("Image already added.");
    setImages((current) => [...current, { url, alt: name.trim() }]);
    setImageUrl("");
  };

  return (
    <form
      className="space-y-6 rounded-3xl bg-white p-4 ring-1 ring-border sm:p-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) save.mutate();
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-display text-xl uppercase">
          {product ? "Edit product" : "Add product"}
        </h3>
        <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
      </div>
      <fieldset disabled={busy} className="space-y-6">
        <section className="space-y-3">
          <h4 className="font-semibold">1. Product details</h4>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="product-name">Product name *</Label>
              <Input
                id="product-name"
                required
                maxLength={160}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (!manualSlug) setSlug(slugify(e.target.value));
                }}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="product-slug">URL slug *</Label>
              <Input
                id="product-slug"
                required
                value={slug}
                onChange={(e) => {
                  setManualSlug(true);
                  setSlug(e.target.value);
                }}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="product-category">Category</Label>
              <select
                id="product-category"
                className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="">Choose category</option>
                {(categories.data ?? []).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="product-sku">SKU (optional)</Label>
              <Input id="product-sku" value={sku} onChange={(e) => setSku(e.target.value)} />
            </div>
          </div>
          {categories.isError && (
            <p className="text-sm text-destructive">Could not load categories.</p>
          )}
          <div className="space-y-1">
            <Label htmlFor="product-summary">Short description</Label>
            <Input
              id="product-summary"
              maxLength={200}
              value={shortDescription}
              onChange={(e) => setShortDescription(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="product-description">Full description</Label>
            <Textarea
              id="product-description"
              rows={4}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </section>
        <section className="space-y-3 border-t pt-4">
          <h4 className="font-semibold">2. Price and inventory</h4>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="product-price">Selling price (₹) *</Label>
              <Input
                id="product-price"
                inputMode="decimal"
                required
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="product-mrp">MRP (₹)</Label>
              <Input
                id="product-mrp"
                inputMode="decimal"
                value={mrp}
                onChange={(e) => setMrp(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="product-stock">Stock quantity *</Label>
              <Input
                id="product-stock"
                type="number"
                min={0}
                step={1}
                required
                value={stock}
                onChange={(e) => setStock(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="product-supplier">Supplier (optional)</Label>
            <select
              id="product-supplier"
              className="h-10 w-full rounded-md border bg-background px-3 text-sm"
              value={supplier}
              onChange={(e) => setSupplier(e.target.value)}
            >
              <option value="">Choose supplier</option>
              {(suppliers.data ?? []).map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            {suppliers.isError && (
              <p className="text-sm text-destructive">Could not load suppliers.</p>
            )}
          </div>
        </section>
        <section className="space-y-3 border-t pt-4">
          <h4 className="font-semibold">3. Product images</h4>
          <Label htmlFor="product-upload">Upload JPEG, PNG or WebP (5 MB each)</Label>
          <Input
            id="product-upload"
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => {
              void upload(e.target.files);
              e.target.value = "";
            }}
          />
          {uploading && <p className="text-sm text-muted-foreground">Uploading images…</p>}
          <div className="flex flex-wrap gap-2">
            <Input
              className="min-w-0 flex-1"
              placeholder="Or paste an HTTPS image URL"
              aria-label="Image URL"
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
            />
            <Button type="button" variant="outline" onClick={addUrl}>
              Add URL
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            The first image is the cover. Upload only public product photos you have rights to use.
          </p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {images.map((image, index) => (
              <div key={image.url} className="space-y-1 rounded-lg border p-2">
                <img
                  src={image.url}
                  alt={image.alt || name}
                  className="aspect-square w-full rounded object-cover"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  disabled={index === 0}
                  onClick={() =>
                    setImages((current) => [image, ...current.filter((m) => m.url !== image.url)])
                  }
                >
                  {index === 0 ? "Cover image" : "Make cover"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => setImages((current) => current.filter((m) => m.url !== image.url))}
                >
                  Remove
                </Button>
              </div>
            ))}
          </div>
        </section>
        <section className="space-y-3 border-t pt-4">
          <h4 className="font-semibold">4. Visibility</h4>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={published}
              onChange={(e) => setPublished(e.target.checked)}
            />
            Publish to storefront
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={featured}
              onChange={(e) => setFeatured(e.target.checked)}
            />
            Feature this product
          </label>
          <p className="text-xs text-muted-foreground">
            New products are unpublished by default. Do not enter confidential supplier information.
          </p>
        </section>
      </fieldset>
      <Button type="submit" disabled={busy} className="w-full sm:w-auto">
        {save.isPending ? "Saving…" : published ? "Save and publish" : "Save unpublished"}
      </Button>
    </form>
  );
}
