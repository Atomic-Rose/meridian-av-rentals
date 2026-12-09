import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { pool } from "@/db/pool";
import { findActor } from "@/db/queries/users";
import { auth } from "@/lib/auth";
import type { Actor } from "@/rentals/types";

/**
 * The signed-in person for this request, or null. Better Auth checks the session token
 * against auth_sessions; the role and company are then read fresh from app_users.
 * Wrapped in React's cache() so one request reads the session once.
 */
export const getCurrentActor = cache(async (): Promise<Actor | null> => {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  return findActor(pool, session.user.id);
});

/** For pages that need a signed-in person: sends everyone else to sign in, then back. */
export async function requireActor(returnTo: string): Promise<Actor> {
  const actor = await getCurrentActor();
  if (!actor) redirect(`/sign-in?next=${encodeURIComponent(returnTo)}`);
  return actor;
}

export function homePathFor(actor: Pick<Actor, "role">): string {
  return actor.role === "customer" ? "/catalog" : "/staff/rentals";
}
