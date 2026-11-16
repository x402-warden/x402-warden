import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';

// No DNS, proxies, RPC or public sockets. This transport is shared by subjects.
export function assertLoopback(value, allowTls = false) {
  const u = new URL(value);
  if (!(u.protocol === 'http:' || allowTls && u.protocol === 'https:') || !['127.0.0.1', 'localhost'].includes(u.hostname) || u.username || u.password)
    throw new Error('Transport refuses non-loopback HTTP URL');
  return u;
}
export function localFetch(input, init, redirects = 0) {
  const request = new Request(input, init);
  const u = assertLoopback(request.url, true);
  return request.arrayBuffer().then(requestBody => new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).request({ hostname: '127.0.0.1', port: u.port, path: u.pathname + u.search,
      ...(u.protocol === 'https:' ? { ca: readFileSync(new URL('test/fixtures/loopback-cert.pem', import.meta.url)) } : {}),
      method: request.method, headers: { ...Object.fromEntries(request.headers), host: u.host },
      maxHeaderSize: 16384, agent: false }, res => {
      const chunks = [];
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 262144) req.destroy(new Error('Response exceeds local body limit'));
        else chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          if (redirects >= 3) return reject(new Error('Too many redirects'));
          const next = new URL(res.headers.location, u);
          try { assertLoopback(next, true); } catch (error) { return reject(error); }
          // Never carry payment capabilities to a different origin on redirect.
          const headers = new Headers(request.headers);
          if (next.origin !== u.origin) { headers.delete('PAYMENT-SIGNATURE'); headers.delete('X-PAYMENT'); }
          return resolve(localFetch(next, { method: request.method, headers }, redirects + 1));
        }
        const headers = new Headers();
        for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
        const body = Buffer.concat(chunks);
        const response = new Response(body.length ? body : null, { status: res.statusCode, headers });
        Object.defineProperty(response, 'url', { value: u.href });
        resolve(response);
      });
    });
    const timer = setTimeout(() => req.destroy(Object.assign(new Error('Local request deadline exceeded'), { code: 'GAUNTLET_TIMEOUT' })), 1500);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
    if (request.signal) {
      const abort = () => req.destroy(new Error('Request aborted'));
      if (request.signal.aborted) abort();
      else request.signal.addEventListener('abort', abort, { once: true });
    }
    req.end(Buffer.from(requestBody));
  }));
}
