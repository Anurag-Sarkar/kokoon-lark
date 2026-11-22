import { redirect } from "next/navigation";
import { getViewer, selectOrg } from "@/lib/auth";

export const dynamic = "force-dynamic";

/**
 * Makes `org` the current organization and sends the person on to `next` (a path inside the app).
 * Used by the switcher in the sidebar and by links that point into another of the person's organizations.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const org = url.searchParams.get("org") ?? "";
  const wanted = url.searchParams.get("next") ?? "/dashboard";
  const next = wanted.startsWith("/") && !wanted.startsWith("//") ? wanted : "/dashboard";
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  if (!viewer.orgs.some((o) => o.id === org)) redirect("/orgs");
  await selectOrg(org);
  redirect(next);
}
