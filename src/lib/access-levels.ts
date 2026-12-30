// Staff access sections and levels. Plain data, so browser code (the access form) can use it too. Enforced in src/server/access.ts.
// Staff access, like the employee portal's: a level per section, and the worker types they may see.
export const SECTIONS = {
  now: "Who's working now", schedule: "Schedule", timesheets: "Timesheets", requests: "Correction requests", people: "People",
  departments: "Departments and jobs", kiosks: "Kiosks", settings: "Settings", staff: "Staff access",
} as const;
export type Section = keyof typeof SECTIONS;
export const LEVELS = ["None", "Read", "Edit", "Full"] as const; // Full = Edit plus deleting and removing
export type Access = Partial<Record<Section, number>>;
const every = (n: number): Access => Object.fromEntries(Object.keys(SECTIONS).map((k) => [k, n]));
export const FULL = every(3);
// Starting points for the access form. Fixed in code; the form can change any level after picking one.
export const TEMPLATES: Record<string, Access> = {
  Manager: { now: 2, schedule: 2, timesheets: 2, requests: 2, people: 3, departments: 3, kiosks: 3, settings: 0, staff: 0 },
  "Security lead": { now: 1, schedule: 2, timesheets: 2, requests: 2, people: 2, departments: 0, kiosks: 1, settings: 0, staff: 0 },
  "View only": { ...every(1), settings: 0, staff: 0 },
};
