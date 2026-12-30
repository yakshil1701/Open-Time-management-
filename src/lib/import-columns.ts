// What a spreadsheet of people can hold, and which column is which. Shared by the import page and the server.
export const COLUMNS = {
  first_name: "First name", last_name: "Last name", employee_id: "ID", email: "Email", phone: "Phone number", location: "Location",
  job: "Job", rate: "Hourly pay", type: "Worker type", weekly_hours: "Weekly hours", pin: "PIN",
} as const;
export type Column = keyof typeof COLUMNS;

const ALSO: Partial<Record<Column, string[]>> = {
  first_name: ["firstname", "given_name"], last_name: ["lastname", "surname", "family_name"],
  employee_id: ["id", "staff_id", "id_number", "employee_id_number"], email: ["email_address", "e_mail", "employee_email"],
  phone: ["phone_number", "mobile", "mobile_number", "cell", "cell_phone"], rate: ["hourly_pay", "hourly_rate", "pay_rate"], type: ["worker_type"],
};
const NAMES = new Map((Object.keys(COLUMNS) as Column[]).flatMap((c) => [c, ...(ALSO[c] ?? [])].map((name) => [name, c] as const)));

// Capitals, punctuation and a plural don't matter: "Phone Numbers", "E-mail:". Null: not something we import.
export function columnOf(heading: string): Column | null {
  const h = heading.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return NAMES.get(h) ?? NAMES.get(h.replace(/s$/, "")) ?? null;
}
