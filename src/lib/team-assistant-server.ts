import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveConnection } from "@/lib/connections";
import { sendTextMessage } from "@/lib/meta-whatsapp";
import { callProvider, type AiCallConfig } from "@/lib/ai-call";
import { PLATFORM_FLOW_MODEL } from "@/lib/flow-generator";
import { readReplyReport } from "@/lib/reply-report";
import {
  assignNotAllowedText,
  completeNotAllowedText,
  fallbackCommand,
  helpText,
  intentPrompt,
  isAdminRole,
  isResume,
  linkedText,
  localToUtc,
  matchMember,
  memberReportText,
  notFoundText,
  orList,
  PAUSE_MINUTES,
  pausedText,
  quickCommand,
  readIntent,
  readLinkCode,
  reportNotAllowedText,
  resumedText,
  safeZone,
  startOfPeriod,
  taskAssignedText,
  taskCreatedText,
  taskDoneText,
  taskFinishedNotice,
  taskMissingText,
  taskReminderText,
  tasksNotAllowedText,
  tasksText,
  teamReportText,
  TITLE_MAX,
  typedOnlyText,
  withinWindow,
  type MemberStats,
  type NotifyOutcome,
  type TaskView,
  type TeamCommand,
  type TeamMember,
  type TeamTotals,
} from "@/lib/team-assistant";

// The server half of running the team from WhatsApp: who is writing,
// what the numbers are, and sending the answer. The wording and the
// rules live in team-assistant, where they are tested.

type Client = SupabaseClient<Database>;

const AI_TIMEOUT_MS = 20_000;
const REPLY_MAX = 4000;
/** A reminder for a task that fell due this long ago is stale: skipped. */
const REMINDER_LATE_MS = 12 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// The team
// ---------------------------------------------------------------------------

export async function loadTeam(supabase: Client, orgId: string): Promise<TeamMember[]> {
  const { data: members } = await supabase
    .from("org_members")
    .select("user_id, role")
    .eq("org_id", orgId);
  const ids = (members ?? []).map((member) => member.user_id);
  if (ids.length === 0) return [];
  const { data: profiles } = await supabase
    .from("profiles")
    .select("user_id, full_name, email")
    .in("user_id", ids);
  return (members ?? []).map((member) => {
    const profile = (profiles ?? []).find((row) => row.user_id === member.user_id);
    const name =
      profile?.full_name?.trim() || profile?.email?.split("@")[0]?.trim() || "Team member";
    return { userId: member.user_id, name, role: member.role };
  });
}

export async function timeZoneOf(supabase: Client, orgId: string): Promise<string> {
  const { data } = await supabase
    .from("appointment_settings")
    .select("timezone")
    .eq("org_id", orgId)
    .maybeSingle();
  return safeZone(data?.timezone);
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

async function sendTo(
  supabase: Client,
  orgId: string,
  connectionId: string | null,
  waId: string,
  text: string,
): Promise<boolean> {
  const connection = await resolveConnection(supabase, orgId, { connectionId });
  if ("error" in connection) return false;
  try {
    await sendTextMessage(
      connection.phoneNumberId,
      waId,
      text.slice(0, REPLY_MAX),
      connection.accessToken,
    );
    return true;
  } catch (error) {
    console.error("Team assistant could not send", error);
    return false;
  }
}

/**
 * Tells a team member something on WhatsApp, when WhatsApp allows it: they
 * must have connected their number, and written to it in the last 24 hours.
 */
export async function notifyMember(
  supabase: Client,
  orgId: string,
  userId: string,
  text: string,
  now: number = Date.now(),
): Promise<NotifyOutcome> {
  const { data: link } = await supabase
    .from("team_whatsapp")
    .select("wa_id, connection_id, last_inbound_at")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!link?.wa_id) return "not_linked";
  if (!withinWindow(link.last_inbound_at, now)) return "window_closed";
  return (await sendTo(supabase, orgId, link.connection_id, link.wa_id, text)) ? "sent" : "failed";
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

const viewOf = (
  row: { number: number; title: string; due_at: string | null; assigned_to: string | null },
  members: TeamMember[],
): TaskView => ({
  number: row.number,
  title: row.title,
  dueAt: row.due_at,
  assigneeName: members.find((member) => member.userId === row.assigned_to)?.name ?? null,
});

/** Adds a task and tells the person it is for. Used by WhatsApp and the Tasks page. */
export async function createTeamTask(
  supabase: Client,
  input: {
    orgId: string;
    requester: TeamMember;
    assignee: TeamMember;
    members: TeamMember[];
    title: string;
    dueAt: number | null;
    source: "web" | "whatsapp";
    timeZone: string;
    now?: number;
  },
): Promise<{ ok: true; task: TaskView; notified: NotifyOutcome } | { ok: false; error: string }> {
  const now = input.now ?? Date.now();
  const title = input.title.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX);
  if (!title) return { ok: false, error: "Write what the task is." };

  const { data, error } = await supabase
    .from("team_tasks")
    .insert({
      org_id: input.orgId,
      title,
      assigned_to: input.assignee.userId,
      created_by: input.requester.userId,
      due_at: input.dueAt === null ? null : new Date(input.dueAt).toISOString(),
      source: input.source,
    })
    .select("number, title, due_at, assigned_to")
    .single();
  if (error || !data) {
    console.error("Could not add a task", error);
    return { ok: false, error: "The task could not be saved. Please try again in a minute." };
  }

  const task = viewOf(data, input.members);
  const notified: NotifyOutcome =
    input.assignee.userId === input.requester.userId
      ? "self"
      : await notifyMember(
          supabase,
          input.orgId,
          input.assignee.userId,
          taskAssignedText(task, { byName: input.requester.name, now, timeZone: input.timeZone }),
          now,
        );
  return { ok: true, task, notified };
}

/** Closes a task, and tells whoever gave it when that was someone else. */
export async function completeTeamTask(
  supabase: Client,
  input: { orgId: string; requester: TeamMember; members: TeamMember[]; number: number },
): Promise<string> {
  const { data: task } = await supabase
    .from("team_tasks")
    .select("id, number, title, due_at, assigned_to, created_by, status")
    .eq("org_id", input.orgId)
    .eq("number", input.number)
    .maybeSingle();
  if (!task || task.status !== "open") return taskMissingText(input.number);

  const me = input.requester.userId;
  if (!isAdminRole(input.requester.role) && task.assigned_to !== me && task.created_by !== me) {
    return completeNotAllowedText(input.number);
  }

  const { error } = await supabase
    .from("team_tasks")
    .update({ status: "done", done_at: new Date().toISOString(), done_by: me })
    .eq("id", task.id);
  if (error) return "I couldn't close that task just now. Please try again in a minute.";

  const view = viewOf(task, input.members);
  if (task.created_by && task.created_by !== me) {
    await notifyMember(
      supabase,
      input.orgId,
      task.created_by,
      taskFinishedNotice(view, input.requester.name),
    );
  }
  return taskDoneText(view);
}

async function openTasks(
  supabase: Client,
  orgId: string,
  assignedTo: string | null,
  members: TeamMember[],
): Promise<TaskView[]> {
  let query = supabase
    .from("team_tasks")
    .select("number, title, due_at, assigned_to")
    .eq("org_id", orgId)
    .eq("status", "open");
  if (assignedTo) query = query.eq("assigned_to", assignedTo);
  const { data } = await query
    .order("due_at", { ascending: true, nullsFirst: false })
    .order("number")
    .limit(100);
  return (data ?? []).map((row) => viewOf(row, members));
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

async function teamStats(
  supabase: Client,
  orgId: string,
  members: TeamMember[],
  days: number,
  timeZone: string,
  now: number,
): Promise<{ rows: MemberStats[]; totals: TeamTotals }> {
  const since = new Date(startOfPeriod(now, days, timeZone)).toISOString();
  const [{ data: raw }, { data: tasks }, { count: newContacts }] = await Promise.all([
    supabase.rpc("reply_report", { p_org: orgId, p_days: days, p_tz: timeZone }),
    supabase
      .from("team_tasks")
      .select("assigned_to, status, due_at, done_at, done_by")
      .eq("org_id", orgId)
      .or(`status.eq.open,done_at.gte."${since}"`)
      .limit(5000),
    supabase
      .from("contacts")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .gte("created_at", since),
  ]);
  const report = readReplyReport(raw);
  const list = tasks ?? [];

  const rows = members.map((member): MemberStats => {
    const replies = report?.team.find((row) => row.userId === member.userId);
    const mine = list.filter((task) => task.assigned_to === member.userId);
    const open = mine.filter((task) => task.status === "open");
    return {
      userId: member.userId,
      name: member.name,
      replies: replies?.replies ?? 0,
      answered: replies?.answered ?? 0,
      medianSeconds: replies?.medianSeconds ?? null,
      tasksDone: list.filter(
        (task) => task.status === "done" && (task.done_by ?? task.assigned_to) === member.userId,
      ).length,
      tasksOpen: open.length,
      tasksOverdue: open.filter((task) => task.due_at && Date.parse(task.due_at) < now).length,
    };
  });

  return {
    rows,
    totals: {
      answered: report?.answered ?? 0,
      medianSeconds: report?.medianSeconds ?? null,
      waiting: report?.waitingTotal ?? 0,
      newContacts: newContacts ?? 0,
    },
  };
}

// ---------------------------------------------------------------------------
// Understanding and answering
// ---------------------------------------------------------------------------

async function askAi(
  supabase: Client,
  orgId: string,
  system: string,
  text: string,
): Promise<TeamCommand | null> {
  const { data: assistant } = await supabase
    .from("ai_assistants")
    .select("provider, model, api_key_encrypted, api_base_url")
    .eq("org_id", orgId)
    .not("api_key_encrypted", "is", null)
    .order("created_at")
    .limit(1)
    .maybeSingle();

  const platform: AiCallConfig = {
    ...PLATFORM_FLOW_MODEL,
    temperature: 0,
    max_tokens: 300,
    org_id: orgId,
  };
  const configs: AiCallConfig[] = assistant
    ? [{ ...assistant, temperature: 0, max_tokens: 300, org_id: orgId }, platform]
    : [platform];

  // The workspace's own key first, like every other AI feature; the
  // platform's when that key has expired, so a dead key does not turn
  // the assistant off.
  for (const config of configs) {
    const result = await callProvider(config, system, [{ role: "user", text }], {
      timeoutMs: AI_TIMEOUT_MS,
    });
    if (result.ok) return readIntent(result.text);
  }
  return null;
}

interface Context {
  supabase: Client;
  orgId: string;
  requester: TeamMember;
  members: TeamMember[];
  timeZone: string;
  now: number;
}

const which = (members: TeamMember[], example: string): string =>
  `Which one: ${orList(members)}? Type the full name, like *${example}*.`;

async function execute(ctx: Context, command: TeamCommand): Promise<string> {
  const { supabase, orgId, requester, members, timeZone, now } = ctx;
  const admin = isAdminRole(requester.role);

  switch (command.kind) {
    case "help":
      return helpText({ name: requester.name, isAdmin: admin });

    case "reply":
      return `${command.text}\n\nType *help* to see what I can do.`;

    case "pause": {
      await supabase
        .from("team_whatsapp")
        .update({ paused_until: new Date(now + PAUSE_MINUTES * 60_000).toISOString() })
        .eq("org_id", orgId)
        .eq("user_id", requester.userId);
      return pausedText();
    }

    case "report": {
      const stats = await teamStats(supabase, orgId, members, command.days, timeZone, now);
      const rowOf = (member: TeamMember) =>
        stats.rows.find((row) => row.userId === member.userId) ?? {
          userId: member.userId,
          name: member.name,
          replies: 0,
          answered: 0,
          medianSeconds: null,
          tasksDone: 0,
          tasksOpen: 0,
          tasksOverdue: 0,
        };
      if (!command.member) {
        return admin
          ? teamReportText(stats.rows, stats.totals, command.days)
          : memberReportText(rowOf(requester), command.days);
      }
      const match = matchMember(command.member, members, requester);
      if ("missing" in match) return notFoundText(match.missing, members);
      if ("choices" in match) return which(match.choices, `report ${match.choices[0].name}`);
      if (match.member.userId !== requester.userId && !admin) return reportNotAllowedText();
      return memberReportText(rowOf(match.member), command.days);
    }

    case "tasks": {
      const who = command.who.trim().toLowerCase();
      const own = async (prefix = "") =>
        `${prefix}${tasksText(await openTasks(supabase, orgId, requester.userId, members), {
          now,
          timeZone,
          heading: "Your open tasks",
          showAssignee: false,
        })}`;
      if (who === "all" || who === "everyone" || who === "team") {
        if (!admin) return own(`${tasksNotAllowedText()}\n\n`);
        return tasksText(await openTasks(supabase, orgId, null, members), {
          now,
          timeZone,
          heading: "Everyone's open tasks",
          showAssignee: true,
        });
      }
      const match = matchMember(who === "me" ? null : command.who, members, requester);
      if ("missing" in match) return notFoundText(match.missing, members);
      if ("choices" in match) return which(match.choices, `tasks ${match.choices[0].name}`);
      if (match.member.userId === requester.userId) return own();
      if (!admin) return own(`${tasksNotAllowedText()}\n\n`);
      return tasksText(await openTasks(supabase, orgId, match.member.userId, members), {
        now,
        timeZone,
        heading: `${match.member.name}'s open tasks`,
        showAssignee: false,
      });
    }

    case "complete":
      return completeTeamTask(supabase, { orgId, requester, members, number: command.number });

    case "create": {
      let assignee = requester;
      if (command.assignee) {
        const match = matchMember(command.assignee, members, requester);
        if ("missing" in match) return notFoundText(match.missing, members);
        if ("choices" in match) {
          return which(match.choices, `@${match.choices[0].name.replace(/\s+/g, "_")}`);
        }
        assignee = match.member;
      }
      if (assignee.userId !== requester.userId && !admin) return assignNotAllowedText();

      // A time the AI read wrongly (long past, or years away) is dropped
      // rather than setting off a reminder at a nonsense moment.
      let dueAt = command.due ? localToUtc(command.due, timeZone) : null;
      if (dueAt !== null && (dueAt < now - 24 * 3600_000 || dueAt > now + 400 * 86400_000)) {
        dueAt = null;
      }

      const created = await createTeamTask(supabase, {
        orgId,
        requester,
        assignee,
        members,
        title: command.title,
        dueAt,
        source: "whatsapp",
        timeZone,
        now,
      });
      if (!created.ok) return created.error;
      return taskCreatedText(created.task, { now, timeZone, notified: created.notified });
    }
  }
}

// ---------------------------------------------------------------------------
// The webhook's entry point
// ---------------------------------------------------------------------------

/**
 * Handles a message from a team member's own WhatsApp, and returns true
 * when it did: the webhook then skips everything meant for customers (the
 * contact list, the chatbot, campaigns). Never throws: anything going wrong
 * here must not cost a real customer their answer.
 */
export async function routeTeamMessage(
  supabase: Client,
  input: {
    orgId: string;
    connectionId: string;
    waId: string;
    waMessageId: string;
    text: string;
  },
): Promise<boolean> {
  try {
    return await route(supabase, input);
  } catch (error) {
    console.error("Team assistant failed", error);
    return false;
  }
}

async function route(
  supabase: Client,
  input: { orgId: string; connectionId: string; waId: string; waMessageId: string; text: string },
): Promise<boolean> {
  const { orgId, connectionId, waId } = input;
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const text = input.text.trim();

  const code = text ? readLinkCode(text) : null;
  const pending = code
    ? (
        await supabase
          .from("team_whatsapp")
          .select("user_id, link_code_expires_at")
          .eq("org_id", orgId)
          .eq("link_code", code)
          .maybeSingle()
      ).data
    : null;

  let link: { user_id: string; paused_until: string | null } | null = null;
  if (!pending) {
    const { data, error } = await supabase
      .from("team_whatsapp")
      .select("user_id, paused_until")
      .eq("org_id", orgId)
      .eq("wa_id", waId)
      .maybeSingle();
    // No table yet (the update has not been run) or not a team number.
    if (error || !data) return false;
    link = data;
  }

  // Customer mode: everything goes to the chatbot, except the word that ends it.
  const paused = Boolean(link?.paused_until && Date.parse(link.paused_until) > now);
  if (paused && !isResume(text)) return false;

  const userId = pending?.user_id ?? link?.user_id ?? null;
  const reply = async (body: string) => {
    await sendTo(supabase, orgId, connectionId, waId, body);
    await supabase
      .from("team_assistant_log")
      .insert({ org_id: orgId, user_id: userId, direction: "out", body: body.slice(0, 4000) });
  };

  // Meta delivers some messages twice. The second copy is recognised here
  // and dropped, so "task …" never becomes two tasks.
  const { error: logError } = await supabase.from("team_assistant_log").insert({
    org_id: orgId,
    user_id: userId,
    wa_message_id: input.waMessageId,
    direction: "in",
    body: text.slice(0, 4000),
  });
  if (logError?.code === "23505") return true;

  const members = await loadTeam(supabase, orgId);

  if (pending) {
    const person = members.find((member) => member.userId === pending.user_id);
    if (!person) return false;
    if (!pending.link_code_expires_at || Date.parse(pending.link_code_expires_at) < now) {
      await supabase
        .from("team_whatsapp")
        .update({ link_code: null, link_code_expires_at: null })
        .eq("org_id", orgId)
        .eq("user_id", pending.user_id);
      await reply(
        "That code has expired. Open the Team & Tasks page and tap *Connect my WhatsApp* for a new one.",
      );
      return true;
    }
    // A number belongs to one person: whoever proved it last.
    await supabase
      .from("team_whatsapp")
      .update({ wa_id: null, linked_at: null })
      .eq("org_id", orgId)
      .eq("wa_id", waId)
      .neq("user_id", pending.user_id);
    await supabase
      .from("team_whatsapp")
      .update({
        wa_id: waId,
        connection_id: connectionId,
        linked_at: nowIso,
        last_inbound_at: nowIso,
        link_code: null,
        link_code_expires_at: null,
        paused_until: null,
      })
      .eq("org_id", orgId)
      .eq("user_id", pending.user_id);
    await reply(linkedText(person.name, isAdminRole(person.role)));
    return true;
  }

  const requester = members.find((member) => member.userId === link?.user_id);
  if (!requester) {
    // Removed from the team since: their number is a customer's again.
    await supabase.from("team_whatsapp").delete().eq("org_id", orgId).eq("wa_id", waId);
    return false;
  }

  await supabase
    .from("team_whatsapp")
    .update({ last_inbound_at: nowIso, paused_until: null, connection_id: connectionId })
    .eq("org_id", orgId)
    .eq("user_id", requester.userId);

  if (paused) {
    await reply(resumedText());
    return true;
  }
  if (!text) {
    await reply(typedOnlyText());
    return true;
  }

  const timeZone = await timeZoneOf(supabase, orgId);
  const command =
    quickCommand(text) ??
    (await askAi(supabase, orgId, intentPrompt({ now, timeZone, members, requester }), text)) ??
    fallbackCommand(text);

  let answer: string;
  try {
    answer = await execute({ supabase, orgId, requester, members, timeZone, now }, command);
  } catch (error) {
    console.error("Team assistant command failed", error);
    answer = "Something went wrong on my side. Please try again in a minute.";
  }
  await reply(answer);
  return true;
}

// ---------------------------------------------------------------------------
// Reminders, from the every-minute heartbeat
// ---------------------------------------------------------------------------

export async function dispatchTaskReminders(): Promise<{ sent: number; skipped: number }> {
  const supabase = createAdminClient();
  const now = Date.now();
  const { data: due, error } = await supabase
    .from("team_tasks")
    .select("id, org_id, number, title, due_at, assigned_to")
    .eq("status", "open")
    .is("reminded_at", null)
    .lte("due_at", new Date(now).toISOString())
    .gte("due_at", new Date(now - REMINDER_LATE_MS).toISOString())
    .limit(100);
  // Before the database update is run there is no table, and nothing to do.
  if (error || !due) return { sent: 0, skipped: 0 };

  let sent = 0;
  let skipped = 0;
  for (const task of due) {
    // Marked first: a send that fails or is not allowed is not retried
    // every minute for twelve hours.
    await supabase
      .from("team_tasks")
      .update({ reminded_at: new Date(now).toISOString() })
      .eq("id", task.id);
    const outcome = task.assigned_to
      ? await notifyMember(
          supabase,
          task.org_id,
          task.assigned_to,
          taskReminderText({
            number: task.number,
            title: task.title,
            dueAt: task.due_at,
            assigneeName: null,
          }),
          now,
        )
      : "not_linked";
    if (outcome === "sent") sent += 1;
    else skipped += 1;
  }
  return { sent, skipped };
}
