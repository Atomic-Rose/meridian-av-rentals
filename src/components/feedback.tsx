"use client";

import { createContext, use, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import type { ActionResult } from "@/rentals/types";
import { Button, Notice } from "./ui";

/**
 * One place on a detail page to show the result of the last action.
 * The provider stays mounted while the server re-renders the page after a change,
 * so the message survives even though the button that triggered it disappears.
 */
const FeedbackContext = createContext<{ result: ActionResult | null; report: (result: ActionResult) => void } | null>(null);

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [result, setResult] = useState<ActionResult | null>(null);
  return <FeedbackContext value={{ result, report: setResult }}>{children}</FeedbackContext>;
}

export function useFeedback() {
  const context = use(FeedbackContext);
  if (!context) throw new Error("useFeedback must be used inside FeedbackProvider");
  return context;
}

export function FeedbackSlot() {
  const { result } = useFeedback();
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!result) return;
    notice.current?.focus({ preventScroll: true });
    notice.current?.scrollIntoView({ block: "nearest" });
  }, [result]);
  if (!result) return null;
  return (
    <Notice
      id="flash"
      ref={notice}
      tabIndex={-1}
      tone={result.ok ? "success" : "error"}
      role={result.ok ? "status" : "alert"}
      className="mb-[23px] focus:outline-[3px] focus:outline-offset-2 focus:outline-[#4773f1]"
    >
      {result.message}
    </Notice>
  );
}

/**
 * A button that runs one server action. It disables itself while the action runs,
 * so repeat clicks can't send the same change twice; the server also re-checks status.
 */
export function ActionButton({
  action,
  children,
  pendingLabel,
  variant = "primary",
  ...rest
}: {
  action: () => Promise<ActionResult>;
  children: ReactNode;
  pendingLabel: string;
  variant?: "primary" | "secondary";
  "data-action"?: string;
}) {
  const { report } = useFeedback();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant={variant}
      disabled={pending}
      onClick={() => startTransition(async () => report(await action()))}
      {...rest}
    >
      {pending ? pendingLabel : children}
    </Button>
  );
}
