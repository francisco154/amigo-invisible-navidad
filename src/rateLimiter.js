/**
 * Protección contra solicitudes automatizadas abusivas (Rate Limiter en memoria por ventana deslizante / token bucket).
 * Limpia automáticamente entradas expiradas para evitar fugas de memoria.
 */

'use strict';

class RateLimiter {
  /**
   * @param {{ windowMs: number, maxRequests: number }} options
   */
  constructor({ windowMs, maxRequests }) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
    /** @type {Map<string, { count: number, resetAt: number }>} */
    this.buckets = new Map();
  }

  /**
   * Verifica si una clave (IP) puede realizar una solicitud.
   * @param {string} key
   * @param {number} [now]
   * @returns {{ allowed: boolean, remaining: number, retryAfterSec: number }}
   */
  consume(key, now = Date.now()) {
    // Limpieza oportunista si el mapa crece demasiado
    if (this.buckets.size > 5000) {
      this.cleanup(now);
    }

    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      this.buckets.set(key, {
        count: 1,
        resetAt: now + this.windowMs
      });
      return {
        allowed: true,
        remaining: Math.max(0, this.maxRequests - 1),
        retryAfterSec: 0
      };
    }

    if (existing.count >= this.maxRequests) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000))
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - existing.count),
      retryAfterSec: 0
    };
  }

  cleanup(now = Date.now()) {
    for (const [k, v] of this.buckets.entries()) {
      if (v.resetAt <= now) {
        this.buckets.delete(k);
      }
    }
  }
}

module.exports = { RateLimiter };
