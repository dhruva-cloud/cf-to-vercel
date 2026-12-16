// Lambda@Edge, origin request, on /lookbook/* (Northwind tier 3).
// The function it stands for fetches the PDF from S3, stamps the buyer's account number into it and returns
// the stamped copy. This sandbox copy passes the request through unchanged: the tool reads the distribution
// configuration, never the code, and the distribution is disabled.
export const handler = async (event) => event.Records[0].cf.request;
