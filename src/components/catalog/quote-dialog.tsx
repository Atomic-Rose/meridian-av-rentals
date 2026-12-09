"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { submitQuoteRequest } from "@/app/actions/rentals";
import { Button, ButtonLink, LinkButton, Notice } from "@/components/ui";
import { daysLabel, formatCents, formatRangeLong } from "@/lib/format";
import { rentalDays, type DateRange } from "@/rentals/rules";
import type { Product } from "@/rentals/types";
import type { useQuoteDraft } from "./quote-draft";

export type Requester = { kind: "signed-out" } | { kind: "staff" } | { kind: "customer"; companyName: string };

export function QuoteDialog({
  open,
  onClose,
  products,
  quote,
  range,
  availability,
  requester,
  onSubmitted,
}: {
  open: boolean;
  onClose: () => void;
  products: Product[];
  quote: ReturnType<typeof useQuoteDraft>;
  range: DateRange | null;
  availability: Record<string, number> | null;
  requester: Requester;
  onSubmitted: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [submittedId, setSubmittedId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [submitting, startSubmit] = useTransition();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  const lines = products.filter((product) => quote.draft[product.id]);
  const units = (productId: string) => availability?.[productId] ?? 0;
  const short = lines.filter((product) => quote.draft[product.id] > units(product.id));
  const estimate = range
    ? lines.reduce((sum, product) => sum + product.dailyRateCents * quote.draft[product.id], 0) * rentalDays(range)
    : 0;

  function submit() {
    if (!range || short.length || requester.kind !== "customer") return;
    setError("");
    startSubmit(async () => {
      const items = lines.map((product) => ({ productId: product.id, quantity: quote.draft[product.id] }));
      const result = await submitQuoteRequest({ start: range.start, end: range.end, items });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      quote.clear(); // The draft is now a saved request; start a fresh one.
      setSubmittedId(result.rentalId ?? null);
      onSubmitted(result.message);
    });
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="quote-title"
      onClose={onClose}
      className="m-auto max-h-[calc(100%-28px)] w-[min(560px,calc(100%-26px))] rounded-xl border border-line p-0 text-ink shadow-[0_20px_60px_#101c3240] backdrop:bg-[#101c3277]"
    >
      <div className="flex items-center justify-between gap-3.5 border-b border-line px-5 py-4">
        <h2 id="quote-title" className="text-[1.3rem] font-bold tracking-[-.025em]">
          Your quote request
        </h2>
        <form method="dialog">
          <button aria-label="Close quote" className="size-[35px] rounded-[5px] border border-line bg-white text-[1.6rem] leading-none text-ink">
            ×
          </button>
        </form>
      </div>
      <div className="px-5 py-[18px]">
        {!lines.length && submittedId ? (
          <>
            <Notice tone="success" role="status">
              <strong>Request #{submittedId} submitted.</strong> Keep this reference. Your equipment is not reserved until you accept a quote.
            </Notice>
            <div className="mt-4 flex items-center justify-between gap-3">
              <span className="font-medium text-muted">Meridian will review it and issue a quote.</span>
              <ButtonLink id="view-submitted" variant="primary" href={`/requests/${submittedId}`} onClick={onClose}>
                View request #{submittedId}
              </ButtonLink>
            </div>
          </>
        ) : !lines.length ? (
          <p className="mb-2.5 text-muted">Add equipment to start your quote request.</p>
        ) : (
          <>
            <p className="mb-2.5 text-muted">
              {requester.kind === "customer" && (
                <>
                  Requesting as <strong className="text-ink">{requester.companyName}</strong>
                  <br />
                </>
              )}
              {range ? `${formatRangeLong(range)} · ${daysLabel(range)}` : "Choose valid dates in the catalog."}
            </p>
            {lines.map((product) => (
              <div
                key={product.id}
                className="flex flex-col items-start justify-between gap-1 border-b border-line py-3 xs:flex-row xs:items-center xs:gap-3"
              >
                <div>
                  <strong>{product.name}</strong>
                  <span className="mt-[3px] block text-sm text-muted">{formatCents(product.dailyRateCents)} / day</span>
                </div>
                <div className="flex items-center gap-3">
                  <label className="text-sm">
                    Qty{" "}
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, units(product.id))}
                      aria-label={`Quantity for ${product.name}`}
                      value={quote.draft[product.id]}
                      onChange={(event) => {
                        const max = Math.max(1, units(product.id));
                        const value = Math.trunc(Number(event.target.value) || 1);
                        quote.setQuantity(product.id, Math.min(max, Math.max(1, value)));
                      }}
                      className="w-[59px] rounded-[5px] border border-field p-[5px]"
                    />
                  </label>
                  <LinkButton aria-label={`Remove ${product.name}`} onClick={() => quote.remove(product.id)}>
                    Remove
                  </LinkButton>
                </div>
              </div>
            ))}
            {(error || (range && short.length > 0)) && (
              <p role="alert" className="mt-3 text-sm text-amber">
                {error || `Adjust quantities or dates for ${short.map((product) => product.name).join(", ")}.`}
              </p>
            )}
            <div className="mt-4 flex items-center justify-between gap-3">
              <strong>Estimated total {formatCents(estimate)}</strong>
              {requester.kind === "customer" ? (
                <Button id="submit-quote" variant="primary" disabled={!range || short.length > 0 || submitting} onClick={submit}>
                  {submitting ? "Submitting…" : "Submit request"}
                </Button>
              ) : requester.kind === "signed-out" ? (
                <ButtonLink variant="primary" href="/sign-in?next=/catalog" onClick={onClose}>
                  Sign in to submit
                </ButtonLink>
              ) : (
                <span className="text-sm text-muted">Staff accounts can’t submit requests.</span>
              )}
            </div>
            {requester.kind === "signed-out" && (
              <p className="mt-3 text-sm text-muted">
                Your selections stay in this browser. <Link href="/sign-in?next=/catalog" className="text-cobalt underline" onClick={onClose}>Sign in</Link> with a customer account to submit them.
              </p>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
