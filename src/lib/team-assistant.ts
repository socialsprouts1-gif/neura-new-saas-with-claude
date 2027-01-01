// Running the team from WhatsApp.
//
// A team member links their own WhatsApp number once, by sending a short
// code to the business number. From then on, what they send that number
// is read as an instruction rather than a customer message: "report",
// "task Call Sharma ji tomorrow 5pm @Priya", "tasks", "done 12".
//
// This file decides what a message means and how every answer is worded.
// Pure, so each rule is tested. The server half (team-assistant-server)
// reads the database, asks the AI when a message needs it, and sends.

import { formatWait } from "./reply-report.ts";

export interface TeamMember {
  userId: string;
  name: string;
  role: string;
}

export const isAdminRole = (role: string): boolean => role === "owner" || role === "admin";

export type TeamCommand =
  | { kind: "help" }
  | { kind: "report"; member: string | null; days: number }
  | { kind: "tasks"; who: string }
  | { kind: "complete"; number: number }
  | { kind: "create"; title: string; assignee: string | null; due: string | null }
  | { kind: "pause" }
  | { kind: "reply"; text: string };

/** How long a link code works after it is shown on the page. */
export const LINK_CODE_MINUTES = 30;
/** How long "customer mode" lasts before team mode comes back on its own. */
export const PAUSE_MINUTES = 60;
export const TITLE_MAX = 300;
const WINDOW_MS = 24 * 60 * 60 * 1000;
/** Shy of 24 hours: a message sent right at the edge can arrive after it. */
const WINDOW_MARGIN_MS = 10 * 60 * 1000;

// ---------------------------------------------------------------------------
// Linking a number
// ---------------------------------------------------------------------------

/** What the "Open WhatsApp" button types for the member. */
export const linkMessage = (code: string): string => `Connect code ${code}`;

/** The code in "Connect code 482913", or null for anything else. */
export function readLinkCode(text: string): string | null {
  const match = /(?:^|\b)(?:connect|link)\b(?:\s+code)?\s*[:#-]?\s*(\d{6})\b/i.exec(text);
  return match ? match[1] : null;
}

/** Back from customer mode. */
export function isResume(text: string): boolean {
  return /^\s*(team|team mode|assistant|back)\s*[.!]*\s*$/i.test(text);
}

/** Whether WhatsApp still lets the business write to this person freely. */
export function withinWindow(lastInboundAt: string | null, now: number): boolean {
  if (!lastInboundAt) return false;
  const last = Date.parse(lastInboundAt);
  return Number.isFinite(last) && now - last < WINDOW_MS - WINDOW_MARGIN_MS;
}

// ---------------------------------------------------------------------------
// Understanding a message
// ---------------------------------------------------------------------------

const clean = (text: string): string => text.replace(/\s+/g, " ").trim();

const PERIOD_WORDS: Array<[RegExp, number]> = [
  [/^(today|todays|today's|aaj|aaj ka|daily|day)$/, 1],
  [/^(week|weekly|7 ?days|hafta|hafte|saptah)$/, 7],
  [/^(month|monthly|30 ?days|mahina|mahine)$/, 30],
];

function periodOf(word: string): number | null {
  for (const [pattern, days] of PERIOD_WORDS) if (pattern.test(word)) return days;
  return null;
}

/** Words that mean a task has a time, which the AI is better at reading. */
const TIME_WORDS =
  /\b(today|tonight|tomorrow|tmrw|tmr|kal|parso|aaj|baje|morning|evening|night|subah|shaam|raat|next|mon(day)?|tue(s|sday)?|wed(nesday)?|thu(rs|rsday)?|fri(day)?|sat(urday)?|sun(day)?|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b|\d\s*(am|pm)\b|\d{1,2}[:.]\d{2}|\d{1,2}\/\d{1,2}/i;

/** "Call Sharma ji @Priya" → the title and the person it is for. */
export function taskFromText(text: string): { title: string; assignee: string | null } {
  const mention = /@([\p{L}\p{N}_.-]+)/u.exec(text);
  const title = clean(text.replace(/@[\p{L}\p{N}_.-]+/gu, " ")).slice(0, TITLE_MAX);
  return { title, assignee: mention ? mention[1] : null };
}

/**
 * The commands that need no AI: short, fixed words a person learns from
 * the help message. Anything else returns null and is read by the AI.
 */
export function quickCommand(input: string): TeamCommand | null {
  const text = clean(input);
  const lower = text.toLowerCase().replace(/[!.?]+$/, "");
  if (!lower) return { kind: "help" };

  if (/^(help|menu|commands?|hi+|hello|hey|start|namaste|namaskar|madad|\?)$/.test(lower)) {
    return { kind: "help" };
  }
  if (/^(customer mode|test mode|test bot|bot test|test chatbot)$/.test(lower)) {
    return { kind: "pause" };
  }

  const done =
    /^(?:done|complete|completed|finish|finished|closed?|ho ?gaya|✅)\s*(?:task\s*)?#?\s*(\d{1,6})$/.exec(
      lower,
    ) ?? /^(?:task\s*)?#?(\d{1,6})\s*(?:done|completed|finished|ho ?gaya|✅)$/.exec(lower);
  if (done) return { kind: "complete", number: Number(done[1]) };

  if (
    /^(tasks?|my tasks?|task list|todo|todos|to do|pending|mere tasks?|mera kaam|kaam)$/.test(lower)
  ) {
    return { kind: "tasks", who: "me" };
  }
  if (/^(all tasks?|team tasks?|everyone'?s tasks?|sab(ke)? tasks?|sabka kaam)$/.test(lower)) {
    return { kind: "tasks", who: "all" };
  }

  const report = /^reports?\b(.*)$/.exec(lower);
  if (report) {
    let days = 1;
    const rest: string[] = [];
    for (const word of report[1].split(" ").filter(Boolean)) {
      const period = periodOf(word);
      if (period) days = period;
      else if (!/^(of|for|ka|ki|ke|last|this|the)$/.test(word)) rest.push(word);
    }
    return { kind: "report", member: rest.length ? rest.join(" ") : null, days };
  }

  const task = /^(?:task|todo|new task|add task|add)\s*[:-]?\s+(.+)$/i.exec(text);
  if (task && !TIME_WORDS.test(task[1])) {
    const { title, assignee } = taskFromText(task[1]);
    if (title) return { kind: "create", title, assignee, due: null };
  }

  return null;
}

/**
 * The best that can be done without the AI, when it is not available or
 * did not answer: a "task …" message still becomes a task (without a due
 * time), and anything else gets the help message.
 */
export function fallbackCommand(input: string): TeamCommand {
  const task = /^(?:task|todo|new task|add task|add)\s*[:-]?\s+(.+)$/i.exec(clean(input));
  if (task) {
    const { title, assignee } = taskFromText(task[1]);
    if (title) return { kind: "create", title, assignee, due: null };
  }
  return { kind: "help" };
}

// ---------------------------------------------------------------------------
// Asking the AI
// ---------------------------------------------------------------------------

/** The system prompt that turns one message into one command. */
export function intentPrompt(input: {
  now: number;
  timeZone: string;
  members: TeamMember[];
  requester: TeamMember;
}): string {
  const names = input.members.map((member) => member.name).join(", ") || input.requester.name;
  return [
    "You read one WhatsApp message from a member of a small business's team and turn it into one instruction for their team assistant.",
    "The message can be in English, Hindi, Hinglish or Marathi.",
    `Right now it is ${localNowText(input.now, input.timeZone)} in ${input.timeZone}.`,
    `The person writing is ${input.requester.name}. The team: ${names}.`,
    "",
    "Answer with one JSON object and nothing else, in one of these shapes:",
    '{"action":"report","member":null,"days":1}  // numbers for the team (member null) or one person; days is 1 (today), 7 or 30',
    '{"action":"tasks","who":"me"}  // open tasks: "me", "all", or a team member\'s name',
    '{"action":"create_task","title":"Call Sharma ji about the order","assignee":null,"due":"2027-01-02T17:00"}',
    '{"action":"complete_task","number":12}',
    '{"action":"help"}',
    '{"action":"reply","text":"..."}',
    "",
    "Rules:",
    '- assignee and member are names from the team, or null for the person writing. "me", "mera", "mujhe" mean the person writing.',
    '- due is local time as YYYY-MM-DDTHH:MM, or null when no time or day is given. A day with no time means 10:00. "kal" about the future means tomorrow.',
    "- The task title is short, in the words of the message, without the person or the time.",
    "- Use reply only for a greeting or a question none of the other actions answer. One short sentence, in the language of the message.",
  ].join("\n");
}

function jsonObject(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(raw.slice(start, end + 1)) as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? clean(value) : null;

/** The AI's answer as a command, or null when it is not one. */
export function readIntent(raw: string): TeamCommand | null {
  const data = jsonObject(raw);
  if (!data) return null;
  switch (data.action) {
    case "report": {
      const days = Number(data.days);
      return {
        kind: "report",
        member: str(data.member),
        days: days >= 30 ? 30 : days >= 7 ? 7 : 1,
      };
    }
    case "tasks":
      return { kind: "tasks", who: str(data.who) ?? "me" };
    case "create_task": {
      const title = str(data.title)?.slice(0, TITLE_MAX);
      if (!title) return null;
      const due = str(data.due);
      return {
        kind: "create",
        title,
        assignee: str(data.assignee),
        due: due && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(due) ? due.slice(0, 16) : null,
      };
    }
    case "complete_task": {
      const number = Number(data.number);
      return Number.isInteger(number) && number > 0 ? { kind: "complete", number } : null;
    }
    case "help":
      return { kind: "help" };
    case "reply": {
      const text = str(data.text);
      return text ? { kind: "reply", text: text.slice(0, 400) } : { kind: "help" };
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Who is meant
// ---------------------------------------------------------------------------

const SELF = new Set([
  "me",
  "my",
  "mine",
  "myself",
  "mera",
  "meri",
  "mere",
  "mujhe",
  "main",
  "self",
  "i",
]);

const normal = (text: string): string =>
  text
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

export type MemberMatch = { member: TeamMember } | { choices: TeamMember[] } | { missing: string };

/** The team member a name in a message means. */
export function matchMember(
  query: string | null,
  members: TeamMember[],
  requester: TeamMember,
): MemberMatch {
  const wanted = normal(query ?? "");
  if (!wanted || SELF.has(wanted)) return { member: requester };

  const exact = members.filter((member) => normal(member.name) === wanted);
  if (exact.length === 1) return { member: exact[0] };

  const byWord = members.filter((member) =>
    normal(member.name)
      .split(" ")
      .some((word) => word === wanted || word.startsWith(wanted)),
  );
  if (byWord.length === 1) return { member: byWord[0] };
  if (byWord.length > 1) return { choices: byWord };

  const inside = members.filter((member) => normal(member.name).includes(wanted));
  if (inside.length === 1) return { member: inside[0] };
  if (inside.length > 1) return { choices: inside };
  return { missing: query ?? "" };
}

/** "Priya Shah or Priya Patel" */
export const orList = (members: TeamMember[]): string => {
  const names = members.map((member) => member.name);
  return names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
};

export function notFoundText(query: string, members: TeamMember[]): string {
  const names = members.map((member) => member.name).join(", ");
  return `I couldn't find "${query}" on your team.${names ? ` Your team: ${names}.` : ""}`;
}

// ---------------------------------------------------------------------------
// Time, in the business's own time zone
// ---------------------------------------------------------------------------

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: string;
}

export function safeZone(timeZone: string | null | undefined): string {
  const zone = (timeZone ?? "").trim() || "Asia/Kolkata";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return "Asia/Kolkata";
  }
}

function partsIn(ms: number, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: safeZone(timeZone),
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")) % 24,
    minute: Number(get("minute")),
    weekday: get("weekday"),
  };
}

/** Minutes the zone is ahead of UTC at that moment. */
function offsetMinutes(ms: number, timeZone: string): number {
  const minute = ms - (((ms % 60000) + 60000) % 60000);
  const p = partsIn(minute, timeZone);
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - minute) / 60000);
}

/** "2027-01-02T17:00" in the zone → the moment, or null if it is not a time. */
export function localToUtc(local: string, timeZone: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local);
  if (!match) return null;
  const [, y, mo, d, h, mi] = match.map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let result = guess - offsetMinutes(guess, timeZone) * 60000;
  result = guess - offsetMinutes(result, timeZone) * 60000;
  return result;
}

/** Midnight, local time, at the start of a report covering this many days. */
export function startOfPeriod(now: number, days: number, timeZone: string): number {
  const p = partsIn(now, timeZone);
  const midnight = Date.UTC(p.year, p.month - 1, p.day - (Math.max(1, days) - 1));
  return midnight - offsetMinutes(midnight, timeZone) * 60000;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const clock = (p: LocalParts): string =>
  `${p.hour % 12 || 12}:${String(p.minute).padStart(2, "0")} ${p.hour < 12 ? "am" : "pm"}`;

export function localNowText(now: number, timeZone: string): string {
  const p = partsIn(now, timeZone);
  const date = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  return `${p.weekday} ${date} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/** "today 5:00 pm", "tomorrow 10:00 am", "Mon 6 Jan, 5:00 pm". */
export function dueLabel(dueAt: string, now: number, timeZone: string): string {
  const due = Date.parse(dueAt);
  if (!Number.isFinite(due)) return "";
  const d = partsIn(due, timeZone);
  const n = partsIn(now, timeZone);
  const dayGap = Math.round(
    (Date.UTC(d.year, d.month - 1, d.day) - Date.UTC(n.year, n.month - 1, n.day)) / 86400000,
  );
  const day =
    dayGap === 0
      ? "today"
      : dayGap === 1
        ? "tomorrow"
        : dayGap === -1
          ? "yesterday"
          : `${d.weekday} ${d.day} ${MONTHS[d.month - 1]}${d.year === n.year ? "" : ` ${d.year}`},`;
  return `${day} ${clock(d)}`;
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export interface TaskView {
  number: number;
  title: string;
  dueAt: string | null;
  assigneeName: string | null;
}

export const isOverdue = (task: { dueAt: string | null }, now: number): boolean =>
  Boolean(task.dueAt) && Date.parse(task.dueAt as string) < now;

function taskLine(task: TaskView, now: number, timeZone: string, showAssignee: boolean): string {
  const due = task.dueAt
    ? isOverdue(task, now)
      ? ` – ⚠️ was due ${dueLabel(task.dueAt, now, timeZone)}`
      : ` – ${dueLabel(task.dueAt, now, timeZone)}`
    : "";
  const who = showAssignee && task.assigneeName ? ` (${task.assigneeName})` : "";
  return `#${task.number} ${task.title}${due}${who}`;
}

const LIST_MAX = 15;

export function tasksText(
  tasks: TaskView[],
  options: { now: number; timeZone: string; heading: string; showAssignee: boolean },
): string {
  if (tasks.length === 0) {
    return `🎉 ${options.heading}: nothing open.\nAdd one: *task Call Sharma ji tomorrow 5pm*`;
  }
  const lines = tasks
    .slice(0, LIST_MAX)
    .map((task) => taskLine(task, options.now, options.timeZone, options.showAssignee));
  const more =
    tasks.length > LIST_MAX ? `\n…and ${tasks.length - LIST_MAX} more on the Tasks page.` : "";
  return `*📋 ${options.heading} (${tasks.length})*\n${lines.join("\n")}${more}\n\nReply *done ${tasks[0].number}* when one is finished.`;
}

export type NotifyOutcome = "sent" | "not_linked" | "window_closed" | "failed" | "self";

export function taskCreatedText(
  task: TaskView,
  options: { now: number; timeZone: string; notified: NotifyOutcome },
): string {
  const due = task.dueAt ? ` – due ${dueLabel(task.dueAt, options.now, options.timeZone)}` : "";
  const forWhom =
    options.notified === "self" || !task.assigneeName ? "" : ` for ${task.assigneeName}`;
  const head = `📝 Task #${task.number} added${forWhom}: ${task.title}${due}.`;
  const name = task.assigneeName ?? "They";
  switch (options.notified) {
    case "sent":
      return `${head}\nI've told ${name} on WhatsApp.`;
    case "not_linked":
      return `${head}\n${name} hasn't connected WhatsApp yet, so I couldn't tell them. It's on their Tasks page.`;
    case "window_closed":
      return `${head}\nWhatsApp only lets me message people who wrote to me in the last 24 hours, so ${name} will see it when they type *tasks*.`;
    case "failed":
      return `${head}\nI couldn't reach ${name} on WhatsApp just now. It's on their Tasks page.`;
    default:
      return task.dueAt ? `${head}\nI'll remind you when it's due.` : head;
  }
}

export function taskAssignedText(
  task: TaskView,
  options: { byName: string; now: number; timeZone: string },
): string {
  const due = task.dueAt ? ` – due ${dueLabel(task.dueAt, options.now, options.timeZone)}` : "";
  return `📝 New task from ${options.byName}: *#${task.number} ${task.title}*${due}.\nReply *done ${task.number}* when it's finished.`;
}

export const taskReminderText = (task: TaskView): string =>
  `⏰ Reminder: *#${task.number} ${task.title}* is due now.\nReply *done ${task.number}* when it's finished.`;

export const taskDoneText = (task: TaskView): string =>
  `✅ Done: #${task.number} ${task.title}. Nice work!`;

export const taskFinishedNotice = (task: TaskView, byName: string): string =>
  `✅ ${byName} finished task #${task.number}: ${task.title}.`;

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export interface MemberStats {
  userId: string;
  name: string;
  replies: number;
  answered: number;
  medianSeconds: number | null;
  tasksDone: number;
  tasksOpen: number;
  tasksOverdue: number;
}

export interface TeamTotals {
  answered: number;
  medianSeconds: number | null;
  waiting: number;
  newContacts: number;
}

export const periodLabel = (days: number): string =>
  days <= 1 ? "Today" : days <= 7 ? "Last 7 days" : "Last 30 days";

const openTasks = (stats: MemberStats): string =>
  stats.tasksOverdue > 0
    ? `${stats.tasksOpen} (${stats.tasksOverdue} overdue)`
    : `${stats.tasksOpen}`;

export function memberReportText(stats: MemberStats, days: number): string {
  const lines = [
    `*📊 ${stats.name} · ${periodLabel(days)}*`,
    `💬 Messages sent: ${stats.replies}`,
    `🙋 Customers answered: ${stats.answered}`,
    `⏱ Usual first reply: ${stats.medianSeconds === null ? "—" : formatWait(stats.medianSeconds)}`,
    `✅ Tasks done: ${stats.tasksDone}`,
    `📝 Open tasks: ${openTasks(stats)}`,
  ];
  if (stats.replies === 0 && stats.answered === 0) {
    lines.push(
      "",
      `No customer replies from ${stats.name} ${days <= 1 ? "yet today" : "in this period"}.`,
    );
  }
  return lines.join("\n");
}

const TEAM_MAX = 15;

export function teamReportText(rows: MemberStats[], totals: TeamTotals, days: number): string {
  const sorted = [...rows].sort((a, b) => b.replies - a.replies || b.answered - a.answered);
  const reply =
    totals.medianSeconds === null ? "" : ` · usual first reply ${formatWait(totals.medianSeconds)}`;
  const lines = [
    `*📊 Team report · ${periodLabel(days)}*`,
    `🙋 Customers answered: ${totals.answered}${reply}`,
    `⏳ Waiting for a reply now: ${totals.waiting}`,
    `👤 New customers: ${totals.newContacts}`,
    "",
    ...sorted
      .slice(0, TEAM_MAX)
      .map(
        (row) =>
          `*${row.name}* – ${row.replies} sent · ${row.answered} answered${
            row.medianSeconds === null ? "" : ` · ${formatWait(row.medianSeconds)}`
          } · ✅ ${row.tasksDone} · 📝 ${openTasks(row)}`,
      ),
  ];
  if (sorted.length > TEAM_MAX) lines.push(`…and ${sorted.length - TEAM_MAX} more.`);
  if (sorted[0]) lines.push("", `Type *report ${sorted[0].name.split(" ")[0]}* for one person.`);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Fixed replies
// ---------------------------------------------------------------------------

export function helpText(input: { name: string; isAdmin: boolean }): string {
  const first = input.name.split(" ")[0] || "there";
  return [
    `*Hi ${first}! I'm your team assistant.* 👋`,
    "Type what you need, in English or Hinglish. For example:",
    "",
    input.isAdmin ? "📊 *report* – today's team numbers" : "📊 *report* – your numbers today",
    input.isAdmin
      ? "📊 *report Rahul week* – one person, last 7 days"
      : "📊 *report week* – your last 7 days",
    "📝 *task Call Sharma ji tomorrow 5pm @Priya* – give a task",
    "📋 *tasks* – your open tasks",
    input.isAdmin ? "📋 *all tasks* – everyone's open tasks" : "",
    "✅ *done 12* – finish task 12",
    "🧪 *customer mode* – chat with your own chatbot from this phone for an hour",
  ]
    .filter(Boolean)
    .join("\n");
}

export const linkedText = (name: string, isAdmin: boolean): string =>
  `✅ Your WhatsApp is connected.\n\n${helpText({ name, isAdmin })}`;

export const pausedText = (): string =>
  `🧪 Customer mode is on for ${PAUSE_MINUTES} minutes. Your messages now go to your chatbot and AI, the way a customer's would.\nType *team* to come back sooner.`;

export const resumedText = (): string => "👋 Back in team mode. Type *help* to see what I can do.";

export const typedOnlyText = (): string =>
  "I can only read typed messages for now. Type *help* to see what I can do.";

export const reportNotAllowedText = (): string =>
  "Only owners and admins can see other people's reports. Type *report* for your own.";

export const tasksNotAllowedText = (): string =>
  "Only owners and admins can see other people's tasks. Here are yours:";

export const taskMissingText = (number: number): string =>
  `I couldn't find an open task #${number}. Type *tasks* to see yours.`;

export const completeNotAllowedText = (number: number): string =>
  `Task #${number} can be closed by the person it's for, the person who gave it, or an admin.`;

export const assignNotAllowedText = (): string =>
  "Only owners and admins can give tasks to other people. Leave out the name to add it for yourself.";
