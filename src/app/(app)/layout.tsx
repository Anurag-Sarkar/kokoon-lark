import { requireViewer } from "@/lib/auth";
import { countOpenBulletinPosts, listTasksWithPendingRequests, listTeams } from "@/lib/queries";
import { canReview, isTeamOwner, pendingDeadlineRequest } from "@/lib/approvals";
import { Sidebar } from "@/components/shell/Sidebar";
import { RefreshOnReturn } from "@/components/shell/RefreshOnReturn";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Pages enforce the forced password change themselves, so /account can render inside the shell.
  const { user, org, orgs } = await requireViewer({ allowPasswordChange: true });
  let bulletin = 0;
  let approvals = { show: false, count: 0 };
  if (org) {
    const [teams, posts] = await Promise.all([listTeams(org.id), countOpenBulletinPosts(org.id)]);
    bulletin = posts;
    const show = user.role === "admin" || isTeamOwner(user.id, teams);
    let count = 0;
    if (show) {
      const pending = await listTasksWithPendingRequests(org.id);
      count = pending.filter((t) => { const r = pendingDeadlineRequest(t); return !!r && canReview(user, r.requestedBy, teams); }).length;
    }
    approvals = { show, count };
  }
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[236px_minmax(0,1fr)]">
      <RefreshOnReturn />
      <Sidebar user={user} org={org} orgs={orgs} approvals={approvals} bulletin={bulletin} />
      <main className="min-w-0 w-full">
        <div className="mx-auto w-full max-w-[1380px] px-4 py-6 sm:px-6 lg:px-10 lg:py-8">{children}</div>
      </main>
    </div>
  );
}
