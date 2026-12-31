import { handleAuth } from "@/lib/auth";

// Better Auth's HTTP endpoints (/api/auth/*). The demo signs in through server actions,
// but the handler is here so session endpoints work like any Better Auth app.
export const GET = handleAuth;
export const POST = handleAuth;
