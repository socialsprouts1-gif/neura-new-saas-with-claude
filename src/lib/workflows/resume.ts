import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { continueRun } from "./runner";
import type { WorkflowRunRow } from "./rows";

// Coming back to flows that were told to wait.
//
// Called every minute by the heartbeat and once a day by the cron as the
// backstop. Each due run is claimed before it is touched — status moves
// from waiting to running only if it was still waiting — so two sweeps
// that overlap cannot both send the next message.

const BATCH = 25;

export interface ResumeWorkflowsResult {
  due: number;
  resumed: number;
  error?: string;
}

export async function resumeWaitingRuns(orgId?: string): Promise<ResumeWorkflowsResult> {
  const admin = createAdminClient();
  const now = new Date().toISOString();

  let pending = admin
    .from("workflow_runs")
    .select("id")
    .eq("status", "waiting")
    .lte("resume_at", now)
    .order("resume_at", { ascending: true })
    .limit(BATCH);
  if (orgId) pending = pending.eq("org_id", orgId);

  const { data: due, error } = await pending;
  if (error) {
    // Before the update is run the table does not exist, which is not news.
    if (error.code === "42P01" || error.code === "PGRST205") return { due: 0, resumed: 0 };
    return { due: 0, resumed: 0, error: error.message };
  }

  let resumed = 0;
  for (const { id } of due ?? []) {
    const { data: claimed } = await admin
      .from("workflow_runs")
      .update({ status: "running", updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("status", "waiting")
      .select("*")
      .maybeSingle();
    if (!claimed) continue;

    const { data: flow } = await admin
      .from("workflows")
      .select("id, name, graph, is_active")
      .eq("id", claimed.workflow_id)
      .maybeSingle();

    // A flow switched off while somebody was waiting in it: they stay
    // where they are, and are not messaged by a flow its owner stopped.
    if (!flow || !flow.is_active) {
      await admin
        .from("workflow_runs")
        .update({
          status: "stopped",
          error: flow ? "The flow was switched off while this run was waiting." : "The flow was deleted.",
          finished_at: new Date().toISOString(),
        })
        .eq("id", id);
      continue;
    }

    await continueRun(admin, claimed as WorkflowRunRow, flow);
    resumed += 1;
  }

  return { due: due?.length ?? 0, resumed };
}
