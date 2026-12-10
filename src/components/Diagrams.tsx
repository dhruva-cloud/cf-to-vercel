import type { ReactNode } from "react";

/**
 * The two architecture diagrams on the customer overview. Hand-drawn SVG rather than a chart library:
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
  const rows = [
    { y: 76, p: "/static/*", s: "static assets" },
    { y: 126, p: "/api/*", s: "orders and inventory API" },
    { y: 176, p: "/downloads/*", s: "signed URLs for invoices" },
    { y: 226, p: "/admin/*", s: "edge function, office IPs only" },
    { y: 276, p: "* (default)", s: "storefront" },
  ];
  return (
    <Frame
      viewBox="0 0 960 360"
      title="Current architecture"
      label="Visitors reach one CloudFront distribution with five path behaviors. Static assets and downloads go to two S3 buckets, the API goes to API Gateway, and the admin path and the storefront go to a load balancer in front of ECS."
    >
      <Defs id="cur" />
      <rect x={16} y={130} width={112} height={80} rx={6} className="dg-fill dg-plain" />
      <text x={72} y={166} textAnchor="middle" className="t">
        Visitors
      </text>
      <text x={72} y={186} textAnchor="middle" className="small">
        browsers, apps
      </text>
      <path d="M128,170 H234" className="dg-line" markerEnd="url(#cur-g)" />

      <rect x={236} y={16} width={300} height={328} rx={8} className="dg-group" />
      <text x={252} y={42} className="t">
        CloudFront distribution
      </text>
      <text x={252} y={60} className="small">
        five behaviors, checked top to bottom
      </text>
      {rows.map((r) => (
        <Pill key={r.p} x={252} y={r.y} w={268} kind="plain" title={r.p} sub={r.s} mono />
      ))}

      <Pill x={668} y={76} w={276} kind="plain" title="S3 assets bucket" sub="locked to CloudFront (OAC)" />
      <Pill x={668} y={126} w={276} kind="plain" title="API Gateway" sub="orders, inventory" />
      <Pill x={668} y={176} w={276} kind="plain" title="S3 downloads bucket" sub="private, locked to CloudFront" />
      <Pill x={668} y={236} w={276} h={70} kind="plain" title="Load balancer and ECS" sub="storefront and admin app" />
      {[96, 146, 196, 246, 296].map((y) => (
        <path key={y} d={`M520,${y} H666`} className="dg-line" markerEnd="url(#cur-g)" />
      ))}
    </Frame>
  );
}

export function TargetDiagram() {
  return (
    <Frame
      viewBox="0 0 960 420"
      title="Target architecture"
      label="Visitors reach Vercel first. The storefront and static files are served by Vercel, the API path is rewritten to API Gateway, and the downloads and admin paths redirect to their own hostnames, which stay on CloudFront in front of the private bucket and the load balancer."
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
      <Pill x={228} y={76} w={298} kind="moves" title="Storefront and static files" sub="* and /static/* move here" />
      <Pill x={228} y={126} w={298} kind="proxy" title="Rewrite to API Gateway" sub="/api/* is proxied" />
      <Pill x={228} y={176} w={298} kind="stay" title="Redirect to kept hostnames" sub="/downloads/* and /admin/*" />

      <rect x={640} y={16} width={304} height={388} rx={8} className="dg-group dg-dashed" />
      <text x={656} y={42} className="t">
        AWS
      </text>
      <text x={656} y={60} className="small">
        your account, no data moves
      </text>
      <Pill x={656} y={126} w={272} kind="proxy" title="API Gateway" sub="orders, inventory" />
      <path d="M526,146 H654" className="dg-line dg-proxy-line" markerEnd="url(#tgt-p)" />

      <rect x={656} y={196} width={272} height={196} rx={6} className="dg-fill dg-stay" />
      <text x={672} y={220} className="t" data-k="stay">
        CloudFront, kept
      </text>
      <Pill x={672} y={234} w={240} h={56} kind="plain" title="downloads.your-domain" sub="signed URLs, private bucket" mono />
      <Pill x={672} y={304} w={240} h={72} kind="plain" title="admin.your-domain" sub="edge function, load balancer" mono />

      <path d="M72,230 V340 H654" className="dg-line dg-stay-line dg-dashed" markerEnd="url(#tgt-s)" />
      <text x={92} y={332} className="small">
        after the redirect, visitors go straight to the kept hostnames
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
