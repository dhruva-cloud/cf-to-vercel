import type { ReactNode } from "react";

/**
 * The two architecture diagrams on the customer overview, drawn for the Northwind storefront's distribution.
 * Hand-drawn SVG rather than a chart library: there are only a dozen shapes, and proxied paths use the same
 * half-filled treatment as the tool. Colours come from the page's CSS variables through the .dg classes, so
 * they cannot drift from the app.
 */

type Kind = "plain" | "moves" | "proxy" | "stay";

function Defs({ id }: { id: string }) {
  const head = (suffix: string, color: string) => (
    <marker id={`${id}-${suffix}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
      <path d="M0,0 L10,5 L0,10 z" style={{ fill: color }} />
    </marker>
  );
  return (
    <defs>
      {head("g", "var(--graphite)")}
      {head("p", "var(--proxy)")}
    </defs>
  );
}

function Pill({
  x,
  y,
  w,
  h = 40,
  kind,
  title,
  sub,
  mono,
}: {
  x: number;
  y: number;
  w: number;
  h?: number;
  kind: Kind;
  title: string;
  sub?: string;
  mono?: boolean;
}) {
  // The text block is laid out for a 40px box; taller boxes centre it.
  const top = y + Math.max(0, (h - 40) / 2);
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={4} className={`dg-fill dg-${kind}`} />
      <text x={x + 12} y={top + (sub ? 17 : 25)} className={mono ? "t mono" : "t"} data-k={kind}>
        {title}
      </text>
      {sub ? (
        <text x={x + 12} y={top + 32} className="small" data-k={kind}>
          {sub}
        </text>
      ) : null}
    </g>
  );
}

function Frame({ title, children, viewBox, label }: { title: string; children: ReactNode; viewBox: string; label: string }) {
  return (
    <>
      <div className="diagram" role="region" aria-label={`${title}, scrolls sideways on narrow screens`} tabIndex={0}>
        <svg className="dg" viewBox={viewBox} role="img" aria-label={label}>
          <title>{title}</title>
          {children}
        </svg>
      </div>
      <p className="diagram-hint">Swipe sideways to see the whole diagram.</p>
    </>
  );
}

export function CurrentDiagram() {
  // Rows are in CloudFront's evaluation order, the default behavior last.
  const rows = [
    { p: "/_next/static/*", s: "build assets, CachingOptimized" },
    { p: "/img/*", s: "product images, CachingOptimized" },
    { p: "/api/*", s: "the API, CachingDisabled" },
    { p: "/product/*", s: "pages, cached five minutes" },
    { p: "/category/*", s: "pages, cached five minutes" },
    { p: "* (default)", s: "home page, viewer-request function" },
  ].map((r, i) => ({ ...r, y: 76 + 52 * i }));
  return (
    <Frame
      viewBox="0 0 960 424"
      title="Today"
      label="Visitors reach one CloudFront distribution at its cloudfront.net address. It blocks four countries and has six path behaviors, all served by one Lambda function URL: build assets and images under CloudFront's CachingOptimized policy, the API uncached, and product, category and other pages cached for five minutes with a security headers policy. A viewer-request CloudFront Function on the default behavior redirects retired paths and tidies URLs before the request reaches the origin."
    >
      <Defs id="cur" />
      <rect x={16} y={180} width={120} height={80} rx={6} className="dg-fill dg-plain" />
      <text x={76} y={216} textAnchor="middle" className="t">
        Visitors
      </text>
      <text x={76} y={236} textAnchor="middle" className="small">
        cloudfront.net
      </text>
      <path d="M136,220 H234" className="dg-line" markerEnd="url(#cur-g)" />

      <rect x={236} y={16} width={320} height={392} rx={8} className="dg-group" />
      <text x={252} y={42} className="t">
        CloudFront distribution
      </text>
      <text x={252} y={60} className="small">
        country block, security headers on the pages
      </text>
      {rows.map((r) => (
        <Pill key={r.p} x={252} y={r.y} w={288} kind="plain" title={r.p} sub={r.s} mono />
      ))}

      <Pill x={680} y={128} w={264} h={200} kind="plain" title="Lambda function URL" sub="the storefront: pages, images, API" />
      {rows.map((r, n) => (
        <path key={r.p} d={`M540,${r.y + 20} H600 L678,${148 + n * 32}`} className="dg-line" markerEnd="url(#cur-g)" />
      ))}
    </Frame>
  );
}

export function TargetDiagram() {
  return (
    <Frame
      viewBox="0 0 960 336"
      title="After the move"
      label="Visitors reach Vercel first, at a domain added to the Vercel project. A firewall rule recreates the country block, middleware.js runs the CloudFront Function unchanged, and vercel.json rewrites all six paths to the same Lambda function URL and adds the security headers. Nothing moves yet. The CloudFront distribution is left untouched, so the cloudfront.net address still reaches it and is the way back."
    >
      <Defs id="tgt" />
      <rect x={16} y={116} width={128} height={80} rx={6} className="dg-fill dg-plain" />
      <text x={80} y={152} textAnchor="middle" className="t">
        Visitors
      </text>
      <text x={80} y={172} textAnchor="middle" className="small">
        a domain on Vercel
      </text>
      <path d="M144,156 H210" className="dg-line" markerEnd="url(#tgt-g)" />

      <rect x={212} y={16} width={360} height={240} rx={8} className="dg-group" />
      <text x={228} y={42} className="t">
        Vercel
      </text>
      <text x={228} y={60} className="small">
        the new front door, in request order
      </text>
      <Pill x={228} y={76} w={328} kind="plain" title="Firewall rule" sub="the country block: Log first, then Deny" />
      <path d="M392,116 V134" className="dg-line" markerEnd="url(#tgt-g)" />
      <Pill x={228} y={136} w={328} kind="plain" title="middleware.js" sub="the CloudFront Function, run unchanged" mono />
      <path d="M392,176 V194" className="dg-line" markerEnd="url(#tgt-g)" />
      <Pill x={228} y={196} w={328} kind="proxy" title="vercel.json rewrites" sub="six paths, security headers, API not cached" />

      <rect x={640} y={16} width={304} height={240} rx={8} className="dg-group dg-dashed" />
      <text x={656} y={42} className="t">
        Stays where it is
      </text>
      <text x={656} y={60} className="small">
        nothing moves yet
      </text>
      <Pill x={656} y={76} w={272} h={56} kind="plain" title="CloudFront, untouched" sub="cloudfront.net still reaches it" />
      <path d="M792,132 V194" className="dg-line dg-dashed" markerEnd="url(#tgt-g)" />
      <text x={802} y={168} className="small">
        the way back
      </text>
      <Pill x={656} y={196} w={272} kind="proxy" title="Lambda function URL" sub="the storefront, unchanged" />
      <path d="M556,216 H654" className="dg-line dg-proxy-line" markerEnd="url(#tgt-p)" />

      <g transform="translate(16 296)">
        <circle cx={8} cy={8} r={6} className="dg-ring" style={{ stroke: "var(--proxy)" }} />
        <path d="M8,2 a6,6 0 0 0 0,12 z" style={{ fill: "var(--proxy)" }} />
        <text x={22} y={13} className="small">
          proxied: Vercel in front, the origin serves
        </text>
      </g>
    </Frame>
  );
}
