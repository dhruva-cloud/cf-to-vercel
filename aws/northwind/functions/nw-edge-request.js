// CloudFront Function, viewer request, on the Northwind page paths (tiers 2 and 3). Runtime: cloudfront-js-2.0.
// Synthetic demo code: redirects legacy product URLs, tidies paths and sets the cohort header that is part of
// the cache key (see policies/nw-html-cohort-keyed.cache-policy.json).
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function handler(event) {
  var request = event.request;
  var uri = request.uri;

  var legacy = uri.match(/^\/p\/([A-Za-z0-9-]+)\/?$/);
  if (legacy) {
    return { statusCode: 301, statusDescription: "Moved Permanently", headers: { location: { value: "/product/" + legacy[1] } } };
  }

  var clean = uri.toLowerCase();
  if (clean.length > 1 && clean.endsWith("/")) clean = clean.slice(0, -1);
  if (clean !== uri) {
    return { statusCode: 301, statusDescription: "Moved Permanently", headers: { location: { value: clean } } };
  }

  var exp = request.cookies["nw-exp"];
  request.headers["x-nw-cohort"] = { value: exp && exp.value === "b" ? "b" : "a" };
  return request;
}
