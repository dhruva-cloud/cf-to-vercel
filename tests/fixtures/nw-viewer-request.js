// Test fixture: a Northwind viewer-request CloudFront Function (runtime cloudfront-js-2.0), synthetic.
// It sends retired paths to their new pages, maps old ?cat= links to category pages and gives every page one
// lowercase address without a trailing slash. tests/middleware.test.ts compares what the generated middleware
// does with it against what CloudFront answered for the same paths.

var MOVED = {
  '/shop': '/',
  '/store': '/',
  '/tents-and-shelters': '/category/tents',
  '/backpacks': '/category/packs',
  '/footwear': '/category/boots'
};

var OLD_CATEGORY = {
  tents: '/category/tents',
  packs: '/category/packs',
  boots: '/category/boots'
};

function moved(location, rule) {
  return {
    statusCode: 301,
    statusDescription: 'Moved Permanently',
    headers: {
      location: { value: location },
      'cache-control': { value: 'public, max-age=300' },
      'x-nw-edge-rule': { value: rule }
    }
  };
}

function handler(event) {
  var request = event.request;
  var uri = request.uri;

  // The API and files (anything with an extension) pass through untouched.
  if (uri === '/api' || uri.indexOf('/api/') === 0 || /\.[a-z0-9]{2,5}$/i.test(uri)) {
    return request;
  }

  // One address per page: merge repeated slashes, lowercase, no trailing slash except on "/".
  var path = uri.replace(/\/{2,}/g, '/').toLowerCase();
  if (path.length > 1 && path.charAt(path.length - 1) === '/') {
    path = path.slice(0, -1);
  }

  if (Object.prototype.hasOwnProperty.call(MOVED, path)) {
    return moved(MOVED[path], 'fixed-redirect');
  }

  // CloudFront gives the query string raw, and a repeated name keeps its first value in "value".
  var cat = request.querystring.cat;
  if (path === '/' && cat && typeof cat.value === 'string') {
    var key = cat.value.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(OLD_CATEGORY, key)) {
      return moved(OLD_CATEGORY[key], 'legacy-category');
    }
  }

  if (path !== uri) {
    return moved(path, 'normalize-path');
  }
  return request;
}
