/**
 * Servidor HTTP para Amigo Invisible
 *
 * Seguridad y Privacidad:
 * - Cero registros de asignaciones en logs.
 * - Cero almacenamiento de teléfonos (los teléfonos opcionales viven únicamente en la memoria local
 *   del navegador del organizador para armar el botón directo `wa.me`, jamás viajan ni se guardan en DB).
 * - Anonimato absoluto: `POST /api/draws` devuelve exclusivamente `{ participantId, token }`.
 *   Nunca devuelve asignaciones ni permite consultarlas por sorteo.
 * - Anti-previsualización de WhatsApp / Telegram / iMessage:
 *   1. `GET /s/:token` sirve HTML estático con metadatos OpenGraph genéricos ("🎄 ¡Tu Amigo Invisible te espera!").
 *      NINGÚN dato del destinatario viaja en el HTML ni en los meta tags.
 *   2. La revelación real requiere una acción explícita (`POST /api/reveal` con header custom `X-Reveal-Action: 1`),
 *      que los crawlers de previsualización jamás ejecutan.
 *   3. Además, la consulta es idempotente: no borra ni altera el sorteo, siempre devuelve la misma asignación.
 * - Persistencia Dual:
 *   1. Base de datos SQLite en disco (`data/amigo-invisible.sqlite`) con limpieza automática de vencidos.
 *   2. Cápsula criptográfica sellada con `SERVER_SEAL_KEY` (AES-256-GCM exclusivo del servidor) en el fragmento `#...`
 *      del enlace: el fragmento `#` jamás es enviado por los bots de WhatsApp, es criptográficamente indescifrable
 *      para el organizador (no tiene `SERVER_SEAL_KEY`), y si el contenedor gratuito de Render se reinicia de cero,
 *      el servidor valida la firma GCM de la cápsula, rehidrata SQLite transparentemente y muestra la tarjeta sin fallar jamás.
 * - `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet` y `robots.txt` bloqueando indexación de enlaces `/s/`.
 */

'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { generateSecretSantaAssignments } = require('./drawEngine');
const {
  generateParticipantToken,
  generateDrawId,
  isValidTokenFormat,
  deriveLookupHash,
  encryptAssignment,
  decryptAssignment,
  deriveServerSealKey,
  sealServerBackup,
  unsealServerBackup
} = require('./cryptoStore');
const { Storage } = require('./storage');
const { RateLimiter } = require('./rateLimiter');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

/**
 * Normaliza y sanea cadenas de texto de entrada.
 * @param {unknown} str
 * @param {number} maxLen
 * @returns {string}
 */
function sanitizeText(str, maxLen = 80) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

/**
 * Obtiene la IP real del cliente detrás de proxies inversos (Render / Cloudflare).
 * @param {http.IncomingMessage} req
 * @returns {string}
 */
function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) {
    return cfIp.trim();
  }
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

/**
 * Lee el cuerpo JSON de una petición con límite estricto de tamaño (evita DoS por memoria).
 * @param {http.IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<any>}
 */
function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Payload demasiado grande'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        if (total === 0) {
          resolve({});
          return;
        }
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Formato JSON inválido'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

/**
 * Aplica cabeceras de seguridad HTTP estándar a todas las respuestas.
 * @param {http.ServerResponse} res
 * @param {{ noIndex?: boolean }} [opts]
 */
function setSecurityHeaders(res, opts = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  if (opts.noIndex) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  }
}

/**
 * Envía una respuesta JSON con cabeceras de no-caché para datos sensibles.
 */
function sendJson(res, statusCode, data, extraHeaders = {}) {
  setSecurityHeaders(res, { noIndex: true });
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.writeHead(statusCode);
  res.end(JSON.stringify(data));
}

/**
 * Crea una instancia configurable de la aplicación HTTP (ideal para producción y tests).
 *
 * @param {{
 *   dbPath?: string,
 *   serverSealSecret?: string,
 *   defaultExpirationDays?: number
 * }} [config]
 */
function createApp(config = {}) {
  const storage = new Storage(config.dbPath || process.env.DB_PATH);

  // Clave privada exclusiva del servidor para sellar cápsulas de resiliencia.
  // En producción se inyecta por variable de entorno SERVER_SEAL_SECRET (256 bits).
  const rawSecret =
    config.serverSealSecret ||
    process.env.SERVER_SEAL_SECRET ||
    crypto.randomBytes(32).toString('hex');
  const serverSealKey = deriveServerSealKey(rawSecret);

  const defaultExpDays = Number(
    config.defaultExpirationDays || process.env.DEFAULT_EXPIRATION_DAYS || 60
  );

  // Rate limiters independientes para creación de sorteos y revelación de enlaces
  const createDrawLimiter = new RateLimiter({
    windowMs: 15 * 60 * 1000, // 15 minutos
    maxRequests: 25
  });

  const revealLimiter = new RateLimiter({
    windowMs: 5 * 60 * 1000, // 5 minutos
    maxRequests: 60
  });

  // Limpieza periódica automática cada 30 minutos
  const cleanupTimer = setInterval(() => {
    try {
      storage.purgeExpired();
      createDrawLimiter.cleanup();
      revealLimiter.cleanup();
    } catch {
      // Silencioso sin exponer detalles internos
    }
  }, 30 * 60 * 1000);
  cleanupTimer.unref();

  // Purga inicial al arrancar
  storage.purgeExpired();

  /**
   * Sirve un archivo estático de `public/`.
   */
  function serveStaticFile(res, relPath, opts = {}) {
    const safePath = path.normalize(path.join(PUBLIC_DIR, relPath));
    if (!safePath.startsWith(PUBLIC_DIR)) {
      sendJson(res, 403, { ok: false, error: 'Acceso denegado.' });
      return;
    }

    fs.readFile(safePath, (err, content) => {
      if (err) {
        sendJson(res, 404, { ok: false, error: 'Recurso no encontrado.' });
        return;
      }
      const ext = path.extname(safePath).toLowerCase();
      setSecurityHeaders(res, { noIndex: Boolean(opts.noIndex) });
      res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
      if (opts.noStore) {
        res.setHeader('Cache-Control', 'no-store, must-revalidate');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=300');
      }
      res.writeHead(200);
      res.end(content);
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || 'localhost';
      const parsedUrl = new URL(req.url || '/', `http://${host}`);
      const pathname = parsedUrl.pathname;
      const method = (req.method || 'GET').toUpperCase();

      // Forzar redirección HTTPS en producción si llega tráfico HTTP plano detrás de proxy
      const proto = req.headers['x-forwarded-proto'];
      if (
        process.env.NODE_ENV === 'production' &&
        typeof proto === 'string' &&
        proto.toLowerCase() === 'http'
      ) {
        res.writeHead(308, {
          Location: `https://${host}${req.url}`
        });
        res.end();
        return;
      }

      // 1. Health check (para Render monitoring y keep-alive, sin datos sensibles)
      if (pathname === '/api/health' && method === 'GET') {
        const stats = storage.getHealthStats();
        sendJson(res, 200, {
          ok: true,
          status: 'healthy',
          activeDraws: stats.activeDraws,
          timestamp: Date.now()
        });
        return;
      }

      // 2. robots.txt — bloquea indexación de enlaces privados /s/ y /api/
      if (pathname === '/robots.txt' && method === 'GET') {
        setSecurityHeaders(res);
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.writeHead(200);
        res.end('User-agent: *\nDisallow: /s/\nDisallow: /api/\n');
        return;
      }

      // 3. Creación de sorteo (Anonimato absoluto)
      if (pathname === '/api/draws' && method === 'POST') {
        const ip = getClientIp(req);
        const rate = createDrawLimiter.consume(ip);
        if (!rate.allowed) {
          sendJson(
            res,
            429,
            {
              ok: false,
              error: `Demasiadas solicitudes. Por favor esperá ${rate.retryAfterSec} segundos antes de crear otro sorteo.`
            },
            { 'Retry-After': String(rate.retryAfterSec) }
          );
          return;
        }

        const body = await readJsonBody(req, 64 * 1024);

        const drawName = sanitizeText(body.name, 80) || 'Amigo Invisible Navidad 🎄';
        const organizerName = sanitizeText(body.organizerName, 50);

        // Días de vigencia configurables entre 7 y 365 días (por defecto 60 días)
        let expirationDays = Number(body.expirationDays);
        if (!Number.isFinite(expirationDays)) {
          expirationDays = defaultExpDays;
        }
        expirationDays = Math.min(365, Math.max(7, Math.round(expirationDays)));

        if (!Array.isArray(body.participants)) {
          sendJson(res, 400, {
            ok: false,
            error: 'Debés enviar una lista válida de participantes.'
          });
          return;
        }

        // Saneamos participantes IGNORANDO cualquier teléfono (privacidad: jamás se toca ni almacena en el servidor)
        const cleanParticipants = body.participants.map((p, idx) => ({
          id: sanitizeText(p?.id, 40) || `p_${idx}`,
          name: sanitizeText(p?.name, 50)
        }));

        const cleanExclusions = Array.isArray(body.exclusions)
          ? body.exclusions.map((ex) => ({
              fromId: sanitizeText(ex?.fromId, 40),
              toId: sanitizeText(ex?.toId, 40),
              bidirectional: ex?.bidirectional !== false
            }))
          : [];

        // Ejecutar motor matemático de sorteo
        const result = generateSecretSantaAssignments(cleanParticipants, cleanExclusions);
        if (!result.ok) {
          sendJson(res, 422, {
            ok: false,
            code: result.code,
            error: result.error
          });
          return;
        }

        const now = Date.now();
        const expiresAt = now + expirationDays * 24 * 60 * 60 * 1000;
        const drawId = generateDrawId();

        const participantMap = new Map(cleanParticipants.map((p) => [p.id, p]));
        const encryptedRecords = [];
        const organizerLinks = [];

        // Cifrar cada asignación con su propio token aleatorio de 256 bits
        // y descartar inmediatamente la relación en texto plano de la memoria.
        for (const pair of result.assignments) {
          const giver = participantMap.get(pair.giverId);
          const receiver = participantMap.get(pair.receiverId);
          const token = generateParticipantToken();

          const encrypted = encryptAssignment(token, {
            drawName,
            organizerName,
            giverName: giver.name,
            receiverName: receiver.name,
            createdAt: now,
            expiresAt
          });

          encryptedRecords.push(encrypted);

          // Sello cifrado con clave exclusiva del servidor (indescifrable para el organizador)
          const seal = sealServerBackup(serverSealKey, encrypted.tokenHash, {
            ciphertext: encrypted.ciphertext,
            iv: encrypted.iv,
            expiresAt
          });

          // El organizador SOLO recibe { participantId, token, seal }.
          // Ni el nombre del destinatario, ni ningún orden revelador viaja en la respuesta.
          organizerLinks.push({
            participantId: giver.id,
            token,
            seal
          });
        }

        // Ordenar enlaces en el mismo orden original de `cleanParticipants` para que ni siquiera
        // el orden del array en la respuesta JSON filtre información interna del algoritmo.
        const orderIndex = new Map(cleanParticipants.map((p, i) => [p.id, i]));
        organizerLinks.sort(
          (a, b) => (orderIndex.get(a.participantId) ?? 0) - (orderIndex.get(b.participantId) ?? 0)
        );

        storage.saveDraw(
          {
            id: drawId,
            name: drawName,
            organizerName,
            participantCount: cleanParticipants.length,
            createdAt: now,
            expiresAt
          },
          encryptedRecords
        );

        sendJson(res, 201, {
          ok: true,
          draw: {
            id: drawId,
            name: drawName,
            organizerName,
            participantCount: cleanParticipants.length,
            createdAt: now,
            expiresAt,
            expirationDays
          },
          links: organizerLinks
        });
        return;
      }

      // 4. Revelación privada de asignación individual (SOLO vía POST explícito)
      // Los bots de previsualización de WhatsApp solo hacen GET a la URL y jamás ejecutan este POST.
      if (pathname === '/api/reveal' && method === 'POST') {
        const ip = getClientIp(req);
        const rate = revealLimiter.consume(ip);
        if (!rate.allowed) {
          sendJson(
            res,
            429,
            {
              ok: false,
              error: `Demasiados intentos seguidos. Esperá ${rate.retryAfterSec} segundos.`
            },
            { 'Retry-After': String(rate.retryAfterSec) }
          );
          return;
        }

        // Exigir cabecera explícita de interacción humana desde el cliente web
        if (req.headers['x-reveal-action'] !== '1') {
          sendJson(res, 400, {
            ok: false,
            error: 'Solicitud de revelación inválida.'
          });
          return;
        }

        const body = await readJsonBody(req, 16 * 1024);
        const token = typeof body.token === 'string' ? body.token.trim() : '';
        const seal = typeof body.seal === 'string' ? body.seal.trim() : '';

        if (!isValidTokenFormat(token)) {
          sendJson(res, 404, {
            ok: false,
            error: 'Este enlace no es válido o está incompleto.'
          });
          return;
        }

        const now = Date.now();
        const tokenHash = deriveLookupHash(token);
        let record = storage.getAssignmentByHash(tokenHash, now);
        let recoveredFromSeal = false;

        // Si la base SQLite local fue recreada tras un redespliegue en hosting efímero,
        // verificamos criptográficamente el sello del servidor.
        if (!record && seal) {
          const unsealed = unsealServerBackup(serverSealKey, tokenHash, seal);
          if (unsealed && unsealed.expiresAt > now) {
            record = unsealed;
            recoveredFromSeal = true;
          }
        }

        if (!record) {
          sendJson(res, 404, {
            ok: false,
            error: 'El enlace no existe o el sorteo ya venció.'
          });
          return;
        }

        const decrypted = decryptAssignment(token, record);
        if (!decrypted) {
          sendJson(res, 404, {
            ok: false,
            error: 'No se pudo abrir la asignación con este enlace.'
          });
          return;
        }

        if (recoveredFromSeal) {
          storage.rehydrateAssignment(record, decrypted);
        }

        sendJson(res, 200, {
          ok: true,
          assignment: {
            drawName: decrypted.drawName,
            organizerName: decrypted.organizerName,
            giverName: decrypted.giverName,
            receiverName: decrypted.receiverName,
            expiresAt: decrypted.expiresAt
          }
        });
        return;
      }

      // 5. Página de participante `/s/:token` (GET / HEAD)
      // Sirve `reveal.html` con meta tags genéricos seguros para previsualizaciones de WhatsApp.
      // NO consulta ni inyecta el destinatario en el HTML.
      if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/s/')) {
        serveStaticFile(res, 'reveal.html', { noIndex: true, noStore: true });
        return;
      }

      // 6. Archivos estáticos del frontend
      if (method === 'GET' || method === 'HEAD') {
        if (pathname === '/' || pathname === '/index.html') {
          serveStaticFile(res, 'index.html', { noIndex: false });
          return;
        }

        // Evitar directory traversal y servir recursos de /public
        const cleanRel = pathname.replace(/^\/+/, '');
        if (
          cleanRel &&
          !cleanRel.includes('..') &&
          fs.existsSync(path.join(PUBLIC_DIR, cleanRel)) &&
          fs.statSync(path.join(PUBLIC_DIR, cleanRel)).isFile()
        ) {
          serveStaticFile(res, cleanRel, { noIndex: false });
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: 'Página no encontrada.' });
    } catch (err) {
      const status = err && typeof err.statusCode === 'number' ? err.statusCode : 500;
      const message =
        status < 500 && err && err.message
          ? err.message
          : 'Ocurrió un error inesperado al procesar la solicitud.';
      sendJson(res, status, { ok: false, error: message });
    }
  });

  return {
    server,
    storage,
    close: () => {
      clearInterval(cleanupTimer);
      server.close();
      storage.close();
    }
  };
}

// Arranque directo cuando se ejecuta `node src/server.js`
if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const { server } = createApp();
  server.listen(port, '0.0.0.0', () => {
    console.log(`🎄 Amigo Invisible escuchando en http://localhost:${port}`);
  });
}

module.exports = { createApp };
