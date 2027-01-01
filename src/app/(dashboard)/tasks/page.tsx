import { createClient } from "@/lib/supabase/server";
import { requireFeature } from "@/lib/org";
import { listConnections } from "@/lib/connections";
import { normaliseWaNumber } from "@/lib/whatsapp-link";
import { isAdminRole } from "@/lib/team-assistant";
import { loadTeam, timeZoneOf } from "@/lib/team-assistant-server";
import { Card, LoadFailed, PageHeader, StatCard } from "@/components/ui/primitives";
import { AlertTriangle, CheckCircle2, ClipboardList, MessageCircle } from "lucide-react";
import ConnectWhatsApp from "./ConnectWhatsApp";
import TaskBoard, { type BoardTask } from "./TaskBoard";
import TeamList from "./TeamList";

const EXAMPLES: Array<[string, string]> = [
  ["report", "Today's numbers for the team (or your own)"],
  ["report Rahul week", "One person, the last 7 days"],
  ["task Call Sharma ji tomorrow 5pm @Priya", "Give a task, with a reminder at 5"],
  ["Priya ko kal 11 baje quotation bhejne ka task do", "Hinglish works too"],
  ["tasks", "Your open tasks"],
  ["all tasks", "Everyone's open tasks (owners and admins)"],
  ["done 12", "Finish task 12"],
  ["customer mode", "Chat with your own chatbot from this phone for an hour"],
];

export default async function TasksPage() {
  const { orgId, user, role } = await requireFeature("tasks");
  const supabase = await createClient();

  // An async Server Component runs once per request, so the clock read
  // here is stable for the whole render.
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  const monthAgo = new Date(now - 30 * 86400_000).toISOString();
  const [members, timeZone, connections, tasksResult, linksResult] = await Promise.all([
    loadTeam(supabase, orgId),
    timeZoneOf(supabase, orgId),
    listConnections(supabase, orgId),
    supabase
      .from("team_tasks")
      .select("id, number, title, due_at, assigned_to, created_by, status, done_at, source")
      .eq("org_id", orgId)
      .or(`status.eq.open,done_at.gte."${monthAgo}"`)
      .order("number", { ascending: false })
      .limit(300),
    supabase
      .from("team_whatsapp")
      .select("user_id, wa_id, linked_at, last_inbound_at")
      .eq("org_id", orgId),
  ]);

  const admin = isAdminRole(role);

  const numbers = connections
    .filter((connection) => connection.status === "active" && connection.displayPhoneNumber)
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    .map((connection) => ({
      digits: normaliseWaNumber(connection.displayPhoneNumber ?? "") ?? "",
      display: connection.displayPhoneNumber ?? "",
      label: connection.label || connection.verifiedName || "",
    }))
    .filter((number) => number.digits);

  const links = linksResult.data ?? [];
  const mine = links.find((link) => link.user_id === user.id && link.wa_id);
  const nameOf = (id: string | null) =>
    members.find((member) => member.userId === id)?.name ?? null;

  const tasks: BoardTask[] = (tasksResult.data ?? []).map((task) => ({
    id: task.id,
    number: task.number,
    title: task.title,
    dueAt: task.due_at,
    status: task.status,
    doneAt: task.done_at,
    source: task.source,
    assignedTo: task.assigned_to,
    assigneeName: nameOf(task.assigned_to),
    createdBy: task.created_by,
    creatorName: nameOf(task.created_by),
  }));
  const open = tasks.filter((task) => task.status === "open");
  const mineOpen = open.filter((task) => task.assignedTo === user.id);
  const overdue = open.filter((task) => task.dueAt && Date.parse(task.dueAt) < now);
  const doneToday = tasks.filter(
    (task) => task.status === "done" && task.doneAt && now - Date.parse(task.doneAt) < 86400_000,
  );

  return (
    <div className="p-6 md:p-8">
      <PageHeader
        title="Team & Tasks"
        subtitle="Give tasks, get reminders and ask for reports, right from your own WhatsApp."
      />

      {tasksResult.error ? (
        <LoadFailed error={tasksResult.error.message} code={tasksResult.error.code} what="tasks" />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
            <StatCard label="Your open tasks" value={mineOpen.length} icon={ClipboardList} />
            <StatCard
              label="Overdue"
              value={overdue.length}
              icon={AlertTriangle}
              tone={overdue.length > 0 ? "alert" : "plain"}
            />
            <StatCard
              label="Done in the last day"
              value={doneToday.length}
              icon={CheckCircle2}
              tone="ink"
            />
            <StatCard
              label="Team on WhatsApp"
              value={`${links.filter((link) => link.wa_id).length} of ${members.length}`}
              icon={MessageCircle}
              tone="accent"
            />
          </div>

          <div className="grid lg:grid-cols-[minmax(0,1fr)_360px] gap-6 items-start">
            <div className="space-y-6 min-w-0">
              <ConnectWhatsApp
                linked={
                  mine ? { number: mine.wa_id ?? "", lastInboundAt: mine.last_inbound_at } : null
                }
                numbers={numbers}
                now={now}
              />
              <TaskBoard
                tasks={tasks}
                members={members}
                meId={user.id}
                isAdmin={admin}
                timeZone={timeZone}
                now={now}
              />
            </div>

            <div className="space-y-6">
              <Card className="p-5">
                <h2 className="text-[15px] font-semibold">What you can type on WhatsApp</h2>
                <p className="mt-1 text-[12.5px] text-white/50">
                  Send these to your business number from your own connected WhatsApp.
                </p>
                <ul className="mt-4 space-y-3">
                  {EXAMPLES.map(([command, meaning]) => (
                    <li key={command}>
                      <code className="block rounded-lg bg-white/[0.05] border border-white/10 px-2.5 py-1.5 text-[12.5px] text-accent-ink break-words">
                        {command}
                      </code>
                      <span className="mt-1 block text-[12px] text-white/50">{meaning}</span>
                    </li>
                  ))}
                </ul>
              </Card>

              <TeamList
                members={members.map((member) => {
                  const link = links.find((row) => row.user_id === member.userId && row.wa_id);
                  return {
                    userId: member.userId,
                    name: member.name,
                    role: member.role,
                    connected: Boolean(link),
                    lastInboundAt: link?.last_inbound_at ?? null,
                  };
                })}
                meId={user.id}
                isAdmin={admin}
                now={now}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
