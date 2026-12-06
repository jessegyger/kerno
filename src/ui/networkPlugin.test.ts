import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildHttpsEnabledHttpResponse,
  clampPort,
  generateSelfSignedCert,
  installHttpHttpsDualStack,
} from '../../viteNetworkPlugin';
import { acquireHostWakeLock } from '../../viteWakeLock';

describe('viteNetworkPlugin', () => {
  it('clamps invalid ports to default 5173', () => {
    expect(clampPort(5173)).toBe(5173);
    expect(clampPort(8080)).toBe(8080);
    expect(clampPort(80)).toBe(5173);
    expect(clampPort(70000)).toBe(5173);
    expect(clampPort('not-a-port')).toBe(5173);
  });

  it('generates a valid self-signed X.509 v3 cert with LAN IP SANs that completes a real TLS handshake', async () => {
    const { key, cert } = generateSelfSignedCert(['192.168.1.42', '10.0.0.5']);
    const x509 = new crypto.X509Certificate(cert);
    expect(x509.subject).toContain('CN=Kerno Local LAN');
    expect(x509.subjectAltName).toContain('DNS:localhost');
    expect(x509.subjectAltName).toContain('IP Address:127.0.0.1');
    expect(x509.subjectAltName).toContain('IP Address:192.168.1.42');
    expect(x509.subjectAltName).toContain('IP Address:10.0.0.5');

    const server = https.createServer({ key, cert }, (_req, res) => {
      res.writeHead(200);
      res.end('tls-ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const body = await new Promise<string>((resolve, reject) => {
        https
          .get({ host: '127.0.0.1', port, rejectUnauthorized: false }, (res) => {
            let data = '';
            res.on('data', (chunk) => {
              data += String(chunk);
            });
            res.on('end', () => resolve(data));
          })
          .on('error', reject);
      });
      expect(body).toBe('tls-ok');
    } finally {
      server.close();
    }
  });

  it('builds an HTTPS-enabled info page that redirects to the https URL', () => {
    const page = buildHttpsEnabledHttpResponse('https://192.168.1.9:5173/app');
    expect(page.statusCode).toBe(302);
    expect(page.headers.Location).toBe('https://192.168.1.9:5173/app');
    expect(page.headers['Content-Type']).toContain('text/html');
    expect(page.body).toContain('HTTPS is enabled');
    expect(page.body).toContain('https://192.168.1.9:5173/app');
    expect(page.body).toContain('self-signed certificate');
  });

  it('serves HTTP redirect/info and HTTPS app on the same port via dual stack', async () => {
    const { key, cert } = generateSelfSignedCert(['127.0.0.1']);
    const viteHttp = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('vite-app');
    });

    const fakeVite = { httpServer: viteHttp } as unknown as import('vite').ViteDevServer;
    const restore = installHttpHttpsDualStack(fakeVite, { key, cert }, () => {
      const addr = viteHttp.address();
      return addr && typeof addr === 'object' ? addr.port : 0;
    });

    await new Promise<void>((resolve, reject) => {
      viteHttp.listen(0, '127.0.0.1', () => resolve());
      viteHttp.once('error', reject);
    });

    const addr = viteHttp.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    expect(port).toBeGreaterThan(0);

    try {
      const httpResult = await new Promise<{ status: number; location: string | undefined; body: string }>(
        (resolve, reject) => {
          http
            .get(`http://127.0.0.1:${port}/sketch`, { agent: false }, (res) => {
              let data = '';
              res.on('data', (chunk) => {
                data += String(chunk);
              });
              res.on('end', () =>
                resolve({
                  status: res.statusCode ?? 0,
                  location: res.headers.location,
                  body: data,
                }),
              );
            })
            .on('error', reject);
        },
      );
      expect(httpResult.status).toBe(302);
      expect(httpResult.location).toBe(`https://127.0.0.1:${port}/sketch`);
      expect(httpResult.body).toContain('HTTPS is enabled');

      const httpsBody = await new Promise<string>((resolve, reject) => {
        https
          .get(
            { host: '127.0.0.1', port, path: '/sketch', rejectUnauthorized: false, agent: false },
            (res) => {
              let data = '';
              res.on('data', (chunk) => {
                data += String(chunk);
              });
              res.on('end', () => resolve(data));
            },
          )
          .on('error', reject);
      });
      expect(httpsBody).toBe('vite-app');
      const closeEvents: number[] = [];
      viteHttp.once('close', () => closeEvents.push(1));

      const closeErr = await new Promise<Error | undefined>((resolve) => {
        viteHttp.close((err) => resolve(err));
      });
      // Must NOT fail with ERR_SERVER_NOT_RUNNING from inner tlsServer/plainServer/viteServer,
      // otherwise Vite's server.restart() aborts after closing and leaves the server dead.
      expect(closeErr).toBeUndefined();
      expect(closeEvents).toEqual([1]);
      restore();

      // Verify the port is immediately released and can be rebound (as Vite does on restart).
      const rebound = http.createServer();
      await new Promise<void>((resolve, reject) => {
        rebound.listen(port, '127.0.0.1', () => resolve());
        rebound.once('error', reject);
      });
      await new Promise<void>((resolve) => rebound.close(() => resolve()));
    } finally {
      restore();
    }
  });
});

describe('viteWakeLock', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('acquireHostWakeLock returns a releasable handle on this platform', () => {
    const handle = acquireHostWakeLock('Kerno test');
    expect(handle.platform === process.platform || handle.platform === null).toBe(true);
    expect(typeof handle.release).toBe('function');
    // Release must be idempotent even when the OS inhibitor is unavailable in CI.
    handle.release();
    handle.release();
    expect(handle.active).toBe(false);
  });
});
