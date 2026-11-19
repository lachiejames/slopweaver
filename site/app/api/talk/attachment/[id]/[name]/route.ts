/**
 * One picture the owner attached in the Messenger, for their own sent bubble to draw: `/api/talk/attachment/<id>/<name>`
 * answers the file `slopweaver talk attach` kept at `$SLOPWEAVER_HOME/talk/attachments/<id>/<name>`, and only when
 * `?at=` (the path the message's line named) resolves to that same file. Every check, and which home it reads, is
 * `../../../../../../lib/talkAttachmentServe.ts`'s.
 */
import { consoleHome, consoleHomePaths } from "../../../../../../lib/consoleHome";
import { serveTalkAttachment } from "../../../../../../lib/talkAttachmentServe";

/** Never prerendered: it reads the store every time. */
export const dynamic = "force-dynamic";

/**
 * Serve one kept picture.
 *
 * @param request carries `?at=`, the path the attachment line named
 * @param context the dynamic segments: the directory the store minted and the file's name, decoded once by the router
 * @returns the picture, or a 404
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; name: string }> },
): Promise<Response> {
  const { id, name } = await context.params;
  const at = new URL(request.url).searchParams.get("at");
  const home = consoleHome();
  return serveTalkAttachment({ at, home, id, name, store: consoleHomePaths({ home }).talkAttachments });
}
