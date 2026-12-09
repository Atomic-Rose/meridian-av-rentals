"use client";

import { usePathname, useSearchParams } from "next/navigation";

/**
 * Catalog search lives in the header, as in the prototype. It writes ?q= to the URL with
 * the History API, which updates useSearchParams() in the catalog without a server round trip.
 */
export function HeaderSearch() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  if (pathname !== "/catalog") return null;

  function update(value: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set("q", value);
    else params.delete("q");
    const query = params.toString();
    window.history.replaceState(null, "", query ? `?${query}` : pathname);
  }

  return (
    <label className="order-3 flex min-h-[43px] flex-1 basis-full items-center gap-3 rounded-[7px] bg-white px-3.5 text-muted xl:order-none xl:max-w-[640px] xl:basis-auto">
      <span aria-hidden="true" className="text-[1.65rem] leading-none">
        ⌕
      </span>
      <input
        id="search"
        type="search"
        aria-label="Search equipment"
        placeholder="Search cameras, audio, and more"
        defaultValue={searchParams.get("q") ?? ""}
        onChange={(event) => update(event.target.value)}
        className="min-h-10 w-full border-0 bg-transparent text-ink outline-offset-0"
      />
    </label>
  );
}
