"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export type NavItem = { href: string; label: string };

export function NavLinks({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Workspace" className="ml-auto flex flex-wrap items-center gap-[5px] whitespace-nowrap xs:flex-nowrap">
      {items.map((item) => {
        const current = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={current ? "page" : undefined}
            className="rounded-md p-[7px] text-[.78rem] font-[650] text-header-link no-underline hover:bg-header-hover aria-[current=page]:bg-header-active aria-[current=page]:text-white xs:px-3 xs:py-2.5 xs:text-sm"
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
