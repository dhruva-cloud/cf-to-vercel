/**
 * AWS region -> nearest Vercel region code (verified against Vercel's regions list, 2026-12-10).
 * Used only as a hint for Vercel *Functions* that call AWS. This tool does not claim that
 * CDN rewrites to an external origin are region-pinned.
 */
export const AWS_TO_VERCEL_REGION: Record<string, string> = {
  "us-east-1": "iad1",
  "us-east-2": "cle1",
  "us-west-1": "sfo1",
  "us-west-2": "pdx1",
  "ca-central-1": "yul1",
  "eu-west-1": "dub1",
  "eu-west-2": "lhr1",
  "eu-west-3": "cdg1",
  "eu-central-1": "fra1",
  "eu-north-1": "arn1",
  "ap-south-1": "bom1",
  "ap-southeast-1": "sin1",
  "ap-southeast-2": "syd1",
  "ap-northeast-1": "hnd1",
  "ap-northeast-2": "icn1",
  "ap-northeast-3": "kix1",
  "ap-east-1": "hkg1",
  "sa-east-1": "gru1",
  "af-south-1": "cpt1",
};

export function vercelRegionFor(awsRegion: string | undefined): string | undefined {
  return awsRegion ? AWS_TO_VERCEL_REGION[awsRegion] : undefined;
}
