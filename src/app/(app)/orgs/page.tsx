import { Building2, Check } from "lucide-react";
import { requireViewer } from "@/lib/auth";
import { listAllOrgs } from "@/lib/queries";
import { PageHeader, SectionTitle, EmptyState } from "@/components/shell/PageHeader";
import { CreateOrgForm, EnterOrgButton } from "@/components/orgs/OrgForms";
import { switchHref } from "@/lib/orgSwitch";

/**
 * Every organization the person belongs to, with a way into each. Someone who signed up on their own and
 * hasn't been added to one yet lands here and is told what to do. Site admins also create organizations
 * here and can step into any of them.
 */
export default async function OrgsPage() {
  const { user, org, orgs } = await requireViewer();
  const all = user.siteAdmin ? await listAllOrgs() : [];
  const mine = new Set(orgs.map((o) => o.id));
  const others = all.filter((o) => !mine.has(o.id));
  const counts = new Map(all.map((o) => [o.id, o.members]));

  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader title="Organizations" subtitle="A person can belong to several. Everything you see in the app belongs to the one you're working in: its people, teams, tasks and bulletin board." />

      <div className={`grid gap-6 items-start ${user.siteAdmin ? "lg:grid-cols-[minmax(0,1fr)_340px]" : ""}`}>
        <div className="grid gap-6">
          <section>
            <SectionTitle hint={orgs.length === 0 ? "none yet" : `${orgs.length} · the current one is marked`}>Yours</SectionTitle>
            {orgs.length === 0 ? (
              <div className="card p-6 grid gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold"><Building2 className="size-4 text-ink-3" />You're not in an organization yet</div>
                <p className="text-sm text-ink-2">Your account works, but there's nothing to see until an admin of your organization adds you. Ask them to add <span className="font-medium text-ink">{user.email}</span> under Manage → People; you'll get an email and this page will change on its own.</p>
              </div>
            ) : (
              <ul className="grid gap-3 xl:grid-cols-2">
                {orgs.map((o) => {
                  const current = o.id === org?.id;
                  const n = counts.get(o.id);
                  return (
                    <li key={o.id} className={`card p-4 flex items-center gap-3 ${current ? "ring-2 ring-ink" : ""}`} style={{ borderLeft: `4px solid ${o.color}` }}>
                      <span className="size-9 shrink-0 rounded-xl" style={{ backgroundColor: o.color }} aria-hidden />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold truncate">{o.name}</div>
                        <div className="text-xs text-ink-3 truncate">{o.role === "admin" ? "You're an admin" : "Member"}{n !== undefined ? ` · ${n} ${n === 1 ? "person" : "people"}` : ""}</div>
                      </div>
                      {current ? <span className="pill bg-ink text-white"><Check className="size-3.5" />Current</span> : <a href={switchHref(o.id)} className="btn btn-secondary btn-sm">Open</a>}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {user.siteAdmin && (
            <section>
              <SectionTitle hint="Everything on this server that you're not in. You can step into any of them as an admin.">Other organizations</SectionTitle>
              {others.length === 0 ? <EmptyState title="You're in every organization on this server" /> : (
                <ul className="card divide-y divide-line">
                  {others.map((o) => (
                    <li key={o.id} className="px-4 py-3 flex items-center gap-3">
                      <span className="size-6 shrink-0 rounded-lg" style={{ backgroundColor: o.color }} aria-hidden />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium truncate">{o.name}</div>
                        <div className="text-xs text-ink-3">{o.members} {o.members === 1 ? "person" : "people"}</div>
                      </div>
                      <EnterOrgButton org={o} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>

        {user.siteAdmin && <CreateOrgForm />}
      </div>
    </div>
  );
}
