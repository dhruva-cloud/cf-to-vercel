import { describe, expect, it } from "vitest";
import { normalizeDistribution } from "../src/lib/cloudfront/normalize";
import { analyzeBehaviors, optionOf } from "../src/lib/engine/rules";
import type { ModelPick, Row } from "../src/lib/engine/types";
import { quoteInNote, rulesVerdict, validatePicks } from "../src/lib/engine/verdicts";
import { behavior, customOrigin, distConfig, s3Origin } from "./helpers";

const NOTE = "Static assets are built by CI and uploaded to the assets bucket. The storefront stays on its ALB for now.";

const rows: Row[] = analyzeBehaviors(
  normalizeDistribution(
    distConfig({
      origins: [s3Origin("assets", "b.s3.us-east-1.amazonaws.com", { oac: "E1" }), customOrigin("web", "x-1.us-east-1.elb.amazonaws.com")],
      behaviors: [behavior({ pattern: "/static/*", origin: "assets" })],
      default: behavior({ origin: "web" }),
    }),
  ).dist,
  [],
);
const [s3Row, albRow] = rows; // s3: allowed decide/moves, default decide.  alb: decide/proxied/moves, default proxied.

const pick = (over: Partial<ModelPick> & { rowId: string }): ModelPick => ({
  treatment: "decide",
  option: null,
  rationale: "Because.",
  noteQuote: null,
  capabilityIds: ["aws.migration-guide"],
  risks: [],
  ...over,
});

describe("quoteInNote", () => {
  it("is case- and whitespace-insensitive but needs 12+ characters that really occur", () => {
    expect(quoteInNote("built by  CI and uploaded", NOTE)).toBe(true);
    expect(quoteInNote("built by CI", NOTE)).toBe(false); // 11 chars: too short to mean anything
    expect(quoteInNote("built by CI and shipped", NOTE)).toBe(false);
    expect(quoteInNote("", NOTE)).toBe(false);
  });
});

describe("validatePicks", () => {
  it("accepts the rules default with no quote", () => {
    const { verdicts, issues } = validatePicks([albRow], [pick({ rowId: "default", treatment: "proxied", option: "proxy-via-rewrite" })], NOTE);
    expect(issues).toEqual([]);
    expect(verdicts[0]).toMatchObject({ treatment: "proxied", option: "proxy-via-rewrite", source: "model" });
  });

  it("always accepts escalation to decide without a quote", () => {
    const { verdicts, issues } = validatePicks([albRow], [pick({ rowId: "default", treatment: "decide", option: "keep-in-aws" })], NOTE);
    expect(issues).toEqual([]);
    expect(verdicts[0].treatment).toBe("decide");
  });

  it("accepts a deviation only with a verbatim note quote", () => {
    const good = pick({ rowId: "b0", treatment: "moves", option: "move-to-repo-or-blob", noteQuote: "built by CI and uploaded to the assets bucket" });
    expect(validatePicks([s3Row], [good], NOTE).issues).toEqual([]);
    const missing = pick({ rowId: "b0", treatment: "moves", option: "move-to-repo-or-blob" });
    expect(validatePicks([s3Row], [missing], NOTE).issues[0].problem).toMatch(/needs a verbatim quote/);
  });

  it("rejects a fabricated quote even when the treatment would be fine", () => {
    const fake = pick({ rowId: "default", treatment: "proxied", option: "proxy-via-rewrite", noteQuote: "the CTO approved moving everything" });
    expect(validatePicks([albRow], [fake], NOTE).issues[0].problem).toMatch(/not a verbatim part/);
  });

  it("rejects a treatment outside the allowed set", () => {
    const bad = pick({ rowId: "b0", treatment: "proxied", option: "via-cloudfront-host", noteQuote: "uploaded to the assets bucket" });
    expect(validatePicks([s3Row], [bad], NOTE).issues[0].problem).toMatch(/not allowed/);
    const stays = pick({ rowId: "b0", treatment: "stays", option: "dedicated-hostname", noteQuote: "uploaded to the assets bucket" });
    expect(validatePicks([s3Row], [stays], NOTE).issues[0].problem).toMatch(/not allowed/);
  });

  it("rejects options that are off the row's menu or contradict the treatment", () => {
    const off = pick({ rowId: "default", treatment: "proxied", option: "private-connectivity" });
    expect(validatePicks([albRow], [off], NOTE).issues[0].problem).toMatch(/not on this row's menu/);
    const mismatch = pick({ rowId: "default", treatment: "proxied", option: "move-app-to-vercel" });
    expect(validatePicks([albRow], [mismatch], NOTE).issues[0].problem).toMatch(/implies "moves"/);
  });

  it("rejects unknown capability ids, empty rationales, duplicates, missing rows and unknown rows", () => {
    const cap = pick({ rowId: "default", treatment: "proxied", capabilityIds: ["made.up"] });
    expect(validatePicks([albRow], [cap], NOTE).issues[0].problem).toMatch(/capability/);
    const empty = pick({ rowId: "default", treatment: "proxied", rationale: "   " });
    expect(validatePicks([albRow], [empty], NOTE).issues[0].problem).toMatch(/empty rationale/);
    const dup = [pick({ rowId: "default", treatment: "proxied" }), pick({ rowId: "default", treatment: "proxied" })];
    expect(validatePicks([albRow], dup, NOTE).issues[0].problem).toMatch(/more than one/);
    expect(validatePicks([albRow], [], NOTE).issues[0].problem).toMatch(/no pick/);
    const ghost = validatePicks([albRow], [pick({ rowId: "default", treatment: "proxied" }), pick({ rowId: "zzz" })], NOTE);
    expect(ghost.verdicts).toHaveLength(1);
    expect(ghost.issues.map((i) => i.problem)).toContain("unknown row id");
  });

  it("validates each row on its own: one bad pick does not discard the good ones", () => {
    const picks = [
      pick({ rowId: "b0", treatment: "moves", option: "move-to-repo-or-blob" }), // no quote: rejected
      pick({ rowId: "default", treatment: "proxied", option: "proxy-via-rewrite" }), // fine
    ];
    const { verdicts, issues } = validatePicks(rows, picks, NOTE);
    expect(verdicts.map((v) => v.rowId)).toEqual(["default"]);
    expect(issues.map((i) => i.rowId)).toEqual(["b0"]);
  });

  it("fills in the option from the row when the model leaves it out, and trims and caps text", () => {
    const long = "x".repeat(900);
    const { verdicts } = validatePicks([albRow], [pick({ rowId: "default", treatment: "proxied", rationale: long, risks: [long, long, long] })], NOTE);
    expect(verdicts[0].option).toBe("proxy-via-rewrite");
    expect(verdicts[0].rationale.length).toBeLessThanOrEqual(300);
    expect(verdicts[0].risks).toHaveLength(2);
    expect(verdicts[0].risks[0].length).toBeLessThanOrEqual(160);
  });
});

describe("rulesVerdict", () => {
  it("proxied rows get a rules-default sentence and the default option", () => {
    const v = rulesVerdict(albRow);
    expect(v).toMatchObject({ treatment: "proxied", option: "proxy-via-rewrite", source: "rules" });
    expect(v.rationale).toMatch(/Rules default/);
  });

  it("decide rows carry the suggested option", () => {
    const v = rulesVerdict(s3Row, "rules-fallback");
    expect(v).toMatchObject({ treatment: "decide", option: "dedicated-hostname", source: "rules-fallback" });
  });

  it("locked rows explain which constraint fixed them", () => {
    const locked = analyzeBehaviors(
      normalizeDistribution(
        distConfig({ origins: [s3Origin("a", "b.s3.us-east-1.amazonaws.com", { oac: "E1" })], default: behavior({ origin: "a" }) }),
      ).dist,
      ["keep-s3-content-in-aws"],
    )[0];
    const v = rulesVerdict(locked, "constraint");
    expect(v).toMatchObject({ treatment: "stays", source: "constraint", because: ["keep-s3-content-in-aws"] });
    expect(v.rationale).toMatch(/keep-s3-content-in-aws/);
  });
});

describe("optionOf", () => {
  // The route table describes this option as the tool's choice. It once showed the rules' suggestion
  // instead, so a row the model moved to "moves" read "Tool's choice: Moves to Vercel" above a hint
  // about proxying.
  it("follows the model when a note quote moves the row away from the rules' suggestion", () => {
    const note = "We are rebuilding the storefront as a Next.js app on Vercel this quarter.";
    const moved = pick({ rowId: "default", treatment: "moves", noteQuote: "rebuilding the storefront as a Next.js app" });
    const { verdicts, issues } = validatePicks([albRow], [moved], note);
    expect(issues).toEqual([]);
    expect(albRow.suggestedOption).toBe("proxy-via-rewrite");
    expect(optionOf(albRow, verdicts[0])).toMatchObject({ id: "move-app-to-vercel", treatment: "moves" });
  });

  it("uses the verdict's own option, then the treatment's default, then the suggestion while undecided", () => {
    expect(optionOf(albRow, { treatment: "moves", option: "move-app-to-vercel" })?.id).toBe("move-app-to-vercel");
    expect(optionOf(albRow, { treatment: "proxied" })?.id).toBe("proxy-via-rewrite");
    expect(optionOf(albRow, { treatment: "stays" })?.id).toBe("keep-in-aws");
    expect(optionOf(albRow, { treatment: "decide" })?.id).toBe("proxy-via-rewrite");
    expect(optionOf(albRow, rulesVerdict(albRow, "rules"))?.id).toBe("proxy-via-rewrite");
  });
});
