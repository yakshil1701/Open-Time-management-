import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import type { DB } from "./db/client.ts";
import { Forbidden, insertPunch, type Actor } from "./access.ts";
import { Invalid } from "./admin.ts";
import { createRequest, employeeHours, listRequests, openRequestCount, portalRequests, resolveRequest } from "./requests.ts";
import { rangeView, whosWorking } from "./timesheets.ts";
import { seededDb } from "./test-db.ts";

const TZ = "America/New_York";
const ms = (iso: string) => DateTime.fromISO(iso, { zone: TZ }).toMillis();
const NOW = ms("2026-11-11T08:00"); // this week Nov 8-14, last week Nov 1-7
const P = "demo";
const maria: Actor = { kind: "employee", employeeId: "emp-maria-lopez", propertyId: P };
const manager: Actor = { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" };

let db: DB;
beforeEach(async () => { db = await seededDb(); });

describe("an employee's own hours on the kiosk", () => {
  it("shows last week's shifts and totals, including overtime and corrections", async () => {
    const h = await employeeHours(db, maria, "previous", NOW);
    expect(h.period).toEqual({ start: "2026-11-01", end: "2026-11-07" });
    expect(h.totals.overtime).toBe(95);
    expect(h.dates).toHaveLength(7);
    const wed = h.days.find((d) => d.workday === "2026-11-04")!;
    expect(wed).toMatchObject({ role: "Front desk agent", outAt: ms("2026-11-04T15:31"), status: "ok", edited: true, unpaidBreakMinutes: 30 });
    expect(h.days.find((d) => d.workday === "2026-11-05")).toMatchObject({ role: "Server" });
  });

  it("lists this week's days only up to today, and marks unpaid shifts as pending", async () => {
    expect((await employeeHours(db, maria, "current", NOW)).dates).toEqual(["2026-11-08", "2026-11-09", "2026-11-10", "2026-11-11"]);
    const devon: Actor = { kind: "employee", employeeId: "emp-devon-price", propertyId: P };
    expect((await employeeHours(db, devon, "previous", NOW)).days.find((d) => d.workday === "2026-11-07")).toMatchObject({ status: "pending", outAt: null });
  });

  it("is only for the employee themselves", async () => {
    await expect((async () => employeeHours(db, manager, "current", NOW))()).rejects.toThrow(Forbidden);
  });
});

describe("correction requests", () => {
  const ask = async (input: { workDate: string; kind: string; note?: string }, who: Actor = maria) => await createRequest(db, who, input, "kiosk-staff-entrance", NOW);

  it("records a request from the kiosk and logs it", async () => {
    const id = await ask({ workDate: "2026-11-04", kind: "wrong_time", note: "I left at 3:45" });
    expect(await listRequests(db, manager, "open")).toEqual([expect.objectContaining({ id, firstName: "Maria", workDate: "2026-11-04", kind: "wrong_time", note: "I left at 3:45" })]);
    expect((await db.first("auditLog", { eq: { entityId: id } }))).toMatchObject({ action: "request.create", actor: "employee:emp-maria-lopez" });
    expect((await employeeHours(db, maria, "previous", NOW)).requests).toEqual([expect.objectContaining({ workDate: "2026-11-04", status: "open" })]);
  });

  it("takes a request from the employee portal, only ever for the person signed in", async () => {
    const id = await createRequest(db, maria, { workDate: "2026-11-04", kind: "missed_out", employeeId: "emp-james-carter" } as never, null, NOW);
    expect(await listRequests(db, manager, "open")).toEqual([expect.objectContaining({ id, firstName: "Maria", employeeId: "emp-maria-lopez", fromPortal: true })]);
    const mine = await portalRequests(db, maria, NOW);
    expect(mine.dates[0]).toBe("2026-11-11");
    expect(mine.dates.at(-1)).toBe("2026-11-01");
    expect(mine.requests).toEqual([expect.objectContaining({ id, workDate: "2026-11-04", status: "open" })]);
    expect((await portalRequests(db, { ...maria, employeeId: "emp-james-carter" }, NOW)).requests).toEqual([]);
    await expect((async () => portalRequests(db, manager, NOW))()).rejects.toThrow(Forbidden);
  });

  it("refuses bad requests", async () => {
    await expect((async () => ask({ workDate: "2026-11-12", kind: "missed_out" }))()).rejects.toThrow(/this week or last week/); // tomorrow
    await expect((async () => ask({ workDate: "2026-10-31", kind: "missed_out" }))()).rejects.toThrow(/this week or last week/); // too old
    await expect((async () => ask({ workDate: "2026-11-04", kind: "other" }))()).rejects.toThrow(/what's wrong/);
    await expect((async () => ask({ workDate: "2026-11-04", kind: "hack" }))()).rejects.toThrow(Invalid);
    await ask({ workDate: "2026-11-04", kind: "missed_out" });
    await expect((async () => ask({ workDate: "2026-11-04", kind: "wrong_time" }))()).rejects.toThrow(/already asked/);
    await expect((async () => createRequest(db, manager, { workDate: "2026-11-04", kind: "missed_out" }, null, NOW))()).rejects.toThrow(Forbidden);
  });

  it("shows on the timesheet until the manager answers", async () => {
    const id = await ask({ workDate: "2026-11-04", kind: "wrong_time" });
    expect((await rangeView(db, manager, { from: "2026-11-01", to: "2026-11-07" }, NOW)).openRequests).toBe(1);
    expect(await openRequestCount(db, manager)).toBe(1);

    await expect((async () => resolveRequest(db, manager, id, "dismissed", " "))()).rejects.toThrow(/Say why/);
    await resolveRequest(db, manager, id, "resolved", "Changed your clock-out to 3:45");
    expect((await rangeView(db, manager, { from: "2026-11-01", to: "2026-11-07" }, NOW)).openRequests).toBe(0);
    expect((await listRequests(db, manager, "closed"))[0]).toMatchObject({ status: "resolved", resolvedBy: "Jordan Kim", resolution: "Changed your clock-out to 3:45" });
    expect((await employeeHours(db, maria, "previous", NOW)).requests[0]).toMatchObject({ status: "resolved", resolution: "Changed your clock-out to 3:45" });
    await expect((async () => resolveRequest(db, manager, id, "resolved", ""))()).rejects.toThrow(/already handled/);
  });

  it("keeps organizations apart", async () => {
    const id = await ask({ workDate: "2026-11-04", kind: "missed_out" });
    const other: Actor = { ...manager, propertyId: "elsewhere" };
    await expect((async () => resolveRequest(db, other, id, "resolved", ""))()).rejects.toThrow(Forbidden);
    expect(await listRequests(db, other, "open")).toEqual([]);
  });
});

describe("who's working now", () => {
  it("lists people on shift and on break, not people who forgot to clock out days ago", async () => {
    const punch = async (employeeId: string, type: "in" | "break_start", at: number) =>
      await insertPunch(db, { id: randomUUID(), propertyId: P, employeeId, type, at, source: "kiosk", roleId: "role-front-desk-agent" });
    await punch("emp-james-carter", "in", NOW - 2 * 3600_000);
    await punch("emp-maria-lopez", "in", NOW - 3 * 3600_000);
    await punch("emp-maria-lopez", "break_start", NOW - 10 * 60_000);
    expect(await whosWorking(db, manager, null, NOW)).toEqual([
      expect.objectContaining({ name: "Maria Lopez", onBreak: true, since: NOW - 3 * 3600_000, breakSince: NOW - 10 * 60_000, job: "Front desk agent" }),
      expect.objectContaining({ name: "James Carter", onBreak: false, since: NOW - 2 * 3600_000, breakSince: null }),
    ]);
    expect(await whosWorking(db, manager, "location-riverside", NOW)).toEqual([]); // both are at Downtown
  });
});
