import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useSellingMode, type SellingMode } from "@/lib/digital";
import { Button } from "@/components/ui/button";

export function StoreMode() {
  const mode = useSellingMode();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<SellingMode | null>(null);
  const [busy, setBusy] = useState(false);
  const value = selected ?? mode.data;
  const ready = !mode.isError && !!mode.data;
  const save = async () => {
    if (!value || busy || !ready) return;
    setBusy(true);
    try {
      const { data, error } = await supabase
        .from("digital_store_config")
        .update({ selling_mode: value })
        .eq("id", true)
        .select("selling_mode")
        .single();
      if (error || data?.selling_mode !== value)
        throw new Error(error?.message || "Mode not saved");
      await qc.invalidateQueries();
      setSelected(null);
      toast.success("Store mode updated");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Mode update failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="mb-6 space-y-4 rounded-2xl border bg-card p-5">
      <h2 className="font-display text-xl font-semibold">Store selling mode</h2>
      <p className="text-sm text-muted-foreground">
        Change new sales without deleting products, cancelling orders or revoking prior downloads.
      </p>
      {mode.isError && (
        <p className="text-destructive">
          Database setup is incomplete or unavailable. The mode switch is disabled until it is
          ready.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        {(["digital", "physical", "hybrid"] as const).map((option) => (
          <label key={option} className="flex items-start gap-2 rounded-xl border p-3">
            <input
              type="radio"
              name="selling-mode"
              checked={value === option}
              disabled={busy || !ready}
              onChange={() => setSelected(option)}
            />
            <span>
              <span className="block font-medium capitalize">{option}</span>
              <span className="text-xs text-muted-foreground">
                {option === "digital"
                  ? "Downloads only"
                  : option === "physical"
                    ? "Shipping and physical products"
                    : "Both catalogues, separate checkouts"}
              </span>
            </span>
          </label>
        ))}
      </div>
      <Button disabled={busy || !ready || value === mode.data} onClick={() => void save()}>
        {busy ? "Saving…" : "Save selling mode"}
      </Button>
      <p className="text-xs text-muted-foreground">
        Digital payments remain in test mode until the separate launch checks are completed.
      </p>
    </section>
  );
}
