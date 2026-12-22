/**
 * Criptografía Zero-Knowledge para Amigo Invisible
 *
 * - Token privado por participante: 32 bytes (256 bits) de entropía CSPRNG en Base64URL (43 caracteres).
 * - El servidor NUNCA almacena el token en texto plano ni el destinatario en texto plano.
 * - Índice en base de datos: token_hash = SHA-256("ai:lookup:v1:" + token).
 * - Clave de cifrado derivada exclusivamente del token: key = SHA-256("ai:enc:v1:" + token).
 * - Payload cifrado con AES-256-GCM (autenticado con tag de 128 bits e IV único de 96 bits).
 *
 * Además, provee modo "Sealed Capsule" opcional o complementario y utilidades
 * compatibles con Web Crypto API (tanto en Node.js >=20 como en Cloudflare Workers).
 */

'use strict';

const crypto = require('node:crypto');

/**
 * Codifica un Buffer o Uint8Array en Base64URL sin padding.
 * @param {Buffer | Uint8Array} bytes
 * @returns {string}
 */
function toBase64Url(bytes) {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/**
 * Decodifica una cadena Base64URL en Buffer.
 * @param {string} str
 * @returns {Buffer}
 */
function fromBase64Url(str) {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

/**
 * Genera un token aleatorio criptográficamente seguro de 256 bits (43 caracteres Base64URL).
 * Imposible de enumerar o adivinar (2^256 combinaciones).
 * @returns {string}
 */
function generateParticipantToken() {
  return toBase64Url(crypto.randomBytes(32));
}

/**
 * Genera un ID público aleatorio para el sorteo (128 bits en Base64URL).
 * @returns {string}
 */
function generateDrawId() {
  return toBase64Url(crypto.randomBytes(16));
}

/**
 * Valida formato estricto de un token de participante (evita inyecciones o consultas basura).
 * @param {unknown} token
 * @returns {boolean}
 */
function isValidTokenFormat(token) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{32,64}$/.test(token);
}

/**
 * Deriva el hash de búsqueda en base de datos a partir del token privado.
 * Dominio separado ("ai:lookup:v1:") respecto de la clave de cifrado.
 * @param {string} token
 * @returns {string} hex string (64 chars)
 */
function deriveLookupHash(token) {
  return crypto
    .createHash('sha256')
    .update('ai:lookup:v1:' + token, 'utf8')
    .digest('hex');
}

/**
 * Deriva la clave simétrica AES-256 de 32 bytes a partir del token privado.
 * Dominio separado ("ai:enc:v1:") para que conocer `token_hash` en DB jamás permita derivar la clave.
 * @param {string} token
 * @returns {Buffer}
 */
function deriveEncryptionKey(token) {
  return crypto
    .createHash('sha256')
    .update('ai:enc:v1:' + token, 'utf8')
    .digest();
}

/**
 * Cifra los datos privados de la asignación con AES-256-GCM usando una clave derivada del token.
 * Ni siquiera un volcado completo de la base de datos permite saber quién le regala a quién.
 *
 * @param {string} token
 * @param {{
 *   drawName: string,
 *   organizerName: string,
 *   giverName: string,
 *   receiverName: string,
 *   createdAt: number,
 *   expiresAt: number
 * }} payload
 * @returns {{ tokenHash: string, ciphertext: string, iv: string }}
 */
function encryptAssignment(token, payload) {
  const tokenHash = deriveLookupHash(token);
  const key = deriveEncryptionKey(token);
  const iv = crypto.randomBytes(12); // 96-bit IV recomendado por NIST para AES-GCM

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(tokenHash, 'utf8'));

  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag(); // 16 bytes

  // Empaquetamos ciphertext + authTag juntos (igual que WebCrypto AES-GCM)
  const combined = Buffer.concat([encrypted, authTag]);

  return {
    tokenHash,
    ciphertext: toBase64Url(combined),
    iv: toBase64Url(iv)
  };
}

/**
 * Descifra una asignación usando el token privado presentado por el participante.
 *
 * @param {string} token
 * @param {{ tokenHash: string, ciphertext: string, iv: string }} record
 * @returns {{
 *   drawName: string,
 *   organizerName: string,
 *   giverName: string,
 *   receiverName: string,
 *   createdAt: number,
 *   expiresAt: number
 * } | null}
 */
function decryptAssignment(token, record) {
  try {
    const expectedHash = deriveLookupHash(token);
    if (record.tokenHash !== expectedHash) {
      return null;
    }

    const key = deriveEncryptionKey(token);
    const iv = fromBase64Url(record.iv);
    const combined = fromBase64Url(record.ciphertext);

    if (iv.length !== 12 || combined.length <= 16) {
      return null;
    }

    const encrypted = combined.subarray(0, combined.length - 16);
    const authTag = combined.subarray(combined.length - 16);

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(expectedHash, 'utf8'));
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return JSON.parse(decrypted.toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * Genera una cápsula sellada autenticada con clave maestra del servidor (AES-256-GCM)
 * que puede acompañar al enlace en el fragmento `#...` (que NUNCA se envía en previews de bots
 * como WhatsApp y permite resiliencia 100% incluso ante reinicios efímeros sin disco).
 *
 * IMPORTANTE DE ANONIMATO:
 * Si el organizador recibe los enlaces para enviarlos por WhatsApp, NINGÚN dato del enlace
 * puede revelar quién regala a quién aunque el organizador inspeccione la URL o el código fuente.
 * Al cifrar la cápsula con una clave aleatoria de 256 bits exclusiva del servidor (SERVER_SEAL_KEY),
 * la cápsula es criptográficamente indescifrable para el organizador (AES-256-GCM semánticamente seguro):
 * - Sin la clave privada del servidor, es ruido aleatorio indistinguible.
 * - El endpoint `/api/reveal` exige además el `token` individual y devuelve exclusivamente esa tarjeta.
 * - Y si el contenedor de Render se reinicia tras semanas de inactividad, la clave derivada o persistida
 *   permite restaurar y verificar el registro en SQLite sin perder jamás ningún sorteo.
 */
function deriveServerSealKey(secretSeed) {
  return crypto
    .createHash('sha256')
    .update('ai:server-seal:v1:' + secretSeed, 'utf8')
    .digest();
}

/**
 * Cifra un respaldo sellado por el servidor vinculado criptográficamente al tokenHash (AAD).
 * Nadie fuera del servidor puede leerlo, modificarlo ni intercambiarlo entre tokens.
 *
 * @param {Buffer} serverKey - 32 bytes
 * @param {string} tokenHash
 * @param {object} encryptedRecord - { ciphertext, iv, expiresAt }
 * @returns {string} Base64URL capsule
 */
function sealServerBackup(serverKey, tokenHash, encryptedRecord) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', serverKey, iv);
  cipher.setAAD(Buffer.from('seal:' + tokenHash, 'utf8'));

  const payload = Buffer.from(
    JSON.stringify({
      c: encryptedRecord.ciphertext,
      i: encryptedRecord.iv,
      e: encryptedRecord.expiresAt
    }),
    'utf8'
  );

  const enc = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();
  return toBase64Url(Buffer.concat([iv, enc, tag]));
}

/**
 * Abre un respaldo sellado por el servidor verificando autenticidad e integridad contra tokenHash.
 * Incluso tras abrir el sello del servidor, adentro solo está el registro doblemente cifrado con el token.
 *
 * @param {Buffer} serverKey
 * @param {string} tokenHash
 * @param {string} sealStr
 * @returns {{ tokenHash: string, ciphertext: string, iv: string, expiresAt: number } | null}
 */
function unsealServerBackup(serverKey, tokenHash, sealStr) {
  try {
    if (typeof sealStr !== 'string' || sealStr.length < 32 || sealStr.length > 4096) {
      return null;
    }
    const raw = fromBase64Url(sealStr);
    if (raw.length <= 28) return null; // 12 IV + >=1 data + 16 tag

    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(raw.length - 16);
    const enc = raw.subarray(12, raw.length - 16);

    const decipher = crypto.createDecipheriv('aes-256-gcm', serverKey, iv);
    decipher.setAAD(Buffer.from('seal:' + tokenHash, 'utf8'));
    decipher.setAuthTag(tag);

    const json = JSON.parse(Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8'));
    if (!json || typeof json.c !== 'string' || typeof json.i !== 'string' || typeof json.e !== 'number') {
      return null;
    }

    return {
      tokenHash,
      ciphertext: json.c,
      iv: json.i,
      expiresAt: json.e
    };
  } catch {
    return null;
  }
}

module.exports = {
  toBase64Url,
  fromBase64Url,
  generateParticipantToken,
  generateDrawId,
  isValidTokenFormat,
  deriveLookupHash,
  deriveEncryptionKey,
  encryptAssignment,
  decryptAssignment,
  deriveServerSealKey,
  sealServerBackup,
  unsealServerBackup
};
