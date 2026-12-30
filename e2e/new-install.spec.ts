// M6 "done": a brand-new install, set up using only the screens and one CSV file, ends with someone clocked in.
import { test, expect, devices } from "@playwright/test";
import { E2E } from "../playwright.config.ts";
import { acceptConfirms } from "./confirm.ts";
test.beforeEach(({ page }) => acceptConfirms(page));

test("a new organization goes from empty to a working kiosk", async ({ page, browser }) => {
  test.setTimeout(180_000);

  // 1. First run: the home page sends a new install to setup.
  await page.goto("/");
  await page.waitForURL("**/setup");
  await page.getByLabel("Organization name").fill("Bayside Hotel");
  await page.getByLabel("Time zone").selectOption("America/Chicago");
  await page.getByLabel("Your name").fill("Sam Lee");
  await page.getByLabel("Your email").fill("sam@bayside.test");
  await page.getByLabel("Password", { exact: true }).fill("bayside-owner-pw");
  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(page.getByRole("heading", { name: "Sign in", level: 1 })).toBeVisible({ timeout: 60_000 }); // first visit compiles in dev
  await page.getByRole("textbox", { name: "Email", exact: true }).fill("sam@bayside.test"); // role queries skip the hidden previous page
  await page.getByRole("textbox", { name: "Password", exact: true }).fill("bayside-owner-pw");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/manager/timesheets");

  // 2. Departments and jobs.
  await page.getByRole("link", { name: "Departments and jobs" }).click();
  for (const [dept, job] of [["Front Desk", "Front desk agent"], ["Housekeeping", "Room attendant"]]) {
    await page.getByLabel("New department").fill(dept);
    await page.getByRole("button", { name: "Add department" }).click();
    const card = page.getByTestId(`dept-${dept}`);
    await card.getByLabel(`New job in ${dept}`).fill(job);
    await card.getByRole("button", { name: "Add job" }).click();
    await expect(card).toContainText(job);
  }

  // 3. Import staff from CSV. The first try has a typo; nothing is saved until it's fixed.
  await page.getByRole("link", { name: "People" }).click();
  await page.getByRole("link", { name: "Import from Excel or CSV" }).click();
  const header = "first_name,last_name,employee_id,job,rate,phone,pin\n";
  const rows = ["Nia,Cole,101,Front desk agent,18.50,,", "Nia,Cole,101,Room attendant,17,,", "Omar,Diaz,102,Pool attendant,17,,"];
  const upload = (text: string) => page.getByLabel("Upload Excel file").setInputFiles({ name: "staff.csv", mimeType: "text/csv", buffer: Buffer.from(text) });
  await upload(header + rows.join("\n"));
  await page.getByRole("button", { name: "Check file" }).click();
  await expect(page.locator("main [role=alert]").first()).toContainText("Fix the rows marked below");
  await expect(page.getByText('no job called "Pool attendant"')).toBeVisible();
  await page.getByLabel("job, row 4").fill("Room attendant"); // fixed in the preview
  await page.getByRole("button", { name: "Check file" }).click();
  await expect(page.getByText("Ready to import 2 people")).toBeVisible();
  await page.getByRole("button", { name: "Import people" }).click();
  await expect(page.getByTestId("imported-pins")).toBeVisible(); // textContent() below doesn't wait out the confirm dialog
  const nia = page.getByTestId("imported-pins").getByRole("row", { name: /Nia Cole/ });
  const pin = (await nia.getByRole("cell").nth(2).textContent())!.trim();
  expect(pin).toMatch(/^\d{4,5}$/);

  // 4. Add a kiosk and get its setup code.
  await page.getByRole("link", { name: "Kiosks" }).click();
  await page.getByLabel("Kiosk name").fill("Front desk iPad");
  await page.getByRole("button", { name: "Add kiosk" }).click();
  await expect(page.getByTestId("setup-code")).toBeVisible();
  const code = (await page.getByTestId("setup-code").textContent())!.trim();
  expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);

  // 5. On the iPad: register with the code, then Nia clocks in for her front desk job.
  const ipad = await browser.newContext({ ...devices["iPad (gen 7) landscape"], baseURL: E2E.emptyUrl, permissions: ["camera"] });
  const kiosk = await ipad.newPage();
  await kiosk.goto("/kiosk");
  await kiosk.getByLabel("Setup code").fill(code.toLowerCase());
  await kiosk.getByRole("button", { name: "Register this kiosk" }).click();
  await expect(kiosk.getByText("Enter your PIN")).toBeVisible();
  await expect(kiosk.getByRole("img", { name: "Staff Timeclock" })).toBeVisible(); // the logo
  for (const d of pin) await kiosk.getByRole("button", { name: d, exact: true }).click();
  await kiosk.getByRole("button", { name: "Enter", exact: true }).click();
  await expect(kiosk.getByRole("heading", { name: "Hi, Nia" })).toBeVisible({ timeout: 60_000 }); // first PIN compiles in dev
  await kiosk.waitForFunction(() => (document.querySelector("video")?.videoWidth ?? 0) > 0);
  await kiosk.getByRole("button", { name: "Clock in as Front desk agent" }).click();
  await expect(kiosk.getByRole("status")).toContainText("Nia Cole, Front desk agent");
  await ipad.close();

  // 6. The manager sees her on shift today.
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  await page.goto(`/manager/timesheets?from=${today}&to=${today}`);
  await page.getByRole("link", { name: "Nia Cole" }).click();
  await expect(page.getByLabel("Nia Cole time card")).toContainText("On shift now");
});
