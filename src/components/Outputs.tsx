"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import type { Assessment } from "@/lib/engine/types";
import { CodeBox } from "./CodeBox";

type TabId = "json" | "middleware" | "firewall" | "places" | "caching" | "todo" | "rollout" | "reference";

const WHERE_LABEL = { firewall: "Firewall", todo: "Manual step", dns: "DNS change" } as const;

/** What the plan generator produced, one tab per kind of work. Tabs with nothing in them show no count. */
export function Outputs({ assessment }: { assessment: Assessment }) {
  const { plan, dist } = assessment;
  const uid = useId();
  const [chosen, setActive] = useState<TabId>("json");
  // The middleware tab exists only when a CloudFront Function is carried over.
  const active: TabId = chosen === "middleware" && !plan.middleware ? "json" : chosen;
  const buttons = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});

  const firewallControls = plan.controls.filter((c) => c.where === "firewall");
  const otherControls = plan.controls.filter((c) => c.where !== "firewall");
  const originName = (id: string) => dist.origins.find((o) => o.id === id)?.domain ?? id;

  const tabs: { id: TabId; label: string; n: number }[] = [
    { id: "json", label: "vercel.json", n: 0 },
    ...(plan.middleware ? [{ id: "middleware" as const, label: "middleware.js", n: plan.middleware.functions.length }] : []),
    { id: "firewall", label: "Firewall", n: plan.firewall.length + firewallControls.length },
    { id: "places", label: "Moves and stays", n: plan.moves.length + plan.stays.length + plan.decisions.length },
    { id: "caching", label: "Caching", n: plan.ttl.length },
    { id: "todo", label: "To-dos and risks", n: plan.todos.length + plan.risks.length + otherControls.length },
    { id: "rollout", label: "Rollout", n: plan.rollout.length },
    { id: "reference", label: "Reference snippets", n: plan.snippets.length },
  ];

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const order = tabs.map((t) => t.id);
    const i = order.indexOf(active);
    let next: TabId | undefined;
    if (e.key === "ArrowRight") next = order[(i + 1) % order.length];
    else if (e.key === "ArrowLeft") next = order[(i - 1 + order.length) % order.length];
    else if (e.key === "Home") next = order[0];
    else if (e.key === "End") next = order[order.length - 1];
    if (next) {
      e.preventDefault();
      setActive(next);
      buttons.current[next]?.focus();
    }
  }

  return (
    <section className="outputs" aria-label="Generated output">
      <div className="tabs" role="tablist" aria-label="Generated output" onKeyDown={onKeyDown}>
        {tabs.map((t) => (
          <button
            key={t.id}
            ref={(el) => {
              buttons.current[t.id] = el;
            }}
            type="button"
            role="tab"
            id={`${uid}-tab-${t.id}`}
            aria-selected={active === t.id}
            aria-controls={`${uid}-panel-${t.id}`}
            tabIndex={active === t.id ? 0 : -1}
            className="tab"
            onClick={() => setActive(t.id)}
          >
            {t.label}
            {t.n > 0 ? <span className="n">{t.n}</span> : null}
          </button>
        ))}
      </div>

      <div
        className="panel"
        role="tabpanel"
        id={`${uid}-panel-${active}`}
        aria-labelledby={`${uid}-tab-${active}`}
        tabIndex={0}
      >
        {active === "json" ? (
          <>
            <p className="hint" style={{ maxWidth: "70ch" }}>
              Save this as <code>vercel.json</code> in the root of the Vercel project. It holds rewrites, redirects and
              headers only. The firewall rules and the other settings are in the next tabs.
            </p>
            <CodeBox text={plan.vercelJsonText} label="vercel.json" />
            {plan.notes.length > 0 ? (
              <div>
                <p className="subhead">Notes on this file</p>
                <ul className="plain-list">
                  {plan.notes.map((n, i) => (
                    <li key={`${i}-${n}`}>{n}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : null}

        {active === "middleware" && plan.middleware ? (
          <>
            <p className="hint" style={{ maxWidth: "70ch" }}>
              Save these two files in the root of the Vercel project, next to <code>vercel.json</code>. The middleware runs
              the CloudFront Function unchanged before Vercel serves the request.
            </p>
            {plan.middleware.files.map((f) => (
              <div key={f.path}>
                <p className="subhead">
                  <code>{f.path}</code>
                </p>
                <CodeBox text={f.content} label={f.path} />
              </div>
            ))}
            <div>
              <p className="subhead">Notes on the middleware</p>
              <ul className="plain-list">
                {plan.middleware.notes.map((n, i) => (
                  <li key={`${i}-${n}`}>{n}</li>
                ))}
              </ul>
            </div>
          </>
        ) : null}

        {active === "firewall" ? (
          <>
            {plan.firewall.length === 0 && firewallControls.length === 0 ? (
              <p className="empty">Nothing in this configuration needs a Vercel Firewall rule.</p>
            ) : null}
            {plan.firewall.map((f) => (
              <div className="entry" key={f.id}>
                <h3>{f.title}</h3>
                {f.conditions.length > 0 ? (
                  <>
                    <p className="subhead">Match when</p>
                    <ul className="plain-list">
                      {f.conditions.map((c, i) => (
                        <li key={`${i}-${c}`}>{c}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {f.rollout.length > 0 ? (
                  <>
                    <p className="subhead">How to roll it out</p>
                    <ol className="plain-list">
                      {f.rollout.map((c, i) => (
                        <li key={`${i}-${c}`}>{c}</li>
                      ))}
                    </ol>
                  </>
                ) : null}
                {f.notes.map((n, i) => (
                  <p className="meta" key={`${i}-${n}`}>
                    {n}
                  </p>
                ))}
              </div>
            ))}
            {firewallControls.map((c) => (
              <div className="entry" key={c.id}>
                <h3>{c.title}</h3>
                <p>{c.detail}</p>
              </div>
            ))}
          </>
        ) : null}

        {active === "places" ? (
          <>
            {plan.moves.length + plan.stays.length + plan.decisions.length === 0 ? (
              <p className="empty">Every path is proxied, so nothing moves, stays or waits for a decision.</p>
            ) : null}
            {plan.moves.length > 0 ? (
              <div>
                <p className="subhead">Moves to Vercel</p>
                {plan.moves.map((m) => (
                  <div className="entry" key={m.rowId}>
                    <h3>
                      <code>{m.pattern}</code>
                    </h3>
                    <p className="meta">
                      Currently served from <code>{m.origin}</code>
                    </p>
                    <p>{m.work}</p>
                  </div>
                ))}
              </div>
            ) : null}
            {plan.stays.length > 0 ? (
              <div>
                <p className="subhead">Stays in AWS</p>
                {plan.stays.map((s) => (
                  <div className="entry" key={s.rowId}>
                    <h3>
                      <code>{s.pattern}</code>
                    </h3>
                    <p className="meta">
                      Served from <code>{s.origin}</code>
                      {s.hostname ? (
                        <>
                          {", on "}
                          <code>{s.hostname}</code>
                        </>
                      ) : null}
                    </p>
                    <p>{s.why}</p>
                  </div>
                ))}
              </div>
            ) : null}
            {plan.decisions.length > 0 ? (
              <div>
                <p className="subhead">Waiting for a decision</p>
                {plan.decisions.map((d) => {
                  const suggested = d.options.find((o) => o.id === d.suggested);
                  return (
                    <div className="entry" key={d.rowId}>
                      <h3>
                        <code>{d.pattern}</code>
                      </h3>
                      <p>
                        {suggested ? `Suggested: ${suggested.label}.` : "No option is suggested."} Choose one in the route
                        table above to put it in the generated files.
                      </p>
                    </div>
                  );
                })}
              </div>
            ) : null}
            {plan.retiredOrigins.length > 0 ? (
              <div>
                <p className="subhead">Origins nothing needs afterwards</p>
                <p className="hint" style={{ maxWidth: "70ch" }}>
                  No path proxies to these, stays on them or waits on them. Retire them once the moved paths are
                  confirmed healthy.
                </p>
                <ul className="plain-list">
                  {plan.retiredOrigins.map((id) => (
                    <li key={id}>
                      <code>{originName(id)}</code>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : null}

        {active === "caching" ? (
          <>
            <p className="hint" style={{ maxWidth: "70ch" }}>
              CloudFront cache policies do not carry over. Each line says what to set for that path after the move.
              Lines marked “Check this” could not be worked out from the configuration.
            </p>
            {plan.ttl.length === 0 ? <p className="empty">No path is proxied, so there are no cache settings to carry over.</p> : null}
            {plan.ttl.map((t) => (
              <div className="entry" key={t.rowId}>
                <h3>
                  <code>{t.pattern}</code>
                </h3>
                {t.flagged ? <span className="flag">Check this</span> : null}
                <p>{t.note}</p>
              </div>
            ))}
          </>
        ) : null}

        {active === "todo" ? (
          <>
            {plan.todos.length + plan.risks.length + otherControls.length === 0 ? (
              <p className="empty">No open to-dos or risks for this configuration.</p>
            ) : null}
            {plan.todos.length > 0 ? (
              <div>
                <p className="subhead">Before you switch traffic</p>
                <ul className="plain-list">
                  {plan.todos.map((t, i) => (
                    <li key={`${i}-${t}`}>{t}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {otherControls.length > 0 ? (
              <div>
                <p className="subhead">Settings that do not carry over</p>
                {otherControls.map((c) => (
                  <div className="entry" key={c.id}>
                    <h3>{c.title}</h3>
                    <p className="meta">{WHERE_LABEL[c.where]}</p>
                    <p>{c.detail}</p>
                  </div>
                ))}
              </div>
            ) : null}
            {plan.risks.length > 0 ? (
              <div>
                <p className="subhead">Risks</p>
                <ul className="plain-list">
                  {plan.risks.map((r, i) => (
                    <li key={`${i}-${r}`}>{r}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : null}

        {active === "rollout" ? (
          <ol className="steps">
            {plan.rollout.map((s, i) => (
              <li key={`${i}-${s.title}`}>
                <h3>{s.title}</h3>
                <p>{s.detail}</p>
              </li>
            ))}
          </ol>
        ) : null}

        {active === "reference" ? (
          <>
            <p className="hint" style={{ maxWidth: "70ch" }}>
              Reference only. These snippets are not part of the generated <code>vercel.json</code>; use them if the
              note under a snippet applies to your setup.
            </p>
            {plan.snippets.length === 0 ? <p className="empty">No reference snippets for this configuration.</p> : null}
            {plan.snippets.map((s, i) => (
              <div className="entry" key={`${i}-${s.title}`}>
                <h3>{s.title}</h3>
                <p className="meta">{s.note}</p>
                <CodeBox text={s.body} label={s.title} />
              </div>
            ))}
          </>
        ) : null}
      </div>
    </section>
  );
}
