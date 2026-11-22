import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { listTeams, listUsers } from "@/lib/queries";
import { PageHeader, SectionTitle } from "@/components/shell/PageHeader";
import { OrgSettingsForm } from "@/components/orgs/OrgForms";
import { OwnerList } from "@/components/ui/Avatar";
import { StatTile } from "@/components/ui/StatTile";

export default async function OrganizationPage() {
  const { org } = await requireAdmin();
  const [people, teams] = await Promise.all([listUsers(org.id, { includeInactive: true }), listTeams(org.id)]);
  const admins = people.filter((u) => u.role === "admin" && u.active);
  const active = people.filter((u) => u.active);

  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader
        title={<span className="inline-flex items-center gap-3"><span className="size-5 rounded-lg shrink-0" style={{ backgroundColor: org.color }} aria-hidden />{org.name}</span>}
        subtitle="Its name and colour, and who runs it. Nothing here is visible to other organizations on this server."
        actions={<Link href="/admin/people" className="btn btn-secondary">People</Link>}
      />

      <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
        <StatTile label="People" value={active.length} tone="accent" hint={people.length > active.length ? `${people.length - active.length} deactivated` : "all active"} />
        <StatTile label="Teams" value={teams.length} tone="neutral" />
        <StatTile label="Admins" value={admins.length} tone="good" hint="can add people and manage teams" />
      </div>

      <div className="grid lg:grid-cols-[minmax(0,1fr)_340px] gap-6 items-start">
        <section>
          <SectionTitle hint="Shown in the sidebar switcher and on the Organizations page.">Settings</SectionTitle>
          <OrgSettingsForm org={org} />
        </section>
        <section>
          <SectionTitle hint="Change roles under People.">Admins</SectionTitle>
          <div className="card p-4"><OwnerList users={admins} size="sm" emptyLabel="Nobody yet" /></div>
          <p className="mt-3 text-xs text-ink-3">People who sign up on their own can't see this organization until an admin adds them under People, by the email they signed up with. Someone who is already on Kokoon Task is added straight away; anyone else gets an invite.</p>
        </section>
      </div>
    </div>
  );
}
