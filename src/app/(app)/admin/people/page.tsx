import { requireAdmin } from "@/lib/auth";
import { listTeams, listUsers } from "@/lib/queries";
import { mailConfigured } from "@/lib/mail";
import { PageHeader } from "@/components/shell/PageHeader";
import { PeopleManager } from "@/components/admin/PeopleManager";

export default async function PeoplePage() {
  const { user: admin, org } = await requireAdmin();
  const [users, teams] = await Promise.all([listUsers(org.id, { includeInactive: true }), listTeams(org.id)]);
  return (
    <div>
      <PageHeader eyebrow={org.name} title="People" subtitle={`Everyone in ${org.name}. Add people by email, set their role here, reset passwords. Someone who signed up on their own sees nothing until you add them.`} />
      <PeopleManager users={users} teams={teams} orgName={org.name} currentUserId={admin.id} siteAdmin={admin.siteAdmin} mailConfigured={mailConfigured()} />
    </div>
  );
}
