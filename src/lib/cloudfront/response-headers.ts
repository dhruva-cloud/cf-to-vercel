/**
 * Turns a CloudFront response headers policy into a flat list of headers that can go into the
 * `headers` array of vercel.json.
 *
 * The input is the `ResponseHeadersPolicyConfig` object that `GetResponseHeadersPolicy` returns
 * (also what a scenario file carries). The distribution config only holds the policy's id, so the
 * policy has to be read separately, exactly like a custom cache policy.
 *
 * Everything here is deliberately strict: the values end up in a file the person deploys, and they
 * come from an untrusted input. A header that does not pass the character checks is dropped and
 * reported, never repaired.
 */

type Raw = Record<string, unknown>;

export interface FlatHeader {
  key: string;
  value: string;
}

export interface FlatResponseHeadersPolicy {
  name?: string;
  headers: FlatHeader[];
  /** Parts of the policy this tool does not translate, as short plain-text sentences. */
  untranslated: string[];
}

const isObj = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): Raw => (isObj(v) ? v : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const list = (v: unknown): Raw[] => {
  const xs = obj(v).Items;
  return Array.isArray(xs) ? xs.filter(isObj) : [];
};

const NAME = /^[A-Za-z0-9-]{1,64}$/;
/** Printable ASCII only: no control characters, no line breaks, no non-ASCII look-alikes. */
const VALUE = /^[\x20-\x7e]{1,1024}$/;
export const MAX_POLICY_HEADERS = 40;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function flattenResponseHeadersPolicy(config: unknown): FlatResponseHeadersPolicy {
  const cfg = obj(config);
  const headers: FlatHeader[] = [];
  const untranslated: string[] = [];
  const notOverriding: string[] = [];

  const add = (rawKey: string, rawValue: string, override: unknown) => {
    const key = rawKey.trim();
    const value = rawValue.trim();
    if (!NAME.test(key)) {
      untranslated.push(`a header named "${clip(key, 30)}" was skipped because its name is not a plain header name`);
      return;
    }
    if (!VALUE.test(value)) {
      untranslated.push(`${key} was skipped because its value is empty, too long or has characters other than printable ASCII`);
      return;
    }
    if (headers.some((h) => h.key.toLowerCase() === key.toLowerCase())) {
      untranslated.push(`${key} appears more than once; only the first value was kept`);
      return;
    }
    if (headers.length >= MAX_POLICY_HEADERS) {
      untranslated.push(`more than ${MAX_POLICY_HEADERS} headers; the rest were not read`);
      return;
    }
    headers.push({ key, value });
    if (override === false) notOverriding.push(key);
  };

  const sec = obj(cfg.SecurityHeadersConfig);

  const csp = obj(sec.ContentSecurityPolicy);
  if (str(csp.ContentSecurityPolicy)) add("Content-Security-Policy", str(csp.ContentSecurityPolicy), csp.Override);

  const cto = obj(sec.ContentTypeOptions);
  if (isObj(sec.ContentTypeOptions)) add("X-Content-Type-Options", "nosniff", cto.Override);

  const fo = obj(sec.FrameOptions);
  if (str(fo.FrameOption)) add("X-Frame-Options", str(fo.FrameOption), fo.Override);

  const rp = obj(sec.ReferrerPolicy);
  if (str(rp.ReferrerPolicy)) add("Referrer-Policy", str(rp.ReferrerPolicy), rp.Override);

  const sts = obj(sec.StrictTransportSecurity);
  const age = num(sts.AccessControlMaxAgeSec);
  if (age !== undefined && age >= 0) {
    const value =
      `max-age=${Math.floor(age)}` + (sts.IncludeSubdomains === true ? "; includeSubDomains" : "") + (sts.Preload === true ? "; preload" : "");
    add("Strict-Transport-Security", value, sts.Override);
  }

  if (isObj(sec.XSSProtection)) untranslated.push("X-XSS-Protection (a deprecated header) was not translated");

  for (const h of list(cfg.CustomHeadersConfig)) add(str(h.Header), str(h.Value), h.Override);

  if (isObj(cfg.CorsConfig)) untranslated.push("the CORS settings were not translated; recreate them in the app or add the headers by hand");
  const removed = list(cfg.RemoveHeadersConfig)
    .map((h) => str(h.Header))
    .filter(Boolean);
  if (removed.length) untranslated.push(`removal of ${clip(removed.join(", "), 80)} was not translated`);
  if (isObj(cfg.ServerTimingHeadersConfig) && obj(cfg.ServerTimingHeadersConfig).Enabled === true) {
    untranslated.push("the Server-Timing header was not translated");
  }
  if (notOverriding.length) {
    untranslated.push(
      `${notOverriding.join(", ")} ${notOverriding.length === 1 ? "is" : "are"} set only when the origin sends none on CloudFront; they are emitted unconditionally here, so check what the origin sends`,
    );
  }

  return { name: str(cfg.Name) || undefined, headers, untranslated };
}
