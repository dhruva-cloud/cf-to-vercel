import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Fonts are bundled (SIL OFL, see src/app/fonts/LICENSE-atkinson-hyperlegible.txt) so the build never
// needs to reach a font CDN. Atkinson Hyperlegible was designed so that look-alike characters
// (0/O, 1/l/I) stay distinct, which matters when the content is path patterns, ids and ARNs.
const sans = localFont({
  src: "./fonts/atkinson-hyperlegible-next-latin-wght-normal.woff2",
  variable: "--font-sans-face",
  weight: "200 800",
  display: "swap",
});
const mono = localFont({
  src: "./fonts/atkinson-hyperlegible-mono-latin-wght-normal.woff2",
  variable: "--font-mono-face",
  weight: "200 800",
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "CloudFront to Vercel route assessment",
    template: "%s | CloudFront to Vercel",
  },
  description:
    "Reads a CloudFront distribution and says, path by path, what moves to Vercel, what Vercel can proxy, and what should stay in AWS. It generates the vercel.json and never changes anything itself.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
