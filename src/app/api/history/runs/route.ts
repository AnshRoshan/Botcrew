import { sql } from "drizzle-orm";
import { db } from "@/db";
import { readRunReview } from "@/lib/run-history-query";
import { parseRunReview } from "@/lib/run-history-review";
import { sameOrigin } from "@/lib/write-guard";
import { authorizeWorkspace } from "@/lib/workspace-access";
import { checkExpectedWorkspace, WORKSPACE_CONTEXT_HEADER } from "@/lib/workspace-context";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const error = (status: number, message: string) => Response.json({ error: message }, { status, headers });

export async function POST(request: Request) {
  if (!sameOrigin(request.headers.get("origin"), new URL(request.url).host)) return error(403, "Use this workspace to review runs.");
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") return error(415, "Use a review form.");
  const access = await authorizeWorkspace("read");
  if (!access.ok) return error(access.status, access.error);
  const ctx = checkExpectedWorkspace(request.headers.get(WORKSPACE_CONTEXT_HEADER), access.workspaceId, true);
  if (!ctx.ok) return Response.json({ error: ctx.error, code: ctx.code }, { status: ctx.status, headers });
  const reader = request.body?.getReader();
  if (!reader) return error(400, "Choose a period.");
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1024) { void reader.cancel().catch(() => {}); return error(413, "Review form is too long."); }
      chunks.push(value);
    }
  } catch { return error(400, "Could not read the review form."); }
  finally { reader.releaseLock(); }
  const input = parseRunReview(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
  if (!input) return error(400, "Choose 24 hours or 7 days and a valid run.");
  try {
    const result = await db.transaction(async tx => {
      await tx.execute(sql`set local statement_timeout = '2500ms'`);
      return readRunReview(tx, access.workspaceId, input);
    }, { accessMode: "read only", isolationLevel: "repeatable read" });
    return Response.json({ workspaceId: access.workspaceId, ...result }, { headers });
  } catch (failure) {
    // Drizzle wraps the driver's SQLSTATE in cause. Other cancellations, including
    // administrator cancellations, are not necessarily the statement timeout.
    for (let depth = 0, e: unknown = failure; depth < 3 && e && typeof e === "object"; depth++) {
      const cause = e as { code?: unknown; message?: unknown; cause?: unknown };
      if (cause.code === "57014" && typeof cause.message === "string" && cause.message.includes("statement timeout"))
        return error(504, "The run history query timed out. Try a shorter period or try again later.");
      e = cause.cause;
    }
    return error(503, "Run history is unavailable. Try again.");
  }
}
