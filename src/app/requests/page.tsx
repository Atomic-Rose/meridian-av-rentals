import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/access-denied";
import { ButtonLink, EmptyState, MutedText, PageHeading, Panel, StatusBadge, Table, Td, Th, THead, tableLinkClass } from "@/components/ui";
import { pool } from "@/db/pool";
import { listRentalsForCompany } from "@/db/queries/rentals";
import { formatCents, formatRange } from "@/lib/format";
import { homePathFor, requireActor } from "@/lib/session";

export const metadata: Metadata = { title: "My requests" };

export default async function MyRequestsPage() {
  const actor = await requireActor("/requests");
  if (actor.role !== "customer" || !actor.companyId) {
    return <AccessDenied message="My requests is for customer accounts." href={homePathFor(actor)} linkText="Go to Staff rentals" />;
  }
  const rentals = await listRentalsForCompany(pool, actor.companyId);

  return (
    <main id="main" tabIndex={-1} className="shell pb-[70px] pt-6 md:pt-[38px]">
      <PageHeading
        crumbs={["Customer"]}
        title="My requests"
        intro={
          <>
            Quote requests and rentals for <strong>{actor.companyName}</strong>.
          </>
        }
        action={<ButtonLink href="/catalog">Browse equipment</ButtonLink>}
      />
      {rentals.length ? (
        <Panel aria-label="Your requests">
          <Table>
            <THead>
              <Th scope="col">Reference</Th>
              <Th scope="col" className="hidden md:table-cell">Rental dates</Th>
              <Th scope="col" className="hidden md:table-cell">Equipment</Th>
              <Th scope="col">Status</Th>
              <Th scope="col" numeric>
                Total
              </Th>
            </THead>
            <tbody>
              {rentals.map((rental) => (
                <tr key={rental.id}>
                  <Th scope="row">
                    <Link href={`/requests/${rental.id}`} className={tableLinkClass} aria-label={`Open request #${rental.id}`}>
                      #{rental.id}
                    </Link>
                    {/* On narrow screens the dates and equipment columns fold in here. */}
                    <span className="block text-sm font-normal md:hidden">{formatRange({ start: rental.startDate, end: rental.endDate })}</span>
                    <span className="block text-sm font-normal text-muted md:hidden">{rental.equipment}</span>
                  </Th>
                  <Td className="hidden md:table-cell">{formatRange({ start: rental.startDate, end: rental.endDate })}</Td>
                  <Td className="hidden md:table-cell">{rental.equipment}</Td>
                  <Td>
                    <StatusBadge status={rental.status} />
                  </Td>
                  <Td numeric>
                    {rental.quotedTotalCents === null ? <MutedText>Awaiting quote</MutedText> : formatCents(rental.quotedTotalCents)}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      ) : (
        <EmptyState>
          No requests yet for {actor.companyName}. <Link href="/catalog">Browse the catalog</Link> to build a quote.
        </EmptyState>
      )}
    </main>
  );
}
