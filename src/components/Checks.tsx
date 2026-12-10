import type { InvariantResult } from "@/lib/engine/types";

/** The invariants that ran on this result. Collapsed when everything passed. */
export function Checks({ invariants }: { invariants: InvariantResult[] }) {
  const failed = invariants.filter((i) => !i.ok);
  return (
    <details className="checks-box" data-failed={failed.length > 0 ? "true" : undefined}>
      <summary>
        {failed.length > 0
          ? `Safety checks: ${failed.length} of ${invariants.length} failed`
          : `Safety checks: all ${invariants.length} passed`}
      </summary>
      <p className="hint" style={{ maxWidth: "70ch", marginTop: 6 }}>
        These run on every result, including after you change a verdict. They check that every path has a verdict, that
        nothing was moved without a reason, that every platform claim comes from the sourced list, and that the
        generated config matches the verdicts and contains no secrets.
      </p>
      <ul className="checks-list">
        {invariants.map((i) => (
          <li key={i.id}>
            <span data-ok={i.ok ? "true" : "false"}>{i.ok ? "Pass" : "Fail"}</span>
            <span>
              {i.title}
              {i.detail ? <span className="hint"> {i.detail}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
