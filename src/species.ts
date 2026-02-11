/**
 * Species mapping module.
 * Maps starter population SKUs to species names.
 */

export interface LineItem {
  sku: string | null;
  title: string;
}

/**
 * SKU -> Species mapping.
 * Only these SKUs qualify as starter populations.
 * Add new mappings here as needed.
 */
const SKU_TO_SPECIES: Record<string, string> = {
  startpop_oc: "osmia cornuta",
  startpop_ob: "osmia bicornis",
};

/**
 * Returns the species for a given SKU, or undefined if not a starter population.
 */
export function getSpeciesForSku(sku: string | null | undefined): string | undefined {
  if (!sku) return undefined;
  return SKU_TO_SPECIES[sku.toLowerCase()];
}

/**
 * Scans line items and returns the first matching species.
 * Returns undefined if no starter population SKU is found.
 */
export function matchFirstSpecies(lineItems: LineItem[]): string | undefined {
  for (const item of lineItems) {
    const species = getSpeciesForSku(item.sku);
    if (species) {
      return species;
    }
  }
  return undefined;
}

/**
 * Returns all configured SKUs (for debugging/logging).
 */
export function getConfiguredSkus(): string[] {
  return Object.keys(SKU_TO_SPECIES);
}
