// CloudFront Function, viewer response, on the Northwind page paths (tiers 2 and 3). Runtime: cloudfront-js-2.0.
// Synthetic demo code: sets the experiment cookie from the cohort the request function chose.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function handler(event) {
  var request = event.request;
  var response = event.response;
  if (!request.cookies["nw-exp"]) {
    var cohort = request.headers["x-nw-cohort"] ? request.headers["x-nw-cohort"].value : "a";
    response.cookies["nw-exp"] = { value: cohort, attributes: "Path=/; Max-Age=2592000; Secure; SameSite=Lax" };
  }
  return response;
}
