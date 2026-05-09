// Streams files out of the on-disk recordings/ directory. Used by the admin
// dashboard's "Download WAV" and "Download Session JSON" buttons.
//
// Path-traversal safety: the resolved absolute path MUST start with the
// recordings root. Any request outside that root returns 404.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

const RECORDINGS_ROOT = path.resolve(process.cwd(), "recordings");

export const dynamic = "force-dynamic";

type RouteCtx = { params: Promise<{ path: string[] }> };

export async function GET(_req: Request, ctx: RouteCtx): Promise<Response> {
  const { path: parts } = await ctx.params;
  if (!parts || parts.length === 0) return new Response("Not found", { status: 404 });

  const decoded = parts.map((p) => decodeURIComponent(p));
  const target = path.resolve(RECORDINGS_ROOT, ...decoded);
  if (!target.startsWith(RECORDINGS_ROOT + path.sep) && target !== RECORDINGS_ROOT) {
    return new Response("Not found", { status: 404 });
  }

  let info;
  try {
    info = await stat(target);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  if (!info.isFile()) return new Response("Not found", { status: 404 });

  const ext = path.extname(target).toLowerCase();
  const contentType =
    ext === ".wav" ? "audio/wav" : ext === ".json" ? "application/json" : "application/octet-stream";
  const filename = path.basename(target);
  const disposition = ext === ".json" ? "inline" : "attachment";

  // Node Readable → Web ReadableStream so it works with the App Router's
  // Response constructor.
  const nodeStream = createReadStream(target);
  const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
  return new Response(webStream, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(info.size),
      "Content-Disposition": `${disposition}; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
