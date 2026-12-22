/**
 * Adaptador Serverless para Cloudflare Workers + Static Assets (+ D1 opcional)
 *
 * Comparte exactamente el mismo frontend (`./public`), algoritmo matemático y protocolo
 * de anonimato que `src/server.js`, usando Web Crypto API nativa de Cloudflare Workers.
 * - 100.000 requests dinámicos por día gratis, requests estáticos ilimitados, 0 ms cold start, sin suspensión.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

function toBase64Url(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(str) {
  const norm = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (norm.length % 4)) % 4;
  const bin = atob(norm + '='.repeat(pad));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toHex(bytes) {
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function secureRandomInt(maxExclusive) {
  if (maxExclusive <= 1) return 0;
  const range = 0x100000000;
  const limit = range - (range % maxExclusive);
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % maxExclusive;
  }
}

function secureShuffle(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = secureRandomInt(i + 1);
    const t = copy[i];
    copy[i] = copy[j];
    copy[j] = t;
  }
  return copy;
}

function tryAugment(u, allowed, matchR2G, matchG2R, visited) {
  for (const v of allowed[u]) {
    if (visited[v]) continue;
    visited[v] = true;
    if (matchR2G[v] === -1 || tryAugment(matchR2G[v], allowed, matchR2G, matchG2R, visited)) {
      matchR2G[v] = u;
      matchG2R[u] = v;
      return true;
    }
  }
  return false;
}

function generateAssignments(participants, exclusions = []) {
  if (!Array.isArray(participants) || participants.length < 3) {
    return { ok: false, error: 'Se necesitan al menos 3 participantes.' };
  }
  if (participants.length > 200) {
    return { ok: false, error: 'Máximo 200 participantes.' };
  }
  const n = participants.length;
  const idToIndex = new Map();
  const names = new Set();

  for (let i = 0; i < n; i++) {
    const p = participants[i];
    if (!p?.id || !p?.name?.trim()) return { ok: false, error: 'Nombres inválidos.' };
    const low = p.name.trim().toLowerCase();
    if (names.has(low)) return { ok: false, error: `El nombre "${p.name.trim()}" está repetido.` };
    names.add(low);
    idToIndex.set(p.id, i);
  }

  const forbidden = Array.from({ length: n }, (_, i) => {
    const r = new Array(n).fill(false);
    r[i] = true;
    return r;
  });

  for (const ex of exclusions) {
    const u = idToIndex.get(ex?.fromId);
    const v = idToIndex.get(ex?.toId);
    if (u !== undefined && v !== undefined && u !== v) {
      forbidden[u][v] = true;
      if (ex.bidirectional !== false) forbidden[v][u] = true;
    }
  }

  const allowed = Array.from({ length: n }, (_, u) => {
    const opts = [];
    for (let v = 0; v < n; v++) if (!forbidden[u][v]) opts.push(v);
    return secureShuffle(opts);
  });

  const matchR2G = new Array(n).fill(-1);
  const matchG2R = new Array(n).fill(-1);
  for (const u of secureShuffle(Array.from({ length: n }, (_, i) => i))) {
    if (!tryAugment(u, allowed, matchR2G, matchG2R, new Array(n).fill(false))) {
      return {
        ok: false,
        error: 'No existe combinación válida con las exclusiones configuradas.'
      };
    }
  }

  return {
    ok: true,
    assignments: matchG2R.map((v, u) => ({
      giverId: participants[u].id,
      receiverId: participants[v].id
    }))
  };
}

async function sha256Bytes(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function aesGcmEncrypt(rawKey32, aadText, plainObj) {
  const key = await crypto.subtle.importKey('raw', rawKey32, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(aadText) },
    key,
    enc.encode(JSON.stringify(plainObj))
  );
  return { iv: toBase64Url(iv), ciphertext: toBase64Url(ct) };
}

async function aesGcmDecrypt(rawKey32, aadText, ivB64, ctB64) {
  const key = await crypto.subtle.importKey('raw', rawKey32, 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64Url(ivB64), additionalData: enc.encode(aadText) },
    key,
    fromBase64Url(ctB64)
  );
  return JSON.parse(dec.decode(plain));
}

function jsonResp(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, private',
      'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const sealSeed = env.SERVER_SEAL_SECRET || 'cf-default-override-in-secrets-v1';
    const serverKey = await sha256Bytes('ai:server-seal:v1:' + sealSeed);

    if (url.pathname === '/api/health' && method === 'GET') {
      return jsonResp(200, { ok: true, status: 'healthy', runtime: 'cloudflare-workers' });
    }

    if (url.pathname === '/robots.txt' && method === 'GET') {
      return new Response('User-agent: *\nDisallow: /s/\nDisallow: /api/\n', {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }

    if (url.pathname === '/api/draws' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const drawName = String(body.name || 'Amigo Invisible Navidad 🎄').trim().slice(0, 80);
      const organizerName = String(body.organizerName || '').trim().slice(0, 50);
      const expDays = Math.min(365, Math.max(7, Math.round(Number(body.expirationDays) || 60)));

      const cleanParticipants = Array.isArray(body.participants)
        ? body.participants.map((p, i) => ({
            id: String(p?.id || `p_${i}`).trim().slice(0, 40),
            name: String(p?.name || '').trim().slice(0, 50)
          }))
        : [];
      const cleanExclusions = Array.isArray(body.exclusions) ? body.exclusions : [];

      const res = generateAssignments(cleanParticipants, cleanExclusions);
      if (!res.ok) return jsonResp(422, { ok: false, error: res.error });

      const now = Date.now();
      const expiresAt = now + expDays * 86400 * 1000;
      const drawId = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
      const byId = new Map(cleanParticipants.map((p) => [p.id, p]));
      const links = [];

      if (env.DB) {
        await env.DB.prepare(
          'INSERT INTO draws (id, name, organizer_name, participant_count, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
          .bind(drawId, drawName, organizerName, cleanParticipants.length, now, expiresAt)
          .run();
      }

      for (const pair of res.assignments) {
        const giver = byId.get(pair.giverId);
        const receiver = byId.get(pair.receiverId);
        const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
        const tokenHash = toHex(await sha256Bytes('ai:lookup:v1:' + token));
        const tokenKey = await sha256Bytes('ai:enc:v1:' + token);

        const encRec = await aesGcmEncrypt(tokenKey, tokenHash, {
          drawName,
          organizerName,
          giverName: giver.name,
          receiverName: receiver.name,
          createdAt: now,
          expiresAt
        });

        if (env.DB) {
          await env.DB.prepare(
            'INSERT INTO assignments (token_hash, draw_id, ciphertext, iv, expires_at) VALUES (?, ?, ?, ?, ?)'
          )
            .bind(tokenHash, drawId, encRec.ciphertext, encRec.iv, expiresAt)
            .run();
        }

        const sealed = await aesGcmEncrypt(serverKey, 'seal:' + tokenHash, {
          c: encRec.ciphertext,
          i: encRec.iv,
          e: expiresAt
        });
        const sealBytes = new Uint8Array([
          ...fromBase64Url(sealed.iv),
          ...fromBase64Url(sealed.ciphertext)
        ]);

        links.push({
          participantId: giver.id,
          token,
          seal: toBase64Url(sealBytes)
        });
      }

      return jsonResp(201, {
        ok: true,
        draw: {
          id: drawId,
          name: drawName,
          organizerName,
          participantCount: cleanParticipants.length,
          createdAt: now,
          expiresAt,
          expirationDays: expDays
        },
        links
      });
    }

    if (url.pathname === '/api/reveal' && method === 'POST') {
      if (request.headers.get('x-reveal-action') !== '1') {
        return jsonResp(400, { ok: false, error: 'Solicitud inválida.' });
      }
      const body = await request.json().catch(() => ({}));
      const token = String(body.token || '').trim();
      const seal = String(body.seal || '').trim();
      if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) {
        return jsonResp(404, { ok: false, error: 'Enlace inválido.' });
      }

      const now = Date.now();
      const tokenHash = toHex(await sha256Bytes('ai:lookup:v1:' + token));
      let rec = null;

      if (env.DB) {
        const row = await env.DB.prepare(
          'SELECT ciphertext, iv, expires_at FROM assignments WHERE token_hash = ?'
        )
          .bind(tokenHash)
          .first();
        if (row && row.expires_at > now) {
          rec = { ciphertext: row.ciphertext, iv: row.iv, expiresAt: row.expires_at };
        }
      }

      if (!rec && seal) {
        try {
          const raw = fromBase64Url(seal);
          const ivB64 = toBase64Url(raw.subarray(0, 12));
          const ctB64 = toBase64Url(raw.subarray(12));
          const unsealed = await aesGcmDecrypt(serverKey, 'seal:' + tokenHash, ivB64, ctB64);
          if (unsealed && unsealed.e > now) {
            rec = { ciphertext: unsealed.c, iv: unsealed.i, expiresAt: unsealed.e };
          }
        } catch {
          rec = null;
        }
      }

      if (!rec) return jsonResp(404, { ok: false, error: 'El enlace no existe o ya venció.' });

      try {
        const tokenKey = await sha256Bytes('ai:enc:v1:' + token);
        const plain = await aesGcmDecrypt(tokenKey, tokenHash, rec.iv, rec.ciphertext);
        return jsonResp(200, {
          ok: true,
          assignment: {
            drawName: plain.drawName,
            organizerName: plain.organizerName,
            giverName: plain.giverName,
            receiverName: plain.receiverName,
            expiresAt: plain.expiresAt
          }
        });
      } catch {
        return jsonResp(404, { ok: false, error: 'No se pudo descifrar el sobre.' });
      }
    }

    if ((method === 'GET' || method === 'HEAD') && url.pathname.startsWith('/s/')) {
      const assetReq = new Request(new URL('/reveal.html', request.url), request);
      const resp = await env.ASSETS.fetch(assetReq);
      const headers = new Headers(resp.headers);
      headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
      headers.set('Cache-Control', 'no-store');
      return new Response(resp.body, { status: resp.status, headers });
    }

    return env.ASSETS.fetch(request);
  }
};
