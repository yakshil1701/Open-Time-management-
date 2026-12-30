import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { beforeAll } from "vitest";
import type { DB } from "./db/client.ts";
import { emptyDb } from "./test-db.ts";
import { listEmployees, listPunches, type Actor } from "./access.ts";
import { verifyChain } from "./chain.ts";
import { seed } from "./seed.ts";
import { computeTimesheet } from "../lib/hours.ts";
import { parseSettings } from "../lib/settings.ts";

const TZ = "America/New_York";
const ms = (iso: string) => DateTime.fromISO(iso, { zone: TZ }).toMillis();
const manager: Actor = { kind: "user", userId: "user-jordan-kim", propertyId: "demo", role: "manager" };

describe("demo organization seed", () => {
  let db: DB;
  beforeAll(async () => { db = emptyDb(); await seed(db); });
  const week = async (employeeId: string) => await listPunches(db, manager, { employeeId, from: ms("2026-11-01"), to: ms("2026-11-08") });

  it("creates 15 employees and an intact tamper-evidence chain", async () => {
    expect((await db.find("employees"))).toHaveLength(15);
    expect(await verifyChain(db, "punches")).toEqual({ ok: true });
  });

  it("refuses to seed twice", async () => {
    await expect((async () => seed(db))()).rejects.toThrow(/already has data/);
  });

  it("includes the edge cases", async () => {
    const all = (await db.find("punches"));
    expect(all.filter((p) => p.source === "system")).toHaveLength(1);
    expect(all.filter((p) => p.offline).length).toBeGreaterThan(0);
    expect(all.filter((p) => p.source === "manager")).toHaveLength(1);

    const devonSat = (await week("emp-devon-price")).filter((p) => p.at >= ms("2026-11-07"));
    expect(devonSat.map((p) => p.type)).toEqual(["in"]); // never clocked out

    const maria = await week("emp-maria-lopez");
    const wed = maria.filter((p) => p.at >= ms("2026-11-04") && p.at < ms("2026-11-05"));
    expect(wed.at(-1)).toMatchObject({ type: "out", at: ms("2026-11-04T15:31"), source: "manager" });
  });

  it("produces exactly the planned flags and Maria's overtime in the first two weeks", async () => {
    const settings = parseSettings({});
    const flags: string[] = [];
    let mariaOt = 0;
    for (const e of await listEmployees(db, manager)) {
      const t = computeTimesheet(await listPunches(db, manager, { employeeId: e.id, from: ms("2026-10-24"), to: ms("2026-11-09") }),
        { settings, timezone: TZ, now: ms("2026-11-10T12:00"), from: "2026-10-25", to: "2026-11-07" });
      t.shifts.forEach((sh) => sh.flags.forEach((f) => flags.push(`${e.firstName} ${sh.workday} ${f}`)));
      if (e.firstName === "Maria") mariaOt = t.weeks.find((w) => w.start === "2026-11-01")!.totals.overtime;
    }
    expect(flags.sort()).toEqual([
      "Devon 2026-11-07 missing_out", "Maria 2026-11-04 edited", "Priya 2026-11-04 offline", "Samuel 2026-11-05 auto_clock_out", "Tom 2026-10-30 long_shift",
    ]);
    expect(mariaOt).toBe(95);
  });

  it("puts the overnight shift across the clock change at 9.5 real hours", async () => {
    const night = await listPunches(db, manager, { employeeId: "emp-samuel-okafor", from: ms("2026-10-31T22:00"), to: ms("2026-11-01T09:00") });
    const inAt = night.find((p) => p.type === "in")!.at, outAt = night.find((p) => p.type === "out")!.at;
    expect((outAt - inAt) / 3600_000).toBe(9.5); // 23:00 to 07:30 with 1:00-2:00 happening twice
  });
});
