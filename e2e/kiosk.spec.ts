import { DEMO } from "../src/server/seed.ts";
import { test, expect, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { e2eDb } from "../scripts/e2e-db.ts";
import { join } from "node:path";
import { E2E } from "../playwright.config.ts";
import { acceptConfirms } from "./confirm.ts";

const TOKEN = "demo-kiosk-token-staff-entrance";
const started = Date.now();

// Punches made by these tests (the seed data is all older).
const newPunches = async (employeeId: string) =>
  (await e2eDb("demo").find("punches", { eq: { employeeId }, orderBy: [["seq", "asc"]] }))
    .filter((p) => p.receivedAt >= started).map((p) => ({ type: p.type, offline: p.offline ? 1 : 0, photo: p.photo }));

async function openKiosk(page: Page, token = TOKEN) {
  await page.context().addCookies([{ name: "kiosk_device", value: token, url: E2E.url }]);
  await page.goto("/kiosk");
  await expect(page.getByText("Enter your PIN")).toBeVisible();
}

async function enterPin(page: Page, pin: string) {
  for (const d of pin) await page.getByRole("button", { name: d, exact: true }).click();
  await page.getByRole("button", { name: "Enter", exact: true }).click();
}

test.describe.configure({ mode: "serial" });

test("a new iPad is registered, then James clocks in with a photo", async ({ page }) => {
  await page.goto("/kiosk");
  await page.getByLabel("Setup code").fill("wrong-code-1234");
  await page.getByRole("button", { name: "Register this kiosk" }).click();
  await expect(page.locator("main [role=alert]")).toHaveText(/didn't work/);
  await page.getByLabel("Setup code").fill(TOKEN);
  await page.getByRole("button", { name: "Register this kiosk" }).click();

  await expect(page.getByText("Enter your PIN")).toBeVisible();
  await enterPin(page, "1003");
  await expect(page.getByRole("heading", { name: "Hi, James" })).toBeVisible();
  await page.waitForFunction(() => (document.querySelector("video")?.videoWidth ?? 0) > 0); // camera running
  await page.getByRole("button", { name: "Clock in" }).click();

  await expect(page.getByRole("status")).toContainText("Clocked in");
  await expect(page.getByRole("status")).toContainText("James Carter, Front desk agent");
  const [punch] = await newPunches("emp-james-carter");
  expect(punch).toMatchObject({ type: "in", offline: 0 });
  expect(existsSync(join(E2E.photos, punch.photo!))).toBe(true);

  await expect(page.getByText("Enter your PIN")).toBeVisible({ timeout: 8_000 }); // resets on its own
});

test("James can't clock in twice", async ({ page }) => {
  await openKiosk(page);
  await enterPin(page, "1003");
  await expect(page.getByText(/On shift since/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start break" })).toHaveCount(0); // no breaks at the organization
  await expect(page.getByRole("button", { name: "Clock out" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Clock in" })).toHaveCount(0);
});

test("Maria picks which job she's clocking in for", async ({ page }) => {
  await openKiosk(page);
  await enterPin(page, "1001");
  await page.getByRole("button", { name: "Clock in as Server" }).click();
  await expect(page.getByRole("status")).toContainText("Maria Lopez, Server");
});

test("a punch made while Wi-Fi is down is saved, then sent once", async ({ page, context }) => {
  await openKiosk(page);
  await context.setOffline(true);
  await enterPin(page, "1004");
  await expect(page.getByRole("heading", { name: "Wi-Fi is down" })).toBeVisible();
  await page.getByRole("button", { name: "Clock in" }).click();
  await expect(page.getByRole("status")).toContainText("Saved on this iPad");
  await expect(page.getByTestId("connection")).toContainText("1 punch waiting to send", { timeout: 8_000 });
  expect(await newPunches("emp-ana-ruiz")).toEqual([]);

  await context.setOffline(false);
  await expect(page.getByTestId("connection")).not.toContainText("waiting", { timeout: 10_000 });
  expect(await newPunches("emp-ana-ruiz")).toEqual([expect.objectContaining({ type: "in", offline: 1 })]);

  await page.reload(); // syncs again on load: nothing new
  await expect(page.getByText("Enter your PIN")).toBeVisible();
  expect(await newPunches("emp-ana-ruiz")).toHaveLength(1);
});

test("5 wrong PINs lock the kiosk", async ({ page }) => {
  await openKiosk(page, "e2e-lockout-device-token");
  for (let i = 0; i < 4; i++) {
    await enterPin(page, "9999");
    await expect(page.locator("main [role=alert]")).toContainText("didn't match");
  }
  await enterPin(page, "9999");
  await expect(page.locator("main [role=alert]")).toContainText("Too many wrong PINs");
  await expect(page.getByRole("button", { name: "1", exact: true })).toBeDisabled();
});

test("a signed-in manager can open James's punch photo", async ({ page }) => {
  const [punch] = await newPunches("emp-james-carter");
  await page.goto("/login");
  await page.getByLabel("Email").fill(DEMO.manager.email);
  await page.getByLabel("Password").fill(DEMO.manager.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/manager/timesheets");
  const res = await page.request.get(`/api/photos/${punch.photo}`);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("image/jpeg");
  expect(res.headers()["cache-control"]).toContain("no-store");
});

test("left alone, the logo fills the screen; one touch or key brings the kiosk back and does nothing else", async ({ page }) => {
  await page.clock.install();
  await openKiosk(page);
  await page.getByRole("button", { name: "1", exact: true }).click(); // a PIN someone started and left
  const saver = page.getByTestId("screensaver"), logo = saver.getByRole("img");
  await page.clock.fastForward(50_000);
  await expect(saver).toHaveCount(0);
  await page.clock.fastForward(15_000); // a minute since the last touch
  await expect(async () => expect((await logo.boundingBox())!.width).toBeGreaterThan(900)).toPass();
  const five = (await page.getByRole("button", { name: "5", exact: true, includeHidden: true }).boundingBox())!;
  await saver.click({ position: { x: five.x + 20, y: five.y + 20 } }); // right over the 5 key
  await expect(saver).toHaveCount(0);
  await page.clock.fastForward(65_000);
  await expect(saver).toBeVisible();
  await page.keyboard.press("7");
  await expect(saver).toHaveCount(0);
  await enterPin(page, "1003"); // no digit left over from before, or from waking it
  await expect(page.getByRole("heading", { name: "Hi, James" })).toBeVisible();
  await page.clock.fastForward(15_000); // someone is using it: no screensaver
  await expect(saver).toHaveCount(0);
});

test("unregistered devices can't punch", async ({ request }) => {
  const res = await request.post("/api/kiosk/punch", { data: { id: crypto.randomUUID(), type: "in", offline: false } });
  expect(res.status()).toBe(401);
});

test("Maria checks her hours and asks for a fix; the manager answers from the live board", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const today = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/New_York" }).format(new Date());

  // Kiosk: Maria (clocked in as Server earlier) opens My hours and reports today's shift.
  await openKiosk(page);
  await enterPin(page, "1001");
  await page.getByRole("button", { name: "My hours" }).click();
  await expect(page.getByRole("heading", { name: "Maria's hours" })).toBeVisible();
  await expect(page.getByText("On shift now")).toBeVisible({ timeout: 30_000 }); // first request compiles in dev
  await page.getByRole("button", { name: "Request a correction" }).click();
  await page.getByRole("button", { name: today }).click();
  await page.getByRole("button", { name: "A time is wrong" }).click();
  await page.getByRole("textbox").fill("I started at 4:45, not when I punched");
  await page.getByRole("button", { name: "Send to my manager" }).click();
  await expect(page.locator("main [role=status]")).toHaveText("Sent. Your manager will look at it.");
  await expect(page.getByText("You asked about this day. Waiting for your manager.")).toBeVisible();

  // Manager: sees who's in, then answers the request.
  const desk = await browser.newContext({ baseURL: E2E.url });
  const m = await desk.newPage();
  await acceptConfirms(m);
  await m.goto("/login");
  await m.getByRole("textbox", { name: "Email", exact: true }).fill(DEMO.manager.email);
  await m.getByRole("textbox", { name: "Password", exact: true }).fill(DEMO.manager.password);
  await m.getByRole("button", { name: "Sign in" }).click();
  await m.waitForURL("**/manager/timesheets");
  await m.getByRole("link", { name: "Who's working now" }).click();
  await m.waitForURL("**/manager/now"); // first visit compiles in dev
  await expect(m.getByTestId("now-summary")).toContainText("working", { timeout: 30_000 });
  await expect(m.getByRole("main")).toContainText("Maria Lopez");
  await m.getByRole("link", { name: /Correction requests.*1 waiting/ }).click();
  await m.waitForURL("**/manager/requests");
  const req = m.getByTestId("request-Maria");
  await expect(req).toContainText("A time is wrong", { timeout: 30_000 });
  await expect(req).toContainText("I started at 4:45");
  await req.getByRole("textbox").fill("Changed your start to 4:45");
  await req.getByRole("button", { name: "Mark as fixed" }).click();
  await expect(m.getByText(/Fixed by Jordan Kim.*Changed your start to 4:45/)).toBeVisible();
  await desk.close();

  // Kiosk: Maria sees the answer.
  await page.getByRole("button", { name: "Done" }).click();
  await enterPin(page, "1001");
  await page.getByRole("button", { name: "My hours" }).click();
  await expect(page.getByText("Fixed by your manager: Changed your start to 4:45")).toBeVisible();
});
