/**
 * AWS-managed cache policies whose TTLs were checked against AWS docs / guides on 2026-12-10.
 * Any other policy id is NOT guessed: the TTL is reported as unknown and the row is flagged.
 *
 * CachingOptimized max TTL (31536000) is the documented one-year value; the default TTL of
 * 86400 was confirmed in a CloudFront guide. CachingOptimizedForUncompressedObjects shares
 * those TTLs (it differs only in compression handling).
 */

export interface ManagedCachePolicy {
  name: string;
  minTtl: number;
  defaultTtl: number;
  maxTtl: number;
}

export const MANAGED_CACHE_POLICIES: Record<string, ManagedCachePolicy> = {
  "4135ea2d-6df8-44a3-9df3-4b5a84be39ad": {
    name: "Managed-CachingDisabled",
    minTtl: 0,
    defaultTtl: 0,
    maxTtl: 0,
  },
  "658327ea-f89d-4fab-a63d-7e88639e58f6": {
    name: "Managed-CachingOptimized",
    minTtl: 1,
    defaultTtl: 86400,
    maxTtl: 31536000,
  },
  "b2884449-e4de-46a7-ac36-70bc7f1ddd6d": {
    name: "Managed-CachingOptimizedForUncompressedObjects",
    minTtl: 1,
    defaultTtl: 86400,
    maxTtl: 31536000,
  },
};

export const MANAGED_POLICY_IDS = Object.keys(MANAGED_CACHE_POLICIES);
