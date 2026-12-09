"use client";

import { useState, useTransition } from "react";
import { replaceUnit } from "@/app/actions/rentals";
import { useFeedback } from "@/components/feedback";
import { Button, Notice, Panel, SectionHeading, Table, Tag, Td, Th, THead } from "@/components/ui";
import type { Role } from "@/rentals/rules";
import type { RentalDetail } from "@/rentals/types";

/**
 * Shown when a confirmed rental holds a unit that came back needing maintenance.
 * A coordinator swaps in an eligible unit of the same equipment; until then pickup is blocked.
 */
export function AttentionPanel({
  rental,
  role,
  options,
}: {
  rental: RentalDetail;
  role: Role;
  options: Record<number, string[]>;
}) {
  const flagged = rental.status === "confirmed" ? rental.assignments.filter((a) => a.unitCondition === "maintenance") : [];
  if (!flagged.length) return null;

  return (
    <Panel aria-labelledby="attention-title" className="border-[#e8c98a]">
      <SectionHeading id="attention-title" title="Needs attention">
        {flagged.map((a) => a.unitTag).join(", ")} {flagged.length === 1 ? "was" : "were"} flagged for maintenance after this rental was
        confirmed. Pickup is blocked until {flagged.length === 1 ? "it is" : "they are"} replaced.
      </SectionHeading>
      <Table>
        <THead>
          <Th scope="col">Equipment</Th>
          <Th scope="col">Flagged unit</Th>
          <Th scope="col">Replacement</Th>
        </THead>
        <tbody>
          {flagged.map((assignment) => (
            <tr key={assignment.id}>
              <Th scope="row">{assignment.productName}</Th>
              <Td>
                <Tag>{assignment.unitTag}</Tag>
              </Td>
              <Td>
                {role === "coordinator" ? (
                  <ReplaceForm
                    rentalId={rental.id}
                    assignmentId={assignment.id}
                    unitTag={assignment.unitTag}
                    productName={assignment.productName}
                    options={options[assignment.id] ?? []}
                  />
                ) : (
                  <span className="text-muted">Waiting for a coordinator to assign a replacement.</span>
                )}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}

function ReplaceForm({
  rentalId,
  assignmentId,
  unitTag,
  productName,
  options,
}: {
  rentalId: number;
  assignmentId: number;
  unitTag: string;
  productName: string;
  options: string[];
}) {
  const { report } = useFeedback();
  const [choice, setChoice] = useState(options[0] ?? "");
  const [pending, startTransition] = useTransition();

  if (!options.length) {
    return (
      <Notice role="status" data-no-replacement={unitTag}>
        No other {productName} is free for these dates. The flag stays and pickup stays blocked until a unit is available.
      </Notice>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <label className="flex items-center gap-2 text-sm">
        <span className="sr-only">Replacement for {unitTag}</span>
        <select data-replacement-for={unitTag} value={choice} onChange={(event) => setChoice(event.target.value)} className="field">
          {options.map((tag) => (
            <option key={tag} value={tag}>
              {tag}
            </option>
          ))}
        </select>
      </label>
      <Button
        variant="primary"
        data-action="replace-unit"
        disabled={pending}
        onClick={() => startTransition(async () => report(await replaceUnit(rentalId, assignmentId, choice)))}
      >
        {pending ? "Replacing…" : `Replace ${unitTag}`}
      </Button>
    </div>
  );
}
