"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Bot, Building2, CalendarClock, ClipboardCheck, LayoutDashboard, ListTodo, LogOut, Plus, SquareKanban, StickyNote, UserCog, Users, UsersRound } from "lucide-react";
import { logout } from "@/lib/actions";
import type { OrgMembershipDTO, UserDTO } from "@/lib/types";
import { Avatar } from "@/components/ui/Avatar";
import { LinkSpinner } from "@/components/ui/LinkPending";
import { OrgSwitcher } from "./OrgSwitcher";

type Item = { href: string; label: string; icon: React.ComponentType<{ className?: string }>; match: (path: string, view: string | null) => boolean; badge?: number; /** what the badge counts, for screen readers */ badgeLabel?: string; badgeTone?: "accent" | "muted" };

/**
 * `org` is the organization the person is working in (null when they are in none, which leaves only
 * Organizations and Account). `approvals.show` is true for its admins and team owners; `count` is how
 * many requests wait on this person. `bulletin` is how many posts are up for grabs.
 */
export function Sidebar({ user, org, orgs, approvals, bulletin = 0 }: { user: UserDTO; org: OrgMembershipDTO | null; orgs: OrgMembershipDTO[]; approvals?: { show: boolean; count: number }; bulletin?: number }) {
  const path = usePathname();
  const view = useSearchParams().get("view");

  const main: Item[] = org
    ? [
        { href: "/dashboard", label: "My dashboard", icon: LayoutDashboard, match: (p) => p === "/dashboard" },
        { href: "/tasks", label: "Tasks", icon: ListTodo, match: (p, v) => p === "/tasks" && v !== "board" },
        { href: "/tasks?view=board", label: "Board", icon: SquareKanban, match: (p, v) => p === "/tasks" && v === "board" },
        { href: "/bulletin", label: "Bulletin board", icon: StickyNote, match: (p) => p === "/bulletin", badge: bulletin, badgeLabel: "up for grabs", badgeTone: "muted" },
        ...(approvals?.show ? [{ href: "/approvals", label: "Approvals", icon: ClipboardCheck, match: (p: string) => p === "/approvals", badge: approvals.count } as Item] : []),
        { href: "/connect", label: "Connect AI", icon: Bot, match: (p) => p === "/connect" },
      ]
    : [{ href: "/orgs", label: "Organizations", icon: Building2, match: (p) => p === "/orgs" }];
  const admin: Item[] = [
    { href: "/admin", label: "Team overview", icon: Users, match: (p) => p === "/admin" || p.startsWith("/people/") },
    { href: "/admin/teams", label: "Teams", icon: UsersRound, match: (p) => p.startsWith("/admin/teams") },
    { href: "/admin/people", label: "People", icon: UserCog, match: (p) => p === "/admin/people" },
    { href: "/admin/organization", label: "Organization", icon: Building2, match: (p) => p === "/admin/organization" },
    { href: "/admin/deadline-changes", label: "Deadline log", icon: CalendarClock, match: (p) => p === "/admin/deadline-changes" },
  ];

  const render = (items: Item[]) =>
    items.map(({ href, label, icon: Icon, match, badge, badgeLabel = "waiting", badgeTone = "accent" }) => (
      <Link key={href} href={href} className="nav-link group" data-active={match(path, view)}>
        <Icon className="size-4 shrink-0" />
        <span className="truncate">{label}</span>
        <span className="ml-auto inline-flex items-center gap-1.5">
          {badge ? <span className={`inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full text-[10px] font-semibold tnum ${badgeTone === "muted" ? "bg-line text-ink-2 group-data-[active=true]:bg-white/20 group-data-[active=true]:text-white" : "bg-accent text-white"}`} aria-label={`${badge} ${badgeLabel}`}>{badge}</span> : null}
          <LinkSpinner />
        </span>
      </Link>
    ));

  return (
    <aside className="lg:sticky lg:top-0 lg:h-screen border-b lg:border-b-0 lg:border-r border-line bg-surface flex flex-col">
      <div className="flex items-center justify-between gap-3 px-4 pt-4 pb-3 lg:px-5 lg:pt-5">
        <Link href={org ? "/dashboard" : "/orgs"} className="flex items-center gap-2.5">
          <span className="inline-block size-7 rounded-lg bg-ink" aria-hidden />
          <span className="font-semibold tracking-tight">Kokoon Task</span>
        </Link>
        {org && <Link href="/tasks/new" className="btn btn-primary btn-sm lg:hidden"><Plus className="size-4" />New<LinkSpinner /></Link>}
      </div>

      <div className="px-3 pb-3 lg:px-4">
        <OrgSwitcher current={org} orgs={orgs} />
      </div>

      <nav className="flex lg:flex-col gap-1 px-3 pb-3 lg:pb-0 overflow-x-auto scrollbar-thin lg:overflow-visible">
        {render(main)}
        {org && user.role === "admin" && (
          <>
            <div className="hidden lg:block mt-4 mb-1 px-3 text-[11px] font-semibold uppercase tracking-wider text-ink-3">Manage</div>
            {render(admin)}
          </>
        )}
      </nav>

      {org && (
        <div className="hidden lg:block px-3 mt-4">
          <Link href="/tasks/new" className="btn btn-primary w-full"><Plus className="size-4" />New task<LinkSpinner /></Link>
        </div>
      )}

      <div className="hidden lg:flex mt-auto items-center gap-3 border-t border-line px-4 py-4">
        <Link href="/account" className="flex items-center gap-3 min-w-0 flex-1 rounded-lg -m-1 p-1 hover:bg-surface-2 transition" title="Account settings">
          <Avatar user={user} size="md" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold truncate">{user.name}</div>
            <div className="text-xs text-ink-3 truncate">{org ? (user.role === "admin" ? "Admin" : user.title || "Member") : user.siteAdmin ? "Site admin" : "No organization yet"}</div>
          </div>
          <LinkSpinner />
        </Link>
        <form action={logout}>
          <button type="submit" className="btn btn-ghost btn-sm px-2" title="Sign out" aria-label="Sign out"><LogOut className="size-4" /></button>
        </form>
      </div>
    </aside>
  );
}
