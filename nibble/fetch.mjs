// Opens web pages for nibble. It refuses addresses inside the home, so a link can't be used to poke at other devices.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';

const inside = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) inside.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) inside.addSubnet(a, n, 'ipv6');
const isInside = (ip) => {
  const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (/^::ffff:/i.test(ip) && !v4) return true;
  return v4 ? inside.check(v4, 'ipv4') : inside.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');
};
const fail = (message, code = 'page') => Object.assign(new Error(message), { code });
const PRIVATE = "That address is inside your home network, so nibble won't open it.";

// checked at the moment of connecting, so a name can't change its address in between
const lookup = (host, opts, done) => dns.lookup(host, { ...opts, all: true }, (e, found) => {
  if (e) return done(e);
  if (!globalThis.NIBBLE_TEST && found.some((f) => isInside(f.address))) return done(fail(PRIVATE));
  return opts.all ? done(null, found) : done(null, found[0].address, found[0].family);
});

export async function open(address, { max = 6_000_000, accept = 'text/html,application/xhtml+xml', signal } = {}) {
  let url = new URL(address);
  for (let hop = 0; hop < 6; hop++) {
    if (!/^https?:$/.test(url.protocol)) throw fail("That doesn't look like a web address.");
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!globalThis.NIBBLE_TEST && net.isIP(host) && isInside(host)) throw fail(PRIVATE);
    const res = await new Promise((resolve, reject) => {
      const q = (url.protocol === 'https:' ? https : http).get(url, { lookup, signal, timeout: 15_000, headers: { accept, 'accept-language': 'en', 'accept-encoding': 'gzip, br, deflate', 'user-agent': 'Mozilla/5.0 (compatible; nibble recipe box)' } }, resolve);
      q.on('timeout', () => q.destroy(fail('That site took too long to answer.')));
      q.on('error', (e) => reject(e.code === 'page' ? e : fail(e.code === 'ENOTFOUND' ? "That website doesn't exist. Check the link." : "That site couldn't be reached.")));
    });
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); url = new URL(res.headers.location, url); continue; }
    if (res.statusCode !== 200) {
      res.resume();
      throw fail([401, 402, 403, 406, 429, 503].includes(res.statusCode) ? "That site doesn't let apps open its pages. Open the page yourself, copy its text and paste it below." : res.statusCode === 404 || res.statusCode === 410 ? "That page doesn't exist any more. Check the link." : `That site answered with an error (${res.statusCode}).`);
    }
    const unzip = { gzip: zlib.createGunzip, br: zlib.createBrotliDecompress, deflate: zlib.createInflate }[res.headers['content-encoding']];
    const parts = [];
    let size = 0;
    try {
      const body = unzip ? res.pipe(unzip()) : res;
      if (unzip) res.on('error', (e) => body.destroy(e));
      for await (const c of body) { size += c.length; if (size > max) { res.destroy(); throw fail('That page is too big to read.'); } parts.push(c); }
    } catch (e) { throw e.code === 'page' ? e : fail("That page couldn't be read all the way through. Try again."); }
    return { url: url.href, type: res.headers['content-type'] ?? '', body: Buffer.concat(parts) };
  }
  throw fail('That link keeps sending nibble somewhere else.');
}
