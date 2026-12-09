import type { Metadata } from "next";
import { CatalogView } from "@/components/catalog/catalog-view";
import { pool } from "@/db/pool";
import { availableCounts, listProducts } from "@/db/queries/catalog";
import { getCurrentActor } from "@/lib/session";
import { isValidRange } from "@/rentals/rules";

export const metadata: Metadata = { title: "Rental equipment" };

// Default dates match the prototype so the demo is predictable.
const DEFAULT_RANGE = { start: "2026-12-22", end: "2026-12-23" };

/** The catalog is public. Availability is computed on the server for the dates in the URL. */
export default async function CatalogPage({ searchParams }: PageProps<"/catalog">) {
  const params = await searchParams;
  const range = {
    start: typeof params.start === "string" ? params.start : DEFAULT_RANGE.start,
    end: typeof params.end === "string" ? params.end : DEFAULT_RANGE.end,
  };
  const valid = isValidRange(range);
  const [products, availability, actor] = await Promise.all([
    listProducts(pool),
    valid ? availableCounts(pool, range.start, range.end) : null,
    getCurrentActor(),
  ]);

  return (
    <CatalogView
      products={products}
      availability={availability}
      range={range}
      defaultRange={DEFAULT_RANGE}
      requester={actor ? { role: actor.role, companyName: actor.companyName } : null}
    />
  );
}
