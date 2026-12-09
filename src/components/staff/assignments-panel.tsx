"use client";

import { useState, useTransition } from "react";
import { recordPickup, recordReturn } from "@/app/actions/rentals";
import { useFeedback } from "@/components/feedback";
import { Badge, Button, MutedText, Notice, Panel, PanelFooter, SectionHeading, Table, Tag, Td, Th, THead } from "@/components/ui";
import { CONDITION_LABELS, type Role, type UnitCondition } from "@/rentals/rules";
import type { RentalDetail } from "@/rentals/types";

/** Assigned asset tags, with pickup verification and return conditions for the warehouse. */
export function AssignmentsPanel({ rental, role, blockers }: { rental: RentalDetail; role: Role; blockers: string[] }) {
  const { report } = useFeedback();
  const [pending, startTransition] = useTransition();
  const [verified, setVerified] = useState<Record<string, boolean>>({});
  const [chosen, setChosen] = useState<Record<string, UnitCondition>>({});
  if (!rental.assignments.length) return null;
  // Each unit starts at its current condition; the technician's choices override it.
  const conditions = Object.fromEntries(rental.assignments.map((a) => [a.unitTag, chosen[a.unitTag] ?? a.unitCondition]));

  const warehouse = role === "warehouse";
  const confirmed = rental.status === "confirmed";
  const pickedUp = rental.status === "picked_up";
  const returned = rental.status === "returned";
  const tags = rental.assignments.map((a) => a.unitTag);
  const allVerified = tags.every((tag) => verified[tag]);
  const markedForMaintenance = tags.filter((tag) => conditions[tag] === "maintenance");

  const intro = confirmed
    ? warehouse
      ? "Check each asset tag against the unit in hand, then record pickup."
      : "These specific units are reserved for this rental’s dates."
    : pickedUp
      ? "Verify the asset tags and record the condition of each unit."
      : "Return conditions saved for each unit.";

  return (
    <Panel aria-labelledby="assigned-title">
      <SectionHeading id="assigned-title" title="Assigned equipment">
        {intro}
      </SectionHeading>
      <Table>
        <THead>
          <Th scope="col">Equipment</Th>
          <Th scope="col">Asset tag</Th>
          <Th scope="col">{confirmed ? (warehouse ? "Tag verified" : "Unit status") : "Return condition"}</Th>
        </THead>
        <tbody>
          {rental.assignments.map((assignment) => (
            <tr key={assignment.id}>
              <Th scope="row">{assignment.productName}</Th>
              <Td>
                <Tag>{assignment.unitTag}</Tag>
              </Td>
              <Td>
                {confirmed && warehouse ? (
                  <label className="inline-flex items-center gap-2 text-sm font-[650]">
                    <input
                      type="checkbox"
                      data-verify={assignment.unitTag}
                      checked={verified[assignment.unitTag] ?? false}
                      onChange={(event) => setVerified({ ...verified, [assignment.unitTag]: event.target.checked })}
                      className="size-[17px] accent-cobalt"
                    />
                    Matches unit
                  </label>
                ) : confirmed ? (
                  <UnitStatus condition={assignment.unitCondition} checkedOutOn={assignment.checkedOutOnRentalId} />
                ) : pickedUp && warehouse ? (
                  <select
                    data-condition={assignment.unitTag}
                    aria-label={`Return condition for ${assignment.unitTag}`}
                    value={conditions[assignment.unitTag]}
                    onChange={(event) => setChosen({ ...chosen, [assignment.unitTag]: event.target.value as UnitCondition })}
                    className="field"
                  >
                    {Object.entries(CONDITION_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                ) : returned && assignment.returnCondition ? (
                  <Badge tone={assignment.returnCondition === "maintenance" ? "bad" : "good"}>{CONDITION_LABELS[assignment.returnCondition]}</Badge>
                ) : (
                  <MutedText>Out with customer · recorded at return</MutedText>
                )}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <PanelFooter>
        {confirmed && (
          <>
            {blockers.length > 0 ? (
              <Notice className="mr-auto" data-pickup-blockers>
                <strong>Pickup blocked.</strong> {blockers.join(" ")}
              </Notice>
            ) : (
              <Notice className="mr-auto">{warehouse ? "Hand over these units, then record pickup." : "Waiting for the warehouse to record pickup."}</Notice>
            )}
            {warehouse && (
              <Button
                variant="primary"
                data-action="record-pickup"
                disabled={pending || !allVerified}
                title={allVerified ? undefined : "Verify every asset tag first"}
                onClick={() => startTransition(async () => report(await recordPickup(rental.id, tags.filter((tag) => verified[tag]))))}
              >
                {pending ? "Recording…" : "Record pickup"}
              </Button>
            )}
          </>
        )}
        {pickedUp && (
          <>
            {markedForMaintenance.length > 0 && (
              <Notice className="mr-auto" role="status">
                Will be unavailable after return: {markedForMaintenance.join(", ")}.
              </Notice>
            )}
            {warehouse ? (
              <Button
                variant="primary"
                data-action="record-return"
                disabled={pending}
                onClick={() => startTransition(async () => report(await recordReturn(rental.id, conditions)))}
              >
                {pending ? "Recording…" : "Record return"}
              </Button>
            ) : (
              <Notice className="mr-auto">Waiting for the warehouse to record the return.</Notice>
            )}
          </>
        )}
        {returned && <ReturnedNote rental={rental} />}
      </PanelFooter>
    </Panel>
  );
}

function UnitStatus({ condition, checkedOutOn }: { condition: UnitCondition; checkedOutOn: number | null }) {
  if (condition === "maintenance") return <Badge tone="bad">Needs maintenance</Badge>;
  if (checkedOutOn) return <Badge tone="bad">Still out on #{checkedOutOn}</Badge>;
  return <Badge tone="good">On the shelf</Badge>;
}

function ReturnedNote({ rental }: { rental: RentalDetail }) {
  const marked = rental.assignments.filter((a) => a.returnCondition === "maintenance").map((a) => a.unitTag);
  return (
    <Notice tone={marked.length ? "warning" : "success"} className="mr-auto">
      {marked.length ? `Return recorded. Moved to maintenance: ${marked.join(", ")}.` : "Return recorded. All units are serviceable."}
    </Notice>
  );
}
