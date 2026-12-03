// What a failed read means, in words a shop owner can act on.
//
// Forty screens in this app said the same thing when a query failed:
// Postgres's own sentence, followed by an instruction to run a named SQL
// file. That is written for whoever installed the product, and it is read
// by whoever is paying for it — so a client whose Reminders screen hiccups
// is told `relation "reminders" does not exist. If this mentions a missing
// relation, run supabase/setup.sql again.`
//
// Two problems with that, and they pull in opposite directions. It reads
// as the product being broken and half-built, which is the worst thing a
// paying customer can conclude. And the operator genuinely does need the
// original text, because "a migration has not been applied" and "this
// token has expired" look identical from the outside.
//
// So: the plain sentence is what the screen says, and the original is kept
// on the page behind a disclosure nobody has to open. Nothing is lost and
// nothing technical is shown.
//
// Pure and tested. The classification decides what forty screens tell
// somebody about their own data, and a Postgres code in the wrong bucket
// means confidently telling a client their account has a permissions
// problem when a table is simply missing.

export type LoadFault =
  /** A table or column the query needs is not in the database yet. */
  | "not_ready"
  /** The row-level security policy refused it, or the role cannot see it. */
  | "no_permission"
  /** Nothing answered: a dropped connection, a timeout, DNS. */
  | "unreachable"
  /** It answered, and the answer was no. */
  | "unknown";

/**
 * Which kind of failure this is.
 *
 * Matched on Postgres's own SQLSTATE codes first, because those are
 * stable, and on the wording only as a fallback — Supabase's client
 * sometimes hands back a message with no code attached, and a network
 * failure never has one at all.
 */
export function loadFaultFor(message: string | null | undefined, code?: string | null): LoadFault {
  // 42P01 undefined_table, 42703 undefined_column, 42883 undefined_function,
  // 42P02 undefined_parameter. All four mean the same thing to the person
  // reading the screen: a piece of the setup has not been applied.
  if (code === "42P01" || code === "42703" || code === "42883" || code === "42P02") {
    return "not_ready";
  }
  // 42501 insufficient_privilege, and PostgREST's own permission codes.
  if (code === "42501" || code === "PGRST301" || code === "PGRST302") return "no_permission";

  const text = (message ?? "").toLowerCase();
  if (!text) return "unknown";

  // Checked before "does not exist": a policy violation often names the
  // table too, and a permission problem misread as a missing table sends
  // somebody to re-run a migration that was never the issue.
  if (
    text.includes("permission denied") ||
    text.includes("row-level security") ||
    text.includes("row level security") ||
    text.includes("insufficient privilege") ||
    text.includes("jwt")
  ) {
    return "no_permission";
  }

  if (
    text.includes("does not exist") ||
    text.includes("could not find the table") ||
    text.includes("undefined column") ||
    text.includes("schema cache")
  ) {
    return "not_ready";
  }

  if (
    text.includes("fetch failed") ||
    text.includes("network") ||
    text.includes("timeout") ||
    text.includes("timed out") ||
    // Node's own spellings. "ETIMEDOUT" does not contain "timeout".
    text.includes("etimedout") ||
    text.includes("econnreset") ||
    text.includes("econnrefused") ||
    text.includes("enotfound") ||
    text.includes("socket hang up")
  ) {
    return "unreachable";
  }

  return "unknown";
}

/**
 * The heading, for the top of an empty state.
 *
 * Short, and about the screen rather than about the database. "Couldn't
 * load" is the honest summary of every one of these, and the next line
 * says what to do.
 */
export function loadHeading(fault: LoadFault): string {
  switch (fault) {
    case "not_ready":
      return "This isn't switched on yet";
    case "no_permission":
      return "You don't have access to this";
    case "unreachable":
      return "Couldn't reach your data";
    case "unknown":
      return "Couldn't load this";
  }
}

/**
 * The sentence underneath, with the one thing worth doing in it.
 *
 * Kept under about 120 characters on purpose: an empty state is read at a
 * glance, by somebody who wanted a list and got a paragraph instead.
 */
export function plainLoadError(fault: LoadFault): string {
  switch (fault) {
    case "not_ready":
      return "This part of your workspace still needs to be set up. Nothing you have saved is affected.";
    case "no_permission":
      return "Ask an owner or an admin of this workspace to give you access.";
    case "unreachable":
      return "Something went wrong on the way to the server. Reload the page and it will usually come back.";
    case "unknown":
      return "Reload the page. If it keeps happening, send us a support ticket and we will look at it.";
  }
}

/** Both halves at once, from whatever the query handed back. */
export function describeLoadFailure(
  message: string | null | undefined,
  code?: string | null
): { fault: LoadFault; heading: string; message: string } {
  const fault = loadFaultFor(message, code);
  return { fault, heading: loadHeading(fault), message: plainLoadError(fault) };
}

// ---------------------------------------------------------------------
// Files, which fail in their own small set of ways.

export type StorageFault =
  /** No bucket: storage was never set up on this project. */
  | "not_set_up"
  /** A policy refused the read or the write. */
  | "refused"
  /** Over the size limit. */
  | "too_large"
  /** The file type is not allowed. */
  | "wrong_type"
  | "unknown";

/** Which kind of upload or read failure this is. */
export function storageFaultFor(message: string | null | undefined): StorageFault {
  const text = (message ?? "").toLowerCase();
  if (!text) return "unknown";

  // Checked first: "bucket not found" also matches "not found".
  if (text.includes("bucket")) return "not_set_up";
  if (
    text.includes("row-level security") ||
    text.includes("row level security") ||
    text.includes("policy") ||
    text.includes("denied") ||
    text.includes("unauthor") ||
    text.includes("forbidden")
  ) {
    return "refused";
  }
  if (text.includes("too large") || text.includes("exceeded") || text.includes("payload")) {
    return "too_large";
  }
  if (text.includes("mime") || text.includes("content type") || text.includes("not supported")) {
    return "wrong_type";
  }
  if (text.includes("not found")) return "not_set_up";
  return "unknown";
}

/**
 * The sentence shown to whoever tried to upload.
 *
 * Both of the old messages ended in "run supabase/setup.sql" — advice for
 * one person on the planet, shown to everybody who ever drags a photo
 * into this product.
 */
export function plainStorageError(fault: StorageFault): string {
  switch (fault) {
    case "not_set_up":
      return "File uploads aren't switched on for this workspace yet.";
    case "refused":
      return "That upload was refused. Ask an owner of this workspace to check your access.";
    case "too_large":
      return "That file is too big. Try a smaller one.";
    case "wrong_type":
      return "That kind of file can't be uploaded here.";
    case "unknown":
      return "The upload didn't go through. Try again in a moment.";
  }
}

/** Both at once, from whatever storage said. */
export function describeStorageFailure(message: string | null | undefined): {
  fault: StorageFault;
  message: string;
} {
  const fault = storageFaultFor(message);
  return { fault, message: plainStorageError(fault) };
}
