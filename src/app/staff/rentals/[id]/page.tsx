import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/access-denied";
import { FeedbackProvider, FeedbackSlot } from "@/components/feedback";
import { AssignmentsPanel } from "@/components/staff/assignments-panel";
import { AttentionPanel } from "@/components/staff/attention-panel";
import { PricingPanel } from "@/components/staff/pricing-panel";
import { MutedText, PageHeading, Summary } from "@/components/ui";
import { daysLabel, formatCents, formatRange } from "@/lib/format";
import { requireActor } from "@/lib/session";
import { isStaff } from "@/rentals/rules";
import { getStaffRentalView } from "@/rentals/views";

export const metadata: Metadata = { title: "Rental" };

export default async function StaffRentalPage({ params }: PageProps<"/staff/rentals/[id]">) {
  const { id } = await params;
  const actor = await requireActor(`/staff/rentals/${id}`);
  if (!isStaff(actor.role)) {
    return <AccessDenied message="Rental operations are for Meridian staff accounts." href="/requests" linkText="Go to My requests" />;
  }
  const view = await getStaffRentalView(Number(id));
  if (!view) notFound();
  const { rental } = view;
  const range = { start: rental.startDate, end: rental.endDate };

  return (
    <main id="main" tabIndex={-1} className="shell pb-[70px] pt-6 md:pt-[38px]">
      <FeedbackProvider key={rental.id}>
        <PageHeading
          crumbs={[
            <Link key="staff" href="/staff/rentals">Staff workspace</Link>,
            <Link key="rentals" href="/staff/rentals">Rentals</Link>,
            `#${rental.id}`,
          ]}
          title={`Rental #${rental.id}`}
          status={rental.status}
        />
        <Summary
          items={[
            { label: "Customer", value: rental.companyName },
            { label: "Rental dates", value: <>{formatRange(range)} <MutedText>· {daysLabel(range)}</MutedText></> },
            {
              label: "Quoted total",
              value: rental.quotedTotalCents === null ? <MutedText>Not issued yet</MutedText> : formatCents(rental.quotedTotalCents),
            },
          ]}
        />
        <FeedbackSlot />
        <div className="space-y-[23px]">
          <AttentionPanel rental={rental} role={actor.role} options={view.replacementOptions} />
          <PricingPanel rental={rental} role={actor.role} />
          <AssignmentsPanel rental={rental} role={actor.role} blockers={view.pickupBlockers} />
        </div>
      </FeedbackProvider>
    </main>
  );
}
