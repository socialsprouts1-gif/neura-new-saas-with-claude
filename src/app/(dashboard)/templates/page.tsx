import Link from "next/link";
import { CheckCircle2, Clock, FileText, Send, XCircle } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { requireFeature } from "@/lib/org";
import { listActiveConnections, optionLabel } from "@/lib/connections";
import {
  PageHeader,
  Card,
  StatCard,
  Badge,
  EmptyState,
  statusTone,
} from "@/components/ui/primitives";
// Named or positional — a template made in WhatsApp Manager usually uses
// {{customer_name}}, and counting only digits showed it as having none.
import { variableCount } from "@/lib/template-variables";
import { resolveTemplateShape } from "@/lib/template-unpack";
import { TemplateToolbar, DeleteTemplateButton, EditTemplateButton } from "./TemplateToolbar";

export default async function TemplatesPage() {
  const { orgId } = await requireFeature("campaigns");
  const supabase = await createClient();

  const [{ data: templates, error }, connections] = await Promise.all([
    supabase
      .from("message_templates")
      .select("*")
      .eq("org_id", orgId)
      .order("created_at", { ascending: false }),
    listActiveConnections(supabase, orgId),
  ]);

  const all = templates ?? [];

  // The WABA id travels with the option: a template lands on an account, and
  // when Meta refuses one at account level the id is the first thing worth
  // checking against Meta's own dashboard.
  // Templates from every account land in one list, so each row has to say
  // which account it is on — two accounts can each hold a "marketing_".
  const accountLabels = new Map<string, string>();
  for (const connection of connections) {
    if (!accountLabels.has(connection.wabaId)) {
      accountLabels.set(connection.wabaId, optionLabel(connection));
    }
  }

  const numbers = connections.map((connection) => ({
    id: connection.id,
    label: optionLabel(connection),
    wabaId: connection.wabaId,
    isDefault: connection.isDefault,
  }));

  const approvedCount = all.filter((template) => template.status === "approved").length;
  const rejectedCount = all.filter((template) => template.status === "rejected").length;

  return (
    <div className="p-6 md:p-8">
      <PageHeader
        title="WhatsApp templates"
        subtitle="Pre-approved messages you can send outside the 24-hour window."
        action={<TemplateToolbar numbers={numbers} />}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <StatCard label="Templates" value={all.length} icon={FileText} />
        <StatCard
          label="Approved"
          value={`${approvedCount}/${all.length}`}
          icon={CheckCircle2}
          tone="accent"
          hint="Only these can be sent"
        />
        <StatCard
          label="In review"
          value={all.filter((t) => t.status === "pending").length}
          icon={Clock}
        />
        <StatCard
          label="Rejected"
          value={rejectedCount}
          icon={XCircle}
          tone={rejectedCount > 0 ? "alert" : "plain"}
        />
      </div>

      {/* Without a connected number there is no WhatsApp account to submit
          to, so say that rather than letting the builder fail at the end. */}
      {connections.length === 0 && (
        <Card className="mb-6 border-[#FACC15]/25">
          <h2 className="font-semibold mb-1">Connect a WhatsApp number first</h2>
          <p className="text-sm text-white/50 leading-relaxed">
            Templates live on your WhatsApp Business account. Connect a number under
            Integrations and this screen will submit templates to Meta for you.
          </p>
        </Card>
      )}

      {error ? (
        <EmptyState
          title="Couldn't load templates"
          description={`${error.message}. If this mentions a missing relation, run supabase/setup.sql again.`}
        />
      ) : all.length > 0 ? (
        /* Cards rather than a table.
           A template is a message, and the question asked of this screen
           is "what does it say" — which a 2-line clamp in a Preview
           column answers badly. Shown as the bubble it will arrive as,
           the answer is the card. */
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {all.map((template) => {
            // Meta's own copy first. A template written in WhatsApp
            // Manager syncs with components_json full and body_text
            // empty, so reading the column showed the row as blank.
            const body = resolveTemplateShape(template).bodyText;
            const variables = variableCount(body);
            const account = accountLabels.get(template.waba_id ?? "");
            const approved = template.status === "approved";

            return (
              <div key={template.id} className="glass-card p-5 flex flex-col">
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div className="min-w-0">
                    <EditTemplateButton
                      template={template}
                      liveAtMeta={Boolean(template.waba_template_id)}
                      variant="title"
                      numbers={numbers}
                    />
                    <p className="text-[12px] text-white/40 mt-1 truncate">
                      {account ?? template.waba_id ?? "Account unknown"}
                    </p>
                  </div>
                  <Badge tone={statusTone(template.status)}>{template.status}</Badge>
                </div>

                {/* The message as it arrives: one bubble, tail on the
                    left, the width a phone gives it. Nothing else on this
                    screen tells somebody what they are about to send to
                    two thousand people. */}
                <div
                  className={`rounded-[1.1rem] rounded-tl-md px-4 py-3 text-[13px] leading-relaxed mb-4 whitespace-pre-wrap break-words ${
                    body
                      ? "bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                      : "bg-white/4 text-white/30 italic"
                  }`}
                >
                  {body || "Created in WhatsApp Manager — open it to see the text."}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 mb-4">
                  <Badge tone="purple">{template.category}</Badge>
                  <Badge>{template.language}</Badge>
                  {variables > 0 && (
                    <Badge>
                      {variables} variable{variables === 1 ? "" : "s"}
                    </Badge>
                  )}
                </div>

                {template.rejected_reason && (
                  <p className="text-[12px] text-[#F87171] leading-relaxed mb-4">
                    {template.rejected_reason}
                  </p>
                )}

                {/* Pushed to the bottom so every card in a row lines its
                    buttons up, whatever length the message is. */}
                <div className="flex items-center gap-2 mt-auto">
                  {approved ? (
                    <Link
                      href={`/campaigns?template=${encodeURIComponent(template.id)}`}
                      className="btn-primary !bg-[#0D110D] !text-[#FFFFFF] flex-1 justify-center text-[13px] font-semibold"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Use in campaign
                    </Link>
                  ) : (
                    <span className="flex-1 text-[12px] text-white/35 leading-relaxed">
                      {template.status === "pending"
                        ? "Waiting on Meta. Press Sync to check."
                        : "Only approved templates can be sent."}
                    </span>
                  )}
                  <EditTemplateButton
                    template={template}
                    liveAtMeta={Boolean(template.waba_template_id)}
                    variant="icon"
                    numbers={numbers}
                  />
                  <DeleteTemplateButton id={template.id} name={template.name} />
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <EmptyState
          title="No templates yet"
          description="Create one here and it goes to Meta for review. Approval usually takes a few minutes; marketing templates can take a day."
        />
      )}

      <p className="text-xs text-white/35 mt-4 max-w-2xl leading-relaxed">
        Click a template&apos;s name to reopen it. Meta reviews every template and does not
        notify us when the verdict lands — press Sync with Meta to pull the current status,
        including templates created directly in WhatsApp Manager.
      </p>
    </div>
  );
}
