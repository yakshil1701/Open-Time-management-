import { DEMO } from "../src/server/seed.ts";
import { sheetRows } from "../src/lib/unzip.ts";
import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { e2eDb } from "../scripts/e2e-db.ts";
import { hashPassword } from "../src/server/secrets.ts";
import { acceptConfirms } from "./confirm.ts";

const WEEK = "/manager/timesheets?from=2026-11-01&to=2026-11-07"; // the demo data runs Oct 25 to Nov 9

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function fix(page: Page, label: string, date: string, time: string, reason: string) {
  await page.getByRole("button", { name: `Fix ${label}` }).click();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Save new time" }) });
  await form.getByLabel("Date").fill(date);
  await form.getByLabel("Time").fill(time);
  await form.getByRole("textbox", { name: /Reason/ }).fill(reason);
  await form.getByRole("button", { name: "Save new time" }).click();
  return form;
}

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => acceptConfirms(page));

test("a manager fixes problem shifts, filters timesheets, and downloads Excel", async ({ page }) => {
  test.setTimeout(120_000); // the whole manager workflow, end to end
  await page.goto("/manager/timesheets");
  await expect(page).toHaveURL(/\/login/); // signed out: sent to sign-in

  await signIn(page, DEMO.manager.email, "not-the-password");
  await expect(page.locator("main [role=alert]")).toContainText("don't match");
  await signIn(page, DEMO.manager.email, DEMO.manager.password);
  await expect(page).toHaveURL(/\/manager\/timesheets/);
  await page.goto(WEEK);
  await expect(page.getByTestId("range")).toHaveText("Nov 1 to Nov 7, 2026");
  await expect(page.getByTestId("range-status")).toContainText("2 shifts need fixing and pay 0");
  await expect(page.getByRole("link", { name: "Payroll export" })).toHaveCount(0); // its table and Excel file are here now
  const samuelRow = page.getByRole("row", { name: /Samuel Okafor/ });
  await expect(samuelRow).toContainText("5013"); // employee ID
  await expect(samuelRow).toContainText("Night auditor");
  await expect(samuelRow).toContainText("$21.00");
  await expect(page.getByRole("button", { name: /Approve/ })).toHaveCount(0); // hours are tracked, not approved

  // Samuel: the system closed his shift after 16 hours. Set the real end time.
  await page.goto(`${WEEK}&employee=emp-samuel-okafor`);
  await fix(page, "Out Fri, Nov 6 3:00 PM", "2026-11-06", "07:30", "Normal end of night desk");
  await expect(page.getByText("was 3:00 PM")).toBeVisible();
  await expect(page.getByText("Jordan Kim: Normal end of night desk")).toBeVisible();

  // The night before, clocks fell back and 1:30 AM happened twice: the screen asks which one.
  await page.goto("/manager/timesheets?from=2026-10-31&to=2026-10-31&employee=emp-samuel-okafor");
  const form = await fix(page, "In Sat, Oct 31 11:00 PM", "2026-11-01", "01:30", "Started after the clock change");
  await expect(form.getByRole("alert")).toContainText("happened twice");
  await form.getByLabel(/1:30 AM EST/).check();
  await form.getByRole("button", { name: "Save new time" }).click();
  await expect(form).toBeHidden();
  await page.goto("/manager/timesheets?from=2026-11-01&to=2026-11-01&employee=emp-samuel-okafor"); // the shift now starts on Nov 1
  await expect(page.getByText("Jordan Kim: Started after the clock change")).toBeVisible();

  // Devon never clocked out on Saturday.
  await page.goto(`${WEEK}&employee=emp-devon-price`);
  await page.getByRole("button", { name: "Add clock-out" }).click();
  await page.getByLabel("Time", { exact: true }).fill("15:30");
  await page.getByRole("textbox", { name: /Reason/ }).fill("Left at 3:30, confirmed with Devon");
  await page.getByRole("button", { name: "Add punch" }).click();
  await expect(page.getByText("Jordan Kim: Left at 3:30, confirmed with Devon")).toBeVisible();
  await expect(page.getByTestId("range-status")).toContainText("Every shift is complete.");

  await page.getByRole("link", { name: "Close time card" }).click();
  await expect(page.getByLabel("Devon Price time card")).toHaveCount(0);

  // Filters: two dates on one calendar, one location, one person.
  const filters = page.getByRole("form", { name: "Filters" });
  const tick = async (filter: string, option: string) => { // each filter is a popover of checkboxes
    const group = filters.getByRole("group", { name: filter });
    await group.locator("summary").click();
    await group.getByRole("checkbox", { name: option }).check();
  };
  const pickDates = async (first: string, last: string) => {
    await filters.getByRole("button", { name: /^Dates/ }).click();
    const calendar = page.getByRole("dialog", { name: "Pick dates" });
    await calendar.getByRole("button", { name: first, exact: true }).click();
    await expect(calendar).toContainText("Now pick the last day.");
    await calendar.getByRole("button", { name: last, exact: true }).click();
    await expect(calendar).toBeHidden();
  };
  await pickDates("Sun, Nov 1, 2026", "Mon, Nov 30, 2026");
  await tick("Location", "Riverside");
  await filters.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("range")).toHaveText("November 2026");
  await expect(page.getByRole("link", { name: "Samuel Okafor" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Devon Price" })).toHaveCount(0); // Downtown
  await tick("Person", "Okafor, Samuel");
  await filters.getByRole("button", { name: "Apply" }).click();
  await page.waitForURL(/person=emp-samuel-okafor/);
  await expect(page.locator("main tbody tr")).toHaveCount(1);
  await expect(page.locator("main tfoot")).toHaveCount(0); // no total for one person
  await expect(page.getByLabel("Samuel Okafor time card")).toHaveCount(0); // opens only when the name is clicked
  await page.getByRole("link", { name: "Samuel Okafor" }).click();
  const card = page.getByLabel("Samuel Okafor time card");
  await expect(card).toContainText("Mon, Nov 2");
  await expect(card).not.toContainText("Week of");
  await card.getByRole("link", { name: "Close time card" }).click();
  await expect(card).toHaveCount(0);

  // Excel: just the table, or the table and every shift.
  const excel = async (option: string) => {
    await page.locator("summary", { hasText: "Download Excel" }).click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: option }).click()]);
    const file = readFileSync((await download.path())!);
    return { name: download.suggestedFilename(), ...(option === "Just this table" ? { summary: sheetRows(file, 1), shifts: [] } : { shifts: sheetRows(file, 1), summary: sheetRows(file, 2) }) };
  };
  await page.goto("/manager/timesheets?from=2026-11-01&to=2026-11-30");
  await expect(page.getByTestId("range-status")).toHaveText("Every shift is complete.");
  const month = await excel("This table and every shift");
  expect(month.name).toBe("payroll-2026-11-01-to-2026-11-30-with-shifts.xlsx");
  expect(new Set(month.shifts.slice(1).map((r) => r[8]))).toEqual(new Set(["OK"]));
  expect(new Set(month.shifts.slice(1).map((r) => r[2]))).toEqual(new Set(["Downtown", "Riverside"]));

  await pickDates("Sun, Nov 1, 2026", "Sat, Nov 7, 2026");
  await tick("Location", "Riverside");
  await filters.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("range")).toHaveText("Nov 1 to Nov 7, 2026"); // the person list is now Riverside's
  await tick("Person", "Okafor, Samuel");
  await filters.getByRole("button", { name: "Apply" }).click();
  await page.waitForURL(/person=emp-samuel-okafor/);
  // One person: nothing to choose, the file lists each shift's times.
  const [one] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download Excel" }).click()]);
  expect(one.suggestedFilename()).toBe("payroll-samuel-okafor-2026-11-01-to-2026-11-07.xlsx");
  const rows = sheetRows(readFileSync((await one.path())!), 1);
  expect(rows[6].slice(0, 3)).toEqual(["Samuel Okafor", "5013", "Riverside"]);
  const shifts = rows.slice(rows.findIndex((r) => r[1] === "Clock in") + 1);
  expect(shifts.length).toBeGreaterThan(0);
  expect(shifts.every((r) => /[AP]M/.test(String(r[1])) && /[AP]M/.test(String(r[2])) && r[3] === "OK")).toBe(true);
  await expect(page.getByTestId("downloads")).toContainText("Nov 1 to Nov 7, 2026, Samuel Okafor: downloaded by Jordan Kim");
});

test("staff access is saved, and a shift can repeat every 2 weeks", async ({ page }) => {
  await signIn(page, DEMO.owner.email, DEMO.owner.password);
  await page.waitForURL("**/manager/timesheets");
  await page.goto("/manager/settings");
  await expect(page.getByRole("heading", { name: "Pay periods" })).toHaveCount(0);
  await expect(page.getByText(/meal break/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Change access/ })).toHaveCount(0); // staff have their own page
  // Staff access: per-section levels. Saving Jordan's current levels changes nothing but is logged.
  await page.getByRole("group", { name: "Setup" }).getByRole("link", { name: "Staff access" }).click();
  await page.getByRole("button", { name: "Change access for Jordan Kim" }).click();
  const acc = page.getByRole("form", { name: "Access for Jordan Kim" });
  await expect(acc.getByLabel("Settings access for Jordan Kim")).toHaveValue("0");
  await expect(acc.getByLabel("Kiosks access for Jordan Kim")).toHaveValue("3");
  await acc.getByRole("button", { name: "Save access" }).click();
  await expect(acc.getByRole("status")).toHaveText("Access saved.");

  // Samuel (Riverside) works every second Friday from Jan 8, 2027: Jan 8, Jan 22, Feb 5.
  await page.goto("/manager/schedule?view=month&date=2027-01-01&location=location-riverside&person=emp-samuel-okafor");
  await page.getByRole("button", { name: "Add a shift on Fri, Jan 8" }).click();
  const form = page.getByRole("dialog", { name: "Add a shift" });
  await form.getByLabel("Start").fill("19:00");
  await form.getByLabel("End").fill("23:00");
  await form.getByLabel("Repeat").selectOption({ label: "Every 2 weeks" });
  await form.getByLabel("Until").fill("2027-02-05");
  await form.getByRole("button", { name: "Save shift" }).click();
  await expect(form).toBeHidden();
  for (const d of ["2027-01-08", "2027-01-22"]) await expect(page.getByTestId(`day-${d}`)).toContainText("Samuel Okafor");
  await expect(page.getByTestId("day-2027-01-15")).not.toContainText("Samuel Okafor");
  await page.getByRole("link", { name: "Next month" }).click();
  await expect(page.getByTestId("day-2027-02-05")).toContainText("7:00 PM to 11:00 PM");
});

test("punch photos need a manager sign-in", async ({ request }) => {
  const res = await request.get("/api/photos/2026/11/00000000-0000-0000-0000-000000000000.jpg");
  expect(res.status()).toBe(401);
});

test("on a shared computer, the manager signs out and the owner signs in", async ({ page }) => {
  await signIn(page, DEMO.manager.email, DEMO.manager.password);
  await page.waitForURL("**/manager/timesheets");
  const sidebar = page.getByRole("complementary").first();
  await expect(sidebar).toContainText("Jordan Kim");
  await page.getByRole("button", { name: "Sign out" }).click({ timeout: 5_000 });
  await page.waitForURL("**/login");
  await signIn(page, DEMO.owner.email, DEMO.owner.password);
  await page.waitForURL("**/manager/timesheets");
  await expect(sidebar).toContainText("Alex Morgan");
  await expect(page.getByRole("link", { name: "Settings" })).toBeVisible();
});

test("a manager changes their own password", async ({ page }, info) => {
  // Own account per browser project: both projects share the test database.
  const email = `pat-${info.project.name}@demo.test`;
  await e2eDb("demo").insert("users", { id: randomUUID(), propertyId: "demo", email, name: "Pat Lee", role: "manager", passwordHash: hashPassword("first-password-1") });

  await signIn(page, email, "first-password-1");
  await page.getByRole("link", { name: "Change password" }).click();
  const form = page.locator("main form");
  await form.getByLabel("Current password").fill("wrong-password-1");
  await form.getByLabel("New password", { exact: true }).fill("second-password-2");
  await form.getByLabel("New password again").fill("second-password-2");
  await form.getByRole("button", { name: "Change password" }).click();
  await expect(form.getByRole("alert")).toHaveText(/isn't your current password/);

  await form.getByLabel("Current password").fill("first-password-1");
  await form.getByLabel("New password", { exact: true }).fill("second-password-2");
  await form.getByLabel("New password again").fill("second-password-2");
  await form.getByRole("button", { name: "Change password" }).click();
  await expect(form.getByRole("status")).toHaveText(/Password changed/);

  await page.getByRole("button", { name: "Sign out" }).click();
  await signIn(page, email, "first-password-1");
  await expect(page.locator("main [role=alert]")).toHaveText(/don't match/);
  await signIn(page, email, "second-password-2");
  await expect(page).toHaveURL(/\/manager\/timesheets/);
});
