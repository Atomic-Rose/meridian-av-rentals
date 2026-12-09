import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/access-denied";
import { AutoRefresh } from "@/components/staff/auto-refresh";
import { Badge, EmptyState, PageHeading, Panel, StatusBadge, Table, Td, Th, THead, tableLinkClass } from "@/components/ui";
import { pool } from "@/db/pool";
import { listAllRentals } from "@/db/queries/rentals";
import { formatRange } from "@/lib/format";
import { requireActor } from "@/lib/session";
import { isStaff, nextStep } from "@/rentals/rules";

export const metadata: Metadata = { title: "Staff rentals" };

const ROLE_INTRO = {
  coordinator: "rental coordinator",
  warehouse: "warehouse technician",
};

export default async function StaffRentalsPage() {
  const actor = await requireActor("/staff/rentals");
  if (!isStaff(actor.role)) {
    return <AccessDenied message="The rentals queue is for Meridian staff accounts." href="/requests" linkText="Go to My requests" />;
  }
  const rentals = await listAllRentals(pool);
  const waiting = rentals.filter((rental) => rental.status === "requested").length;
  const flagged = rentals.filter((rental) => rental.attentionTags.length).length;

  return (
    <main id="main" tabIndex={-1} className="shell pb-[70px] pt-6 md:pt-[38px]">
      <AutoRefresh intervalMs={5000} />
      <PageHeading
        crumbs={["Staff workspace"]}
        title="Rentals"
        intro={
          <>
            Signed in as {actor.name}, {ROLE_INTRO[actor.role as keyof typeof ROLE_INTRO]}.{" "}
            {waiting ? `${waiting} ${waiting === 1 ? "request needs" : "requests need"} a quote.` : "No requests waiting for a quote."}
            {flagged > 0 && ` ${flagged} confirmed ${flagged === 1 ? "rental needs" : "rentals need"} attention.`}
          </>
        }
      />
      {rentals.length ? (
        <Panel aria-label="Rental queue">
          <Table>
            <THead>
              <Th scope="col">Reference</Th>
              <Th scope="col" className="hidden md:table-cell">Company</Th>
              <Th scope="col" className="hidden md:table-cell">Rental dates</Th>
              <Th scope="col">Status</Th>
              <Th scope="col">Next step</Th>
            </THead>
            <tbody>
              {rentals.map((rental) => (
                <tr key={rental.id}>
                  <Th scope="row">
                    <Link href={`/staff/rentals/${rental.id}`} className={tableLinkClass} aria-label={`Open rental #${rental.id}`}>
                      #{rental.id}
                    </Link>
                    {/* On narrow screens the company and dates columns fold in here. */}
                    <span className="block text-sm font-normal md:hidden">{rental.companyName}</span>
                    <span className="block text-sm font-normal text-muted md:hidden">{formatRange({ start: rental.startDate, end: rental.endDate })}</span>
                  </Th>
                  <Td className="hidden md:table-cell">{rental.companyName}</Td>
                  <Td className="hidden md:table-cell">{formatRange({ start: rental.startDate, end: rental.endDate })}</Td>
                  <Td>
                    <span className="flex flex-wrap gap-1.5">
                      <StatusBadge status={rental.status} />
                      {rental.attentionTags.length > 0 && <Badge tone="bad">Needs attention: {rental.attentionTags.join(", ")}</Badge>}
                    </span>
                  </Td>
                  <Td>{nextStep(rental.status, rental.attentionTags.length > 0)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      ) : (
        <EmptyState>No rentals yet. New quote requests appear here as soon as customers submit them.</EmptyState>
      )}
    </main>
  );
}
