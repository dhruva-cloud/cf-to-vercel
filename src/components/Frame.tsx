import Link from "next/link";
import type { ReactNode } from "react";

export type PageId = "tool" | "overview" | "evals";

const NAV: { id: PageId; href: string; label: string }[] = [
  { id: "tool", href: "/", label: "Assess" },
  { id: "overview", href: "/overview", label: "Customer overview" },
  { id: "evals", href: "/evals", label: "Evals" },
];

/** Page chrome shared by every route. A server component: the active page is passed in, not read from the URL. */
export function Frame({ current, children }: { current: PageId; children: ReactNode }) {
  const repo = process.env.NEXT_PUBLIC_REPO_URL;
  return (
    <div className="shell">
      <header className="topbar">
        <Link href="/" className="brand">
          CloudFront to Vercel
          <small>Route assessment</small>
        </Link>
        <nav className="nav" aria-label="Pages">
          {NAV.map((n) => (
            <Link key={n.id} href={n.href} aria-current={n.id === current ? "page" : undefined}>
              {n.label}
            </Link>
          ))}
        </nav>
      </header>
      <main id="main">{children}</main>
      <footer className="footer">
        <span>
          This tool reads configuration and suggests changes. It never changes anything in AWS; Deploy to Vercel
          publishes only to a separate mirror project.
        </span>
        {repo ? <a href={repo}>Source on GitHub</a> : null}
      </footer>
    </div>
  );
}
