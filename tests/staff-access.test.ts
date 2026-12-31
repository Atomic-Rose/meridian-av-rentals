import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(), findActor: vi.fn(), query: vi.fn(),
  work: vi.fn(), staffView: vi.fn(), listRentals: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db/pool", () => ({ pool: { query: mocks.query } }));
vi.mock("@/db/queries/users", () => ({ findActor: mocks.findActor }));
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: mocks.getSession } },
  staffOidc: { issuer: "https://identity.example/realms/staff" },
  staffDirectory: null,
}));
vi.mock("@/rentals/workflow", () => ({
  issueQuote: mocks.work, replaceUnit: mocks.work, recordPickup: mocks.work, recordReturn: mocks.work,
}));
vi.mock("@/db/queries/rentals", () => ({ listAllRentals: mocks.listRentals }));
vi.mock("@/rentals/views", () => ({ getStaffRentalView: mocks.staffView }));

import { getCurrentActor } from "@/lib/session";
import { issueQuote, replaceUnit, recordPickup, recordReturn } from "@/app/actions/rentals";
import StaffQueue from "@/app/staff/rentals/page";
import StaffDetail from "@/app/staff/rentals/[id]/page";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: "staff" }, session: { id: "old-password-session" } });
  mocks.findActor.mockResolvedValue({ id: "staff", role: "coordinator", name: "Staff" });
  mocks.query.mockResolvedValue({ rowCount: 0 });
});

describe("staff request boundaries", () => {
  it("rejects an old password session even when the user has a staff role", async () => {
    expect(await getCurrentActor()).toBeNull();
  });
  it("redirects both staff pages before reading rental data for an unmarked session", async () => {
    await expect(StaffQueue()).rejects.toThrow("REDIRECT:/sign-in");
    await expect(StaffDetail({ params: Promise.resolve({ id: "1042" }) } as Parameters<typeof StaffDetail>[0])).rejects.toThrow("REDIRECT:/sign-in");
    expect(mocks.listRentals).not.toHaveBeenCalled();
    expect(mocks.staffView).not.toHaveBeenCalled();
  });
  it("denies every staff action before the workflow for an unmarked session", async () => {
    for (const result of [
      await issueQuote(1042, { camera: "85.00" }),
      await replaceUnit(1042, 1, "CAM-015"),
      await recordPickup(1042, ["CAM-014"]),
      await recordReturn(1042, { "CAM-014": "serviceable" }),
    ]) expect(result.ok).toBe(false);
    expect(mocks.work).not.toHaveBeenCalled();
  });
  it("passes a marked session's fresh actor to workflow authorization", async () => {
    mocks.query.mockResolvedValue({ rowCount: 1 });
    mocks.work.mockResolvedValue({ ok: false, message: "Role denied" });
    expect(await recordPickup(1042, [])).toEqual({ ok: false, message: "Role denied" });
    expect(mocks.work).toHaveBeenCalledWith(expect.objectContaining({ role: "coordinator" }), 1042, []);
  });
});
