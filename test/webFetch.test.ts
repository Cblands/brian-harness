import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { isOwnNetworkAddress, isPrivateAddress, strippedText, webFetch } from '../src/main/tools/webFetch';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

/** A local HTTP server that counts the requests it was sent. */
async function listen(host: string, handler: RequestListener, port = 0): Promise<{ port: number; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? '');
    handler(req, res);
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  return { port: (server.address() as AddressInfo).port, hits };
}

const text =
  (body: string, type = 'text/plain'): RequestListener =>
  (_req, res) => {
    res.writeHead(200, { 'content-type': type });
    res.end(body);
  };

// Tests stand in a local server for a public one: 127.0.0.1 is let through, every other address is judged as the app judges it.
const only127 = (ip: string) => ip !== '127.0.0.1' && isPrivateAddress(ip);
const resolveTo =
  (...answers: string[]) =>
  async () => {
    const address = answers.length > 1 ? answers.shift()! : answers[0]!;
    return [{ address, family: address.includes(':') ? 6 : 4 }];
  };

describe('isPrivateAddress', () => {
  it.each([
    ['127.0.0.1'],
    ['10.1.2.3'],
    ['172.20.0.1'],
    ['192.168.1.1'],
    ['169.254.169.254'],
    ['100.64.0.1'],
    ['100.127.255.255'],
    ['0.0.0.0'],
    ['224.0.0.1'],
    ['255.255.255.255'],
    ['::'],
    ['::1'],
    ['0:0:0:0:0:0:0:1'],
    ['fd00::1'],
    ['fc00::1'],
    ['fe80::1'],
    ['fe80::1%en0'],
    ['febf::1'],
    ['ff02::1'],
    // IPv4-mapped, dotted and hex, in any spelling
    ['::ffff:127.0.0.1'],
    ['::ffff:7f00:1'],
    ['::FFFF:7F00:0001'],
    ['0:0:0:0:0:ffff:7f00:1'],
    ['::ffff:169.254.169.254'],
    ['::ffff:a9fe:a9fe'],
    ['::ffff:10.0.0.1'],
    ['::ffff:0:7f00:1'],
    // IPv4-compatible
    ['::127.0.0.1'],
    ['::7f00:1'],
    ['::a9fe:a9fe'],
    // NAT64
    ['64:ff9b::127.0.0.1'],
    ['64:ff9b::7f00:1'],
    ['64:ff9b::a9fe:a9fe'],
    ['64:ff9b:1::1'],
    // 6to4 around a private IPv4 address
    ['2002:7f00:1::1'],
    // site-local
    ['fec0::1'],
    ['feff::1'],
    // not an address at all
    ['example.com'],
  ])('refuses %s', (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each([['8.8.8.8'], ['1.1.1.1'], ['100.128.0.1'], ['172.32.0.1'], ['2606:4700::1111'], ['::ffff:8.8.8.8'], ['::ffff:808:808'], ['64:ff9b::808:808']])(
    'allows %s',
    (ip) => expect(isPrivateAddress(ip)).toBe(false),
  );
});

// A Mac on a network that hands out public addresses: its own, and a /64 and a /24 it shares with its neighbours.
const attached = {
  lo0: [{ cidr: '::1/128' }],
  en0: [{ cidr: '203.0.113.5/24' }, { cidr: '2001:db8:1:2:1c3a:55ff:fe00:10/64' }, { cidr: 'fe80::1c3a:55ff:fe00:10/64' }, { cidr: null }],
  utun3: [{ cidr: '198.51.100.9/32' }],
  odd0: [{ cidr: '192.0.2.1/0' }, { cidr: 'not an address/64' }],
};

describe('isOwnNetworkAddress', () => {
  it.each([
    ['::1', 'this Mac, by its loopback address'],
    ['203.0.113.5', 'this Mac'],
    ['203.0.113.1', 'the router'],
    ['203.0.113.254', 'a neighbour'],
    ['198.51.100.9', 'this Mac on a point-to-point link'],
    ['2001:db8:1:2:1c3a:55ff:fe00:10', 'this Mac'],
    ['2001:db8:1:2::1', 'the router'],
    ['2001:DB8:1:2:0:0:0:99', 'a neighbour, written another way'],
    ['2001:db8:1:2::99%en0', 'a neighbour, with a zone'],
    ['::ffff:203.0.113.1', 'the router, as an IPv4-mapped address'],
    ['64:ff9b::cb00:7101', 'the router, through NAT64'],
    ['not-an-address', 'anything that is not an address'],
  ])('refuses %s (%s)', (ip) => expect(isOwnNetworkAddress(ip, attached)).toBe(true));

  it.each([['203.0.114.1'], ['198.51.100.10'], ['93.184.216.34'], ['2001:db8:1:3::1'], ['2606:4700:4700::1111'], ['::ffff:93.184.216.34']])(
    'lets %s through: it is on no network this Mac is attached to',
    (ip) => expect(isOwnNetworkAddress(ip, attached)).toBe(false),
  );

  it('reads the interfaces of the machine it runs on: its own addresses are refused', async () => {
    const { networkInterfaces } = await import('node:os');
    const own = Object.values(networkInterfaces())
      .flat()
      .map((n) => n!.address);
    expect(own.length).toBeGreaterThan(0);
    for (const ip of own) expect(isOwnNetworkAddress(ip), ip).toBe(true);
  });
});

describe('strippedText', () => {
  it('drops scripts and styles with their content, also when the end tag holds a space, a line break or an attribute', () => {
    const html = '<p>one</p><script>steal()</script ><style>p{}</style x="y">two<SCRIPT>again()</SCRIPT\n>three';
    expect(strippedText(html).replace(/\s+/g, ' ').trim()).toBe('one two three');
  });
});

describe('webFetch', () => {
  it("refuses a public address on this Mac's own network, by address and by name, without connecting", async () => {
    // What the app uses when a test passes no `isPrivate`: the ranges, and the networks of the interfaces.
    const local = await listen('127.0.0.1', text('router page'));
    const notPublic = (ip: string) => only127(ip) || isOwnNetworkAddress(ip, attached);
    await expect(webFetch('http://[2001:db8:1:2::1]/', { isPrivate: notPublic })).rejects.toThrow(/Private network/);
    await expect(webFetch('http://203.0.113.1/', { isPrivate: notPublic })).rejects.toThrow(/Private network/);
    await expect(webFetch(`http://printer.example.test:${local.port}/`, { resolve: resolveTo('2001:db8:1:2::99'), isPrivate: notPublic })).rejects.toThrow(
      /Private network/,
    );
    expect(local.hits).toEqual([]);
    // The same check lets a public server through.
    expect(await webFetch(`http://example.test:${local.port}/`, { resolve: resolveTo('127.0.0.1'), isPrivate: notPublic })).toContain('router page');
  });

  it('refuses non-http URLs, private names and URLs with credentials', async () => {
    await expect(webFetch('file:///etc/passwd')).rejects.toThrow(/Only http/);
    await expect(webFetch('http://localhost:8080/')).rejects.toThrow(/Private/);
    await expect(webFetch('http://user:pw@example.test/', { resolve: resolveTo('93.184.216.34') })).rejects.toThrow(/credentials/);
  });

  it('refuses IPv4-mapped and other spellings of a loopback address that a local server is listening on', async () => {
    const local = await listen('127.0.0.1', text('secret'));
    for (const host of ['[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::127.0.0.1]', '127.1', '2130706433', '0x7f.0.0.1', '0.0.0.0'])
      await expect(webFetch(`http://${host}:${local.port}/`), host).rejects.toThrow(/Private/);
    await expect(webFetch('http://[::ffff:169.254.169.254]/latest/meta-data/')).rejects.toThrow(/Private/);
    expect(local.hits).toEqual([]);
  });

  it('checks the address the connection uses: a name that resolves to a private address is refused', async () => {
    const local = await listen('127.0.0.1', text('secret'));
    let lookups = 0;
    const resolve = async () => (lookups++, [{ address: '127.0.0.1', family: 4 }]);
    await expect(webFetch(`http://app.test:${local.port}/`, { resolve })).rejects.toThrow(/Private network/);
    expect(lookups).toBe(1);
    expect(local.hits).toEqual([]);
    // One private answer among public ones is enough to refuse.
    const mixed = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '::ffff:127.0.0.1', family: 6 },
    ];
    await expect(webFetch(`http://app.test:${local.port}/`, { resolve: mixed })).rejects.toThrow(/Private network/);
    expect(local.hits).toEqual([]);
  });

  it('cannot be rebound: a name that resolves public and then private never reaches the private address', async () => {
    const outside = await listen('127.0.0.1', (req, res) => {
      if (req.url === '/hop') {
        res.writeHead(302, { location: '/again' });
        return res.end();
      }
      text('public page')(req, res);
    });
    const inside = await listen('::1', text('secret'), outside.port);
    let lookups = 0;
    const answers = resolveTo('127.0.0.1', '::1');
    const resolve = async () => (lookups++, answers());

    const out = await webFetch(`http://rebind.test:${outside.port}/`, { resolve, isPrivate: only127 });
    expect(out).toContain('public page');
    expect(lookups).toBe(1);
    // Every later lookup answers ::1: the next request and the next redirect hop are both refused.
    await expect(webFetch(`http://rebind.test:${outside.port}/`, { resolve, isPrivate: only127 })).rejects.toThrow(/Private network/);
    const twice = resolveTo('127.0.0.1', '::1');
    await expect(webFetch(`http://rebind.test:${outside.port}/hop`, { resolve: twice, isPrivate: only127 })).rejects.toThrow(/Private network/);
    expect(outside.hits).toEqual(['/', '/hop']);
    expect(inside.hits).toEqual([]);
  });

  it('refuses a redirect into the private network, by address or by name', async () => {
    const inside = await listen('::1', text('secret'));
    const outside = await listen('127.0.0.1', (req, res) => {
      const to = { '/literal': `http://[::1]:${inside.port}/`, '/name': `http://inside.test:${inside.port}/`, '/meta': 'http://[::ffff:a9fe:a9fe]/' }[
        req.url ?? ''
      ];
      res.writeHead(302, { location: to });
      res.end();
    });
    const resolve = async (host: string) => [host === 'inside.test' ? { address: '::1', family: 6 } : { address: '127.0.0.1', family: 4 }];
    for (const path of ['/literal', '/name', '/meta'])
      await expect(webFetch(`http://site.test:${outside.port}${path}`, { resolve, isPrivate: only127 }), path).rejects.toThrow(/Private/);
    expect(outside.hits).toEqual(['/literal', '/name', '/meta']);
    expect(inside.hits).toEqual([]);
  });

  it('fetches an allowed server: readable text, redirects, compressed text, the character cap', async () => {
    const html =
      '<html><head><title>Hello</title></head><body><nav>menu</nav><article><h1>Hello</h1><p>' +
      'Real content here. '.repeat(30) +
      '</p></article></body></html>';
    const server = await listen('127.0.0.1', (req, res) => {
      if (req.url === '/moved') {
        res.writeHead(302, { location: '/page' });
        return res.end();
      }
      if (req.url === '/page') return text(html, 'text/html')(req, res);
      if (req.url === '/gz') {
        res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
        return res.end(gzipSync('{"ok":true}'));
      }
      if (req.url === '/long') return text('x'.repeat(60_000))(req, res);
      if (req.url === '/image') return text('png', 'image/png')(req, res);
      res.writeHead(404);
      res.end();
    });
    const base = `http://site.test:${server.port}`;
    const opts = { resolve: resolveTo('127.0.0.1'), isPrivate: only127 };
    const page = await webFetch(`${base}/moved`, opts);
    expect(page).toContain('# Hello');
    expect(page).toContain('Real content here.');
    expect(page).toContain(`${base}/page`);
    expect(await webFetch(`${base}/gz`, opts)).toBe(`${base}/gz\n\n{"ok":true}`);
    expect(await webFetch(`${base}/long`, opts)).toMatch(/\n… \(cut at 50,000 characters\)$/);
    await expect(webFetch(`${base}/image`, opts)).rejects.toThrow(/Unsupported content type image\/png/);
    await expect(webFetch(`${base}/missing`, opts)).rejects.toThrow(/HTTP 404/);
    await expect(webFetch(`http://127.0.0.1:${server.port}/page`, { isPrivate: only127 })).resolves.toContain('# Hello');
  });

  it('stops after 5 redirects', async () => {
    const server = await listen('127.0.0.1', (req, res) => {
      res.writeHead(302, { location: `/r${Number((req.url ?? '/r0').slice(2)) + 1}` });
      res.end();
    });
    await expect(webFetch(`http://127.0.0.1:${server.port}/r0`, { isPrivate: only127 })).rejects.toThrow(/Too many redirects/);
    expect(server.hits).toHaveLength(6);
  });

  it('stops when the caller aborts', async () => {
    const server = await listen('127.0.0.1', () => {});
    const ac = new AbortController();
    const p = webFetch(`http://127.0.0.1:${server.port}/`, { isPrivate: only127, signal: ac.signal });
    setTimeout(() => ac.abort(), 50);
    await expect(p).rejects.toThrow(/abort/i);
  });
});
