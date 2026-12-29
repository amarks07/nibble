/* Gives nibble's page the same storage, recipe reading and shopping list it has on claude.ai, from the server at home. */
(() => {
  const call = async (path, method, body, signal) => {
    const raw = body instanceof Blob;
    const r = await fetch(path, { method, signal, body: body && (raw ? body : JSON.stringify(body)), headers: body ? { 'content-type': raw ? body.type : 'application/json' } : {} })
      .catch((e) => { throw signal?.aborted ? { code: 'cancelled' } : { code: 'offline', message: 'No connection to nibble at home. Try again in a moment.' }; });
    const got = await r.json().catch(() => ({}));
    if (!r.ok) throw { code: got.code ?? 'server', message: got.error ?? 'nibble at home did not answer. Try again in a moment.' };
    return got;
  };
  const db = {
    doc: (path) => {
      const at = 'api/' + path.split('/').map(encodeURIComponent).join('/');
      return { set: (v) => call(at, 'PUT', v), update: (v) => call(at, 'PATCH', v), delete: () => call(at, 'DELETE') };
    },
    collection: (name) => ({
      onSnapshot(next) {
        let on = true;
        (async () => {
          for (let rev = 0; on;) {
            try {
              const got = await call(`api/${name}?rev=${rev}`, 'GET');
              if (got.rev !== rev) next({ metadata: { fromCache: false }, docs: got.docs.map((d) => ({ id: d.id, exists: true, data: () => d.data })) });
              rev = got.rev;
            } catch { rev = 0; await new Promise((go) => setTimeout(go, 3000)); }
          }
        })();
        return () => { on = false; };
      },
    }),
  };
  // the text reader wants plain grey dots, one byte each, large enough to tell small print apart
  async function grey(blob) {
    const i = await createImageBitmap(blob), area = i.width * i.height, k = area > 6e6 ? Math.sqrt(6e6 / area) : Math.max(1, Math.min(2, Math.sqrt(2.4e6 / area)));
    const w = Math.round(i.width * k), h = Math.round(i.height * k), c = Object.assign(document.createElement('canvas'), { width: w, height: h }), x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingQuality = 'high';
    x.drawImage(i, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h).data, out = new Uint8Array(w * h);
    for (let p = 0; p < out.length; p++) out[p] = d[p * 4] * 0.3 + d[p * 4 + 1] * 0.59 + d[p * 4 + 2] * 0.11;
    return new Blob([`P5\n${w} ${h}\n255\n`, out], { type: 'image/x-portable-graymap' });
  }
  async function photos(images, signal) {
    const pages = [];
    for (const b of images) pages.push(await call('api/page', 'POST', await grey(b), signal));
    return call('api/photo', 'POST', { pages }, signal);
  }
  const sample = {
    limits: async () => ({ webSearch: true, images: { maxCount: 10 } }),
    json: (_, o) => (o.images ? photos(o.images, o.signal) : o.url ? call('api/link', 'POST', { url: o.url }, o.signal) : call('api/text', 'POST', { text: o.text }, o.signal)),
  };
  const mcp = {
    listTools: async () => ({ servers: [] }),
    callTool: (_, __, { item }) => call('api/shopping', 'POST', { item }),
  };
  const assets = { upload: (blob) => call('api/photos', 'POST', blob) };
  const all = { db, sample, mcp, assets };
  window.nibbleHome = true;
  window.claude = { use: async (n) => all[n] ?? null };
})();
