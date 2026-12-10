"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { MAX_BODY_BYTES } from "@/lib/api/schema";
import { NOTE_MAX, applyHumanChoice } from "@/lib/engine/assess";
import {
  PRESET_IDS,
  PRESETS,
  type Assessment,
  type OptionId,
  type PresetId,
  type Snapshot,
  type Treatment,
} from "@/lib/engine/types";
import { Checks } from "./Checks";
import { Outputs } from "./Outputs";
import { RouteTable, type RowChange } from "./RouteTable";
import { Marker, TREATMENT_HELP } from "./ui";

export interface ScenarioInfo {
  id: string;
  title: string;
  summary: string;
  note: string;
}

type Mode = "scenario" | "json" | "aws";

interface Form {
  mode: Mode;
  scenarioId: string;
  jsonText: string;
  awsId: string;
  note: string;
  presets: PresetId[];
  freeText: string;
  rulesOnly: boolean;
}

interface Status {
  model: { enabled: boolean; id?: string; reason?: string };
  aws: { configured: boolean };
}

interface AwsList {
  available: boolean;
  reason?: string;
  distributions: { id: string; domainName?: string; aliases: string[] }[];
  unavailable: { id: string; reason: string }[];
}

class FormError extends Error {}

/** Builds the request body. Throws a FormError with a message a person can act on. */
function requestBody(f: Form, prior: Snapshot, overrides: Record<string, OptionId>, sendFreeText: boolean): string {
  let source: unknown;
  if (f.mode === "scenario") {
    source = { kind: "scenario", id: f.scenarioId };
  } else if (f.mode === "aws") {
    if (!f.awsId) throw new FormError("Choose a distribution first.");
    source = { kind: "aws", distributionId: f.awsId };
  } else {
    let config: unknown;
    try {
      config = JSON.parse(f.jsonText);
    } catch {
      throw new FormError("That isn't valid JSON. Paste the full output of aws cloudfront get-distribution-config.");
    }
    source = { kind: "json", config };
  }
  const text = JSON.stringify({
    source,
    note: f.note,
    presets: f.presets,
    freeText: sendFreeText && f.freeText.trim() ? f.freeText.trim() : undefined,
    prior,
    overrides: Object.keys(overrides).length > 0 ? overrides : undefined,
    rulesOnly: f.rulesOnly || undefined,
  });
  if (text.length > MAX_BODY_BYTES) {
    throw new FormError(`That configuration is too large for this demo (the limit is ${MAX_BODY_BYTES / 1000} KB).`);
  }
  return text;
}

/** Rows whose treatment differs between two runs of the same configuration and note. */
function diffRows(prev: Assessment, next: Assessment): Record<string, RowChange> {
  const a = prev.meta.snapshot;
  const b = next.meta.snapshot;
  if (a.configHash !== b.configHash || a.noteHash !== b.noteHash) return {};
  const before = new Map(prev.verdicts.map((v) => [v.rowId, v]));
  const out: Record<string, RowChange> = {};
  for (const v of next.verdicts) {
    const p = before.get(v.rowId);
    if (p && p.treatment !== v.treatment && v.source !== "human") {
      out[v.rowId] = { from: p.treatment, by: v.because, source: v.source };
    }
  }
  return out;
}

function titleFor(f: Form, scenarios: ScenarioInfo[], a: Assessment): string {
  if (f.mode === "scenario") return scenarios.find((s) => s.id === f.scenarioId)?.title ?? "Example";
  const alias = a.dist.aliases[0];
  if (f.mode === "aws") return `Live distribution ${f.awsId}${alias ? ` (${alias})` : ""}`;
  return alias ? `Pasted configuration for ${alias}` : "Pasted configuration";
}

const COUNT_PHRASE: Record<Treatment, (n: number) => string> = {
  moves: (n) => `${n} ${n === 1 ? "moves" : "move"} to Vercel`,
  proxied: (n) => `${n} proxied via Vercel`,
  stays: (n) => `${n} ${n === 1 ? "stays" : "stay"} in AWS`,
  decide: (n) => `${n} ${n === 1 ? "needs" : "need"} a decision`,
};
const TREATMENTS_IN_ORDER: Treatment[] = ["moves", "proxied", "stays", "decide"];

export function Workbench({ initial, scenarios }: { initial: Assessment; scenarios: ScenarioInfo[] }) {
  const first = scenarios[0];
  const uid = useId();
  const [form, setForm] = useState<Form>({
    mode: "scenario",
    scenarioId: first.id,
    jsonText: "",
    awsId: "",
    note: first.note,
    presets: [],
    freeText: "",
    rulesOnly: false,
  });
  const [result, setResult] = useState<Assessment>(initial);
  const [title, setTitle] = useState(first.title);
  const [changes, setChanges] = useState<Record<string, RowChange>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [constraintNote, setConstraintNote] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [aws, setAws] = useState<AwsList | null>(null);
  const [announce, setAnnounce] = useState("");
  const [hasRun, setHasRun] = useState(false);
  const [modelRequested, setModelRequested] = useState(false);

  // The latest committed result and the choices a person made are read inside async callbacks,
  // so they live in refs as well as in state.
  const resultRef = useRef<Assessment>(initial);
  const statusRef = useRef<Status | null>(null);
  const overridesRef = useRef<Record<string, OptionId>>({});
  const seq = useRef(0);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    fetch("/api/status", { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((s: Status | null) => {
        statusRef.current = s;
        setStatus(s);
      })
      .catch(() => setStatus(null));
    return () => ac.abort();
  }, []);

  const awsConfigured = status?.aws.configured ?? false;
  useEffect(() => {
    if (!awsConfigured) return;
    const ac = new AbortController();
    fetch("/api/aws/distributions", { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((l: AwsList | null) => setAws(l))
      .catch(() => setAws(null));
    return () => ac.abort();
  }, [awsConfigured]);

  const run = useCallback(
    async (f: Form, sendFreeText: boolean) => {
      let body: string;
      try {
        body = requestBody(f, resultRef.current.meta.snapshot, overridesRef.current, sendFreeText);
      } catch (e) {
        setError(e instanceof FormError ? e.message : "Couldn't prepare the request.");
        return;
      }
      const id = ++seq.current;
      controller.current?.abort();
      const ac = new AbortController();
      controller.current = ac;
      setError(null);
      setBusy(true);
      try {
        const res = await fetch("/api/assess", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          signal: ac.signal,
        });
        const data = (await res.json().catch(() => null)) as { assessment?: Assessment; error?: string } | null;
        if (id !== seq.current) return;
        if (!res.ok || !data?.assessment) {
          // A firewall rate limit answers 429 with a body that is not ours, so say what it means.
          const fallback =
            res.status === 429
              ? "Too many assessments in a short time. Wait a minute, then run it again."
              : "The assessment failed. Try again.";
          setError(typeof data?.error === "string" ? data.error : fallback);
          return;
        }
        let next = data.assessment;
        // Choices made while the request was in flight still apply.
        for (const [rowId, option] of Object.entries(overridesRef.current)) next = applyHumanChoice(next, rowId, option);

        const modelOff = f.rulesOnly || statusRef.current?.model.enabled === false;
        setChanges(diffRows(resultRef.current, next));
        resultRef.current = next;
        setResult(next);
        setHasRun(true);
        setModelRequested(!modelOff);
        setTitle(titleFor(f, scenarios, next));
        setForm((cur) => ({ ...cur, presets: next.constraints, freeText: sendFreeText && f.freeText.trim() ? "" : cur.freeText }));

        if (sendFreeText && f.freeText.trim()) {
          const added = next.constraints.filter((c) => !f.presets.includes(c));
          if (next.meta.unmappedConstraints.length > 0) {
            setConstraintNote({
              tone: "warn",
              text: `Not understood, so nothing changed: “${next.meta.unmappedConstraints[0]}”.${
                modelOff ? " The model is off, so only the checkboxes work." : ""
              }`,
            });
          } else if (added.length > 0) {
            setConstraintNote({ tone: "ok", text: `Understood as: ${added.map((p) => PRESETS[p].label).join("; ")}.` });
          } else {
            setConstraintNote({ tone: "ok", text: "That matches a constraint that is already on." });
          }
        } else {
          setConstraintNote(null);
        }

        const c = next.plan.counts;
        setAnnounce(
          `Assessment updated: ${TREATMENTS_IN_ORDER.map((t) => COUNT_PHRASE[t](c[t])).join(", ")}.`,
        );
      } catch (e) {
        if (id !== seq.current) return;
        if (e instanceof DOMException && e.name === "AbortError") return;
        setError("Couldn't reach the server. Check your connection and run it again.");
      } finally {
        if (id === seq.current) setBusy(false);
      }
    },
    [scenarios],
  );

  function pickScenario(id: string) {
    const s = scenarios.find((x) => x.id === id);
    if (!s) return;
    const next: Form = { ...form, scenarioId: id, note: s.note, presets: [], freeText: "" };
    overridesRef.current = {};
    setForm(next);
    setConstraintNote(null);
    void run(next, false);
  }

  function pickDistribution(id: string) {
    const next: Form = { ...form, awsId: id, presets: [], freeText: "" };
    overridesRef.current = {};
    setForm(next);
    setConstraintNote(null);
    if (id) void run(next, false);
  }

  function togglePreset(p: PresetId, on: boolean) {
    const presets = on ? [...form.presets, p] : form.presets.filter((x) => x !== p);
    const next: Form = { ...form, presets };
    setForm(next);
    setConstraintNote(null);
    void run(next, false);
  }

  function applyConstraint() {
    if (!form.freeText.trim()) return;
    void run(form, true);
  }

  function choose(rowId: string, option: OptionId | null) {
    const nextOverrides = { ...overridesRef.current };
    if (option) nextOverrides[rowId] = option;
    else delete nextOverrides[rowId];
    overridesRef.current = nextOverrides;
    const next = applyHumanChoice(resultRef.current, rowId, option);
    resultRef.current = next;
    setResult(next);
    setChanges({});
  }

  const failedChecks = result.invariants.filter((i) => !i.ok);
  const scenario = scenarios.find((s) => s.id === form.scenarioId);
  const noteLeft = NOTE_MAX - form.note.length;
  const canRun = form.mode === "json" ? form.jsonText.trim().length > 0 : form.mode === "aws" ? form.awsId !== "" : true;
  const modelWillRun = !form.rulesOnly && status?.model.enabled !== false;
  const meta = result.meta;
  // A banner is for something the person did not choose: a model outage or a rejected answer.
  // "Rules only" because the model is off, or because they asked for it, is said once in the summary instead.
  const showBanner = Boolean(meta.banner) && (meta.mode !== "rules-only" || modelRequested);
  const summaryTail =
    meta.mode === "model"
      ? `Picks by ${meta.modelId ?? "the model"}, checked against the rules.`
      : meta.mode === "partial"
        ? "The model answered some paths. The rest use the rules."
        : hasRun
          ? "Rules only. The model was not used."
          : "Rules only so far. Run the assessment to add the model's picks.";

  return (
    <div className="workbench">
      <form
        className="rail"
        aria-label="Assessment inputs"
        onSubmit={(e) => {
          e.preventDefault();
          if (canRun) void run(form, true);
        }}
      >
        <fieldset className="fieldset">
          <legend>Configuration</legend>
          <div className="seg" role="radiogroup" aria-label="Where the configuration comes from">
            <label>
              <input
                type="radio"
                name={`${uid}-mode`}
                checked={form.mode === "scenario"}
                onChange={() => setForm({ ...form, mode: "scenario" })}
              />
              Example
            </label>
            <label>
              <input
                type="radio"
                name={`${uid}-mode`}
                checked={form.mode === "json"}
                onChange={() => setForm({ ...form, mode: "json" })}
              />
              Paste JSON
            </label>
            <label>
              <input
                type="radio"
                name={`${uid}-mode`}
                checked={form.mode === "aws"}
                disabled={!awsConfigured}
                onChange={() => setForm({ ...form, mode: "aws" })}
              />
              Live AWS
            </label>
          </div>
          {status && !awsConfigured ? (
            <p className="hint" style={{ marginTop: 6 }}>
              Live AWS reads are not set up in this deployment.
            </p>
          ) : null}

          {form.mode === "scenario" ? (
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor={`${uid}-scenario`}>Choose an example</label>
              <select id={`${uid}-scenario`} value={form.scenarioId} onChange={(e) => pickScenario(e.target.value)}>
                {scenarios.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
              {scenario ? <p className="hint">{scenario.summary}</p> : null}
            </div>
          ) : null}

          {form.mode === "json" ? (
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor={`${uid}-json`}>Distribution configuration</label>
              <textarea
                id={`${uid}-json`}
                className="mono"
                rows={9}
                spellCheck={false}
                value={form.jsonText}
                placeholder='{ "DistributionConfig": { … } }'
                onChange={(e) => setForm({ ...form, jsonText: e.target.value })}
              />
              <p className="hint">
                Paste the output of <code>aws cloudfront get-distribution-config</code> or <code>get-distribution</code>.
                Origin header values are never read, and the distribution comment is never sent to the model.
              </p>
            </div>
          ) : null}

          {form.mode === "aws" ? (
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor={`${uid}-aws`}>Choose a distribution</label>
              <select id={`${uid}-aws`} value={form.awsId} onChange={(e) => pickDistribution(e.target.value)}>
                <option value="">Select a distribution</option>
                {(aws?.distributions ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.id}
                    {d.aliases[0] ? ` (${d.aliases[0]})` : ""}
                  </option>
                ))}
              </select>
              <p className="hint">
                {aws && !aws.available
                  ? (aws.reason ?? "No distributions could be read.")
                  : "Read-only. The tool can describe these distributions but cannot change them."}
              </p>
            </div>
          ) : null}
        </fieldset>

        <div className="field">
          <label htmlFor={`${uid}-note`}>Context note</label>
          <textarea
            id={`${uid}-note`}
            rows={5}
            maxLength={NOTE_MAX}
            value={form.note}
            onChange={(e) => setForm({ ...form, note: e.target.value })}
            aria-describedby={`${uid}-note-hint`}
          />
          <p className="hint" id={`${uid}-note-hint`}>
            Say what the configuration can&apos;t show: who uses a path, what must not change. The model can only
            override a rule by quoting this note.
          </p>
          <span className="count" data-near={noteLeft < 100 ? "true" : undefined}>
            {form.note.length} / {NOTE_MAX}
          </span>
        </div>

        <div className="field">
          <button type="submit" className="btn" disabled={busy || !canRun}>
            {busy ? "Running…" : "Run assessment"}
          </button>
          <label className="toggle">
            <input type="checkbox" checked={form.rulesOnly} onChange={(e) => setForm({ ...form, rulesOnly: e.target.checked })} />
            <span>Rules only. Skip the model and use the built-in rules.</span>
          </label>
          <p className="hint" role="status">
            {busy
              ? modelWillRun
                ? "Asking the model. The current view stays on screen until it answers."
                : "Working it out from the rules."
              : status
                ? status.model.enabled
                  ? `Model: ${status.model.id ?? "configured"}`
                  : `Model is off: ${status.model.reason ?? "not configured"}`
                : ""}
          </p>
        </div>

        <fieldset className="fieldset">
          <legend>Constraints</legend>
          <p className="hint" style={{ marginBottom: 8 }}>
            Turn one on and watch which paths change.
          </p>
          <div className="checks">
            {PRESET_IDS.map((p) => (
              <label className="check" key={p}>
                <input type="checkbox" checked={form.presets.includes(p)} onChange={(e) => togglePreset(p, e.target.checked)} />
                <span>{PRESETS[p].label}</span>
              </label>
            ))}
          </div>
          <div className="field" style={{ marginTop: 14 }}>
            <label htmlFor={`${uid}-free`}>Or describe a constraint</label>
            <div className="inline-form">
              <input
                id={`${uid}-free`}
                type="text"
                maxLength={300}
                value={form.freeText}
                placeholder="Our load balancer must stay private"
                onChange={(e) => setForm({ ...form, freeText: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    applyConstraint();
                  }
                }}
                aria-describedby={`${uid}-free-note`}
              />
              <button type="button" className="btn quiet small" onClick={applyConstraint} disabled={busy || !form.freeText.trim()}>
                Apply constraint
              </button>
            </div>
            <p
              id={`${uid}-free-note`}
              className="hint"
              role="status"
              style={constraintNote?.tone === "warn" ? { color: "var(--danger)" } : undefined}
            >
              {constraintNote?.text ?? "The model maps your words onto one of the constraints above. If it can't, nothing changes."}
            </p>
          </div>
        </fieldset>
      </form>

      <div className="results">
        {error ? (
          <div className="banner" data-tone="error" role="alert">
            <span>{error}</span>
          </div>
        ) : null}
        {failedChecks.length > 0 ? (
          <div className="banner" data-tone="error" role="alert">
            <span>
              {failedChecks.length === 1 ? "A safety check failed" : `${failedChecks.length} safety checks failed`}, so
              don&apos;t use this output: {failedChecks.map((c) => c.title).join("; ")}.
            </span>
          </div>
        ) : null}
        {showBanner ? (
          <div className="banner" data-tone="warn">
            <span>{meta.banner}</span>
          </div>
        ) : null}

        <header className="summary">
          <div>
            <h1>{title}</h1>
            <p>
              {result.rows.length} {result.rows.length === 1 ? "path" : "paths"} on {result.dist.origins.length}{" "}
              {result.dist.origins.length === 1 ? "origin" : "origins"}. {summaryTail}
            </p>
          </div>
          <ul className="tally" aria-label="Summary">
            {TREATMENTS_IN_ORDER.map((t) => (
              <li key={t} title={TREATMENT_HELP[t]} data-zero={result.plan.counts[t] === 0 ? "true" : undefined}>
                <span className="mk" data-treatment={t}>
                  <Marker treatment={t} />
                </span>
                {COUNT_PHRASE[t](result.plan.counts[t])}
              </li>
            ))}
          </ul>
        </header>

        {meta.warnings.length > 0 ? (
          <ul className="notes" aria-label="Notes about this configuration">
            {meta.warnings.map((w, i) => (
              <li key={`${i}-${w}`}>{w}</li>
            ))}
          </ul>
        ) : null}

        <div>
          <p className="hint" style={{ margin: "0 0 8px", maxWidth: "76ch" }}>
            CloudFront checks these paths from the top and uses the first match, so the order matters. The last row is the
            default for everything else.
          </p>
          <RouteTable assessment={result} busy={busy} changes={changes} onChoose={choose} />
        </div>

        <Outputs assessment={result} />
        <Checks invariants={result.invariants} />
        <p className="sr-only" role="status">
          {announce}
        </p>
      </div>
    </div>
  );
}
