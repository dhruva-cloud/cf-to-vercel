// Lambda@Edge, viewer request, on /account/* (Northwind tiers 2 and 3).
// Synthetic demo code: lets the request through when the nw-session cookie has not expired, and otherwise
// redirects to sign-in. The demo token is "<id>.<unix expiry>"; a real check would also verify a signature.
export const handler = async (event) => {
  const request = event.Records[0].cf.request;
  const cookies = (request.headers.cookie ?? []).map((h) => h.value).join("; ");
  const match = cookies.match(/(?:^|;\s*)nw-session=([^;]+)/);
  const expires = match ? Number(match[1].split(".")[1]) : 0;
  if (Number.isFinite(expires) && expires * 1000 > Date.now()) return request;
  return {
    status: "302",
    statusDescription: "Found",
    headers: {
      location: [{ key: "Location", value: `/sign-in?next=${encodeURIComponent(request.uri)}` }],
      "cache-control": [{ key: "Cache-Control", value: "no-store" }],
    },
  };
};
