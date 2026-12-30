import { DEMO } from "../src/server/seed.ts";
import { sheetRows } from "../src/lib/unzip.ts";
import { test, expect, type Page } from "@playwright/test";
import { E2E } from "../playwright.config.ts";
import { acceptConfirms } from "./confirm.ts";

// Runs after the other desktop tests (files run in name order), and puts things back at the end, so the rest of the
// demo organization still has one worker type.

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/manager/timesheets");
}

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => acceptConfirms(page));

test("the owner adds security guards: their own ID, weekly limit, filters and Excel file", async ({ page }) => {
  await signIn(page, DEMO.owner.email, DEMO.owner.password);

  // Settings: add the type.
  await page.goto("/manager/settings");
  const add = page.getByRole("group", { name: "Add a worker type" });
  await add.getByLabel("Name of new worker type").fill("Security guard");
  await expect(add.getByLabel("ID name for new worker type")).toHaveValue("Employee ID");
  await add.getByLabel("Usual weekly limit for new worker type").fill("40");
  await page.getByRole("button", { name: "Save settings" }).click(); // one Save for the whole page
  await expect(page.getByRole("group", { name: "Worker type Security guard" })).toBeVisible();

  // Add a guard: the form follows the type.
  await page.goto("/manager/employees/new");
  await page.getByLabel("Worker type").selectOption({ label: "Security guard" });
  await expect(page.getByLabel("Weekly hour limit")).toHaveValue("40");
  await expect(page.getByLabel("Employee ID")).toBeVisible();
  await page.getByLabel("First name").fill("Gus");
  await page.getByLabel("Last name").fill("Ward");
  await page.getByLabel("Location").selectOption({ label: "Downtown" });
  await page.getByLabel("Employee ID").fill("G-100");
  await page.getByRole("checkbox", { name: "Night auditor", exact: true }).check();
  await page.getByLabel("Hourly rate for Night auditor").fill("21");
  await page.getByRole("button", { name: "Add person" }).click();
  await expect(page.getByTestId("new-pin")).toBeVisible();
  const gusPin = (await page.getByTestId("new-pin").textContent())!.replace(/\D/g, "");

  // The kiosk now starts with a tile per type, and Gus's PIN only works under Security guard.
  const kiosk = await page.context().newPage();
  await kiosk.context().addCookies([{ name: "kiosk_device", value: DEMO.kioskToken, url: E2E.url }]);
  await kiosk.goto("/kiosk");
  const pin = async (digits: string) => {
    for (const d of digits) await kiosk.getByRole("button", { name: d, exact: true }).click();
    await kiosk.getByRole("button", { name: "Enter", exact: true }).click();
  };
  await kiosk.getByRole("button", { name: "Employee" }).click();
  await pin(gusPin);
  await expect(kiosk.locator("main [role=alert]")).toContainText("didn't match");
  await kiosk.getByRole("button", { name: "Back" }).click();
  await kiosk.getByRole("button", { name: "Security guard" }).click();
  await expect(kiosk.getByTestId("group")).toHaveText("Security guard");
  await pin(gusPin);
  await expect(kiosk.getByRole("heading", { name: /Gus/ })).toBeVisible();
  await kiosk.close();

  // The list: everyone under a heading per type, and a tab for each.
  await page.goto("/manager/employees");
  await expect(page.getByRole("heading", { name: "People" })).toBeVisible();
  await expect(page.getByRole("rowheader", { name: "Security guard (1)" })).toBeVisible();
  await expect(page.getByRole("rowheader", { name: /^Employee/ })).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Worker types" });
  await tabs.getByRole("link", { name: "Security guard 1" }).click();
  await page.waitForURL(/type=/);
  const typeId = new URL(page.url()).searchParams.get("type")!;
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Ward, Gus");
  await expect(tabs.getByRole("link", { name: "Security guard" })).toHaveAttribute("aria-current", "page");
  await expect(rows.first()).toContainText("40h");

  // The other pages: the same tabs, and Timesheets adds up each type.
  for (const path of ["now", "schedule", "requests"]) {
    await page.goto(`/manager/${path}`);
    await expect(tabs.getByRole("link")).toHaveCount(3); // All, Security guard, Employee
  }
  await page.goto("/manager/timesheets?from=2026-11-01&to=2026-11-07");
  await expect(page.getByRole("row", { name: /^Security guard total/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /^Employee total/ })).toBeVisible();

  // Timesheets for guards only: the Excel file calls the ID column "Employee ID".
  await page.goto(`/manager/timesheets?from=2026-11-01&to=2026-11-07&type=${typeId}`);
  await expect(page.getByTestId("totals")).toContainText("All security guards");
  const res = await page.request.get(`/api/export?from=2026-11-01&to=2026-11-07&type=${typeId}`);
  expect(res.status()).toBe(200);
  const header = sheetRows(Buffer.from(await res.body()), 1).find((r) => r.includes("Hourly rate"))!;
  expect(header.slice(0, 2)).toEqual(["Employee", "Employee ID"]);

  // Clean up: Gus never worked, so he's deleted outright; then the type, which nobody had, is removed.
  await page.goto("/manager/employees?type=" + typeId);
  await page.getByRole("link", { name: "Ward, Gus" }).click();
  await page.getByRole("button", { name: "Delete person" }).click();
  await page.getByRole("button", { name: "Yes, delete" }).click();
  await page.waitForURL("**/manager/employees");
  await page.goto("/manager/settings");
  await page.getByRole("button", { name: "Remove Security guard" }).click();
  await expect(page.getByRole("group", { name: "Worker type Security guard" })).toHaveCount(0); // removed, not just turned off
});
