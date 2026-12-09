"use client";

import { useMemo, useSyncExternalStore } from "react";

/**
 * The quote draft (what's in "Review quote") lives only in this browser's localStorage.
 * It becomes a real rental record only when the customer submits it.
 */
export type QuoteDraft = Record<string, number>;

const STORAGE_KEY = "meridian-quote-draft-v1";
const listeners = new Set<() => void>();

function readRaw(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? "{}";
  } catch {
    return "{}";
  }
}

function parse(raw: string): QuoteDraft {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return {};
    return Object.fromEntries(
      Object.entries(value).filter(([, quantity]) => Number.isInteger(quantity) && (quantity as number) > 0),
    ) as QuoteDraft;
  } catch {
    return {};
  }
}

function write(draft: QuoteDraft) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Storage disabled: the draft simply won't survive a reload.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener); // other tabs
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function useQuoteDraft() {
  const raw = useSyncExternalStore(subscribe, readRaw, () => "{}");
  const draft = useMemo(() => parse(raw), [raw]);
  return {
    draft,
    count: Object.values(draft).reduce((sum, quantity) => sum + quantity, 0),
    setQuantity(productId: string, quantity: number) {
      write({ ...parse(readRaw()), [productId]: quantity });
    },
    add(productId: string) {
      const current = parse(readRaw());
      write({ ...current, [productId]: (current[productId] ?? 0) + 1 });
    },
    remove(productId: string) {
      const next = parse(readRaw());
      delete next[productId];
      write(next);
    },
    clear() {
      write({});
    },
  };
}
