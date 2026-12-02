/**
 * A path as git prints it, decoded back to the path itself. Pure.
 *
 * `core.quotePath=false` stops git escaping non-ASCII bytes, but git still C-quotes a path holding `"`, `\` or a
 * control character, octal-escaping any byte it has no letter for. A `--name-only` line, a `+++ b/…` header and a
 * `rename to …` line all print a path this way, so one decoder serves every reader rather than each spelling its own.
 */

/** The byte each of git's single-letter C escapes stands for. */
const GIT_C_ESCAPES: Readonly<Record<string, number>> = {
  '"': 0x22,
  "\\": 0x5c,
  a: 0x07,
  b: 0x08,
  f: 0x0c,
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  v: 0x0b,
};

/**
 * A `--name-only` path line as the path itself. `core.quotePath=false` stops git escaping non-ASCII bytes, but it
 * still C-quotes a path holding `"`, `\` or a control character, octal-escaping any byte it has no letter for — so
 * a quoted line is decoded back to its bytes and read as UTF-8.
 *
 * @param line one path line, trimmed
 * @returns the path git meant
 */
export function unquoteGitPath({ line }: { line: string }): string {
  if (line.length < 2 || !line.startsWith('"') || !line.endsWith('"')) {
    return line;
  }
  const body = line.slice(1, -1);
  const bytes: Buffer[] = [];
  let at = 0;
  while (at < body.length) {
    const char = body[at]!;
    if (char !== "\\") {
      const codePoint = body.codePointAt(at)!;
      const raw = String.fromCodePoint(codePoint);
      bytes.push(Buffer.from(raw, "utf8"));
      at += raw.length;
      continue;
    }
    const octal = /^[0-7]{3}/u.exec(body.slice(at + 1));
    if (octal !== null) {
      bytes.push(Buffer.from([Number.parseInt(octal[0], 8)]));
      at += 4;
      continue;
    }
    const letter = body[at + 1];
    if (letter === undefined) {
      return line;
    }
    const escaped = GIT_C_ESCAPES[letter];
    if (escaped === undefined) {
      return line;
    }
    bytes.push(Buffer.from([escaped]));
    at += 2;
  }
  return Buffer.concat(bytes).toString("utf8");
}
