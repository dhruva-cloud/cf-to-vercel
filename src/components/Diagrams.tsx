import type { ReactNode } from "react";

/**
 * The two architecture diagrams on the customer overview, drawn for Northwind tier 3, the fullest tier. Hand-drawn SVG rather than a chart library:
 * there are only a dozen shapes and the same three treatments (filled, half-filled, ring) the tool uses.
 * Colours come from the page's CSS variables through the .dg classes, so they cannot drift from the app.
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
      {head("s", "var(--stay)")}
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
  // Northwind tier 3, the fullest tier. Rows are in CloudFront's evaluation order.
  const rows = [
    { p: "/_next/static/*", s: "build assets" },
    { p: "/img/*", s: "product images" },
    { p: "/api/*", s: "cart and search API" },
    { p: "/product/*", s: "pages, two CloudFront Functions" },
    { p: "/category/*", s: "pages, two CloudFront Functions" },
    { p: "/account/*", s: "Lambda@Edge session check" },
    { p: "/lookbook/*", s: "signed URLs, Lambda@Edge watermark" },
    { p: "* (default)", s: "home page, two CloudFront Functions" },
  ].map((r, i) => ({ ...r, y: 76 + 50 * i }));
  const toApp = [0, 1, 2, 3, 4, 5, 7];
  return (
    <Frame
      viewBox="0 0 960 500"
      title="Tier 3 today"
      label="Visitors reach one CloudFront distribution with eight path behaviors, a WAF web ACL and a country block. Seven paths go to the Next.js app on a Linode VM behind Origin Shield; the page paths fail over to an S3 snapshot bucket on server errors. The lookbook path goes to a private S3 bucket through signed URLs and a Lambda@Edge watermark."
    >
      <Defs id="cur" />
      <rect x={16} y={210} width={112} height={80} rx={6} className="dg-fill dg-plain" />
      <text x={72} y={246} textAnchor="middle" className="t">
        Visitors
      </text>
      <text x={72} y={266} textAnchor="middle" className="small">
        browsers, apps
      </text>
      <path d="M128,250 H234" className="dg-line" markerEnd="url(#cur-g)" />

      <rect x={236} y={16} width={300} height={468} rx={8} className="dg-group" />
      <text x={252} y={42} className="t">
        CloudFront distribution
      </text>
      <text x={252} y={60} className="small">
        eight behaviors, WAF web ACL, country block
      </text>
      {rows.map((r) => (
        <Pill key={r.p} x={252} y={r.y} w={268} kind="plain" title={r.p} sub={r.s} mono />
      ))}

      <Pill x={668} y={76} w={276} h={170} kind="plain" title="Linode VM: Next.js app" sub="behind Origin Shield (us-east-1)" />
      <Pill x={668} y={296} w={276} h={56} kind="plain" title="S3 snapshot bucket" sub="failover for pages on 5xx" />
      <Pill x={668} y={376} w={276} h={56} kind="plain" title="S3 lookbook bucket" sub="private, signed URLs only" />
      {toApp.map((i, n) => (
        <path
          key={i}
          d={`M520,${rows[i].y + 20} H590 L666,${92 + n * 22}`}
          className="dg-line"
          markerEnd="url(#cur-g)"
        />
      ))}
      <path d={`M520,${rows[6].y + 20} H590 L666,404`} className="dg-line" markerEnd="url(#cur-g)" />
      <path d="M806,246 V294" className="dg-line dg-dashed" markerEnd="url(#cur-g)" />
      <text x={816} y={276} className="small">
        on 5xx
      </text>
    </Frame>
  );
}

export function TargetDiagram() {
  return (
    <Frame
      viewBox="0 0 960 420"
      title="Tier 3 after the move"
      label="Visitors reach Vercel first. The pages, /account/* and the build assets are served by the Next.js app on Vercel, with the edge functions rebuilt as middleware. Images and the API are rewritten to the Linode VM. The lookbook path redirects to its own hostname, which stays on CloudFront in front of the private bucket. Origin failover and Origin Shield have no counterpart."
    >
      <Defs id="tgt" />
      <rect x={16} y={150} width={112} height={80} rx={6} className="dg-fill dg-plain" />
      <text x={72} y={186} textAnchor="middle" className="t">
        Visitors
      </text>
      <text x={72} y={206} textAnchor="middle" className="small">
        browsers, apps
      </text>
      <path d="M128,190 H210" className="dg-line" markerEnd="url(#tgt-g)" />

      <rect x={212} y={16} width={330} height={226} rx={8} className="dg-group" />
      <text x={228} y={42} className="t">
        Vercel
      </text>
      <text x={228} y={60} className="small">
        the new front door
      </text>
      <Pill x={228} y={76} w={298} kind="moves" title="Next.js app, functions as middleware" sub="pages, /account/*, /_next/static/*" />
      <Pill x={228} y={126} w={298} kind="proxy" title="Rewrite to the Linode VM" sub="/img/* and /api/* are proxied" />
      <Pill x={228} y={176} w={298} kind="stay" title="Redirect to the kept hostname" sub="/lookbook/*" />

      <rect x={640} y={16} width={304} height={388} rx={8} className="dg-group dg-dashed" />
      <text x={656} y={42} className="t">
        Stays where it is
      </text>
      <text x={656} y={60} className="small">
        no data moves
      </text>
      <Pill x={656} y={126} w={272} kind="proxy" title="Linode VM" sub="images and API, no Origin Shield" />
      <path d="M526,146 H654" className="dg-line dg-proxy-line" markerEnd="url(#tgt-p)" />

      <rect x={656} y={196} width={272} height={130} rx={6} className="dg-fill dg-stay" />
      <text x={672} y={220} className="t" data-k="stay">
        CloudFront, kept
      </text>
      <Pill x={672} y={234} w={240} h={72} kind="plain" title="lookbook.your-domain" sub="signed URLs, watermark Lambda" mono />
      <text x={656} y={350} className="small">
        No counterpart: failover to the S3
      </text>
      <text x={656} y={366} className="small">
        snapshot, and Origin Shield
      </text>

      <path d="M72,230 V340 H600 V280 H654" className="dg-line dg-stay-line dg-dashed" markerEnd="url(#tgt-s)" />
      <text x={92} y={332} className="small">
        after the redirect, visitors go straight to the kept hostname
      </text>

      <g transform="translate(16 380)">
        <circle cx={8} cy={8} r={6.5} style={{ fill: "var(--ink)" }} />
        <text x={22} y={13} className="small">
          moves
        </text>
        <circle cx={92} cy={8} r={6} className="dg-ring" style={{ stroke: "var(--proxy)" }} />
        <path d="M92,2 a6,6 0 0 0 0,12 z" style={{ fill: "var(--proxy)" }} />
        <text x={106} y={13} className="small">
          proxied
        </text>
        <circle cx={186} cy={8} r={6} className="dg-ring" style={{ stroke: "var(--stay)", strokeWidth: 2.2 }} />
        <text x={200} y={13} className="small">
          stays
        </text>
      </g>
    </Frame>
  );
}
