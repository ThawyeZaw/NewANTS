/* global URL, Request, Headers, Response */

function applySecurityHeaders(headers, requestUrl) {
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (requestUrl.protocol === 'https:') {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if ((url.pathname === '/api' || url.pathname.startsWith('/api/')) && env.API) {
      return env.API.fetch(request);
    }

    let response = await env.ASSETS.fetch(request);
    if (response.status === 404 && url.pathname.startsWith('/curriculum/')) {
      const fallbackUrl = new URL('/curriculum/ial-maths-suite', url.origin);
      response = await env.ASSETS.fetch(new Request(fallbackUrl, request));
    }

    const headers = new Headers(response.headers);
    applySecurityHeaders(headers, url);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};
