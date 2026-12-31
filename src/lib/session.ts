import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { pool } from "@/db/pool";
import { findActor } from "@/db/queries/users";
import { auth, staffOidc, staffDirectory } from "@/lib/auth";
import { staffSessionAllowed } from "@/lib/staff-auth";
import type { Actor } from "@/rentals/types";

/**
 * The signed-in person for this request, or null. Better Auth checks the session token
 * against auth_sessions; the role and company are then read fresh from app_users.
 * Wrapped in React's cache() so one request reads the session once.
 */
export const getCurrentActor = cache(async (): Promise<Actor | null> => {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  const actor = await findActor(pool, session.user.id);
  if (!actor || !await staffSessionAllowed(pool, staffOidc?.issuer, actor.id, session.session.id, actor.role, Boolean(staffDirectory))) return null;
  return actor;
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
