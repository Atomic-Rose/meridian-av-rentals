"use client";

import { useActionState, useRef } from "react";
import { signIn, type SignInState } from "@/app/actions/auth";
import { Button, Notice, Panel, SectionHeading, Table, Td, Th, THead } from "./ui";

// Fictional accounts created by scripts/seed.mjs. Every account uses the same demo password.
const DEMO_PASSWORD = "meridian-demo";
const DEMO_ACCOUNTS = [
  { email: "avery@harborline.example", who: "Avery Chen", role: "Customer · Harborline Productions" },
  { email: "noor@northwind.example", who: "Noor Haddad", role: "Customer · Northwind Studio" },
  { email: "jules@juniper.example", who: "Jules Moreau", role: "Customer · Juniper Live Events" },
  { email: "dana@meridian.example", who: "Dana Ortiz", role: "Rental coordinator" },
  { email: "sam@meridian.example", who: "Sam Rivera", role: "Warehouse technician" },
];

export function SignInForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState<SignInState, FormData>(signIn, null);
  const email = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);

  function fill(address: string) {
    if (email.current) email.current.value = address;
    if (password.current) password.current.value = DEMO_PASSWORD;
    password.current?.focus();
  }

  return (
    <div className="grid grid-cols-1 items-start gap-[23px] lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
      <Panel aria-labelledby="sign-in-title">
        <SectionHeading id="sign-in-title" title="Account" />
        <form action={action} className="space-y-4 px-[13px] pb-[22px] md:px-[22px]">
          <input type="hidden" name="next" value={next} />
          <label className="block text-sm text-muted">
            Email
            <input ref={email} name="email" type="email" autoComplete="username" required defaultValue={state?.email} className="field mt-1 block w-full" />
          </label>
          <label className="block text-sm text-muted">
            Password
            <input ref={password} name="password" type="password" autoComplete="current-password" required className="field mt-1 block w-full" />
          </label>
          {state?.message && (
            <Notice tone="error" role="alert">
              {state.message}
            </Notice>
          )}
          <Button type="submit" variant="primary" disabled={pending} className="w-full">
            {pending ? "Signing in…" : "Sign in"}
          </Button>
        </form>
      </Panel>
      <Panel aria-labelledby="demo-title">
        <SectionHeading id="demo-title" title="Demo accounts">
          Password for every account: <code className="rounded bg-table-head px-1.5 py-0.5 text-sm">{DEMO_PASSWORD}</code>
        </SectionHeading>
        <Table>
          <THead>
            <Th scope="col">Person</Th>
            <Th scope="col" className="hidden md:table-cell">Role</Th>
            <Th scope="col">
              <span className="sr-only">Use account</span>
            </Th>
          </THead>
          <tbody>
            {DEMO_ACCOUNTS.map((account) => (
              <tr key={account.email}>
                <Th scope="row">
                  {account.who}
                  <span className="block text-sm font-normal text-muted">{account.email}</span>
                  <span className="block text-sm font-normal text-muted md:hidden">{account.role}</span>
                </Th>
                <Td className="hidden text-sm md:table-cell">{account.role}</Td>
                <Td className="text-right">
                  <Button aria-label={`Use ${account.who}'s account`} onClick={() => fill(account.email)} className="min-h-9 px-3 py-1.5">
                    Use
                  </Button>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </div>
  );
}
