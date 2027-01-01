"use client";

import { useState, useTransition } from "react";
import { BellRing, Check, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { Badge, Card } from "@/components/ui/primitives";
import { dueLabel, TITLE_MAX, type TeamMember } from "@/lib/team-assistant";
import { addTask, finishTask, nudgeTask, removeTask, reopenTask } from "./actions";

export interface BoardTask {
  id: string;
  number: number;
  title: string;
  dueAt: string | null;
  status: "open" | "done";
  doneAt: string | null;
  source: "web" | "whatsapp";
  assignedTo: string | null;
  assigneeName: string | null;
  createdBy: string | null;
  creatorName: string | null;
}

type Tab = "mine" | "everyone" | "done";

const INPUT =
  "w-full bg-white/5 border border-white/12 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder-white/30 focus:outline-none focus:border-accent/50 transition-all";

export default function TaskBoard({
  tasks,
  members,
  meId,
  isAdmin,
  timeZone,
  now,
}: {
  tasks: BoardTask[];
  members: TeamMember[];
  meId: string;
  isAdmin: boolean;
  timeZone: string;
  now: number;
}) {
  const [tab, setTab] = useState<Tab>("mine");
  const [title, setTitle] = useState("");
  const [assignee, setAssignee] = useState(meId);
  const [due, setDue] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [adding, startAdding] = useTransition();
  const [, startAction] = useTransition();

  const shown = tasks.filter((task) =>
    tab === "done"
      ? task.status === "done" && (isAdmin || task.assignedTo === meId || task.createdBy === meId)
      : task.status === "open" && (tab === "everyone" ? true : task.assignedTo === meId),
  );
  const ordered =
    tab === "done"
      ? shown
      : [...shown].sort((a, b) => {
          const left = a.dueAt ? Date.parse(a.dueAt) : Infinity;
          const right = b.dueAt ? Date.parse(b.dueAt) : Infinity;
          return left - right || a.number - b.number;
        });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setNote(null);
    startAdding(async () => {
      const result = await addTask({ title, assigneeId: assignee, due });
      setNote({ ok: result.ok, text: (result.ok ? result.message : result.error) ?? "" });
      if (result.ok) {
        setTitle("");
        setDue("");
      }
    });
  };

  const run = (
    id: string,
    action: () => Promise<{ ok: boolean; error?: string; message?: string }>,
  ) => {
    setBusyId(id);
    setNote(null);
    startAction(async () => {
      const result = await action();
      setBusyId(null);
      setNote({ ok: result.ok, text: (result.ok ? result.message : result.error) ?? "" });
    });
  };

  const tabs: Array<[Tab, string]> = [
    ["mine", "My tasks"],
    ...(isAdmin ? ([["everyone", "Everyone"]] as Array<[Tab, string]>) : []),
    ["done", "Done"],
  ];

  return (
    <Card className="p-5">
      <h2 className="text-[15px] font-semibold">Tasks</h2>

      <form onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_170px]">
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={TITLE_MAX}
          placeholder="e.g. Call Sharma ji about the order"
          className={`${INPUT} sm:col-span-2`}
          aria-label="Task"
        />
        <select
          value={assignee}
          onChange={(event) => setAssignee(event.target.value)}
          disabled={!isAdmin}
          className={INPUT}
          aria-label="For"
        >
          {members
            .filter((member) => isAdmin || member.userId === meId)
            .map((member) => (
              <option key={member.userId} value={member.userId} className="bg-[#0b1511]">
                {member.userId === meId ? `Me (${member.name})` : member.name}
              </option>
            ))}
        </select>
        <input
          type="datetime-local"
          value={due}
          onChange={(event) => setDue(event.target.value)}
          className={INPUT}
          aria-label="Due"
        />
        <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
          <button type="submit" disabled={adding || !title.trim()} className="btn-primary text-sm">
            {adding && <Loader2 className="w-4 h-4 animate-spin" />}
            Add task
          </button>
          <span className="text-[12px] text-white/40">
            With a due time, a reminder goes out on WhatsApp when it&apos;s due.
          </span>
        </div>
      </form>

      {note?.text && (
        <p
          role="status"
          className={`mt-3 text-[12.5px] ${note.ok ? "text-accent-ink" : "text-[#F87171]"}`}
        >
          {note.text}
        </p>
      )}

      <div className="mt-5 flex gap-1.5 border-b border-white/8">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`px-3 py-2 text-[13px] font-semibold border-b-2 -mb-px transition-colors ${
              tab === key
                ? "border-accent text-white"
                : "border-transparent text-white/45 hover:text-white/75"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {ordered.length === 0 ? (
        <p className="py-8 text-center text-[13px] text-white/40">
          {tab === "done" ? "Nothing finished in the last 30 days." : "No open tasks here."}
        </p>
      ) : (
        <ul className="divide-y divide-white/8">
          {ordered.map((task) => {
            const overdue = task.status === "open" && task.dueAt && Date.parse(task.dueAt) < now;
            const canChange = isAdmin || task.assignedTo === meId || task.createdBy === meId;
            const canDelete = isAdmin || task.createdBy === meId;
            const busy = busyId === task.id;
            return (
              <li key={task.id} className="flex items-start gap-3 py-3">
                {task.status === "open" ? (
                  <button
                    type="button"
                    disabled={!canChange || busy}
                    onClick={() => run(task.id, () => finishTask(task.number))}
                    aria-label={`Mark task ${task.number} done`}
                    className="mt-0.5 w-5 h-5 shrink-0 rounded-md border border-white/25 hover:border-accent flex items-center justify-center disabled:opacity-40"
                  >
                    {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                  </button>
                ) : (
                  <span className="mt-0.5 w-5 h-5 shrink-0 rounded-md bg-accent/20 border border-accent/40 flex items-center justify-center">
                    <Check className="w-3.5 h-3.5 text-accent-ink" />
                  </span>
                )}
                <div className="flex-1 min-w-0">
                  <p
                    className={`text-[13.5px] break-words ${
                      task.status === "done" ? "text-white/45 line-through" : "text-white"
                    }`}
                  >
                    <span className="text-white/40 tabular-nums">#{task.number}</span> {task.title}
                  </p>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-white/45">
                    {task.dueAt && (
                      <span className={overdue ? "text-[#F87171]" : ""}>
                        {overdue ? "Was due " : "Due "}
                        {dueLabel(task.dueAt, now, timeZone)}
                      </span>
                    )}
                    {tab !== "mine" && task.assigneeName && <span>For {task.assigneeName}</span>}
                    {task.creatorName && task.createdBy !== task.assignedTo && (
                      <span>From {task.createdBy === meId ? "you" : task.creatorName}</span>
                    )}
                    {task.source === "whatsapp" && <Badge tone="green">WhatsApp</Badge>}
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {task.status === "open" && task.assignedTo && task.assignedTo !== meId && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run(task.id, () => nudgeTask(task.id))}
                      title="Remind them on WhatsApp"
                      aria-label={`Remind about task ${task.number}`}
                      className="p-1.5 rounded-lg text-white/40 hover:text-white hover:bg-white/8"
                    >
                      <BellRing className="w-4 h-4" />
                    </button>
                  )}
                  {task.status === "done" && canChange && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run(task.id, () => reopenTask(task.id))}
                      title="Open again"
                      aria-label={`Reopen task ${task.number}`}
                      className="p-1.5 rounded-lg text-white/40 hover:text-white hover:bg-white/8"
                    >
                      <RotateCcw className="w-4 h-4" />
                    </button>
                  )}
                  {canDelete && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Delete task #${task.number}?`)) {
                          run(task.id, () => removeTask(task.id));
                        }
                      }}
                      title="Delete"
                      aria-label={`Delete task ${task.number}`}
                      className="p-1.5 rounded-lg text-white/40 hover:text-[#F87171] hover:bg-white/8"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
