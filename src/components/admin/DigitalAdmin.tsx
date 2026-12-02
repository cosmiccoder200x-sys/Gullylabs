import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { categories, rupees, useDigitalMode, type DigitalProduct } from "@/lib/digital";

export function DigitalAdmin({ userId }: { userId: string }) {
  const mode = useDigitalMode();
  const [editing, setEditing] = useState<DigitalProduct | "new" | null>(null);
  const products = useQuery({
    queryKey: ["digital-admin-products", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("digital_products")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
  const orders = useQuery({
    queryKey: ["digital-admin-orders", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("digital_orders")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return data;
    },
  });
  const paid = (orders.data ?? []).filter((o) => o.status === "paid" && o.mode === mode.data);
  return (
    <div className="space-y-8 py-6">
      <div>
        <h1 className="font-display text-4xl">Digital products</h1>
        <p className="mt-2 text-muted-foreground">Manage digital products and purchases.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border p-4">
          <p className="text-sm text-muted-foreground">Products</p>
          <p className="text-2xl">{products.data?.length ?? "—"}</p>
        </div>
        <div className="rounded-xl border p-4">
          <p className="text-sm text-muted-foreground">Paid · recent 100</p>
          <p className="text-2xl">{paid.length}</p>
        </div>
        <div className="rounded-xl border p-4">
          <p className="text-sm text-muted-foreground">Gross captured · recent 100</p>
          <p className="text-2xl">{rupees(paid.reduce((sum, o) => sum + o.amount_paise, 0))}</p>
        </div>
      </div>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-2xl">Products</h2>
        <Button disabled={!!editing} onClick={() => setEditing("new")}>
          Add product
        </Button>
      </div>
      {editing && (
        <Editor
          key={editing === "new" ? "new" : editing.id}
          product={editing === "new" ? undefined : editing}
          close={() => setEditing(null)}
        />
      )}
      {products.isError && <p className="text-destructive">Unable to load products.</p>}
      {(products.data ?? []).map((p) => (
        <div
          key={p.id}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
        >
          <div>
            <h3 className="font-medium">{p.title}</h3>
            <p className="text-sm text-muted-foreground">
              {rupees(p.price_paise)} · {p.published ? "Published" : "Draft"}
            </p>
          </div>
          <Button variant="outline" disabled={!!editing} onClick={() => setEditing(p)}>
            Edit
          </Button>
        </div>
      ))}
      <h2 className="font-display text-2xl">Recent purchases</h2>
      {orders.isError && <p className="text-destructive">Unable to load purchases.</p>}
      {(orders.data ?? []).map((o) => (
        <div key={o.id} className="rounded-xl border p-4">
          <p className="font-medium">{o.title}</p>
          <p className="text-sm text-muted-foreground">
            {rupees(o.amount_paise)} · {o.status} · {o.mode}
          </p>
          <p className="break-all text-xs text-muted-foreground">Order {o.id}</p>
        </div>
      ))}
    </div>
  );
}

function Editor({ product, close }: { product?: DigitalProduct; close: () => void }) {
  const qc = useQueryClient();
  const [id, setId] = useState(product?.id);
  const [title, setTitle] = useState(product?.title ?? "");
  const [slug, setSlug] = useState(product?.slug ?? "");
  const [description, setDescription] = useState(product?.description ?? "");
  const [category, setCategory] = useState(product?.category ?? "Templates");
  const [price, setPrice] = useState(product ? String(product.price_paise / 100) : "");
  const [license, setLicense] = useState(product?.license ?? "Personal use");
  const [cover, setCover] = useState(product?.cover_url ?? "");
  const [coverFile, setCoverFile] = useState<File>();
  const [file, setFile] = useState<File>();
  const [published, setPublished] = useState(product?.published ?? false);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const asset = useQuery({
    queryKey: ["digital-asset", id],
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("digital_assets")
        .select("*")
        .eq("product_id", id!)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setSaveError(null);
    try {
      if (!title.trim() || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug))
        throw new Error("Enter a title and valid slug");
      if (!/^\d+(\.\d{1,2})?$/.test(price)) throw new Error("Enter a valid INR price");
      const amount = Math.round(Number(price) * 100);
      if (!Number.isSafeInteger(amount) || amount < 100 || amount > 100000000)
        throw new Error("Price is out of range");
      if (published && (!description.trim() || !license.trim()))
        throw new Error("Add a description and licence before publishing");
      let coverUrl = cover.trim() || null;
      if (coverUrl && !/^https:\/\//.test(coverUrl)) throw new Error("Cover must be an HTTPS URL");
      if (coverFile) {
        const extensions: Record<string, string> = {
          "image/jpeg": "jpg",
          "image/png": "png",
          "image/webp": "webp",
        };
        const ext = extensions[coverFile.type];
        if (!ext || coverFile.size > 5 * 1024 * 1024)
          throw new Error("Use JPEG, PNG or WebP up to 5 MB");
        const path = "digital-covers/" + crypto.randomUUID() + "." + ext;
        const bucket = supabase.storage.from("product-images");
        const { error } = await bucket.upload(path, coverFile, { upsert: false });
        if (error) throw error;
        coverUrl = bucket.getPublicUrl(path).data.publicUrl;
        setCover(coverUrl);
        setCoverFile(undefined);
      }
      const payload = {
        title: title.trim(),
        slug,
        description: description.trim(),
        category,
        price_paise: amount,
        license: license.trim(),
        cover_url: coverUrl,
        published: false,
      };
      const saved = id
        ? await supabase.from("digital_products").update(payload).eq("id", id).select("id").single()
        : await supabase.from("digital_products").insert(payload).select("id").single();
      if (saved.error || !saved.data)
        throw new Error(saved.error?.message || "Product save failed");
      const productId = saved.data.id;
      setId(productId);
      if (file) {
        const extension = file.name.split(".").pop()?.toLowerCase();
        if (
          !extension ||
          !["pdf", "zip", "xlsx", "csv", "docx", "pptx", "txt", "md"].includes(extension) ||
          !file.size ||
          file.size > 50 * 1024 * 1024
        ) {
          throw new Error("Upload a supported file up to 50 MB");
        }
        const objectPath = productId + "/" + crypto.randomUUID() + "." + extension;
        // A File uses multipart upload with its original MIME type. Send raw bytes
        // so the private bucket consistently receives application/octet-stream.
        const bytes = await file.arrayBuffer();
        const upload = await supabase.storage.from("digital-files").upload(objectPath, bytes, {
          upsert: false,
          contentType: "application/octet-stream",
        });
        if (upload.error) throw new Error("File upload failed: " + upload.error.message);
        const attach = await supabase.from("digital_assets").upsert({
          product_id: productId,
          object_path: objectPath,
          filename: file.name.slice(0, 200),
        });
        if (attach.error) throw new Error("File attachment failed: " + attach.error.message);
        setFile(undefined);
      }
      if (published) {
        const attached = await supabase
          .from("digital_assets")
          .select("product_id")
          .eq("product_id", productId)
          .maybeSingle();
        if (attached.error || !attached.data)
          throw new Error("Attach a private file before publishing");
        const updated = await supabase
          .from("digital_products")
          .update({ published: true })
          .eq("id", productId)
          .select("id")
          .single();
        if (updated.error || !updated.data)
          throw new Error(updated.error?.message || "Publish failed; product remains a draft");
      }
      toast.success(published ? "Product published" : "Draft saved");
      close();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Save failed. Review the draft and retry.";
      setSaveError(message);
      toast.error(message);
    } finally {
      setBusy(false);
      void qc.invalidateQueries();
    }
  };
  return (
    <form
      className="space-y-4 rounded-2xl border bg-card p-5"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h3 className="font-display text-xl">
        {product ? "Edit product" : "Create digital product"}
      </h3>
      {saveError && (
        <p
          role="alert"
          data-testid="digital-save-error"
          className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive"
        >
          {saveError}
        </p>
      )}
      <fieldset disabled={busy} className="space-y-4">
        <Label htmlFor="title">Product title</Label>
        <Input
          id="title"
          required
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            if (!product)
              setSlug(
                e.target.value
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, "-")
                  .replace(/^-+|-+$/g, ""),
              );
          }}
        />
        <Label htmlFor="slug">URL slug</Label>
        <Input id="slug" required value={slug} onChange={(e) => setSlug(e.target.value)} />
        <Label htmlFor="description">Description and included contents</Label>
        <Textarea
          id="description"
          rows={5}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="category">Category</Label>
            <select
              id="category"
              className="w-full rounded-md border bg-background p-2"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="price">Price (₹)</Label>
            <Input
              id="price"
              required
              inputMode="decimal"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
          </div>
        </div>
        <Label htmlFor="license">Licence terms</Label>
        <Textarea id="license" value={license} onChange={(e) => setLicense(e.target.value)} />
        <Label htmlFor="cover">Public cover URL (optional)</Label>
        <Input id="cover" value={cover} onChange={(e) => setCover(e.target.value)} />
        <Label htmlFor="cover-file">Or upload a cover image</Label>
        <Input
          id="cover-file"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => setCoverFile(e.target.files?.[0])}
        />
        {cover && (
          <img src={cover} alt="Cover preview" className="max-h-36 rounded-lg object-contain" />
        )}
        <Label htmlFor="file">Private downloadable file</Label>
        <Input
          id="file"
          type="file"
          accept=".pdf,.zip,.xlsx,.csv,.docx,.pptx,.txt,.md"
          onChange={(e) => setFile(e.target.files?.[0])}
        />
        <p className="text-xs text-muted-foreground">
          {asset.data
            ? "Current file: " + asset.data.filename
            : "PDF, ZIP, spreadsheets or documents up to 50 MB."}{" "}
          Prior purchases retain their original file.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={published}
            onChange={(e) => setPublished(e.target.checked)}
          />{" "}
          Publish product
        </label>
        <p className="text-xs text-muted-foreground">
          Upload only files and images you have permission to distribute. Saving starts as a draft;
          a failed upload will not publish.
        </p>
      </fieldset>
      <div className="flex gap-3">
        <Button disabled={busy} type="submit">
          {busy ? "Saving…" : published ? "Save and publish" : "Save draft"}
        </Button>
        <Button disabled={busy} type="button" variant="outline" onClick={close}>
          Close
        </Button>
      </div>
    </form>
  );
}
