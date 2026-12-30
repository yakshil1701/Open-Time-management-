// The organization's main story: a manager gives a person access and plans shifts; the person sees them on their phone.
import { test, expect, devices, type Page } from "@playwright/test";
import { DEMO } from "../src/server/seed.ts";
import { E2E } from "../playwright.config.ts";
import { acceptConfirms } from "./confirm.ts";
test.beforeEach(({ page }) => acceptConfirms(page));

const EMAIL = "nia.cole@gmail.com";

// No Google key in tests, so the Google button opens the stand-in page.
async function google(page: Page, email: string) {
  await page.goto("/login");
  await page.getByRole("link", { name: "Sign in with Google" }).click();
  await page.getByRole("textbox", { name: "Sign in as this Google email" }).fill(email);
  await page.getByRole("button", { name: "Continue" }).click();
}

test("a person sees the schedule as the manager changes it, until they're deleted", async ({ page, browser }) => {
  test.setTimeout(180_000);

  // The manager signs in with Google and adds Nia with her email.
  await google(page, DEMO.manager.email);
  await page.waitForURL("**/manager/timesheets");
  await page.goto("/manager/employees/new");
  await page.getByLabel("First name").fill("Nia");
  await page.getByLabel("Last name").fill("Cole");
  await page.getByLabel("Location").selectOption({ label: "Downtown" });
  await page.getByLabel("Google email").fill(EMAIL);
  await page.getByLabel("Weekly hour limit").fill("5");
  await page.getByRole("checkbox", { name: "Server", exact: true }).check();
  await page.getByLabel("Hourly rate for Server").fill("15.50");
  await page.getByRole("button", { name: "Add person" }).click();
  await expect(page.getByTestId("new-pin")).toBeVisible();
  // Leaving and coming back gives an empty form: the PIN is never shown again (Next keeps left pages mounted, hidden).
  await page.getByRole("navigation").getByRole("link", { name: "People" }).click();
  await page.getByRole("link", { name: "Add person" }).click();
  await expect(page.getByLabel("First name")).toHaveValue("");
  await expect(page.getByTestId("new-pin")).toHaveCount(0);

  // Nia, on her phone: signed in, nothing planned yet.
  const phone = await browser.newContext({ ...devices["Pixel 7"], baseURL: E2E.url });
  const nia = await phone.newPage();
  await google(nia, "stranger@gmail.com");
  await expect(nia.locator("main [role=alert]")).toContainText("Ask your manager to add your email");
  await google(nia, EMAIL.toUpperCase());
  await nia.waitForURL("**/portal");
  await expect(nia.getByRole("heading", { name: "Hi, Nia" })).toBeVisible();
  await expect(nia.getByTestId("next-shift")).toContainText("Nothing scheduled yet");
  await expect(nia.getByTestId("hours")).toContainText("This week");
  await nia.getByRole("link", { name: "Month" }).click();
  await expect(nia.getByTestId("hours")).toContainText("This month");
  await nia.getByRole("link", { name: "Week" }).click();
  await expect(nia.getByTestId("hours")).toContainText("This week");
  await expect(nia.getByRole("button", { name: /clock/i })).toHaveCount(0);

  // The manager plans next week and the one after.
  await page.goto("/manager/schedule");
  await page.getByRole("link", { name: "Next week" }).click();
  await page.waitForURL("**/manager/schedule?view=week&date=*");
  await page.getByRole("button", { name: /^Add a shift for Nia Cole/ }).nth(2).click();
  const form = page.getByRole("dialog", { name: "Add a shift" });
  await expect(form.getByLabel("Location")).toHaveValue("location-downtown"); // her own location by default
  await form.getByLabel("Location").selectOption({ label: "Riverside" }); // but she can work at any
  await expect(form).toContainText("Nia is usually at Downtown.");
  await form.getByLabel("Start").fill("09:00");
  await form.getByLabel("End").fill("13:00");
  await form.getByLabel("Note (optional)").fill("Room 204");
  await form.getByLabel("Repeat").selectOption({ label: "Every week" });
  const first = await form.getByLabel("Date").inputValue();
  const second = new Date(Date.parse(first) + 7 * 86_400_000).toISOString().slice(0, 10);
  await form.getByLabel("Until").fill(second);
  await form.getByRole("button", { name: "Save shift" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByTestId("row-Nia Cole")).toContainText("9:00 AM to 1:00 PM");
  await expect(page.getByTestId("row-Nia Cole")).toContainText("4h of 5h");
  await expect(page.getByTestId("row-Nia Cole")).toContainText("Riverside Server");

  await nia.reload();
  await expect(nia.getByTestId("next-shift")).toContainText("9:00 AM to 1:00 PM");
  await expect(nia.getByTestId("next-shift")).toContainText("Riverside location, Server: Room 204");
  await expect(nia.getByTestId("shifts")).toHaveCount(0); // this week: nothing yet
  await nia.getByRole("link", { name: "Next week" }).click();
  await expect(nia.getByTestId("shifts").getByRole("listitem")).toHaveCount(1);
  await nia.goto(`/portal?view=week&date=${second}`);
  await expect(nia.getByTestId("shifts")).toContainText("9:00 AM to 1:00 PM");
  await nia.goto("/portal");
  expect(await nia.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); // fits the phone

  // A longer shift goes over her 5-hour limit: warned, saved, and on her phone.
  await page.getByRole("button", { name: /^Edit Nia Cole/ }).click();
  const edit = page.getByRole("dialog", { name: "Edit shift" });
  await edit.getByLabel("End").fill("15:00");
  await edit.getByRole("button", { name: "Save shift" }).click();
  await expect(page.getByTestId("over-limit")).toContainText("Nia Cole (6h of 5h)");
  await nia.reload();
  await expect(nia.getByTestId("next-shift")).toContainText("9:00 AM to 3:00 PM");

  // She can't open the manager's pages or files.
  await nia.goto("/manager/schedule");
  await nia.waitForURL("**/portal");
  expect((await nia.request.get("/api/photos/2026/11/00000000-0000-0000-0000-000000000000.jpg")).status()).toBe(401);

  // Deleted: she's signed out at once and can't come back.
  await page.goto("/manager/employees");
  await page.getByRole("link", { name: "Cole, Nia" }).click();
  await page.getByRole("button", { name: "Delete person" }).click();
  await page.getByRole("button", { name: "Yes, delete" }).click();
  await page.waitForURL("**/manager/employees");
  await expect(page.getByRole("link", { name: "Cole, Nia" })).toHaveCount(0);
  await nia.goto("/portal");
  await nia.waitForURL("**/login");
  await google(nia, EMAIL);
  await nia.waitForURL("**/login?error=unknown");
  await phone.close();
});
