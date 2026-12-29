import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  OutboundError,
  RESERVED_HEADERS,
  createPinnedLookup,
  isLocalhostName,
  isPrivateIp,
  parseIpLiteral,
  postOutbound,
  resolvePinnedAddress,
  validateOutboundSecret,
  validateOutboundSubscription,
  validateOutboundUrl,
} from '../src/outbound/ssrf.js';
import type { DnsLookupFn } from '../src/outbound/ssrf.js';

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof OutboundError) return err.code;
    return `other:${err instanceof Error ? err.message : String(err)}`;
  }
  return undefined;
}

describe('SSRF IPv4 classifier (AC2, canon §23 C6)', () => {
  it('normalizes loose IPv4 forms (127.1, integer, hex, octal) to the same address', () => {
    expect(parseIpLiteral('127.0.0.1')).toEqual(parseIpLiteral('127.1'));
    expect(parseIpLiteral('127.0.0.1')).toEqual(parseIpLiteral('2130706433'));
    expect(parseIpLiteral('127.0.0.1')).toEqual(parseIpLiteral('0x7f000001'));
    expect(parseIpLiteral('127.0.0.1')).toEqual(parseIpLiteral('0177.0.0.1'));
    expect(parseIpLiteral('127.0.0.1')).toHaveLength(16);
    expect(parseIpLiteral('8.8.8.8')).toHaveLength(16);
    expect(parseIpLiteral('not-an-ip')).toBeNull();
    expect(parseIpLiteral('999.1.1.1')).toBeNull();
    expect(parseIpLiteral('1.2.3.4.5')).toBeNull();
  });

  it.each([
    ['0.0.0.0', true],
    ['0.255.255.255', true],
    ['10.0.0.0', true],
    ['10.255.255.255', true],
    ['100.64.0.0', true],
    ['100.127.255.255', true],
    ['127.0.0.1', true],
    ['127.255.255.255', true],
    ['169.254.169.254', true],
    ['172.16.0.0', true],
    ['172.31.255.255', true],
    ['192.0.0.1', true],
    ['192.0.2.1', true],
    ['192.88.99.1', true],
    ['192.168.1.1', true],
    ['198.18.0.1', true],
    ['198.19.255.255', true],
    ['198.51.100.1', true],
    ['203.0.113.1', true],
    ['224.0.0.1', true],
    ['240.0.0.1', true],
    ['255.255.255.255', true],
    // just outside the blocks
    ['1.0.0.1', false],
    ['9.255.255.255', false],
    ['11.0.0.0', false],
    ['100.63.255.255', false],
    ['100.128.0.0', false],
    ['172.15.255.255', false],
    ['172.32.0.0', false],
    ['192.167.255.255', false],
    ['192.169.0.0', false],
    ['198.17.255.255', false],
    ['198.20.0.0', false],
    ['223.255.255.255', false],
    ['8.8.8.8', false],
  ])('IPv4 %s private=%s', (ip, expected) => {
    expect(isPrivateIp(ip)).toBe(expected);
  });
});

describe('SSRF IPv6 classifier + embedded IPv4 (AC2, canon §23 C6)', () => {
  it.each([
    ['::', true],
    ['::1', true],
    ['fc00::1', true],
    ['fd12:3456::1', true],
    ['fe80::1', true],
    ['febf::1', true],
    ['fec0::1', true],
    ['ff02::1', true],
    ['2001:db8::1', true],
    ['100::1', true],
    ['2002::1', true], // 6to4
    ['2001::1', true], // Teredo
    ['::10.0.0.1', true], // IPv4-compatible ::/96 → embedded 10/8
    ['::ffff:10.0.0.1', true],
    ['::ffff:a9fe:a9fe', true], // 169.254.169.254 mapped
    ['64:ff9b::a9fe:a9fe', true], // NAT64 → 169.254.169.254
    ['::ffff:8.8.8.8', false],
    ['64:ff9b::808:808', false], // NAT64 → 8.8.8.8
    ['2606:4700:4700::1111', false],
    ['2001:4860:4860::8888', false],
  ])('IPv6 %s private=%s', (ip, expected) => {
    expect(isPrivateIp(ip)).toBe(expected);
  });

  it('canonical bytes classify the same as the string form', () => {
    const bytes = parseIpLiteral('::ffff:10.0.0.1')!;
    expect(bytes).toHaveLength(16);
    expect(isPrivateIp(bytes)).toBe(true);
    expect(isPrivateIp(parseIpLiteral('8.8.8.8')!)).toBe(false);
  });
});

describe('URL validation (canon §23 C6)', () => {
  it('rejects private literals and localhost unless allowPrivate=true → invalid-url', () => {
    for (const bad of [
      'http://127.0.0.1/hook',
      'http://127.1/hook',
      'http://2130706433/hook',
      'http://[::1]/hook',
      'http://[::ffff:10.0.0.1]/hook',
      'http://localhost/hook',
      'http://LOCALHOST:8080/hook',
      'http://api.localhost/hook',
    ]) {
      expect(errorCode(() => validateOutboundUrl(bad, { allowPrivate: false }))).toBe('invalid-url');
    }
    expect(() => validateOutboundUrl('http://127.0.0.1:8080/hook', { allowPrivate: true })).not.toThrow();
    expect(() => validateOutboundUrl('http://localhost/hook', { allowPrivate: true })).not.toThrow();
    expect(isLocalhostName('localhost')).toBe(true);
    expect(isLocalhostName('a.localhost')).toBe(true);
    expect(isLocalhostName('localhost.example.com')).toBe(false);
  });

  it('rejects bad schemes, userinfo and over-long URLs', () => {
    expect(errorCode(() => validateOutboundUrl('ftp://example.com/hook'))).toBe('invalid-url');
    expect(errorCode(() => validateOutboundUrl('https://user:pass@example.com/hook'))).toBe('invalid-url');
    expect(errorCode(() => validateOutboundUrl(`https://example.com/${'a'.repeat(2100)}`))).toBe('invalid-url');
    expect(errorCode(() => validateOutboundUrl('not a url'))).toBe('invalid-url');
    expect(() => validateOutboundUrl('https://example.com/hook')).not.toThrow();
  });
});

describe('subscription validation (canon §23 C6)', () => {
  const base = {
    url: 'https://example.com/hook',
    secret: `whsec_${Buffer.alloc(32, 7).toString('base64')}`,
    timeoutMs: 5000,
    types: ['run.failed'],
    taskNames: ['task-*'],
    externalIds: null,
    headers: { 'X-Custom': 'value' },
    allowPrivate: false,
  };

  it('accepts a valid subscription', () => {
    expect(() => validateOutboundSubscription(base)).not.toThrow();
    expect(() => validateOutboundSubscription({ ...base, secret: 'legacy-plain-secret' })).not.toThrow();
    expect(() => validateOutboundSubscription({ ...base, timeoutMs: 1000 })).not.toThrow();
    expect(() => validateOutboundSubscription({ ...base, timeoutMs: 60000 })).not.toThrow();
    expect(() => validateOutboundSubscription({ ...base, timeoutMs: null })).not.toThrow();
    expect(() => validateOutboundSubscription({ ...base, headers: null, taskNames: null })).not.toThrow();
  });

  it('timeoutMs outside 1000..60000 → invalid-timeout', () => {
    expect(errorCode(() => validateOutboundSubscription({ ...base, timeoutMs: 999 }))).toBe('invalid-timeout');
    expect(errorCode(() => validateOutboundSubscription({ ...base, timeoutMs: 60001 }))).toBe('invalid-timeout');
    expect(errorCode(() => validateOutboundSubscription({ ...base, timeoutMs: 1500.5 }))).toBe('invalid-timeout');
  });

  it('types must be non-empty and known → invalid-type', () => {
    expect(errorCode(() => validateOutboundSubscription({ ...base, types: [] }))).toBe('invalid-type');
    expect(errorCode(() => validateOutboundSubscription({ ...base, types: ['run.nope'] }))).toBe('invalid-type');
  });

  it('taskNames/externalIds globs are validated → invalid-glob', () => {
    expect(errorCode(() => validateOutboundSubscription({ ...base, taskNames: ['bad glob'] }))).toBe('invalid-glob');
    expect(errorCode(() => validateOutboundSubscription({ ...base, externalIds: ['bad+glob'] }))).toBe('invalid-glob');
  });

  it('reserved headers, case-duplicates and reserved names → invalid-header', () => {
    for (const reserved of RESERVED_HEADERS) {
      expect(errorCode(() => validateOutboundSubscription({ ...base, headers: { [reserved]: 'x' } }))).toBe(
        'invalid-header',
      );
    }
    expect(
      errorCode(() => validateOutboundSubscription({ ...base, headers: { 'Content-Type': 'text/plain' } })),
    ).toBe('invalid-header');
    expect(
      errorCode(() => validateOutboundSubscription({ ...base, headers: { 'X-A': '1', 'x-a': '2' } })),
    ).toBe('invalid-header');
    expect(
      errorCode(() => validateOutboundSubscription({ ...base, headers: { 'X-Sched-Signature-256': 'x' } })),
    ).toBe('invalid-header');
  });

  it('header names must be RFC 7230 tokens and values must not carry CR/LF/NUL -> invalid-header', () => {
    expect(errorCode(() => validateOutboundSubscription({ ...base, headers: { 'X-Bad Name': 'v' } }))).toBe(
      'invalid-header',
    );
    expect(
      errorCode(() => validateOutboundSubscription({ ...base, headers: { 'X-Bad': 'a' + String.fromCharCode(13) + String.fromCharCode(10) + 'X-Evil: 1' } })),
    ).toBe('invalid-header');
    expect(errorCode(() => validateOutboundSubscription({ ...base, headers: { 'X-Lf': 'a' + String.fromCharCode(10) + 'b' } }))).toBe(
      'invalid-header',
    );
    expect(errorCode(() => validateOutboundSubscription({ ...base, headers: { 'X-Nul': 'a' + String.fromCharCode(0) + 'b' } }))).toBe(
      'invalid-header',
    );
    expect(() => validateOutboundSubscription({ ...base, headers: { 'X-Ok': 'a, b; c=d' } })).not.toThrow();
  });

  it('whsec_ secrets must decode to exactly 32 bytes → invalid-secret', () => {
    expect(errorCode(() => validateOutboundSecret('whsec_notbase64!!!'))).toBe('invalid-secret');
    expect(errorCode(() => validateOutboundSecret(`whsec_${Buffer.alloc(31, 1).toString('base64')}`))).toBe(
      'invalid-secret',
    );
    expect(errorCode(() => validateOutboundSecret(`whsec_${Buffer.alloc(33, 1).toString('base64')}`))).toBe(
      'invalid-secret',
    );
    expect(errorCode(() => validateOutboundSecret(''))).toBe('invalid-secret');
    expect(() => validateOutboundSecret(`whsec_${Buffer.alloc(32, 1).toString('base64')}`)).not.toThrow();
    expect(() => validateOutboundSecret('plain-legacy-secret')).not.toThrow();
  });

  it('allowPrivate=false rejects a private literal URL → invalid-url', () => {
    expect(errorCode(() => validateOutboundSubscription({ ...base, url: 'http://127.0.0.1/hook' }))).toBe(
      'invalid-url',
    );
    expect(() =>
      validateOutboundSubscription({ ...base, url: 'http://127.0.0.1/hook', allowPrivate: true }),
    ).not.toThrow();
  });
});

describe('DNS pinning (canon §23 C6)', () => {
  const publicLookup: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];
  const privateLookup: DnsLookupFn = async () => [{ address: '10.0.0.5', family: 4 }];
  const mixedLookup: DnsLookupFn = async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '127.0.0.1', family: 4 },
  ];

  it('resolves and pins public addresses; a private answer blocks with ssrf-blocked', async () => {
    const ok = await resolvePinnedAddress('hooks.example.com', { allowPrivate: false, lookup: publicLookup });
    expect(ok).toEqual({ address: '93.184.216.34', family: 4 });

    await expect(
      resolvePinnedAddress('internal.example.com', { allowPrivate: false, lookup: privateLookup }),
    ).rejects.toMatchObject({ code: 'ssrf-blocked' });

    // every address must be public — a mixed answer is blocked too
    await expect(
      resolvePinnedAddress('mixed.example.com', { allowPrivate: false, lookup: mixedLookup }),
    ).rejects.toMatchObject({ code: 'ssrf-blocked' });

    // allowPrivate=true lifts the ban
    const allowed = await resolvePinnedAddress('internal.example.com', { allowPrivate: true, lookup: privateLookup });
    expect(allowed).toEqual({ address: '10.0.0.5', family: 4 });
  });

  it('IP literals (including loose forms) skip DNS but are still classified', async () => {
    const lookup = vi.fn(publicLookup);
    await expect(
      resolvePinnedAddress('127.1', { allowPrivate: false, lookup }),
    ).rejects.toMatchObject({ code: 'ssrf-blocked' });
    expect(lookup).not.toHaveBeenCalled();
    const ok = await resolvePinnedAddress('2130706433', { allowPrivate: true, lookup });
    expect(ok).toEqual({ address: '127.0.0.1', family: 4 });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('no cross-request cache: each resolution calls the lookup again', async () => {
    const lookup = vi.fn(publicLookup);
    await resolvePinnedAddress('hooks.example.com', { lookup });
    await resolvePinnedAddress('hooks.example.com', { lookup });
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('Node-style pinned lookup callback returns the pinned IP or a ssrf-blocked error', async () => {
    const lookup = createPinnedLookup({ allowPrivate: false, lookup: publicLookup });
    const resolved = await new Promise<unknown>((resolve, reject) => {
      lookup('hooks.example.com', {}, (err: unknown, address?: string, family?: number) => {
        if (err) reject(err);
        else resolve({ address, family });
      });
    });
    expect(resolved).toEqual({ address: '93.184.216.34', family: 4 });

    const error = await new Promise<unknown>((resolve) => {
      const lookupPrivate = createPinnedLookup({ allowPrivate: false, lookup: privateLookup });
      lookupPrivate('internal.example.com', {}, (err: unknown) => resolve(err));
    });
    expect(error).toBeInstanceOf(OutboundError);
    expect((error as OutboundError).code).toBe('ssrf-blocked');
  });
});

describe('postOutbound pinned send (AC4, canon §23 C6)', () => {
  let server: Server;
  let port: number;
  const received: Array<{ method: string | undefined; url: string | undefined; headers: IncomingMessage['headers']; body: string }> = [];
  let mode: 'ok' | 'redirect' | 'big' | 'hang' = 'ok';

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received.push({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        if (mode === 'redirect') {
          res.writeHead(302, { location: 'http://127.0.0.1:1/other' });
          res.end('moved');
          return;
        }
        if (mode === 'big') {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end('x'.repeat(20000));
          return;
        }
        if (mode === 'hang') {
          return; // never respond
        }
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('localhost literal: allowPrivate=false → ssrf-blocked; allowPrivate=true → POST succeeds', async () => {
    await expect(
      postOutbound({
        url: `http://127.0.0.1:${port}/hook`,
        body: '{"a":1}',
        allowPrivate: false,
        timeoutMs: 2000,
      }),
    ).rejects.toMatchObject({ code: 'ssrf-blocked' });

    mode = 'ok';
    received.length = 0;
    const res = await postOutbound({
      url: `http://127.0.0.1:${port}/hook`,
      body: '{"a":1}',
      headers: { 'X-Custom': 'yes', 'Content-Type': 'application/json' },
      allowPrivate: true,
      timeoutMs: 2000,
    });
    expect(res.statusCode).toBe(201);
    expect(res.body).toBe('{"ok":true}');
    expect(received).toHaveLength(1);
    expect(received[0]!.method).toBe('POST');
    expect(received[0]!.url).toBe('/hook');
    expect(received[0]!.body).toBe('{"a":1}');
    expect(received[0]!.headers['x-custom']).toBe('yes');
    expect(received[0]!.headers['content-type']).toBe('application/json');
  });

  it('PATCH allowPrivate true→false: the next attempt is ssrf-blocked', async () => {
    const sub = { url: `http://127.0.0.1:${port}/hook`, allowPrivate: true };
    const first = await postOutbound({ url: sub.url, body: '{}', allowPrivate: sub.allowPrivate, timeoutMs: 2000 });
    expect(first.statusCode).toBe(201);

    sub.allowPrivate = false;
    await expect(
      postOutbound({ url: sub.url, body: '{}', allowPrivate: sub.allowPrivate, timeoutMs: 2000 }),
    ).rejects.toMatchObject({ code: 'ssrf-blocked' });
  });

  it('pins the resolved IP via lookup (hostname is never re-resolved) and keeps Host', async () => {
    const lookup = vi.fn(async () => [{ address: '127.0.0.1', family: 4 }]);
    mode = 'ok';
    received.length = 0;
    const res = await postOutbound({
      url: `http://outbound.test:${port}/pinned`,
      body: '{}',
      allowPrivate: true,
      timeoutMs: 2000,
      lookup,
    });
    expect(res.statusCode).toBe(201);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith('outbound.test', expect.anything());
    expect(received[0]!.headers.host).toBe(`outbound.test:${port}`);
  });

  it('a private DNS answer blocks before any connection (ssrf-blocked) with no lookup reuse', async () => {
    const lookup = vi.fn(async () => [{ address: '10.0.0.5', family: 4 }]);
    await expect(
      postOutbound({ url: 'http://internal.test/hook', body: '{}', allowPrivate: false, timeoutMs: 2000, lookup }),
    ).rejects.toMatchObject({ code: 'ssrf-blocked' });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('3xx is not followed — it is returned as the attempt status', async () => {
    mode = 'redirect';
    const res = await postOutbound({
      url: `http://127.0.0.1:${port}/hook`,
      body: '{}',
      allowPrivate: true,
      timeoutMs: 2000,
    });
    expect(res.statusCode).toBe(302);
    expect(res.body).toBe('moved');
  });

  it('response body read is capped at 8KB', async () => {
    mode = 'big';
    const res = await postOutbound({
      url: `http://127.0.0.1:${port}/hook`,
      body: '{}',
      allowPrivate: true,
      timeoutMs: 2000,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.length).toBeLessThanOrEqual(8192);
    expect(res.body.length).toBeGreaterThan(0);
  });

  it('timeout on the whole request → timeout error code', async () => {
    mode = 'hang';
    await expect(
      postOutbound({
        url: `http://127.0.0.1:${port}/hook`,
        body: '{}',
        allowPrivate: true,
        timeoutMs: 150,
      }),
    ).rejects.toMatchObject({ code: 'timeout' });
  });

  it('a refused connection maps to connect-refused', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', () => resolve()));
    const closedPort = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    await expect(
      postOutbound({
        url: `http://127.0.0.1:${closedPort}/hook`,
        body: '{}',
        allowPrivate: true,
        timeoutMs: 2000,
      }),
    ).rejects.toMatchObject({ code: 'connect-refused' });
  });
});
