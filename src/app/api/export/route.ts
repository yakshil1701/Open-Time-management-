// The payroll Excel file, for the filters in the address. Every download is logged (see payrollExcel).
import { getDb } from "@/server/db/client.ts";
import { Invalid } from "@/server/admin.ts";
import { payrollExcel } from "@/server/payroll.ts";
import { currentUser } from "@/server/session.ts";

export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return new Response("Sign in to export payroll.", { status: 401 });
  try {
    const q = new URL(req.url).searchParams; // the filters can be repeated: ?location=a&location=b
    const { file, filename } = await payrollExcel(getDb(), user.actor, { ...Object.fromEntries(q), location: q.getAll("location"), person: q.getAll("person"), type: q.getAll("type") });
    return new Response(new Uint8Array(file), {
      headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${filename}"`, "cache-control": "private, no-store" },
    });
  } catch (e) {
    if (!(e instanceof Invalid)) throw e;
    return new Response(e.message, { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
}
