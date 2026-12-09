"use server";

import { APIError } from "better-auth/api";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { pool } from "@/db/pool";
import { findActor } from "@/db/queries/users";
import { auth } from "@/lib/auth";
import { homePathFor } from "@/lib/session";

export type SignInState = { message: string; email: string } | null;

const signInSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
  next: z.string().optional(),
});

/** Only follow same-site paths after signing in. */
function safeNextPath(next: string | undefined): string | null {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : null;
}

export async function signIn(_previous: SignInState, formData: FormData): Promise<SignInState> {
  const parsed = signInSchema.safeParse(Object.fromEntries(formData));
  const email = String(formData.get("email") ?? "");
  if (!parsed.success) return { message: "Enter your email and password.", email };

  let userId: string;
  try {
    // The nextCookies() plugin sets the session cookie on this response.
    const result = await auth.api.signInEmail({
      body: { email: parsed.data.email, password: parsed.data.password },
      headers: await headers(),
    });
    userId = result.user.id;
  } catch (error) {
    if (error instanceof APIError) return { message: "That email and password don't match a demo account.", email };
    throw error;
  }
  const actor = await findActor(pool, userId);
  redirect(safeNextPath(parsed.data.next) ?? (actor ? homePathFor(actor) : "/catalog"));
}

export async function signOut(): Promise<void> {
  await auth.api.signOut({ headers: await headers() });
  redirect("/sign-in");
}
