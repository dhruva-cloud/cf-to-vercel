/**
 * Pre-submission scan. It looks for two things a person forgets when they hand over a public repository:
 * placeholders they were meant to fill in, and strings shaped like secrets.
 *
 * It is a net, not a guarantee. A secret-shaped pattern list cannot know every kind of credential, so
 * the submission checklist still asks for a human read of the diff.
 */

export interface Finding {
  file: string;
  line: number;
  kind: "placeholder" | "secret";
  what: string;
}

/** Account ids that are documentation placeholders, not real accounts. */
const PLACEHOLDER_ACCOUNT_IDS = new Set(["111122223333", "123456789012", "000000000000", "000000000001"]);

const PLACEHOLDERS: [string, RegExp][] = [
  ["author placeholder", /TODO\(author\)/],
  ["author placeholder in markup", /data-todo=["']author["']/],
];

const SECRETS: [string, RegExp][] = [
  ["AWS access key id", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["JWT-shaped token", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["AI Gateway key with a value", /AI_GATEWAY_API_KEY\s*[=:]\s*["']?(?!your|example|xxx|<)[A-Za-z0-9_-]{16,}/i],
  ["AWS secret key with a value", /aws_secret_access_key\s*[=:]\s*["']?[A-Za-z0-9/+=]{20,}/i],
];

const ARN_ACCOUNT = /\barn:aws[a-z-]*:[a-z0-9-]+:[a-z0-9-]*:(\d{12}):/g;

/** Scans one file's text. `file` is only used to label findings. */
export function scanText(file: string, text: string): Finding[] {
  const findings: Finding[] = [];
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    for (const [what, re] of PLACEHOLDERS) {
      if (re.test(line)) findings.push({ file, line: i + 1, kind: "placeholder", what });
    }
    for (const [what, re] of SECRETS) {
      if (re.test(line)) findings.push({ file, line: i + 1, kind: "secret", what });
    }
    for (const m of line.matchAll(ARN_ACCOUNT)) {
      if (!PLACEHOLDER_ACCOUNT_IDS.has(m[1])) {
        findings.push({ file, line: i + 1, kind: "secret", what: "AWS account id in an ARN that is not a documentation placeholder" });
      }
    }
  });
  return findings;
}

/** Files that are never worth scanning as text. */
export const SKIP = /(?:^|\/)(?:package-lock\.json|.*\.woff2|.*\.ico|.*\.png|.*\.jpg|.*\.svg)$/;
