"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-fetch this page's server data on an interval, so new requests appear without a reload. */
export function AutoRefresh({ intervalMs }: { intervalMs: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [router, intervalMs]);
  return null;
}
