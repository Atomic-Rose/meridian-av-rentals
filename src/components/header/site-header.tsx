import Link from "next/link";
import type { ReactNode } from "react";
import { signOut } from "@/app/actions/auth";
import { getCurrentActor } from "@/lib/session";
import { isStaff } from "@/rentals/rules";
import { HeaderSearch } from "./header-search";
import { NavLinks, type NavItem } from "./nav-links";

const ROLE_LABELS = { customer: "Customer", coordinator: "Rental coordinator", warehouse: "Warehouse technician" };

export async function SiteHeader() {
  const actor = await getCurrentActor();
  const items: NavItem[] = [{ href: "/catalog", label: "Catalog" }];
  if (actor?.role === "customer") items.push({ href: "/requests", label: "My requests" });
  if (actor && isStaff(actor.role)) items.push({ href: "/staff/rentals", label: "Staff rentals" });
  if (!actor) items.push({ href: "/sign-in", label: "Sign in" });

  return (
    <HeaderShell search={<HeaderSearch />} nav={<NavLinks items={items} />}>
      {actor && (
        <div className="order-4 flex basis-full flex-wrap items-center justify-end gap-x-3 gap-y-1 text-sm font-[650] text-header-link md:order-none md:basis-auto">
          <span className="whitespace-nowrap">
            {actor.name}
            <span className="font-medium text-[#aebbd6]"> · {actor.companyName ?? ROLE_LABELS[actor.role]}</span>
          </span>
          <form action={signOut}>
            <button
              type="submit"
              className="rounded-md border border-header-active px-2.5 py-1.5 text-header-link hover:bg-header-hover"
            >
              Sign out
            </button>
          </form>
        </div>
      )}
    </HeaderShell>
  );
}

/** The navy bar itself. Rendered alone (no session yet) while the header streams in. */
export function HeaderShell({ search, nav, children }: { search?: ReactNode; nav?: ReactNode; children?: ReactNode }) {
  return (
    <header className="bg-ink text-white">
      <div className="shell flex min-h-[76px] flex-wrap items-center gap-x-[clamp(20px,4vw,58px)] gap-y-2.5 py-3 xl:flex-nowrap xl:py-0">
        <Link
          href="/catalog"
          className="flex items-center gap-[.25em] whitespace-nowrap text-base font-extrabold tracking-[-.04em] no-underline xs:text-[1.27rem]"
        >
          <span className="mr-[7px] inline-flex skew-x-[-28deg] gap-1 pl-1" aria-hidden="true">
            <i className="h-[23px] w-[9px] rounded-[1px] bg-[#3e73f6]" />
            <i className="h-[23px] w-[9px] rounded-[1px] bg-[#6290ff]" />
          </span>
          Meridian <span className="font-[650]">AV Rentals</span>
        </Link>
        {search}
        {nav ?? <div className="ml-auto" />}
        {children}
      </div>
    </header>
  );
}
