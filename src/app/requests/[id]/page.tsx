import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { acceptQuote, declineQuote } from "@/app/actions/rentals";
import { AccessDenied } from "@/components/access-denied";
import { ActionButton, FeedbackProvider, FeedbackSlot } from "@/components/feedback";
import { MutedText, Notice, PageHeading, Panel, PanelFooter, SectionHeading, Summary, Table, Td, Th, THead } from "@/components/ui";
import { daysLabel, formatCents, formatDate, formatRange } from "@/lib/format";
import { homePathFor, requireActor } from "@/lib/session";
import { lineTotalCents, rentalDays } from "@/rentals/rules";
import { getCustomerRental } from "@/rentals/views";

export const metadata: Metadata = { title: "Request" };

export default async function RequestDetailPage({ params }: PageProps<"/requests/[id]">) {
  const { id } = await params;
  const actor = await requireActor(`/requests/${id}`);
  if (actor.role !== "customer") {
    return <AccessDenied message="Customer request pages are for customer accounts." href={homePathFor(actor)} linkText="Go to Staff rentals" />;
  }
  // Another company's rental is reported as not found, so references can't be probed.
  const rental = await getCustomerRental(actor, Number(id));
  if (!rental) notFound();

  const range = { start: rental.startDate, end: rental.endDate };
  const days = rentalDays(range);
  const quoted = rental.quotedTotalCents !== null;
  const guidance = {
    requested: { tone: "warning", text: "Meridian is preparing your quote. Equipment is not reserved until you accept a quote." },
    quoted: { tone: "warning", text: "Accepting reserves specific units if all of your equipment is still available for these dates." },
    confirmed: { tone: "success", text: "Quote accepted. Your equipment is reserved for these dates." },
    picked_up: { tone: "success", text: `Equipment picked up. Please return it by ${formatDate(rental.endDate)}.` },
    returned: { tone: "success", text: "Rental complete. Thanks for renting with Meridian." },
    declined: { tone: "warning", text: "You declined this quote. Nothing was reserved. Start a new request from the catalog anytime." },
  }[rental.status] as { tone: "warning" | "success"; text: string };

  return (
    <main id="main" tabIndex={-1} className="shell pb-[70px] pt-6 md:pt-[38px]">
      <FeedbackProvider key={rental.id}>
        <PageHeading
          crumbs={[<Link key="requests" href="/requests">My requests</Link>, `#${rental.id}`]}
          title={`Request #${rental.id}`}
          status={rental.status}
        />
        <Summary
          items={[
            { label: "Company", value: rental.companyName },
            { label: "Rental dates", value: <>{formatRange(range)} <MutedText>· {daysLabel(range)}</MutedText></> },
            { label: "Quoted total", value: quoted ? formatCents(rental.quotedTotalCents!) : <MutedText>Not issued yet</MutedText> },
          ]}
        />
        <FeedbackSlot />
        <Panel aria-labelledby="request-items-title">
          <SectionHeading id="request-items-title" title="Requested equipment">
            {quoted ? "Prices are fixed as issued in your quote." : "Daily rates appear here once Meridian issues your quote."}
          </SectionHeading>
          <Table>
            <THead>
              <Th scope="col">Equipment</Th>
              <Th scope="col" numeric>Qty</Th>
              <Th scope="col" numeric>Daily rate</Th>
              <Th scope="col" numeric>Line total</Th>
            </THead>
            <tbody>
              {rental.lines.map((line) => (
                <tr key={line.productId}>
                  <Th scope="row">{line.productName}</Th>
                  <Td numeric>{line.quantity}</Td>
                  <Td numeric>{line.quotedDailyRateCents ? formatCents(line.quotedDailyRateCents) : <MutedText>Pending</MutedText>}</Td>
                  <Td numeric>
                    {line.quotedDailyRateCents ? (
                      formatCents(lineTotalCents(line.quotedDailyRateCents, line.quantity, days))
                    ) : (
                      <MutedText>Pending</MutedText>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
            {quoted && (
              <tfoot className="font-extrabold">
                <tr>
                  <Th scope="row" colSpan={3} className="border-b-0">
                    Quote total · {daysLabel(range)}
                  </Th>
                  <Td numeric className="border-b-0">{formatCents(rental.quotedTotalCents!)}</Td>
                </tr>
              </tfoot>
            )}
          </Table>
          <PanelFooter>
            <Notice tone={guidance.tone} className="mr-auto">
              {guidance.text}
            </Notice>
            {rental.status === "quoted" && (
              <div className="flex w-full flex-wrap justify-end gap-2.5 md:w-auto">
                <ActionButton variant="secondary" data-action="decline-quote" action={declineQuote.bind(null, rental.id)} pendingLabel="Declining…">
                  Decline quote
                </ActionButton>
                <ActionButton data-action="accept-quote" action={acceptQuote.bind(null, rental.id)} pendingLabel="Accepting…">
                  Accept quote
                </ActionButton>
              </div>
            )}
          </PanelFooter>
        </Panel>
      </FeedbackProvider>
    </main>
  );
}
