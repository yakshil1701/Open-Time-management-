import { z } from "zod";

// Per-property hours and kiosk rules. No pay periods: hours are tracked by day, week and month. Stored as JSON on properties.settings; missing keys get these defaults.
// Defaults follow federal (FLSA) rules only. ⚠ State rules (daily overtime, meal-break penalties, 7th day)
// must be confirmed for the state before real payroll.
export const settingsSchema = z.object({
  workweekStartDay: z.number().int().min(0).max(6).default(0), // 0 = Sunday

  weeklyOvertimeAfterMinutes: z.number().int().positive().default(40 * 60),
  dailyOvertimeAfterMinutes: z.number().int().positive().nullable().default(null), // e.g. 480 in California
  dailyDoubleTimeAfterMinutes: z.number().int().positive().nullable().default(null), // e.g. 720 in California

  roundingMinutes: z.union([z.literal(0), z.literal(5), z.literal(6), z.literal(10), z.literal(15)]).default(0),

  longShiftMinutes: z.number().int().positive().default(12 * 60),

  alertAfterMinutes: z.number().int().positive().default(10 * 60),
  autoClockOutMinutes: z.number().int().positive().default(16 * 60),
  photoRetentionDays: z.number().int().positive().default(90),

  // Kiosk screensaver: the logo fills the screen when nobody has touched the start screen for this long.
  screensaver: z.boolean().default(true),
  screensaverAfterSeconds: z.number().int().min(15).max(3600).default(60),
});

export type Settings = z.infer<typeof settingsSchema>;
export const parseSettings = (raw: unknown): Settings => settingsSchema.parse(raw ?? {});
