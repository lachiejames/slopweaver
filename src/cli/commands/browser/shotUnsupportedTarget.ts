/**
 * Why `browser shot` has nothing to capture at an address no adapter covers, and where to go instead.
 *
 * The console's own pages are the case worth naming. A seat changing the console reached for `browser shot` on
 * `http://127.0.0.1:<port>/fleet`, got `unsupported-target`, and fell back to `act`/`aim` viewport pictures, which hold
 * whatever sits around the card — on the live Fleet page that was the machine's token burn and a cmux socket path
 * under the owner's home. The console's capture is `browser console-shot`, which serves THIS checkout's console over a
 * throwaway home holding the synthetic organisation and cuts one registered region with a receipt. So a loopback
 * address keeps the same refusal and names that verb and its walks, read from the registry rather than restated.
 *
 * A hint inside a refusal, never a capture: nothing here probes the port to learn whether it really is the console.
 */
import { isLoopbackHost } from "../../../hand/queueLink.js";
import { CONSOLE_WALKS } from "../../../visualEvidence/consoleWalks.js";
import { EVIDENCE_TARGET_IDS } from "../../../visualEvidence/evidenceTarget.js";

/** What every unsupported address is told: no adapter, so nothing to wait for or crop to. */
const NO_ADAPTER = "no adapter covers this address, so there is nothing to wait for or crop to.";

/**
 * Whether an address is a plain-HTTP page on this machine, the way the console is served.
 *
 * @param url the address `browser shot` was given
 * @returns true for `http:` on a loopback host
 */
function isLoopbackHttp({ url }: { url: string }): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === "http:" && isLoopbackHost({ hostname: parsed.hostname });
}

/**
 * The `because` of an `unsupported-target` report for one address.
 *
 * @param url the address `browser shot` was given
 * @returns the refusal's reason, routing a loopback console address to `browser console-shot` and its walks
 */
export function unsupportedTargetBecause({ url }: { url: string }): string {
  if (isLoopbackHttp({ url })) {
    return (
      `${NO_ADAPTER} For a loopback console address, use \`browser console-shot --walk <name> --out <file.png>\`, ` +
      `which serves this checkout's console over a throwaway home and cuts one registered region with a receipt; ` +
      `registered walks: ${CONSOLE_WALKS.map((walk) => walk.name).join(", ")}. --raw stays diagnostic and carries no ` +
      `capture receipt`
    );
  }
  return (
    `${NO_ADAPTER} Name one with --target (${EVIDENCE_TARGET_IDS.join(", ")}), or take a diagnostic whole-page ` +
    `picture with --raw — which no form will attach`
  );
}
