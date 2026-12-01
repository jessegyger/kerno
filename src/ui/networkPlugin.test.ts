import crypto from 'node:crypto';
import https from 'node:https';
import { describe, expect, it } from 'vitest';
import { clampPort, generateSelfSignedCert } from '../../viteNetworkPlugin';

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
});
