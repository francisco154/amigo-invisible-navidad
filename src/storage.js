/**
 * Capa de Persistencia SQLite (usa `node:sqlite` nativo de Node.js 22+)
 *
 * - Cero dependencias nativas externas que rompan compilación en Windows o Linux (Render).
 * - Modo WAL activado para lecturas/escrituras concurrentes rápidas.
 * - Limpieza automática periódica de sorteos vencidos (`expires_at < now`).
 * - Almacena únicamente hashes SHA-256 de tokens y blobs cifrados AES-256-GCM.
 * - NUNCA almacena números de teléfono ni asignaciones en texto plano.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

class Storage {
  /**
   * @param {string} [dbFilePath] - Ruta al archivo SQLite o ':memory:' para tests.
   */
  constructor(dbFilePath) {
    this.dbFilePath = dbFilePath || path.join(process.cwd(), 'data', 'amigo-invisible.sqlite');

    if (this.dbFilePath !== ':memory:') {
      const dir = path.dirname(this.dbFilePath);
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new DatabaseSync(this.dbFilePath);
    this._init();
  }

  _init() {
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA synchronous = NORMAL;');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS draws (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        organizer_name TEXT NOT NULL DEFAULT '',
        participant_count INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assignments (
        token_hash TEXT PRIMARY KEY,
        draw_id TEXT NOT NULL,
        ciphertext TEXT NOT NULL,
        iv TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        FOREIGN KEY (draw_id) REFERENCES draws(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_draws_expires ON draws(expires_at);
      CREATE INDEX IF NOT EXISTS idx_assignments_expires ON assignments(expires_at);
      CREATE INDEX IF NOT EXISTS idx_assignments_draw ON assignments(draw_id);
    `);

    this.stmtInsertDraw = this.db.prepare(`
      INSERT INTO draws (id, name, organizer_name, participant_count, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    this.stmtInsertAssignment = this.db.prepare(`
      INSERT OR REPLACE INTO assignments (token_hash, draw_id, ciphertext, iv, expires_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    this.stmtEnsureRecoveredDraw = this.db.prepare(`
      INSERT OR IGNORE INTO draws (id, name, organizer_name, participant_count, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    this.stmtGetAssignment = this.db.prepare(`
      SELECT token_hash, draw_id, ciphertext, iv, expires_at
      FROM assignments
      WHERE token_hash = ?
    `);

    this.stmtDeleteExpiredAssignments = this.db.prepare(`
      DELETE FROM assignments WHERE expires_at <= ?
    `);

    this.stmtDeleteExpiredDraws = this.db.prepare(`
      DELETE FROM draws WHERE expires_at <= ?
    `);

    this.stmtCountActiveDraws = this.db.prepare(`
      SELECT COUNT(*) as total FROM draws WHERE expires_at > ?
    `);
  }

  /**
   * Guarda un sorteo completo y sus asignaciones cifradas de manera atómica (transacción).
   *
   * @param {{
   *   id: string,
   *   name: string,
   *   organizerName: string,
   *   participantCount: number,
   *   createdAt: number,
   *   expiresAt: number
   * }} draw
   * @param {Array<{
   *   tokenHash: string,
   *   ciphertext: string,
   *   iv: string
   * }>} encryptedAssignments
   */
  saveDraw(draw, encryptedAssignments) {
    this.db.exec('BEGIN IMMEDIATE TRANSACTION;');
    try {
      this.stmtInsertDraw.run(
        draw.id,
        draw.name,
        draw.organizerName || '',
        draw.participantCount,
        draw.createdAt,
        draw.expiresAt
      );

      for (const item of encryptedAssignments) {
        this.stmtInsertAssignment.run(
          item.tokenHash,
          draw.id,
          item.ciphertext,
          item.iv,
          draw.expiresAt
        );
      }

      this.db.exec('COMMIT;');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  /**
   * Busca una asignación cifrada por su hash SHA-256 si aún no venció.
   * @param {string} tokenHash
   * @param {number} [now]
   * @returns {{ tokenHash: string, drawId: string, ciphertext: string, iv: string, expiresAt: number } | null}
   */
  getAssignmentByHash(tokenHash, now = Date.now()) {
    const row = this.stmtGetAssignment.get(tokenHash);
    if (!row) return null;
    if (row.expires_at <= now) {
      this.purgeExpired(now);
      return null;
    }
    return {
      tokenHash: row.token_hash,
      drawId: row.draw_id,
      ciphertext: row.ciphertext,
      iv: row.iv,
      expiresAt: row.expires_at
    };
  }

  /**
   * Rehidrata en SQLite una asignación válida recuperada de una cápsula sellada del servidor
   * (por ejemplo, si el contenedor gratuito de Render se redesplegó tras meses).
   */
  rehydrateAssignment(record, meta) {
    this.db.exec('BEGIN IMMEDIATE TRANSACTION;');
    try {
      const drawId = 'recovered-' + record.tokenHash.slice(0, 16);
      this.stmtEnsureRecoveredDraw.run(
        drawId,
        meta.drawName || 'Amigo Invisible',
        meta.organizerName || '',
        0,
        meta.createdAt || Date.now(),
        record.expiresAt
      );
      this.stmtInsertAssignment.run(
        record.tokenHash,
        drawId,
        record.ciphertext,
        record.iv,
        record.expiresAt
      );
      this.db.exec('COMMIT;');
    } catch {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore
      }
    }
  }

  /**
   * Elimina automáticamente sorteos y asignaciones vencidas.
   * @param {number} [now]
   * @returns {{ deletedAssignments: number, deletedDraws: number }}
   */
  purgeExpired(now = Date.now()) {
    const resA = this.stmtDeleteExpiredAssignments.run(now);
    const resD = this.stmtDeleteExpiredDraws.run(now);
    return {
      deletedAssignments: Number(resA.changes || 0),
      deletedDraws: Number(resD.changes || 0)
    };
  }

  /**
   * Devuelve métricas mínimas de salud (sin ningún dato privado).
   */
  getHealthStats(now = Date.now()) {
    const row = this.stmtCountActiveDraws.get(now);
    return {
      activeDraws: Number(row ? row.total : 0)
    };
  }

  close() {
    this.db.close();
  }
}

module.exports = { Storage };
