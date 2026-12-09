"use client";

import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Badge, Button, EmptyState, LinkButton } from "@/components/ui";
import { formatRate } from "@/lib/format";
import { isValidRange, type DateRange, type Role } from "@/rentals/rules";
import type { Product } from "@/rentals/types";
import { QuoteDialog, type Requester } from "./quote-dialog";
import { useQuoteDraft } from "./quote-draft";

type Sort = "featured" | "low" | "high" | "name";

export function CatalogView({
  products,
  availability,
  range,
  defaultRange,
  requester,
}: {
  products: Product[];
  /** Units available per product for `range`, or null when the dates are invalid. */
  availability: Record<string, number> | null;
  range: DateRange;
  defaultRange: DateRange;
  requester: { role: Role; companyName: string | null } | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const query = searchParams.get("q") ?? "";
  const [category, setCategory] = useState("All equipment");
  const [sort, setSort] = useState<Sort>("featured");
  const [availableOnly, setAvailableOnly] = useState(false);
  const [dates, setDates] = useState(range);
  const [loadingDates, startDatesTransition] = useTransition();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [toast, setToast] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const quote = useQuoteDraft();

  const datesValid = isValidRange(dates);
  // Show availability only once the server has computed it for the dates on screen.
  const current = datesValid && dates.start === range.start && dates.end === range.end ? availability : null;

  function announce(message: string) {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 3800);
  }
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  /** Dates live in the URL, so the server recomputes availability for them. */
  function changeDates(next: DateRange) {
    setDates(next);
    if (!isValidRange(next)) return;
    const params = new URLSearchParams(window.location.search);
    params.set("start", next.start);
    params.set("end", next.end);
    startDatesTransition(() => router.replace(`/catalog?${params}`, { scroll: false }));
  }

  function clearFilters() {
    setCategory("All equipment");
    setSort("featured");
    setAvailableOnly(false);
    const search = document.getElementById("search") as HTMLInputElement | null;
    if (search) search.value = "";
    setDates(defaultRange);
    startDatesTransition(() => router.replace("/catalog", { scroll: false }));
  }

  const units = (productId: string) => current?.[productId] ?? 0;
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const visible = products
    .filter((product) => {
      const text = [product.name, product.category, product.spec].join(" ").toLowerCase();
      return (
        (category === "All equipment" || category === product.category) &&
        terms.every((term) => text.includes(term)) &&
        (!availableOnly || !current || units(product.id) > 0)
      );
    })
    .sort((left, right) => {
      if (sort === "low") return left.dailyRateCents - right.dailyRateCents;
      if (sort === "high") return right.dailyRateCents - left.dailyRateCents;
      if (sort === "name") return left.name.localeCompare(right.name);
      return 0;
    });
  const categories = ["All equipment", ...new Set(products.map((product) => product.category))];

  function addToQuote(product: Product, button: HTMLButtonElement) {
    if (units(product.id) <= (quote.draft[product.id] ?? 0)) return;
    quote.add(product.id);
    announce(`${product.name} added to your quote.`);
    requestAnimationFrame(() => {
      if (button.disabled) document.getElementById("review-quote")?.focus({ preventScroll: true });
    });
  }

  const quoteRequester: Requester = !requester
    ? { kind: "signed-out" }
    : requester.role === "customer"
      ? { kind: "customer", companyName: requester.companyName ?? "" }
      : { kind: "staff" };

  return (
    <>
      <div className="border-b border-line bg-white">
        <nav aria-label="Equipment categories" className="shell flex gap-[18px] overflow-auto md:gap-[27px]">
          {categories.map((label) => (
            <button
              key={label}
              type="button"
              aria-pressed={label === category}
              onClick={() => setCategory(label)}
              className="whitespace-nowrap border-0 border-b-[3px] border-transparent bg-transparent px-0.5 pb-3 pt-[15px] font-[680] text-muted aria-pressed:border-cobalt aria-pressed:text-cobalt"
            >
              {label}
            </button>
          ))}
        </nav>
      </div>

      <main id="main" tabIndex={-1} className="shell pb-[70px] pt-6 md:pt-[38px]">
        <div className="mb-[29px] flex items-start justify-between gap-[18px] xs:items-center">
          <div>
            <h1 className="text-[clamp(2rem,4.5vw,3rem)] font-bold leading-[1.08] tracking-[-.05em]">Rental equipment</h1>
            <p className="mt-[9px] text-sm text-muted xs:text-base">Production gear for your next shoot, stream, or event.</p>
          </div>
          <Button id="review-quote" variant="primary" className="whitespace-nowrap px-[9px] xs:px-[15px]" onClick={() => setDialogOpen(true)}>
            Review quote <span className="min-w-[23px] rounded-full bg-white/[.165] px-2 py-0.5">{quote.count}</span>
          </Button>
        </div>

        <div className="grid grid-cols-1 items-start gap-[15px] md:grid-cols-[234px_minmax(0,1fr)] md:gap-6">
          <aside aria-label="Catalog filters" className="rounded-[11px] border border-line bg-white p-[13px] md:p-[18px]">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[1.04rem] font-bold">Filters</h2>
              <LinkButton onClick={clearFilters}>Clear filters</LinkButton>
            </div>
            <fieldset className="mb-4 mt-[19px] grid grid-cols-2 gap-[9px] border-0 border-t border-line p-0 md:block">
              <legend className="pr-[9px] text-[.9rem] font-bold">Rental dates</legend>
              <label className="mt-[7px] block text-sm text-muted md:mt-3">
                Start date
                <input
                  type="date"
                  required
                  value={dates.start}
                  onChange={(event) => changeDates({ ...dates, start: event.target.value })}
                  className="field mt-1 block w-full"
                />
              </label>
              <label className="mt-[7px] block text-sm text-muted md:mt-3">
                End date
                <input
                  type="date"
                  required
                  value={dates.end}
                  onChange={(event) => changeDates({ ...dates, end: event.target.value })}
                  className="field mt-1 block w-full"
                />
              </label>
              {!datesValid && <p className="col-span-full mt-2 text-sm text-error">Choose a start and end date in order.</p>}
            </fieldset>
            <label className="flex items-center gap-2 border-t border-line pt-[15px] text-sm font-[650]">
              <input
                type="checkbox"
                checked={availableOnly}
                onChange={(event) => setAvailableOnly(event.target.checked)}
                className="size-[17px] accent-cobalt"
              />
              Available for my dates
            </label>
          </aside>

          <div>
            <div className="mb-3.5 flex min-h-[38px] items-center justify-between gap-3 text-muted">
              <p aria-live="polite" className="text-[.92rem]">
                {visible.length} {visible.length === 1 ? "item" : "items"}
                {loadingDates && " · checking availability…"}
              </p>
              <label className="flex items-center gap-[9px] whitespace-nowrap text-sm">
                Sort by
                <select value={sort} onChange={(event) => setSort(event.target.value as Sort)} className="field">
                  <option value="featured">Featured</option>
                  <option value="low">Daily rate: low to high</option>
                  <option value="high">Daily rate: high to low</option>
                  <option value="name">Equipment name</option>
                </select>
              </label>
            </div>
            <div className="grid grid-cols-1 gap-[15px] xs:grid-cols-2 lg:grid-cols-3">
              {visible.length === 0 && <EmptyState>No equipment matches. Try a different search or clear the filters.</EmptyState>}
              {visible.map((product) => {
                const count = units(product.id);
                const inQuote = quote.draft[product.id] ?? 0;
                const canAdd = count > inQuote;
                const status = !current ? "Choose rental dates" : count ? `${count} available` : "Unavailable for these dates";
                const buttonText = canAdd ? "Add to quote" : inQuote && count ? "In your quote" : "Unavailable";
                return (
                  <article key={product.id} className="flex flex-col overflow-hidden rounded-[11px] border border-line bg-white">
                    <div className="relative aspect-[1.43] border-b border-line bg-[#eef0f3]">
                      <Image src={product.imagePath} alt="" fill sizes="(min-width: 1051px) 340px, (min-width: 411px) 50vw, 100vw" className="object-fill" />
                    </div>
                    <div className="flex flex-1 flex-col items-start p-[15px]">
                      <h3 className="text-[1.06rem] font-bold leading-[1.25]">{product.name}</h3>
                      <p className="mb-[13px] mt-[5px] text-sm text-muted">{product.spec}</p>
                      <Badge tone={current && count ? "good" : "bad"}>{status}</Badge>
                      <p className="my-3 text-[1.37rem] font-extrabold tracking-[-.035em]">
                        {formatRate(product.dailyRateCents)}{" "}
                        <span className="text-sm font-medium tracking-normal text-muted">/ day</span>
                      </p>
                      <Button
                        data-add={product.id}
                        aria-label={`${buttonText}: ${product.name}`}
                        disabled={!canAdd}
                        onClick={(event) => addToQuote(product, event.currentTarget)}
                        className="mt-auto w-full"
                      >
                        {buttonText}
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </div>
      </main>

      <QuoteDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        products={products}
        quote={quote}
        range={datesValid ? dates : null}
        availability={current}
        requester={quoteRequester}
        onSubmitted={(message) => announce(message)}
      />
      <div role="status" className="fixed bottom-[18px] right-[18px] z-[3] empty:hidden">
        {toast && <p className="rounded-[7px] bg-ink px-[15px] py-[11px] text-white shadow-[0_8px_25px_#101c3233]">{toast}</p>}
      </div>
    </>
  );
}
