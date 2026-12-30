// A kiosk photo, for staff who can see it on a page (maySeePhoto). Photos sit in a private bucket; this is the only way to see one.
import { getDb } from "@/server/db/client.ts";
import { getPhotos, validPhotoPath } from "@/server/photos.ts";
import { currentUser } from "@/server/session.ts";
import { maySeePhoto } from "@/server/timesheets.ts";

export async function GET(_req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const user = await currentUser();
  if (!user) return new Response("Sign in to see photos.", { status: 401 });
  const rel = (await ctx.params).path.join("/");
  if (!validPhotoPath(rel)) return new Response("Not found.", { status: 404 });
  if (!(await maySeePhoto(getDb(), user.actor, rel))) return new Response("Not found.", { status: 404 });
  const jpeg = await getPhotos().read(rel);
  if (!jpeg) return new Response("Not found.", { status: 404 });
  return new Response(new Uint8Array(jpeg), { headers: { "content-type": "image/jpeg", "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
}
