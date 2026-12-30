import type { Page } from "@playwright/test";

// Manager saves and deletes ask first (src/app/manager/confirm.tsx): say yes whenever it asks.
export const acceptConfirms = (page: Page) => page.addLocatorHandler(page.getByTestId("confirm"), (d) => d.getByRole("button").last().click());
