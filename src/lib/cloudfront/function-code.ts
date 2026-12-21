import { Script } from "node:vm";
import { SECRET_PATTERNS } from "../engine/invariants";
import { wrapFunctionCode } from "../engine/middleware";
import type { FunctionCode } from "./types";

/**
 * Checks whether a CloudFront Function's code can run unchanged inside the generated Vercel middleware.
 * Server-only (node:vm). The code is compiled to catch syntax problems, never run: running it is the
 * deployed middleware's job.
 *
 * The problems are sentences written here, never text copied from the code, because they become facts
 * the model reads.
 */

/** CloudFront's limit on the size of a function's code. */
export const MAX_FUNCTION_BYTES = 10 * 1024;

/** Modules a CloudFront Function may require that Node.js also provides with the same API. */
const NODE_MODULES = new Set(["crypto", "querystring"]);

/** Also catches the Basic auth value of the common "password-protect a site" CloudFront Function. */
const CREDENTIALS: RegExp[] = [...SECRET_PATTERNS.map(([, re]) => re), /\bBasic\s+[A-Za-z0-9+/]{12,}={0,2}/];

export const CREDENTIAL_PROBLEM = "It appears to hold a credential (a key, token or Basic auth value), so this tool does not show or deploy its code.";

/**
 * True when the code holds something credential-shaped. Such code is set aside: the reader keeps none of its
 * text, so it is never shown in the tool, copied into middleware.js or deployed.
 */
export const holdsCredential = (text: string): boolean => CREDENTIALS.some((re) => re.test(text));

export function checkFunctionCode(text: string): string[] {
  const problems: string[] = [];
  if (holdsCredential(text)) problems.push(CREDENTIAL_PROBLEM);
  if (new TextEncoder().encode(text).length > MAX_FUNCTION_BYTES) {
    problems.push("It is larger than CloudFront's 10 KB limit for function code.");
  }
  if (!/\b(?:async\s+)?function\s+handler\s*\(/.test(text) && !/\b(?:var|let|const)\s+handler\s*=/.test(text)) {
    problems.push("It does not define a handler function.");
  }
  if (/\bfrom\s+['"]cloudfront['"]|\brequire\s*\(\s*['"]cloudfront['"]\s*\)/.test(text)) {
    problems.push("It uses CloudFront's own module (KeyValueStore or origin selection), which does not exist on Vercel.");
  } else if (/^\s*(?:import|export)\s/m.test(text)) {
    problems.push("It uses import or export statements, which CloudFront Functions do not support.");
  }
  const modules = [...text.matchAll(/\brequire\s*\(\s*([^)]*)\)/g)].map((m) => m[1].trim().replace(/^(['"])(.*)\1$/, "$2"));
  if (modules.some((m) => !NODE_MODULES.has(m) && m !== "cloudfront")) {
    problems.push("It requires a module other than crypto and querystring, which the middleware does not provide.");
  }
  if (problems.length === 0) {
    try {
      // Compiles only. A module runs in strict mode, so the code has to compile as strict JavaScript.
      new Script(`"use strict";${wrapFunctionCode(text)}`, { filename: "cloudfront-function.js" });
    } catch {
      problems.push("It does not compile as strict-mode JavaScript, which the middleware module requires.");
    }
  }
  return problems;
}

/**
 * What a read of a function's published code yields: its problems, and its text unless it holds a credential,
 * in which case the text is set aside whole and only the reason is kept. The live reader and the saved
 * scenarios both go through here, so a saved scenario is read exactly as a live one would be.
 */
export function functionCodeFromText(text: string): FunctionCode {
  const problems = checkFunctionCode(text);
  return holdsCredential(text) ? { problems } : { text, problems };
}
