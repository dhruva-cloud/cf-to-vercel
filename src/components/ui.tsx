import type { CSSProperties } from "react";
import type { Treatment, VerdictSource } from "@/lib/engine/types";

/**
 * Shared vocabulary for the interface. One name per state, used everywhere (chips, legend, selects,
 * screen-reader text), so a person learns it once. No hooks here: server and client components share it.
 */
export const TREATMENT_LABEL: Record<Treatment, string> = {
  moves: "Moves to Vercel",
  proxied: "Proxied via Vercel",
  stays: "Stays in AWS",
  decide: "Needs a decision",
};

export const TREATMENT_HELP: Record<Treatment, string> = {
  moves: "Your Vercel project serves this path itself.",
  proxied: "Vercel's CDN receives the request and forwards it to the AWS origin.",
  stays: "CloudFront keeps serving this path, usually on its own hostname.",
  decide: "The tool can't pick this safely. Choose how to handle it.",
};

/** Lane index on the track: 0 Vercel, 1 Vercel in front of AWS, 2 AWS. */
export const LANE_OF: Record<Treatment, 0 | 1 | 2> = { moves: 0, proxied: 1, stays: 2, decide: 1 };

export const SOURCE_LABEL: Record<VerdictSource, string> = {
  rules: "Decided by rules",
  model: "Decided by the model",
  "rules-fallback": "Rules (model answer rejected)",
  constraint: "Fixed by a constraint",
  human: "Chosen by you",
};

/**
 * One shape per treatment so the state survives without colour:
 * filled circle (moves), half-filled (proxied: half Vercel, half AWS), open ring (stays), dashed ring (undecided).
 */
export function Marker({ treatment }: { treatment: Treatment }) {
  switch (treatment) {
    case "moves":
      return (
        <svg viewBox="0 0 22 22" aria-hidden="true" focusable="false">
          <circle cx="11" cy="11" r="8" fill="currentColor" />
        </svg>
      );
    case "proxied":
      return (
        <svg viewBox="0 0 22 22" aria-hidden="true" focusable="false">
          <circle cx="11" cy="11" r="7.5" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M11 3.5a7.5 7.5 0 0 0 0 15z" fill="currentColor" />
        </svg>
      );
    case "stays":
      return (
        <svg viewBox="0 0 22 22" aria-hidden="true" focusable="false">
          <circle cx="11" cy="11" r="7.5" fill="none" stroke="currentColor" strokeWidth="2.5" />
        </svg>
      );
    case "decide":
      return (
        <svg viewBox="0 0 22 22" aria-hidden="true" focusable="false">
          <circle
            cx="11"
            cy="11"
            r="7.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeDasharray="2.945 2.945"
          />
        </svg>
      );
  }
}

/** The three-stop track. The marker slides between stops when a verdict changes. */
export function Lane({ treatment, lane, label }: { treatment: Treatment; lane: 0 | 1 | 2; label: string }) {
  return (
    <div className="lane" role="img" aria-label={label}>
      <span className="lane-stop" style={{ left: "16.666%" }} />
      <span className="lane-stop" style={{ left: "50%" }} />
      <span className="lane-stop" style={{ left: "83.333%" }} />
      <span className="lane-marker" data-treatment={treatment} style={{ "--lane": lane } as CSSProperties}>
        <Marker treatment={treatment} />
      </span>
    </div>
  );
}
