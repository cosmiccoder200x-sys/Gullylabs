export type SellingMode = "physical" | "digital" | "hybrid";

// A missing or unreachable configuration must never silently enable sales.
export function storeAvailability(mode: SellingMode | undefined, failed: boolean) {
  if (failed || !mode) {
    return { ready: false, digitalOnly: false, hybrid: false, blockCheckout: true };
  }
  return {
    ready: true,
    digitalOnly: mode === "digital",
    hybrid: mode === "hybrid",
    blockCheckout: mode === "digital",
  };
}
