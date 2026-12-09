/**
 * One picture in a channel hover window, for the Workstreams page to draw inline: `/api/slack-channel-media/<sha256>`
 * answers the preview `slack channel-view` kept at `<cache>/homes/<key>/slack/channel-media/<sha[0:2]>/<sha256>`
 * in the home's cache directory.
 * Every check, and which home it reads, is `../../../../lib/draftMediaServe.ts`'s.
 */
import { serveDraftMedia, slackChannelMediaStoreDir } from "../../../../lib/draftMediaServe";

/** Never prerendered: it reads the store every time. */
export const dynamic = "force-dynamic";

/**
 * Serve one kept preview.
 *
 * @param _request unused: the hash is the whole question
 * @param context the dynamic segment: the blob's SHA-256
 * @returns the picture, or a 404 naming the hash
 */
export async function GET(_request: Request, context: { params: Promise<{ sha256: string }> }): Promise<Response> {
  const { sha256 } = await context.params;
  const store = slackChannelMediaStoreDir();
  if (store === undefined) {
    return new Response(`no channel preview ${sha256}`, {
      headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
      status: 404,
    });
  }
  return serveDraftMedia({ sha256, storeDir: store.storeDir, top: store.top });
}
