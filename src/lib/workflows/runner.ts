import "server-only";
import { selectWithCards, type SelectOutcome } from "@/lib/template-fetch";
import { resolveTemplateShape } from "@/lib/template-unpack";
import { buildTemplateComponents } from "@/lib/template-components";
import { fillTemplateText } from "@/lib/template-variables";
import { sendTemplateMessage, describeMetaError, MetaApiError } from "@/lib/meta-whatsapp";
import { recordOutboundTemplate } from "@/lib/outbound-log";
import { loadOrgConnection, sendAndLogText, type RunnerClient } from "@/lib/whatsapp-send";
import { FORM_SEND_COLUMNS, sendFormToContact, type SendableForm } from "@/lib/form-send";
import { enrol } from "@/lib/drip-engine";
import { chatPayload, chatStyleFor } from "@/lib/chat-relay";
import { replyToComment, sendMessage } from "@/lib/instagram-api";
import { LIMIT_COLUMNS, maySend, recordSend, type SendKind } from "@/lib/instagram-limits";
import { decryptToken } from "@/lib/crypto";
import { LEAD_STAGES } from "@/types/portal";
import { stepDef } from "./catalog";
import {
  MAX_STEPS,
  branchesOf,
  chooseBranch,
  delayMs,
  evaluateCondition,
  findNode,
  flatten,
  interpolate,
  interpolateJson,
  isOpen,
  isPublicHttpsUrl,
  nextNodeId,
  parseHeaders,
  readGraph,
  splitValues,
  toNumber,
  type Variables,
  type WorkflowNode,
} from "./engine";
import type { RunContext, StepLog, WorkflowRow, WorkflowRunRow, WorkflowRunStatus } from "./rows";

// Carrying a flow out, one step at a time.
//
// The engine decides; this does. Every step ends in a line of the run's
// log, in words, whether it worked or not — the first question anybody
// asks of an automation is "did it run, and what did it do", and a log
// that only records failures cannot answer the first half.
//
// A step that talks to somebody else (WhatsApp, Instagram, an API) can
// fail for reasons that have nothing to do with the flow. When the
// author drew an "If it fails" line, the run takes it; when they did not,
// the run stops and says why.

type Admin = RunnerClient;

/** The most log lines one run keeps. */
const LOG_LIMIT = 120;
/** How long an outside server gets to answer. */
const CALL_TIMEOUT_MS = 10_000;

interface StepResult {
  ok: boolean;
  note: string;
  outlet?: string;
  variables?: Variables;
  context?: Partial<RunContext>;
  /** A Wait: when to come back. */
  wait?: string;
  stop?: boolean;
}

interface StepInput {
  admin: Admin;
  orgId: string;
  workflow: Pick<WorkflowRow, "id" | "name">;
  run: WorkflowRunRow;
  context: RunContext;
  variables: Variables;
}

/**
 * Walks a run from where it stands until it finishes, fails, or waits.
 * Never throws: the caller is a webhook, and an exception there is a
 * customer's message dropped on the floor.
 */
export async function continueRun(
  admin: Admin,
  run: WorkflowRunRow,
  workflow: Pick<WorkflowRow, "id" | "name" | "graph">
): Promise<WorkflowRunRow> {
  const graph = readGraph(workflow.graph);
  const context: RunContext = { ...emptyContext(), ...(run.context ?? {}) };
  let variables: Variables = { ...(run.variables ?? {}) };
  const steps: StepLog[] = Array.isArray(run.steps) ? [...run.steps] : [];

  let nodeId: string | null = run.current_node;
  let status: WorkflowRunStatus = "completed";
  let error: string | null = null;
  let resumeAt: string | null = null;
  let parkedAt: string | null = null;
  let taken = 0;

  while (nodeId) {
    if (taken >= MAX_STEPS) {
      status = "failed";
      error = `Stopped after ${MAX_STEPS} steps — the flow probably loops back on itself without a Wait.`;
      break;
    }
    taken += 1;

    const node: WorkflowNode | null = findNode(graph, nodeId);
    if (!node) {
      status = "failed";
      error = "The step this run was on has been deleted from the flow.";
      break;
    }
    const label = stepDef(node.kind)?.label ?? node.kind;

    let result: StepResult;
    try {
      result = await executeStep(node, { admin, orgId: run.org_id, workflow, run, context, variables });
    } catch (thrown) {
      result = { ok: false, note: describeThrown(thrown) };
    }

    if (result.variables) variables = result.variables;
    if (result.context) Object.assign(context, result.context);
    steps.push({
      node: node.id,
      kind: node.kind,
      label,
      ok: result.ok,
      note: result.note.slice(0, 500),
      at: new Date().toISOString(),
    });

    if (result.wait) {
      const after = nextNodeId(graph, node.id, "next");
      if (after) {
        status = "waiting";
        resumeAt = result.wait;
        parkedAt = after;
      }
      break;
    }

    if (result.stop) break;

    if (!result.ok) {
      const fallback = nextNodeId(graph, node.id, "failed");
      if (fallback) {
        nodeId = fallback;
        continue;
      }
      status = "failed";
      error = `${label}: ${result.note}`;
      break;
    }

    nodeId = nextNodeId(graph, node.id, result.outlet ?? "next");
  }

  const now = new Date().toISOString();
  const finished = status === "completed" || status === "failed";
  const patch = {
    status,
    current_node: parkedAt,
    resume_at: resumeAt,
    variables,
    context,
    steps: steps.slice(-LOG_LIMIT),
    error,
    contact_id: context.contactId,
    conversation_id: context.conversationId,
    updated_at: now,
    finished_at: finished ? now : null,
  };

  const { error: saveError } = await admin.from("workflow_runs").update(patch).eq("id", run.id);
  if (saveError) console.error("Could not save a flow run", saveError);

  return { ...run, ...patch };
}

export function emptyContext(): RunContext {
  return {
    contactId: null,
    waId: null,
    igUserId: null,
    connectionId: null,
    igConnectionId: null,
    conversationId: null,
    commentId: null,
  };
}

function describeThrown(thrown: unknown): string {
  if (thrown instanceof MetaApiError) return describeMetaError(thrown.status, thrown.body);
  if (thrown instanceof Error) {
    return thrown.name === "TimeoutError" || thrown.name === "AbortError"
      ? "The other side took too long to answer."
      : thrown.message;
  }
  return "Something went wrong.";
}

// --- one step ---------------------------------------------------------------------

async function executeStep(node: WorkflowNode, input: StepInput): Promise<StepResult> {
  const { variables } = input;
  const data = node.data ?? {};
  const text = (key: string) => interpolate(String(data[key] ?? ""), variables);

  switch (node.kind) {
    case "trigger":
      return { ok: true, note: "Started." };

    case "wa_template":
      return sendTemplate(input, data);

    case "wa_text": {
      const body = text("body").trim();
      if (!body) return { ok: false, note: "The message is empty." };
      const target = await whatsappTarget(input, String(data.connection_id ?? ""));
      if ("error" in target) return { ok: false, note: target.error };
      const conversation = await whatsappConversation(input);
      if (!conversation) {
        return {
          ok: false,
          note: "They have never messaged this number, so WhatsApp only allows a template.",
        };
      }
      const outcome = await sendAndLogText({
        supabase: input.admin,
        connection: target.connection,
        conversationId: conversation.id,
        toWaId: target.waId,
        body,
        lastInboundAt: conversation.last_inbound_at,
      });
      return outcome.ok
        ? { ok: true, note: `Sent: “${clip(body)}”`, context: { conversationId: conversation.id } }
        : { ok: false, note: outcome.error };
    }

    case "wa_form": {
      const formId = String(data.form_id ?? "");
      const { data: form } = await input.admin
        .from("whatsapp_flows")
        .select(FORM_SEND_COLUMNS)
        .eq("org_id", input.orgId)
        .eq("id", formId)
        .maybeSingle();
      if (!form) return { ok: false, note: "That form has been deleted." };
      const target = await whatsappTarget(input, "");
      if ("error" in target) return { ok: false, note: target.error };
      const conversation = await whatsappConversation(input);
      const result = await sendFormToContact({
        supabase: input.admin,
        connection: target.connection,
        form: form as unknown as SendableForm,
        toWaId: target.waId,
        contactId: input.context.contactId,
        conversationId: conversation?.id ?? null,
        orgId: input.orgId,
        source: "flow",
        body: text("body").trim() || null,
        lastInboundAt: conversation?.last_inbound_at ?? null,
      });
      return result.ok
        ? { ok: true, note: `Sent the form “${(form as { name?: string }).name ?? "form"}”.` }
        : { ok: false, note: result.error ?? "The form could not be sent." };
    }

    case "ig_dm":
    case "ig_private_reply":
      return sendInstagram(input, node.kind, data);

    case "ig_comment_reply": {
      const body = text("body").trim();
      if (!body) return { ok: false, note: "The reply is empty." };
      if (!input.context.commentId) return { ok: false, note: "There is no comment to reply under." };
      const account = await instagramAccount(input, "comment_reply");
      if ("error" in account) return { ok: false, note: account.error };
      const sent = await replyToComment({ commentId: input.context.commentId, text: body, token: account.token });
      if (!sent.ok) return { ok: false, note: sent.error };
      await recordSend(account.connection, "comment_reply");
      return { ok: true, note: `Replied under the comment: “${clip(body)}”` };
    }

    case "add_tag":
    case "remove_tag": {
      const tag = text("tag").trim();
      if (!tag) return { ok: false, note: "No tag set." };
      if (!input.context.contactId) return { ok: false, note: "There is no contact on this run." };
      const { data: contact } = await input.admin
        .from("contacts")
        .select("tags")
        .eq("id", input.context.contactId)
        .maybeSingle();
      const tags = new Set(contact?.tags ?? []);
      if (node.kind === "add_tag") tags.add(tag);
      else tags.delete(tag);
      const { error } = await input.admin
        .from("contacts")
        .update({ tags: [...tags] })
        .eq("id", input.context.contactId);
      if (error) return { ok: false, note: error.message };
      return { ok: true, note: node.kind === "add_tag" ? `Tagged “${tag}”.` : `Removed the tag “${tag}”.` };
    }

    case "update_contact":
      return updateContact(input, data);

    case "set_variable": {
      const name = String(data.name ?? "").trim().replace(/[^\w.\-]/g, "_");
      if (!name) return { ok: false, note: "The value has no name." };
      const value = text("value");
      return { ok: true, note: `Saved {{${name}}} = “${clip(value)}”`, variables: { ...variables, [name]: value } };
    }

    case "start_sequence": {
      if (!input.context.waId) return { ok: false, note: "This contact has no WhatsApp number." };
      const result = await enrol(
        input.admin,
        String(data.sequence_id ?? ""),
        [{ waId: input.context.waId, contactId: input.context.contactId }],
        "api"
      );
      if (result.error) return { ok: false, note: result.error };
      return {
        ok: true,
        note: result.enrolled > 0 ? "Started the sequence." : "Already in that sequence, so left where they were.",
      };
    }

    case "handoff": {
      const conversationId = input.context.conversationId ?? (await anyConversation(input));
      if (!conversationId) return { ok: false, note: "There is no chat to hand over yet." };
      await input.admin
        .from("conversations")
        .update({ bot_enabled: false, bot_flow_id: null, bot_node_id: null, status: "pending" })
        .eq("id", conversationId);
      return { ok: true, note: "Handed the chat to your team. The bots are off for it." };
    }

    case "condition": {
      const holds = evaluateCondition(data, variables);
      return { ok: true, outlet: holds ? "yes" : "no", note: holds ? "Yes." : "No." };
    }

    case "splitter": {
      const branches = branchesOf(data);
      const chosen = chooseBranch(branches, Math.random() * 100);
      const branch = branches.find((entry) => entry.id === chosen);
      return chosen
        ? { ok: true, outlet: chosen, note: `Took path ${branch?.label ?? chosen}.` }
        : { ok: false, note: "The splitter has no paths." };
    }

    case "counter": {
      const name = String(data.name ?? "").trim() || "count";
      const { data: value, error } = await input.admin.rpc("bump_workflow_counter", {
        p_workflow_id: input.workflow.id,
        p_org_id: input.orgId,
        p_name: name,
      });
      if (error) return { ok: false, note: "The counter could not be updated." };
      const count = Number(value ?? 0);
      const every = Number(data.every);
      const hit = Number.isInteger(every) && every >= 2 && count % every === 0;
      return {
        ok: true,
        outlet: hit ? "every" : "next",
        note: hit ? `Number ${count} — every ${every}th, so the other path.` : `Number ${count}.`,
        variables: { ...variables, [`counter.${name}`]: String(count) },
      };
    }

    case "delay": {
      const ms = delayMs(data);
      const at = new Date(Date.now() + ms).toISOString();
      return { ok: true, wait: at, note: `Waiting until ${at.slice(0, 16).replace("T", " ")} UTC.` };
    }

    case "working_hours": {
      const open = isOpen(data, new Date());
      return { ok: true, outlet: open ? "open" : "closed", note: open ? "Open now." : "Closed now." };
    }

    case "stop":
      return { ok: true, stop: true, note: "Ended." };

    case "webhook":
      return callWebhook(input, data);

    case "http_request":
      return callApi(input, data);

    case "chat_alert": {
      const url = text("url").trim();
      if (!isPublicHttpsUrl(url)) return { ok: false, note: "The team alert needs a public https:// address." };
      const message = text("message").trim();
      const style = chatStyleFor(url);
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "NeuraChat-Flows/1.0" },
        body: JSON.stringify(style ? chatPayload(style, message) : { text: message }),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      return response.ok
        ? { ok: true, note: `Posted: “${clip(message)}”` }
        : { ok: false, note: `The chat app answered ${response.status}.` };
    }

    default:
      return { ok: false, note: `This kind of step (${node.kind}) is not supported.` };
  }
}

// --- WhatsApp -------------------------------------------------------------------

async function whatsappTarget(
  input: StepInput,
  chosenConnection: string
): Promise<
  { connection: NonNullable<Awaited<ReturnType<typeof loadOrgConnection>>>; waId: string } | { error: string }
> {
  const waId = input.context.waId;
  if (!waId) return { error: "This contact has no WhatsApp number." };
  const connection = await loadOrgConnection(input.admin, input.orgId, {
    connectionId: chosenConnection || input.context.connectionId,
    conversationId: chosenConnection ? null : input.context.conversationId,
  });
  if (!connection) return { error: "There is no active WhatsApp number to send from." };
  return { connection, waId };
}

/** The WhatsApp chat with this contact, if there is one. */
async function whatsappConversation(
  input: StepInput
): Promise<{ id: string; last_inbound_at: string | null } | null> {
  if (input.context.conversationId) {
    const { data } = await input.admin
      .from("conversations")
      .select("id, last_inbound_at")
      .eq("id", input.context.conversationId)
      .maybeSingle();
    if (data) return data;
  }
  if (!input.context.contactId) return null;
  const { data } = await input.admin
    .from("conversations")
    .select("id, last_inbound_at")
    .eq("org_id", input.orgId)
    .eq("contact_id", input.context.contactId)
    .neq("channel", "instagram")
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  return data ?? null;
}

async function anyConversation(input: StepInput): Promise<string | null> {
  if (!input.context.contactId) return null;
  const { data } = await input.admin
    .from("conversations")
    .select("id")
    .eq("org_id", input.orgId)
    .eq("contact_id", input.context.contactId)
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  return data?.id ?? null;
}

interface TemplateRow {
  name: string;
  language: string;
  category?: string | null;
  body_text: string | null;
  header_format: string | null;
  header_text: string | null;
  components_json: unknown;
  cards?: unknown;
}

async function sendTemplate(input: StepInput, data: Record<string, unknown>): Promise<StepResult> {
  const templateId = String(data.template_id ?? "");
  const { data: template } = await selectWithCards<TemplateRow>(
    "name, language, category, body_text, header_format, header_text, components_json",
    (fields) =>
      input.admin
        .from("message_templates")
        .select(fields)
        .eq("id", templateId)
        .eq("org_id", input.orgId)
        .maybeSingle() as unknown as PromiseLike<SelectOutcome<TemplateRow>>
  );
  if (!template) return { ok: false, note: "That template has been deleted." };

  const target = await whatsappTarget(input, String(data.connection_id ?? ""));
  if ("error" in target) return { ok: false, note: target.error };

  const values = splitValues(data.variables, input.variables);
  const shape = resolveTemplateShape(template);
  const built = buildTemplateComponents(shape, values);
  if (!built.ok) return { ok: false, note: built.error };

  const result = await sendTemplateMessage(
    target.connection.phoneNumberId,
    target.waId,
    template.name,
    template.language || "en_US",
    built.components,
    target.connection.accessToken
  );

  const logged = await recordOutboundTemplate(input.admin, {
    orgId: input.orgId,
    connectionId: target.connection.id,
    waId: target.waId,
    contactName: input.variables["contact.name"] || null,
    templateName: template.name,
    language: template.language,
    body: fillTemplateText(shape.bodyText, values),
    source: input.workflow.name,
    waMessageId: result.messages[0]?.id ?? null,
    category: template.category ?? null,
  });

  return {
    ok: true,
    note: `Sent the template “${template.name}” to +${target.waId}.`,
    context: logged
      ? { conversationId: logged.conversationId, contactId: input.context.contactId ?? logged.contactId }
      : undefined,
  };
}

// --- Instagram -------------------------------------------------------------------

interface InstagramAccount {
  connection: {
    id: string;
    org_id: string;
    ig_user_id: string;
    sends_per_hour: number | null;
    sends_per_day: number | null;
    automation_paused_at: string | null;
    automation_paused_reason: string | null;
  };
  token: string;
}

async function instagramAccount(
  input: StepInput,
  kind: SendKind
): Promise<InstagramAccount | { error: string }> {
  let query = input.admin
    .from("instagram_connections")
    .select(`id, org_id, ig_user_id, access_token_encrypted, status, ${LIMIT_COLUMNS}`)
    .eq("org_id", input.orgId)
    .eq("status", "active");
  query = input.context.igConnectionId
    ? query.eq("id", input.context.igConnectionId)
    : query.order("is_default", { ascending: false }).limit(1);

  const { data: row } = await query.maybeSingle();
  if (!row) return { error: "No connected Instagram account to send from." };

  const connection = row as unknown as InstagramAccount["connection"] & { access_token_encrypted: string };
  const allowance = await maySend(connection, kind);
  if (!allowance.allowed) return { error: allowance.reason ?? "Instagram sending is paused." };

  let token: string;
  try {
    token = decryptToken(connection.access_token_encrypted);
  } catch {
    return { error: "The Instagram account needs reconnecting." };
  }
  return { connection, token };
}

async function sendInstagram(
  input: StepInput,
  kind: "ig_dm" | "ig_private_reply",
  data: Record<string, unknown>
): Promise<StepResult> {
  const body = interpolate(String(data.body ?? ""), input.variables).trim();
  if (!body) return { ok: false, note: "The message is empty." };

  const recipient =
    kind === "ig_private_reply"
      ? input.context.commentId
        ? { comment_id: input.context.commentId }
        : null
      : input.context.igUserId
        ? { id: input.context.igUserId }
        : null;
  if (!recipient) {
    return {
      ok: false,
      note: kind === "ig_private_reply" ? "There is no comment to answer." : "This contact has no Instagram account.",
    };
  }

  const account = await instagramAccount(input, kind === "ig_private_reply" ? "private_reply" : "dm");
  if ("error" in account) return { ok: false, note: account.error };

  const label = interpolate(String(data.button_label ?? ""), input.variables).trim();
  const url = interpolate(String(data.button_url ?? ""), input.variables).trim();
  const sent = await sendMessage({
    igUserId: account.connection.ig_user_id,
    recipient,
    text: body,
    buttons: label && url ? [{ title: label, url }] : [],
    token: account.token,
  });
  if (!sent.ok) return { ok: false, note: sent.error };

  await recordSend(account.connection, kind === "ig_private_reply" ? "private_reply" : "dm");

  // Into the inbox, when there is a thread to put it in.
  const conversationId = input.context.conversationId ?? (await anyConversation(input));
  if (conversationId) {
    await input.admin.from("messages").insert({
      conversation_id: conversationId,
      org_id: input.orgId,
      channel: "instagram",
      direction: "outbound",
      type: "text",
      content: { text: body, source: "flow" },
      status: "sent",
    });
  }

  return { ok: true, note: `Sent on Instagram: “${clip(body)}”` };
}

// --- contact ---------------------------------------------------------------------

async function updateContact(input: StepInput, data: Record<string, unknown>): Promise<StepResult> {
  const contactId = input.context.contactId;
  if (!contactId) return { ok: false, note: "There is no contact on this run." };

  const field = String(data.field ?? "name");
  const value = interpolate(String(data.value ?? ""), input.variables).trim();

  let patch: {
    name?: string;
    email?: string | null;
    lead_stage?: (typeof LEAD_STAGES)[number];
    deal_value?: number;
    custom_fields?: Record<string, string>;
  };
  switch (field) {
    case "name":
      if (!value) return { ok: false, note: "The name came out empty." };
      patch = { name: value };
      break;
    case "email":
      if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        return { ok: false, note: `“${clip(value)}” isn't an email address.` };
      }
      patch = { email: value || null };
      break;
    case "lead_stage": {
      const stage = value.toLowerCase();
      if (!(LEAD_STAGES as readonly string[]).includes(stage)) {
        return { ok: false, note: `“${clip(value)}” isn't a lead stage. Use one of: ${LEAD_STAGES.join(", ")}.` };
      }
      patch = { lead_stage: stage as (typeof LEAD_STAGES)[number] };
      break;
    }
    case "deal_value": {
      const amount = toNumber(value);
      if (!Number.isFinite(amount)) return { ok: false, note: `“${clip(value)}” isn't a number.` };
      patch = { deal_value: amount };
      break;
    }
    case "custom": {
      const key = String(data.custom_key ?? "").trim();
      if (!key) return { ok: false, note: "The custom field has no name." };
      const { data: contact } = await input.admin
        .from("contacts")
        .select("custom_fields")
        .eq("id", contactId)
        .maybeSingle();
      patch = { custom_fields: { ...(contact?.custom_fields ?? {}), [key]: value } };
      break;
    }
    default:
      return { ok: false, note: `Unknown field “${field}”.` };
  }

  const { error } = await input.admin.from("contacts").update(patch).eq("id", contactId);
  if (error) return { ok: false, note: error.message };

  const variables = { ...input.variables };
  if (field === "name") variables["contact.name"] = value;
  if (field === "email") variables["contact.email"] = value;
  return { ok: true, note: `Saved ${field === "custom" ? String(data.custom_key) : field.replace("_", " ")}: “${clip(value)}”`, variables };
}

// --- apps --------------------------------------------------------------------------

async function callWebhook(input: StepInput, data: Record<string, unknown>): Promise<StepResult> {
  const run = input.run;
  const url = interpolate(String(data.url ?? ""), input.variables).trim();
  if (!isPublicHttpsUrl(url)) return { ok: false, note: "The webhook needs a public https:// address." };

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "NeuraChat-Flows/1.0" },
    body: JSON.stringify({
      flow: { id: input.workflow.id, name: input.workflow.name },
      run_id: run.id,
      trigger: run.trigger_type,
      contact: {
        id: input.context.contactId,
        name: input.variables["contact.name"] ?? "",
        phone: input.variables["contact.phone"] ?? "",
        email: input.variables["contact.email"] ?? "",
        instagram: input.variables["contact.username"] ?? "",
      },
      data: input.variables,
      sent_at: new Date().toISOString(),
    }),
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  return response.ok
    ? { ok: true, note: `Delivered (${response.status}).` }
    : { ok: false, note: `The other app answered ${response.status}.` };
}

async function callApi(input: StepInput, data: Record<string, unknown>): Promise<StepResult> {
  const method = ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(String(data.method))
    ? String(data.method)
    : "POST";
  const url = interpolate(String(data.url ?? ""), input.variables).trim();
  if (!isPublicHttpsUrl(url)) return { ok: false, note: "The request needs a public https:// address." };

  const headers = parseHeaders(String(data.headers ?? ""), input.variables);
  const rawBody = String(data.body ?? "").trim();
  const body = method === "GET" || method === "DELETE" || !rawBody ? undefined : interpolateJson(rawBody, input.variables);
  if (body && !Object.keys(headers).some((name) => name.toLowerCase() === "content-type")) {
    headers["Content-Type"] = "application/json";
  }
  headers["User-Agent"] ??= "NeuraChat-Flows/1.0";

  const response = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  const textBody = (await response.text().catch(() => "")).slice(0, 100_000);

  const variables: Variables = {
    ...input.variables,
    "response.status": String(response.status),
    "response.body": textBody.slice(0, 2000),
  };
  try {
    const parsed: unknown = JSON.parse(textBody);
    if (parsed && typeof parsed === "object") Object.assign(variables, flatten("response", parsed));
  } catch {
    // Not JSON: the body is still there as {{response.body}}.
  }

  return response.ok
    ? { ok: true, note: `${method} answered ${response.status}.`, variables }
    : { ok: false, note: `${method} answered ${response.status}.`, variables };
}

function clip(value: string, length = 80): string {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}
