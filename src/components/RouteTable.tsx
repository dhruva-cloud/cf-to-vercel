"use client";

import { useId } from "react";
import { KIND_LABEL, optionOf } from "@/lib/engine/rules";
import {
  PRESETS,
  type Assessment,
  type OptionDef,
  type OptionId,
  type PresetId,
  type Row,
  type Treatment,
  type Verdict,
  type VerdictSource,
} from "@/lib/engine/types";
import type { Origin } from "@/lib/cloudfront/types";
import { capability } from "@/lib/vercel/capabilities";
import { Lane, LANE_OF, SOURCE_LABEL, TREATMENT_HELP, TREATMENT_LABEL } from "./ui";

/** What changed on a row between two runs of the same configuration and note. */
export interface RowChange {
  from: Treatment;
  by: PresetId[];
  source: VerdictSource;
}

interface Props {
  assessment: Assessment;
  busy: boolean;
  changes: Record<string, RowChange>;
  onChoose: (rowId: string, option: OptionId | null) => void;
}

/**
 * The tool's own verdict on a row, before any choice of yours, and the option it stands for.
 * "Tool's choice" and "Suggested" in the chooser describe this, so they match what the plan builds.
 */
interface ToolPick {
  treatment: Treatment;
  option: OptionDef | undefined;
}

function toolPick(row: Row, v: Verdict | undefined): ToolPick {
  const treatment = v?.treatment ?? row.ruleDefault;
  return { treatment, option: optionOf(row, { treatment, option: v?.option }) };
}

export function RouteTable({ assessment, busy, changes, onChoose }: Props) {
  const verdicts = new Map(assessment.verdicts.map((v) => [v.rowId, v]));
  const base = new Map(assessment.meta.snapshot.verdicts.map((v) => [v.rowId, v]));
  const origins = new Map(assessment.dist.origins.map((o) => [o.id, o]));
  return (
    <div className="route-table">
      <div className="routes-head" aria-hidden="true">
        <span>#</span>
        <span>Path pattern</span>
        <span className="lane-labels">
          <span>Vercel</span>
          <span>Vercel, then AWS</span>
          <span>AWS</span>
        </span>
        <span>Verdict</span>
      </div>
      <ol className="routes" aria-busy={busy}>
        {assessment.rows.map((row, i) => {
          const verdict = verdicts.get(row.id);
          if (!verdict) return null;
          return (
            <RouteRow
              key={row.id}
              position={i + 1}
              row={row}
              verdict={verdict}
              tool={toolPick(row, base.get(row.id))}
              origin={origins.get(row.originId)}
              change={changes[row.id]}
              onChoose={onChoose}
            />
          );
        })}
      </ol>
    </div>
  );
}

function changeText(c: RowChange): string {
  const was = TREATMENT_LABEL[c.from];
  if (c.by.length) return `Was “${was}”. Changed by: ${c.by.map((p) => PRESETS[p].label).join("; ")}.`;
  if (c.source === "model") return `The rules said “${was}”. The model chose differently.`;
  return `Was “${was}”.`;
}

function RouteRow({
  position,
  row,
  verdict,
  tool,
  origin,
  change,
  onChoose,
}: {
  position: number;
  row: Row;
  verdict: Verdict;
  tool: ToolPick;
  origin: Origin | undefined;
  change: RowChange | undefined;
  onChoose: Props["onChoose"];
}) {
  const undecided = verdict.treatment === "decide";
  // An undecided row shows a ghost marker where the tool's suggested option would put it.
  const suggested = undecided && tool.option?.treatment !== "decide" ? tool.option : undefined;
  const lane = LANE_OF[undecided ? (suggested?.treatment ?? "proxied") : verdict.treatment];
  const laneLabel = undecided
    ? `Undecided${suggested ? `, suggested: ${TREATMENT_LABEL[suggested.treatment]}` : ""}`
    : TREATMENT_LABEL[verdict.treatment];
  const isDefault = row.id === "default";

  return (
    <li className="route" data-changed={change ? "true" : undefined}>
      <div className="route-main">
        <span className="prec">
          <span className="sr-only">Position </span>
          {position}
        </span>
        <div className="path">
          <code>{row.pattern}</code>
          <span className="origin">
            {isDefault ? "Default behavior, used when nothing above matches. " : ""}
            {KIND_LABEL[row.originKind]}
            {origin ? (
              <>
                {" at "}
                <code>{origin.domain}</code>
              </>
            ) : null}
          </span>
        </div>
        <Lane treatment={undecided ? "decide" : verdict.treatment} lane={lane} label={laneLabel} />
        <div className="verdict">
          <span className="chip" data-treatment={verdict.treatment} title={TREATMENT_HELP[verdict.treatment]}>
            {TREATMENT_LABEL[verdict.treatment]}
          </span>
          <span className="source">{SOURCE_LABEL[verdict.source]}</span>
        </div>
      </div>

      <div className="route-detail">
        {change ? <p className="changed-note">{changeText(change)}</p> : null}
        <p className="rationale">{verdict.rationale}</p>
        {verdict.noteQuote ? (
          <blockquote className="quote">
            “{verdict.noteQuote}”<cite>From your context note</cite>
          </blockquote>
        ) : null}
        {verdict.because.length > 0 && verdict.source !== "constraint" && !change?.by.length ? (
          <p className="hint">Affected by: {verdict.because.map((p) => PRESETS[p].label).join("; ")}</p>
        ) : null}
        {undecided ? (
          <Chooser row={row} verdict={verdict} tool={tool} onChoose={onChoose} emphasise />
        ) : null}
        <Details row={row} verdict={verdict} tool={tool} onChoose={onChoose} showChooser={!undecided} />
      </div>
    </li>
  );
}

function Chooser({
  row,
  verdict,
  tool,
  onChoose,
  emphasise,
}: {
  row: Row;
  verdict: Verdict;
  tool: ToolPick;
  onChoose: Props["onChoose"];
  emphasise: boolean;
}) {
  const id = useId();
  const current: string = verdict.source === "human" ? (verdict.option ?? "") : "";
  // Your pick if you made one, otherwise the option behind the tool's verdict (not the rules' suggestion,
  // which the model may have overridden with a quote from the note).
  const shown = current ? row.options.find((o) => o.id === current) : tool.option;
  const toolWord = tool.treatment === "decide" ? "Suggested" : "Tool's choice";
  const groups = (["moves", "proxied", "stays", "decide"] as Treatment[])
    .map((t) => ({ t, opts: row.options.filter((o) => o.treatment === t) }))
    .filter((g) => g.opts.length > 0);
  return (
    <div className="decision" data-open={emphasise ? "true" : undefined}>
      <label htmlFor={id}>{emphasise ? "Choose how to handle this path" : "Handle this path differently"}</label>
      <select
        id={id}
        value={current}
        onChange={(e) => onChoose(row.id, e.target.value === "" ? null : (e.target.value as OptionId))}
      >
        <option value="">
          {tool.treatment === "decide" ? "Not chosen yet" : `Tool's choice: ${TREATMENT_LABEL[tool.treatment]}`}
        </option>
        {groups.map((g) => (
          <optgroup key={g.t} label={TREATMENT_LABEL[g.t]}>
            {g.opts.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
                {o.id === tool.option?.id ? ` (${toolWord.toLowerCase()})` : ""}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {shown ? (
        <p className="hint">
          {current ? "" : `${toolWord}: `}
          {shown.summary} Trade-off: {shown.tradeoff}
        </p>
      ) : null}
    </div>
  );
}

function Details({
  row,
  verdict,
  tool,
  onChoose,
  showChooser,
}: {
  row: Row;
  verdict: Verdict;
  tool: ToolPick;
  onChoose: Props["onChoose"];
  showChooser: boolean;
}) {
  const caps = verdict.capabilityIds.map((id) => ({ id, cap: capability(id) }));
  return (
    <details className="more">
      <summary>Facts, sources and options</summary>
      {row.facts.length > 0 ? (
        <>
          <p className="subhead">What the configuration says</p>
          <ul className="facts">
            {row.facts.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </>
      ) : null}
      {verdict.risks.length > 0 ? (
        <>
          <p className="subhead">Risks</p>
          <ul className="facts">
            {verdict.risks.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </>
      ) : null}
      {caps.length > 0 ? (
        <>
          <p className="subhead">Vercel behavior this relies on</p>
          <ul className="facts">
            {caps.map(({ id, cap }) =>
              cap ? (
                <li key={id}>
                  {cap.claim}{" "}
                  <a href={cap.source} target="_blank" rel="noreferrer noopener">
                    Source
                  </a>
                  {cap.verified ? `, checked ${cap.verified}.` : ", not verified."}
                </li>
              ) : null,
            )}
          </ul>
        </>
      ) : null}
      {showChooser ? (
        <div style={{ marginTop: 12 }}>
          <Chooser row={row} verdict={verdict} tool={tool} onChoose={onChoose} emphasise={false} />
        </div>
      ) : null}
    </details>
  );
}
