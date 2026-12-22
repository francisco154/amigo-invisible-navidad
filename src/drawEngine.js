/**
 * Algoritmo de Asignación Segura para Amigo Invisible (Secret Santa)
 *
 * Modela el problema como un emparejamiento perfecto (bipartite perfect matching)
 * / ciclo dirigido con restricciones usando backtracking aleatorio con heurística MRV
 * (Minimum Remaining Values: asigna primero a los participantes con menos opciones válidas)
 * y barajado criptográficamente seguro (Fisher-Yates con CSPRNG).
 *
 * Reglas garantizadas matemáticamente:
 * 1. Nadie puede regalarse a sí mismo (giver !== receiver).
 * 2. Cada participante entrega exactamente 1 regalo.
 * 3. Cada participante recibe exactamente 1 regalo.
 * 4. Nadie recibe 2 regalos (biyección perfecta).
 * 5. Se respetan todas las exclusiones configuradas.
 * 6. Si no existe combinación válida, retorna { ok: false, reason } sin generar sorteo inválido.
 */

'use strict';

/**
 * Obtiene un entero aleatorio uniforme en [0, maxExclusive) usando CSPRNG.
 * Compatible con Node.js y Cloudflare Workers (Web Crypto API).
 * @param {number} maxExclusive
 * @returns {number}
 */
function secureRandomInt(maxExclusive) {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new RangeError('maxExclusive debe ser un entero positivo');
  }
  if (maxExclusive === 1) return 0;

  const cryptoObj =
    typeof globalThis.crypto !== 'undefined' && globalThis.crypto.getRandomValues
      ? globalThis.crypto
      : require('node:crypto').webcrypto;

  // Rejection sampling para evitar sesgo de módulo
  const range = 0x100000000; // 2^32
  const limit = range - (range % maxExclusive);
  const buf = new Uint32Array(1);

  while (true) {
    cryptoObj.getRandomValues(buf);
    const val = buf[0];
    if (val < limit) {
      return val % maxExclusive;
    }
  }
}

/**
 * Baraja un arreglo in-place usando Fisher-Yates con CSPRNG.
 * @template T
 * @param {T[]} arr
 * @returns {T[]}
 */
function secureShuffle(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = secureRandomInt(i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

/**
 * Valida y resuelve el sorteo de Amigo Invisible.
 *
 * @param {Array<{ id: string, name: string, phone?: string }>} participants
 * @param {Array<{ fromId: string, toId: string, bidirectional?: boolean }>} exclusions
 * @returns {{
 *   ok: true,
 *   assignments: Array<{ giverId: string, receiverId: string }>
 * } | {
 *   ok: false,
 *   code: string,
 *   error: string
 * }}
 */
function generateSecretSantaAssignments(participants, exclusions = []) {
  if (!Array.isArray(participants)) {
    return {
      ok: false,
      code: 'INVALID_PARTICIPANTS',
      error: 'La lista de participantes no es válida.'
    };
  }

  if (participants.length < 3) {
    return {
      ok: false,
      code: 'TOO_FEW_PARTICIPANTS',
      error: 'Se necesitan al menos 3 participantes para que el sorteo sea secreto (con 2 personas cada uno sabría quién le regala).'
    };
  }

  if (participants.length > 200) {
    return {
      ok: false,
      code: 'TOO_MANY_PARTICIPANTS',
      error: 'El máximo permitido por sorteo es de 200 participantes.'
    };
  }

  const n = participants.length;
  const idToIndex = new Map();
  const normalizedNames = new Set();

  for (let i = 0; i < n; i++) {
    const p = participants[i];
    if (!p || typeof p.id !== 'string' || !p.id.trim() || typeof p.name !== 'string' || !p.name.trim()) {
      return {
        ok: false,
        code: 'INVALID_PARTICIPANT_DATA',
        error: 'Todos los participantes deben tener un nombre válido.'
      };
    }
    if (idToIndex.has(p.id)) {
      return {
        ok: false,
        code: 'DUPLICATE_ID',
        error: 'Existen identificadores de participantes duplicados.'
      };
    }
    const cleanName = p.name.trim().toLowerCase();
    if (normalizedNames.has(cleanName)) {
      return {
        ok: false,
        code: 'DUPLICATE_NAME',
        error: `El nombre "${p.name.trim()}" está repetido. Agregá una inicial o apodo para diferenciarlos.`
      };
    }
    normalizedNames.add(cleanName);
    idToIndex.set(p.id, i);
  }

  // Matriz de prohibiciones: forbidden[giverIdx][receiverIdx] = true
  const forbidden = Array.from({ length: n }, (_, i) => {
    const row = new Array(n).fill(false);
    row[i] = true; // Nadie puede regalarse a sí mismo
    return row;
  });

  if (Array.isArray(exclusions)) {
    for (const ex of exclusions) {
      if (!ex || typeof ex.fromId !== 'string' || typeof ex.toId !== 'string') continue;
      const u = idToIndex.get(ex.fromId);
      const v = idToIndex.get(ex.toId);
      if (u === undefined || v === undefined || u === v) continue;
      forbidden[u][v] = true;
      if (ex.bidirectional !== false) {
        forbidden[v][u] = true;
      }
    }
  }

  // Lista de adyacencia (opciones válidas por cada participante)
  const allowed = Array.from({ length: n }, (_, u) => {
    const opts = [];
    for (let v = 0; v < n; v++) {
      if (!forbidden[u][v]) opts.push(v);
    }
    return secureShuffle(opts);
  });

  // Verificación rápida de grados de salida y entrada
  const inDegree = new Array(n).fill(0);
  for (let u = 0; u < n; u++) {
    if (allowed[u].length === 0) {
      return {
        ok: false,
        code: 'NO_VALID_COMBINATION',
        error: `"${participants[u].name.trim()}" tiene demasiadas exclusiones y no puede regalarle a nadie.`
      };
    }
    for (const v of allowed[u]) {
      inDegree[v]++;
    }
  }

  for (let v = 0; v < n; v++) {
    if (inDegree[v] === 0) {
      return {
        ok: false,
        code: 'NO_VALID_COMBINATION',
        error: `Nadie puede regalarle a "${participants[v].name.trim()}" debido a las exclusiones configuradas.`
      };
    }
  }

  // Verificación exacta de existencia mediante Hopcroft-Karp / Kuhn con orden aleatorio.
  // En un grafo bipartito donde U = givers y V = receivers (sin aristas u->u ni exclusiones),
  // todo emparejamiento perfecto corresponde exactamente a una permutación sin puntos fijos
  // que respeta todas las exclusiones, donde cada persona da 1 regalo y recibe 1 regalo.
  //
  // Para garantizar distribución aleatoria justa y evitar ciclos de 2 personas cuando N >= 4
  // siempre que sea posible, intentamos primero buscar una solución aleatoria con backtracking MRV
  // y poda por Hall/augmenting path.

  const giverOrder = secureShuffle(Array.from({ length: n }, (_, i) => i));
  const matchReceiverToGiver = new Array(n).fill(-1);
  const matchGiverToReceiver = new Array(n).fill(-1);

  // Paso 1: Encontrar un matching perfecto base (con aristas ya barajadas aleatoriamente)
  for (const u of giverOrder) {
    const visited = new Array(n).fill(false);
    if (!tryAugment(u, allowed, matchReceiverToGiver, matchGiverToReceiver, visited)) {
      return {
        ok: false,
        code: 'NO_VALID_COMBINATION',
        error: 'No existe ninguna combinación válida que respete todas las exclusiones configuradas. Probá eliminando alguna exclusión o agregando otro participante.'
      };
    }
  }

  // Paso 2: Si queremos maximizar la entropía (uniformidad) sobre todas las soluciones válidas,
  // aplicamos backtracking MRV aleatorio con límite de pasos; si encuentra solución dentro del
  // presupuesto rápido la usamos, y si el grafo es muy grande/restringido tenemos el matching
  // perfecto aleatorio ya garantizado del Paso 1.
  const mrvResult = randomizedMrvSearch(n, allowed);
  const finalGiverToReceiver = mrvResult || matchGiverToReceiver;

  // Verificación final de invariantes de seguridad (defensa en profundidad)
  if (!verifyInvariants(n, finalGiverToReceiver, forbidden)) {
    return {
      ok: false,
      code: 'INVARIANT_CHECK_FAILED',
      error: 'No se pudo verificar una combinación válida con las restricciones indicadas.'
    };
  }

  const assignments = [];
  for (let u = 0; u < n; u++) {
    const v = finalGiverToReceiver[u];
    assignments.push({
      giverId: participants[u].id,
      receiverId: participants[v].id
    });
  }

  return {
    ok: true,
    assignments
  };
}

/**
 * Búsqueda de camino aumentante (Kuhn) sobre listas de adyacencia ya barajadas con CSPRNG.
 */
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

/**
 * Backtracking aleatorio con heurística MRV (Minimum Remaining Values) + forward checking.
 * También prioriza evitar regalos recíprocos directos (A<->B) cuando N >= 4 si existen otras opciones,
 * haciendo el sorteo mucho más interesante para familias, sin fallar si un par recíproco es obligatorio.
 */
function randomizedMrvSearch(n, allowed) {
  const assignedGiver = new Array(n).fill(-1);
  const usedReceiver = new Array(n).fill(false);
  let steps = 0;
  const maxSteps = 25000;

  function backtrack(depth, avoidReciprocal) {
    if (depth === n) return true;
    if (++steps > maxSteps) return false;

    // Seleccionar el giver no asignado con menos receptores disponibles (MRV),
    // desempatando aleatoriamente.
    let bestGiver = -1;
    let bestOptions = null;

    const unassigned = [];
    for (let u = 0; u < n; u++) {
      if (assignedGiver[u] === -1) unassigned.push(u);
    }
    const shuffledUnassigned = secureShuffle(unassigned);

    for (const u of shuffledUnassigned) {
      const opts = [];
      for (const v of allowed[u]) {
        if (usedReceiver[v]) continue;
        if (avoidReciprocal && n >= 4 && assignedGiver[v] === u) continue;
        opts.push(v);
      }
      if (opts.length === 0) {
        return false; // Poda inmediata (forward checking)
      }
      if (bestOptions === null || opts.length < bestOptions.length) {
        bestGiver = u;
        bestOptions = opts;
        if (opts.length === 1) break;
      }
    }

    const candidates = secureShuffle(bestOptions);
    for (const v of candidates) {
      assignedGiver[bestGiver] = v;
      usedReceiver[v] = true;

      if (backtrack(depth + 1, avoidReciprocal)) {
        return true;
      }

      assignedGiver[bestGiver] = -1;
      usedReceiver[v] = false;
      if (steps > maxSteps) return false;
    }

    return false;
  }

  // Intento 1: evitando pares recíprocos A<->B (si N >= 4) para mayor sorpresa navideña
  if (n >= 4) {
    if (backtrack(0, true)) {
      return assignedGiver.slice();
    }
  }

  // Intento 2: permitiendo pares recíprocos si las exclusiones los hacen necesarios
  assignedGiver.fill(-1);
  usedReceiver.fill(false);
  steps = 0;
  if (backtrack(0, false)) {
    return assignedGiver.slice();
  }

  return null;
}

/**
 * Verifica todas las reglas obligatorias del sorteo.
 */
function verifyInvariants(n, giverToReceiver, forbidden) {
  if (!Array.isArray(giverToReceiver) || giverToReceiver.length !== n) return false;
  const receivedCount = new Array(n).fill(0);

  for (let u = 0; u < n; u++) {
    const v = giverToReceiver[u];
    if (!Number.isInteger(v) || v < 0 || v >= n) return false;
    if (u === v) return false; // Nadie se regala a sí mismo
    if (forbidden[u][v]) return false; // Respeta exclusiones
    receivedCount[v]++;
  }

  for (let v = 0; v < n; v++) {
    if (receivedCount[v] !== 1) return false; // Exactamente 1 regalo por persona
  }

  return true;
}

module.exports = {
  secureRandomInt,
  secureShuffle,
  generateSecretSantaAssignments,
  verifyInvariants
};
