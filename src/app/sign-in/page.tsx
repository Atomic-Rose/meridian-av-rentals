import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SignInForm } from "@/components/sign-in-form";
import { Button, Notice, PageHeading } from "@/components/ui";
import { signInStaff } from "@/app/actions/auth";
import { staffOidc } from "@/lib/auth";
import { getCurrentActor, homePathFor } from "@/lib/session";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const actor = await getCurrentActor();
  if (actor) redirect(homePathFor(actor));
  const { next, staffError } = await searchParams;

  return (
    <main id="main" tabIndex={-1} className="shell pb-[70px] pt-6 md:pt-[38px]">
      <PageHeading title="Sign in" intro="Use one of the fictional demo accounts. Each role sees only what it is allowed to do." />
      {staffError && <Notice tone="error" role="alert">Staff sign-in was denied or could not be completed. Contact your administrator.</Notice>}
      {staffOidc && <form action={signInStaff} className="mb-6"><Button type="submit" variant="primary">Sign in with staff account</Button></form>}
      <SignInForm next={typeof next === "string" ? next : ""} />
    </main>
  );
}
