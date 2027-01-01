import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dueLabel,
  fallbackCommand,
  helpText,
  intentPrompt,
  isResume,
  linkMessage,
  localToUtc,
  matchMember,
  memberReportText,
  quickCommand,
  readIntent,
  readLinkCode,
  startOfPeriod,
  taskCreatedText,
  tasksText,
  teamReportText,
  withinWindow,
  type TeamMember,
} from "../src/lib/team-assistant.ts";

const IST = "Asia/Kolkata";
// Friday 1 January 2027, 14:30 in India.
const NOW = Date.parse("2027-01-01T09:00:00Z");

const team: TeamMember[] = [
  { userId: "u1", name: "Vivek Patil", role: "owner" },
  { userId: "u2", name: "Priya Shah", role: "agent" },
  { userId: "u3", name: "Priya Patel", role: "agent" },
  { userId: "u4", name: "Rahul", role: "admin" },
];

test("the link code round-trips through the prefilled message", () => {
  assert.equal(readLinkCode(linkMessage("482913")), "482913");
  assert.equal(readLinkCode("link 123456"), "123456");
  assert.equal(readLinkCode("please connect code: 654321 thanks"), "654321");
  assert.equal(readLinkCode("my order 123456"), null);
  assert.equal(readLinkCode("connect code 12345"), null);
});

test("fixed words need no AI", () => {
  assert.deepEqual(quickCommand("Hi"), { kind: "help" });
  assert.deepEqual(quickCommand("help"), { kind: "help" });
  assert.deepEqual(quickCommand("done 12"), { kind: "complete", number: 12 });
  assert.deepEqual(quickCommand("Done #7"), { kind: "complete", number: 7 });
  assert.deepEqual(quickCommand("12 ho gaya"), { kind: "complete", number: 12 });
  assert.deepEqual(quickCommand("tasks"), { kind: "tasks", who: "me" });
  assert.deepEqual(quickCommand("all tasks"), { kind: "tasks", who: "all" });
  assert.deepEqual(quickCommand("customer mode"), { kind: "pause" });
  assert.deepEqual(quickCommand("report"), { kind: "report", member: null, days: 1 });
  assert.deepEqual(quickCommand("report Rahul week"), { kind: "report", member: "rahul", days: 7 });
  assert.deepEqual(quickCommand("report of priya shah month"), {
    kind: "report",
    member: "priya shah",
    days: 30,
  });
});

test("a task without a time is read directly; one with a time goes to the AI", () => {
  assert.deepEqual(quickCommand("task Send the quotation @Priya"), {
    kind: "create",
    title: "Send the quotation",
    assignee: "Priya",
    due: null,
  });
  assert.equal(quickCommand("task Call Sharma ji tomorrow 5pm @Priya"), null);
  assert.equal(quickCommand("Rahul ka aaj ka report bhejo"), null);
  // Without the AI, the time stays in the title and the task still exists.
  assert.deepEqual(fallbackCommand("task Call Sharma ji kal 5 baje"), {
    kind: "create",
    title: "Call Sharma ji kal 5 baje",
    assignee: null,
    due: null,
  });
  assert.deepEqual(fallbackCommand("kya haal hai"), { kind: "help" });
});

test("the AI's answer is checked before it is used", () => {
  assert.deepEqual(
    readIntent(
      '```json\n{"action":"create_task","title":"Call Sharma ji","assignee":"Priya","due":"2027-01-02T17:00"}\n```',
    ),
    { kind: "create", title: "Call Sharma ji", assignee: "Priya", due: "2027-01-02T17:00" },
  );
  assert.deepEqual(readIntent('{"action":"create_task","title":"X","due":"tomorrow"}'), {
    kind: "create",
    title: "X",
    assignee: null,
    due: null,
  });
  assert.deepEqual(readIntent('{"action":"report","member":"Rahul","days":5}'), {
    kind: "report",
    member: "Rahul",
    days: 1,
  });
  assert.deepEqual(readIntent('{"action":"complete_task","number":"4"}'), {
    kind: "complete",
    number: 4,
  });
  assert.equal(readIntent('{"action":"complete_task","number":-1}'), null);
  assert.equal(readIntent('{"action":"delete_everything"}'), null);
  assert.equal(readIntent("not json"), null);
  assert.deepEqual(readIntent('{"action":"reply"}'), { kind: "help" });
});

test("names are matched loosely, and two matches ask which one", () => {
  const me = team[0];
  assert.deepEqual(matchMember(null, team, me), { member: me });
  assert.deepEqual(matchMember("mera", team, me), { member: me });
  assert.deepEqual(matchMember("rahul", team, me), { member: team[3] });
  assert.deepEqual(matchMember("@Priya_Shah", team, me), { member: team[1] });
  assert.deepEqual(matchMember("priya", team, me), { choices: [team[1], team[2]] });
  assert.deepEqual(matchMember("Amit", team, me), { missing: "Amit" });
});

test("times are read and shown in the business's own time zone", () => {
  assert.equal(localToUtc("2027-01-02T17:00", IST), Date.parse("2027-01-02T11:30:00Z"));
  assert.equal(localToUtc("2027-13-02T17:00", IST), null);
  assert.equal(startOfPeriod(NOW, 1, IST), Date.parse("2026-12-31T18:30:00Z"));
  assert.equal(startOfPeriod(NOW, 7, IST), Date.parse("2026-12-25T18:30:00Z"));
  assert.equal(dueLabel("2027-01-01T11:30:00Z", NOW, IST), "today 5:00 pm");
  assert.equal(dueLabel("2027-01-02T04:30:00Z", NOW, IST), "tomorrow 10:00 am");
  assert.equal(dueLabel("2027-01-04T11:30:00Z", NOW, IST), "Mon 4 Jan, 5:00 pm");
  assert.match(
    intentPrompt({ now: NOW, timeZone: IST, members: team, requester: team[0] }),
    /Fri 2027-01-01 14:30/,
  );
});

test("WhatsApp's 24-hour rule is respected with a margin", () => {
  assert.equal(withinWindow(new Date(NOW - 60 * 60 * 1000).toISOString(), NOW), true);
  assert.equal(withinWindow(new Date(NOW - 23.95 * 60 * 60 * 1000).toISOString(), NOW), false);
  assert.equal(withinWindow(null, NOW), false);
  assert.equal(isResume("Team"), true);
  assert.equal(isResume("team report"), false);
});

test("task lists show numbers, due times and what is overdue", () => {
  const text = tasksText(
    [
      {
        number: 12,
        title: "Call Sharma ji",
        dueAt: "2027-01-01T11:30:00Z",
        assigneeName: "Priya Shah",
      },
      { number: 9, title: "Send quotation", dueAt: "2026-12-31T05:30:00Z", assigneeName: "Rahul" },
      { number: 14, title: "Follow up", dueAt: null, assigneeName: null },
    ],
    { now: NOW, timeZone: IST, heading: "Everyone's open tasks", showAssignee: true },
  );
  assert.match(text, /#12 Call Sharma ji – today 5:00 pm \(Priya Shah\)/);
  assert.match(text, /#9 Send quotation – ⚠️ was due yesterday 11:00 am \(Rahul\)/);
  assert.match(text, /#14 Follow up$/m);
  assert.match(text, /done 12/);
  assert.match(
    tasksText([], { now: NOW, timeZone: IST, heading: "Your open tasks", showAssignee: false }),
    /nothing open/,
  );
});

test("adding a task says whether the person was told", () => {
  const task = { number: 3, title: "Call back", dueAt: null, assigneeName: "Priya" };
  assert.match(taskCreatedText(task, { now: NOW, timeZone: IST, notified: "sent" }), /told Priya/);
  assert.match(
    taskCreatedText(task, { now: NOW, timeZone: IST, notified: "window_closed" }),
    /24 hours/,
  );
  assert.match(
    taskCreatedText(task, { now: NOW, timeZone: IST, notified: "not_linked" }),
    /hasn't connected/,
  );
  assert.doesNotMatch(
    taskCreatedText(task, { now: NOW, timeZone: IST, notified: "self" }),
    /for Priya/,
  );
});

test("reports read like a shop owner would say them", () => {
  const rahul = {
    userId: "u4",
    name: "Rahul",
    replies: 42,
    answered: 18,
    medianSeconds: 240,
    tasksDone: 3,
    tasksOpen: 2,
    tasksOverdue: 1,
  };
  const one = memberReportText(rahul, 1);
  assert.match(one, /Rahul · Today/);
  assert.match(one, /Usual first reply: 4 min/);
  assert.match(one, /Open tasks: 2 \(1 overdue\)/);

  const quiet = memberReportText({ ...rahul, replies: 0, answered: 0, medianSeconds: null }, 7);
  assert.match(quiet, /Last 7 days/);
  assert.match(quiet, /No customer replies from Rahul in this period/);

  const all = teamReportText(
    [{ ...rahul, name: "Priya Shah", replies: 5 }, rahul],
    { answered: 30, medianSeconds: 300, waiting: 4, newContacts: 12 },
    1,
  );
  assert.ok(all.indexOf("*Rahul*") < all.indexOf("*Priya Shah*"));
  assert.match(all, /Waiting for a reply now: 4/);
  assert.match(all, /Type \*report Rahul\*/);
});

test("help shows admins the team commands and others their own", () => {
  assert.match(helpText({ name: "Vivek Patil", isAdmin: true }), /Hi Vivek!/);
  assert.match(helpText({ name: "Vivek", isAdmin: true }), /all tasks/);
  assert.doesNotMatch(helpText({ name: "Priya", isAdmin: false }), /all tasks/);
});
