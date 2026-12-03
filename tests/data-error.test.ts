import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  loadFaultFor,
  loadHeading,
  plainLoadError,
  describeLoadFailure,
  storageFaultFor,
  plainStorageError,
} from "../src/lib/data-error.ts";

// Forty screens tell somebody about their own data from this mapping, so
// a code in the wrong bucket sends them to fix the wrong thing.

test("a missing table or column is a setup problem", () => {
  assert.equal(loadFaultFor('relation "reminders" does not exist', "42P01"), "not_ready");
  assert.equal(loadFaultFor('column "party_size" does not exist', "42703"), "not_ready");
  // Supabase's client often reports this one with no code at all.
  assert.equal(
    loadFaultFor("Could not find the table 'public.scheduled_messages' in the schema cache"),
    "not_ready"
  );
});

test("a policy refusal is not reported as a missing table", () => {
  // Both mention the table by name. Told to re-run a migration, somebody
  // spends an afternoon on a database that was never the problem.
  assert.equal(
    loadFaultFor('permission denied for table "invoices"', "42501"),
    "no_permission"
  );
  assert.equal(
    loadFaultFor('new row violates row-level security policy for table "contacts"'),
    "no_permission"
  );
  assert.equal(loadFaultFor("JWT expired", "PGRST301"), "no_permission");
});

test("a dropped connection is its own cause", () => {
  assert.equal(loadFaultFor("fetch failed"), "unreachable");
  assert.equal(loadFaultFor("connect ETIMEDOUT 10.0.0.1:5432"), "unreachable");
  assert.equal(loadFaultFor("socket hang up"), "unreachable");
});

test("a code always wins over the words around it", () => {
  // PostgREST sends a permission code with a message that names the
  // table, which the text rules would read as a missing table.
  assert.equal(loadFaultFor('relation "x" does not exist', "42501"), "no_permission");
});

test("nothing at all falls through to unknown", () => {
  assert.equal(loadFaultFor(null), "unknown");
  assert.equal(loadFaultFor(""), "unknown");
  assert.equal(loadFaultFor("something nobody has seen before"), "unknown");
});

test("no fault speaks in database", () => {
  const faults = ["not_ready", "no_permission", "unreachable", "unknown"] as const;
  const jargon = [
    "relation",
    "column",
    "supabase",
    "sql",
    "migration",
    "postgres",
    "schema",
    "rls",
    "row-level",
    "jwt",
    "token",
    "42p01",
  ];

  for (const fault of faults) {
    const heading = loadHeading(fault);
    const message = plainLoadError(fault);

    assert.ok(heading.length > 0, fault);
    // Short enough to read at a glance, which is all an empty state gets.
    assert.ok(heading.length <= 40, `${fault} heading is too long: "${heading}"`);
    assert.ok(message.length <= 120, `${fault} message is too long: "${message}"`);

    for (const word of jargon) {
      assert.ok(
        !heading.toLowerCase().includes(word),
        `${fault} heading says "${word}": "${heading}"`
      );
      assert.ok(
        !message.toLowerCase().includes(word),
        `${fault} message says "${word}": "${message}"`
      );
    }
    // No codes, no file names, no numbers at all.
    assert.ok(!/\d/.test(message), `${fault} message has a number in it: "${message}"`);
  }
});

test("describeLoadFailure turns a Postgres sentence into a plain one", () => {
  const described = describeLoadFailure('relation "public.reminders" does not exist', "42P01");
  assert.equal(described.fault, "not_ready");
  assert.equal(described.heading, loadHeading("not_ready"));
  assert.ok(!described.message.includes("relation"));
  assert.ok(!described.message.includes("reminders"));
});

test("storage failures are told apart", () => {
  assert.equal(storageFaultFor("Bucket not found"), "not_set_up");
  assert.equal(
    storageFaultFor("new row violates row-level security policy"),
    "refused"
  );
  assert.equal(storageFaultFor("The object exceeded the maximum allowed size"), "too_large");
  assert.equal(storageFaultFor("mime type image/heic is not supported"), "wrong_type");
  assert.equal(storageFaultFor(null), "unknown");
});

test("no storage message names a SQL file or a bucket", () => {
  const faults = ["not_set_up", "refused", "too_large", "wrong_type", "unknown"] as const;
  for (const fault of faults) {
    const message = plainStorageError(fault);
    assert.ok(message.length > 0, fault);
    assert.ok(message.length <= 120, `${fault}: "${message}"`);
    for (const word of ["supabase", "sql", "bucket", "policy", "rls", "mime", "storage.objects"]) {
      assert.ok(
        !message.toLowerCase().includes(word),
        `${fault} says "${word}": "${message}"`
      );
    }
  }
});
