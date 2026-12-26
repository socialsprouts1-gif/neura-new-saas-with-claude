import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

/** Every tag in use on this workspace's contacts, for pickers. */
export async function workspaceTags(
  supabase: SupabaseClient<Database>,
  orgId: string
): Promise<string[]> {
  const { data } = await supabase
    .from("contacts")
    .select("tags")
    .eq("org_id", orgId)
    .limit(5000);
  const seen = new Map<string, string>();
  for (const row of data ?? []) {
    for (const tag of row.tags ?? []) {
      const clean = tag.trim();
      if (clean && !seen.has(clean.toLowerCase())) seen.set(clean.toLowerCase(), clean);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}
