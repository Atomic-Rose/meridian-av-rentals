import { rentalDays, type DateRange } from "@/rentals/rules";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const mediumDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

const utc = (isoDate: string) => new Date(`${isoDate}T00:00:00Z`);

/** 45000 -> "$450.00" */
export function formatCents(cents: number): string {
  return money.format(cents / 100);
}

/** Catalog price: 8500 -> "$85", 8550 -> "$85.50" */
export function formatRate(cents: number): string {
  return formatCents(cents).replace(/\.00$/, "");
}

/** "Dec 22 – 23, 2026" */
export function formatRange(range: DateRange): string {
  return shortDate.formatRange(utc(range.start), utc(range.end));
}

/** "Dec 22, 2026 – Dec 23, 2026" (quote dialog) */
export function formatRangeLong(range: DateRange): string {
  return `${mediumDate.format(utc(range.start))} – ${mediumDate.format(utc(range.end))}`;
}

export function formatDate(isoDate: string): string {
  return shortDate.format(utc(isoDate));
}

export function daysLabel(range: DateRange): string {
  const days = rentalDays(range);
  return `${days} ${days === 1 ? "day" : "days"}`;
}
