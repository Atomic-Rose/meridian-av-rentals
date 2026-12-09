"use client";

import { useState, useTransition } from "react";
import { issueQuote } from "@/app/actions/rentals";
import { useFeedback } from "@/components/feedback";
import { Button, MutedText, Notice, Panel, PanelFooter, SectionHeading, Table, Td, Th, THead } from "@/components/ui";
import { daysLabel, formatCents } from "@/lib/format";
import { lineTotalCents, parseDollarsToCents, quoteTotalCents, rentalDays, type Role } from "@/rentals/rules";
import type { RentalDetail } from "@/rentals/types";

const INTRO: Record<string, string> = {
  requested: "Review or adjust the daily rates, then issue the quote. Totals count both rental dates.",
  quoted: "Quote issued at these rates. Waiting for the customer to accept or decline.",
  declined: "The customer declined this quote. No units were reserved.",
};

/** Requested gear with daily rates: editable by a coordinator while Requested, read-only after. */
export function PricingPanel({ rental, role }: { rental: RentalDetail; role: Role }) {
  const range = { start: rental.startDate, end: rental.endDate };
  const days = rentalDays(range);
  const editable = rental.status === "requested" && role === "coordinator";
  const { report } = useFeedback();
  const [pending, startTransition] = useTransition();
  const [rates, setRates] = useState<Record<string, string>>(() =>
    Object.fromEntries(rental.lines.map((line) => [line.productId, (line.catalogDailyRateCents / 100).toFixed(2)])),
  );
  const [showErrors, setShowErrors] = useState(false);

  const parsed = Object.fromEntries(rental.lines.map((line) => [line.productId, parseDollarsToCents(rates[line.productId] ?? "")]));
  const allValid = Object.values(parsed).every((cents) => cents !== null);
  const previewTotal = allValid
    ? quoteTotalCents(rental.lines.map((line) => ({ dailyRateCents: parsed[line.productId]!, quantity: line.quantity })), days)
    : null;

  function submit() {
    if (!allValid) {
      setShowErrors(true);
      return;
    }
    startTransition(async () => report(await issueQuote(rental.id, rates)));
  }

  const intro =
    INTRO[rental.status] ??
    (rental.quotedTotalCents !== null ? "Issued rates are saved on this rental, so catalog price changes don’t affect it." : "");

  return (
    <Panel aria-labelledby="pricing-title">
      <SectionHeading id="pricing-title" title="Requested equipment">
        {rental.status === "requested" && role !== "coordinator" ? "Waiting for a coordinator to issue the quote." : intro}
      </SectionHeading>
      <Table>
        <THead>
          <Th scope="col">Equipment</Th>
          <Th scope="col" numeric>Qty</Th>
          <Th scope="col" numeric>Daily rate</Th>
          <Th scope="col" numeric>Line total</Th>
        </THead>
        <tbody>
          {rental.lines.map((line) => {
            const rate = editable ? parsed[line.productId] : line.quotedDailyRateCents;
            return (
              <tr key={line.productId}>
                <Th scope="row">{line.productName}</Th>
                <Td numeric>{line.quantity}</Td>
                <Td numeric>
                  {editable ? (
                    <label className="inline-flex items-center gap-1.5 text-muted">
                      $
                      <input
                        type="text"
                        inputMode="decimal"
                        data-rate={line.productId}
                        aria-label={`Daily rate for ${line.productName}`}
                        aria-invalid={rate === null}
                        value={rates[line.productId]}
                        onChange={(event) => {
                          setRates({ ...rates, [line.productId]: event.target.value });
                          setShowErrors(false);
                        }}
                        className="min-h-[37px] w-[100px] rounded-[5px] border border-field px-2 py-1.5 text-right text-ink aria-[invalid=true]:border-error aria-[invalid=true]:bg-error-bg"
                      />
                    </label>
                  ) : rate ? (
                    formatCents(rate)
                  ) : (
                    <MutedText>Not quoted</MutedText>
                  )}
                </Td>
                <Td numeric data-line-total={line.productId}>
                  {rate ? formatCents(lineTotalCents(rate, line.quantity, days)) : "—"}
                </Td>
              </tr>
            );
          })}
        </tbody>
        <tfoot className="font-extrabold">
          <tr>
            <Th scope="row" colSpan={3} className="border-b-0">
              Quote total · {daysLabel(range)}
            </Th>
            <Td numeric id="quote-preview" className="border-b-0">
              {editable ? (previewTotal === null ? "—" : formatCents(previewTotal)) : rental.quotedTotalCents === null ? "—" : formatCents(rental.quotedTotalCents)}
            </Td>
          </tr>
        </tfoot>
      </Table>
      {editable && (
        <PanelFooter>
          {showErrors ? (
            <Notice tone="error" role="alert" className="mr-auto">
              Enter each daily rate as dollars and cents above $0, for example 85.00.
            </Notice>
          ) : (
            <p className="mr-auto text-[.9rem] text-muted">Units are reserved only when the customer accepts.</p>
          )}
          <Button variant="primary" data-action="issue-quote" disabled={pending} onClick={submit}>
            {pending ? "Issuing…" : "Issue quote"}
          </Button>
        </PanelFooter>
      )}
    </Panel>
  );
}
