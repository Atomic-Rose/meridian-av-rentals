// Shared building blocks that reproduce the prototype's buttons, badges, panels, notices, and tables.
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { STATUS_LABELS, type RentalStatus } from "@/rentals/rules";

const cx = (...classes: (string | false | null | undefined)[]) => classes.filter(Boolean).join(" ");

// ---------- Buttons ----------

type Variant = "primary" | "secondary";
const buttonBase =
  "inline-flex min-h-[42px] items-center justify-center gap-[9px] rounded-[7px] border px-[15px] py-[9px] text-[.9rem] font-bold leading-[1.25] no-underline disabled:cursor-default disabled:opacity-[.53]";
const buttonVariants: Record<Variant, string> = {
  primary: "border-transparent bg-cobalt text-white hover:bg-cobalt-dark disabled:hover:bg-cobalt",
  secondary:
    "border-[#afbcd2] bg-white text-ink hover:border-cobalt hover:bg-[#f7f9ff] hover:text-cobalt disabled:hover:border-[#afbcd2] disabled:hover:bg-white disabled:hover:text-ink",
};

export function Button({ variant = "secondary", className, ...props }: ComponentProps<"button"> & { variant?: Variant }) {
  return <button type="button" className={cx(buttonBase, buttonVariants[variant], className)} {...props} />;
}

export function ButtonLink({ variant = "secondary", className, ...props }: ComponentProps<typeof Link> & { variant?: Variant }) {
  return <Link className={cx(buttonBase, buttonVariants[variant], className)} {...props} />;
}

export function LinkButton({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cx("border-0 bg-transparent px-0 py-1 text-sm font-[650] text-cobalt underline underline-offset-[3px]", className)}
      {...props}
    />
  );
}

// ---------- Badges ----------

export type Tone = "good" | "bad" | "info" | "muted";
const badgeTones: Record<Tone, string> = {
  good: "bg-good-bg text-good",
  bad: "bg-[#fdf0d5] text-amber",
  info: "bg-tint text-cobalt-dark",
  muted: "bg-table-head text-[#39475e]",
};

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={cx("inline-flex items-center gap-[5px] rounded-[5px] md:whitespace-nowrap px-2 py-1 text-sm font-[720]", badgeTones[tone])}>
      {children}
    </span>
  );
}

const statusTones: Record<RentalStatus, Tone> = {
  requested: "info",
  quoted: "info",
  confirmed: "good",
  picked_up: "good",
  returned: "muted",
  declined: "muted",
};

export function StatusBadge({ status }: { status: RentalStatus }) {
  return <Badge tone={statusTones[status]}>{STATUS_LABELS[status]}</Badge>;
}

// ---------- Panels, notices, headings ----------

export function Panel({ className, ...props }: ComponentProps<"section">) {
  return <section className={cx("rounded-[11px] border border-line bg-white", className)} {...props} />;
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <p className="col-span-full rounded-[11px] border border-line bg-white px-4 py-[34px] text-center text-muted [&_a]:font-bold [&_a]:text-cobalt">
      {children}
    </p>
  );
}

const noticeTones = {
  warning: "bg-amber-bg text-amber",
  success: "bg-good-bg text-good",
  error: "bg-error-bg text-error",
};

export function Notice({ tone = "warning", className, ...props }: ComponentProps<"p"> & { tone?: keyof typeof noticeTones }) {
  return <p className={cx("rounded-md px-3 py-[9px] text-[.9rem]", noticeTones[tone], className)} {...props} />;
}

export function PageHeading({
  crumbs,
  title,
  status,
  intro,
  action,
}: {
  crumbs?: ReactNode[];
  title: ReactNode;
  status?: RentalStatus;
  intro?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="mb-[29px] flex items-start justify-between gap-[18px] xs:items-center">
      <div>
        {crumbs && (
          <div className="mb-[11px] text-sm font-[650] text-muted [&_a]:underline-offset-[3px]">
            {crumbs.map((crumb, index) => (
              <span key={index}>
                {index > 0 && (
                  <span aria-hidden="true" className="mx-1.5">
                    /
                  </span>
                )}
                {crumb}
              </span>
            ))}
          </div>
        )}
        <h1 tabIndex={-1} className="text-[clamp(2rem,4.5vw,3rem)] font-bold leading-[1.08] tracking-[-.05em]">
          {title}
          {status && (
            <span className="ml-1.5 align-middle text-base tracking-normal">
              <StatusBadge status={status} />
            </span>
          )}
        </h1>
        {intro && <p className="mt-[9px] text-sm text-muted xs:text-base">{intro}</p>}
      </div>
      {action}
    </div>
  );
}

export function SectionHeading({ id, title, children }: { id: string; title: string; children?: ReactNode }) {
  return (
    <div className="px-[13px] py-[22px] md:px-[22px]">
      <h2 id={id} className="text-[1.33rem] font-bold tracking-[-.025em]">
        {title}
      </h2>
      {children && <p className="mt-1.5 text-muted">{children}</p>}
    </div>
  );
}

/** The Customer / Rental dates / Quoted total strip at the top of detail pages. */
export function Summary({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="mb-[23px] grid grid-cols-1 rounded-[11px] border border-line bg-white py-5 xs:grid-cols-[1.2fr_1fr_.7fr]">
      {items.map((item, index) => (
        <div
          key={item.label}
          className={cx("px-[11px] md:px-[22px]", index > 0 && "mt-[11px] xs:mt-0 xs:border-l xs:border-line")}
        >
          <dt className="mb-[5px] text-sm text-muted">{item.label}</dt>
          <dd className="font-[750]">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Footer row inside a panel: messages on the left, actions on the right. */
export function PanelFooter({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-end gap-[13px] px-[13px] py-5 md:flex-nowrap md:items-center md:px-[22px]">
      {children}
    </div>
  );
}

// ---------- Tables ----------

export function Table({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <div className="overflow-auto">
      <table aria-label={label} className="w-full border-collapse text-left">
        {children}
      </table>
    </div>
  );
}

const cell = "border-b border-line px-[13px] py-[13px] md:px-[22px]";

export function Th({ className, numeric, ...props }: ComponentProps<"th"> & { numeric?: boolean }) {
  return <th className={cx(cell, "font-bold", numeric ? "text-right" : "text-left", className)} {...props} />;
}

export function Td({ className, numeric, ...props }: ComponentProps<"td"> & { numeric?: boolean }) {
  return <td className={cx(cell, numeric && "text-right tabular-nums", className)} {...props} />;
}

export function THead({ children }: { children: ReactNode }) {
  return (
    <thead className="bg-table-head text-sm text-[#39475e]">
      <tr>{children}</tr>
    </thead>
  );
}

export function Tag({ children }: { children: ReactNode }) {
  return <code className="whitespace-nowrap rounded bg-table-head px-1.5 py-1 font-mono text-sm">{children}</code>;
}

export function MutedText({ children }: { children: ReactNode }) {
  return <span className="font-medium text-muted">{children}</span>;
}

export const tableLinkClass = "font-[750] text-cobalt underline-offset-[3px]";
