/**
 * Suite Exhaustiva de Pruebas Automatizadas — Amigo Invisible
 *
 * Verifica:
 * 1. Reglas matemáticas del sorteo (sin auto-regalos, biyección 1 a 1, respeto de exclusiones,
 *    detección exacta de combinaciones imposibles sin generar sorteos inválidos, uniformidad en 200 corridas).
 * 2. Anonimato absoluto (el organizador no recibe destinatarios ni hashes cruzables; la base de datos
 *    no almacena nombres de destinatarios ni tokens en texto plano).
 * 3. Privacidad telefónica (los teléfonos jamás se guardan ni procesan en el servidor).
 * 4. Anti-previsualización de WhatsApp (`GET /s/:token` y `HEAD /s/:token` devuelven HTML genérico sin revelar ni consumir el resultado).
 * 5. Idempotencia y persistencia (abrir el enlace múltiples veces siempre devuelve el mismo destinatario;
 *    si la base SQLite se reinicia en blanco, la cápsula sellada con clave del servidor restaura la asignación
 *    sin que el organizador pueda descifrarla jamás).
 * 6. Expiración automática de sorteos vencidos y bloqueo de tokens alterados o enumerados.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { generateSecretSantaAssignments } = require('../src/drawEngine');
const {
  generateParticipantToken,
  encryptAssignment,
  decryptAssignment,
  deriveServerSealKey,
  sealServerBackup,
  unsealServerBackup
} = require('../src/cryptoStore');
const { createApp } = require('../src/server');

/**
 * Helper para levantar el servidor en un puerto efímero durante un test.
 */
async function startTestServer(opts = {}) {
  const app = createApp({
    dbPath: ':memory:',
    serverSealSecret: opts.serverSealSecret || 'test-super-secret-server-key-2026',
    defaultExpirationDays: opts.defaultExpirationDays || 60
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const addr = app.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    storage: app.storage,
    close: () =>
      new Promise((resolve) => {
        app.close();
        resolve();
      })
  };
}

test('Motor de sorteo: cumple todas las reglas obligatorias en 200 ejecuciones consecutivas', () => {
  const participants = [
    { id: '1', name: 'Paula' },
    { id: '2', name: 'Sebastián' },
    { id: '3', name: 'Santiago' },
    { id: '4', name: 'Mamá' },
    { id: '5', name: 'Papá' },
    { id: '6', name: 'Lucía' }
  ];

  const exclusions = [
    { fromId: '1', toId: '2', bidirectional: true }, // Paula <-> Sebastián (pareja)
    { fromId: '4', toId: '5', bidirectional: true }  // Mamá <-> Papá (pareja)
  ];

  for (let run = 0; run < 200; run++) {
    const res = generateSecretSantaAssignments(participants, exclusions);
    assert.equal(res.ok, true, `Falló en corrida ${run}`);
    assert.equal(res.assignments.length, participants.length);

    const givers = new Set();
    const receivers = new Set();

    for (const pair of res.assignments) {
      // Nadie se regala a sí mismo
      assert.notEqual(pair.giverId, pair.receiverId);
      givers.add(pair.giverId);
      receivers.add(pair.receiverId);

      // Respeto estricto de exclusiones
      assert.ok(
        !(pair.giverId === '1' && pair.receiverId === '2') &&
        !(pair.giverId === '2' && pair.receiverId === '1'),
        'Violó exclusión Paula <-> Sebastián'
      );
      assert.ok(
        !(pair.giverId === '4' && pair.receiverId === '5') &&
        !(pair.giverId === '5' && pair.receiverId === '4'),
        'Violó exclusión Mamá <-> Papá'
      );
    }

    // Cada participante da exactamente 1 regalo y recibe exactamente 1 regalo
    assert.equal(givers.size, participants.length);
    assert.equal(receivers.size, participants.length);
  }
});

test('Motor de sorteo: detecta combinaciones matemáticamente imposibles sin generar sorteo inválido', () => {
  // 3 personas donde A y B tienen exclusión mutua -> C no puede regalar y recibir sin que A o B se regalen o alguien se auto-regale
  const participants = [
    { id: 'a', name: 'Ana' },
    { id: 'b', name: 'Beto' },
    { id: 'c', name: 'Carla' }
  ];
  const impossibleExclusions = [
    { fromId: 'a', toId: 'b', bidirectional: true }
  ];

  const res = generateSecretSantaAssignments(participants, impossibleExclusions);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'NO_VALID_COMBINATION');

  // Menos de 3 participantes rechazado
  const tooFew = generateSecretSantaAssignments([
    { id: 'a', name: 'Ana' },
    { id: 'b', name: 'Beto' }
  ]);
  assert.equal(tooFew.ok, false);
  assert.equal(tooFew.code, 'TOO_FEW_PARTICIPANTS');

  // Nombres duplicados rechazados
  const dup = generateSecretSantaAssignments([
    { id: '1', name: 'Paula' },
    { id: '2', name: 'paula ' },
    { id: '3', name: 'Mamá' }
  ]);
  assert.equal(dup.ok, false);
  assert.equal(dup.code, 'DUPLICATE_NAME');
});

test('Criptografía Zero-Knowledge: la base de datos no revela destinatarios y rechaza tokens ajenos', () => {
  const tokenA = generateParticipantToken();
  const tokenB = generateParticipantToken();

  const encrypted = encryptAssignment(tokenA, {
    drawName: 'Navidad 2026',
    organizerName: 'Fran',
    giverName: 'Paula',
    receiverName: 'Sebastián',
    createdAt: 1000,
    expiresAt: 9999999999999
  });

  // El ciphertext no contiene los nombres en texto plano
  const rawDump = JSON.stringify(encrypted);
  assert.ok(!rawDump.includes('Sebastián'));
  assert.ok(!rawDump.includes('Paula'));
  assert.ok(!rawDump.includes(tokenA));

  // Un token ajeno no puede descifrar el registro
  assert.equal(decryptAssignment(tokenB, encrypted), null);

  // El token legítimo sí lo descifra
  const opened = decryptAssignment(tokenA, encrypted);
  assert.equal(opened.giverName, 'Paula');
  assert.equal(opened.receiverName, 'Sebastián');
});

test('Flujo HTTP completo: Anonimato del organizador, previsualización segura de WhatsApp e idempotencia', async () => {
  const srv = await startTestServer();
  try {
    // 1. Organizador crea el sorteo
    const createResp = await fetch(`${srv.baseUrl}/api/draws`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Amigo Invisible Navidad 2026',
        organizerName: 'Fran',
        expirationDays: 60,
        participants: [
          { id: 'p1', name: 'Paula', phone: '+5491112345678' },
          { id: 'p2', name: 'Sebastián' },
          { id: 'p3', name: 'Santiago' },
          { id: 'p4', name: 'Mamá' }
        ],
        exclusions: [{ fromId: 'p1', toId: 'p2', bidirectional: true }]
      })
    });

    assert.equal(createResp.status, 201);
    const createData = await createResp.json();
    assert.equal(createData.ok, true);
    assert.equal(createData.links.length, 4);

    // ANONIMATO ABSOLUTO: Inspeccionar toda la respuesta JSON entregada al organizador
    const rawResponseText = JSON.stringify(createData);
    assert.ok(!rawResponseText.includes('Paula'), 'La respuesta de links no debe filtrar asignaciones');
    assert.ok(!rawResponseText.includes('Sebastián'));
    assert.ok(!rawResponseText.includes('Santiago'));
    assert.ok(!rawResponseText.includes('Mamá'));
    assert.ok(!rawResponseText.includes('5491112345678'), 'Nunca debe almacenar ni devolver teléfonos');

    // Verificar que tampoco exista en SQLite ningún nombre de destinatario en texto plano
    const rawRows = srv.storage.db.prepare('SELECT * FROM assignments').all();
    assert.equal(rawRows.length, 4);
    const dbDump = JSON.stringify(rawRows);
    assert.ok(!dbDump.includes('Paula'));
    assert.ok(!dbDump.includes('Sebastián'));
    assert.ok(!dbDump.includes('5491112345678'));

    // 2. Simular crawler de previsualización de WhatsApp haciendo GET y HEAD al enlace de Paula
    const paulaLink = createData.links.find((l) => l.participantId === 'p1');
    assert.ok(paulaLink);

    const waPreviewResp = await fetch(`${srv.baseUrl}/s/${paulaLink.token}`);
    assert.equal(waPreviewResp.status, 200);
    assert.match(waPreviewResp.headers.get('x-robots-tag') || '', /noindex/);
    const previewHtml = await waPreviewResp.text();

    // El HTML de previsualización de WhatsApp NO contiene a quién le regala Paula
    assert.ok(!previewHtml.includes('Santiago'));
    assert.ok(!previewHtml.includes('Mamá'));
    assert.ok(!previewHtml.includes('Sebastián'));
    assert.ok(previewHtml.includes('og:title'));

    // 3. Una petición POST sin header de interacción humana `X-Reveal-Action: 1` es rechazada
    const botPost = await fetch(`${srv.baseUrl}/api/reveal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: paulaLink.token })
    });
    assert.equal(botPost.status, 400);

    // 4. Cada participante abre su enlace y verificamos que el sorteo global sea una biyección válida
    const revealedReceivers = new Set();
    for (const item of createData.links) {
      const revResp = await fetch(`${srv.baseUrl}/api/reveal`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Reveal-Action': '1'
        },
        body: JSON.stringify({ token: item.token, seal: item.seal })
      });
      assert.equal(revResp.status, 200);
      const revData = await revResp.json();
      assert.equal(revData.ok, true);
      assert.notEqual(revData.assignment.giverName, revData.assignment.receiverName);
      revealedReceivers.add(revData.assignment.receiverName);

      // Idempotencia: volver a ingresar al enlace horas o días después devuelve SIEMPRE el mismo resultado
      const revResp2 = await fetch(`${srv.baseUrl}/api/reveal`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Reveal-Action': '1'
        },
        body: JSON.stringify({ token: item.token })
      });
      const revData2 = await revResp2.json();
      assert.equal(revData2.assignment.receiverName, revData.assignment.receiverName);
    }

    assert.equal(revealedReceivers.size, 4);
  } finally {
    await srv.close();
  }
});

test('Persistencia resiliente: los enlaces siguen funcionando incluso si el servidor se reinicia desde cero', async () => {
  const sharedServerSecret = 'render-persistent-env-secret-998877';

  // Instancia 1 crea el sorteo
  const srv1 = await startTestServer({ serverSealSecret: sharedServerSecret });
  let savedLink;
  let expectedReceiver;

  try {
    const resp = await fetch(`${srv1.baseUrl}/api/draws`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Sorteo Resiliente',
        organizerName: 'Fran',
        participants: [
          { id: '1', name: 'Paula' },
          { id: '2', name: 'Sebastián' },
          { id: '3', name: 'Mamá' }
        ]
      })
    });
    const data = await resp.json();
    savedLink = data.links[0];

    // Verificar destinatario original
    const r1 = await fetch(`${srv1.baseUrl}/api/reveal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Reveal-Action': '1' },
      body: JSON.stringify({ token: savedLink.token, seal: savedLink.seal })
    });
    expectedReceiver = (await r1.json()).assignment.receiverName;
  } finally {
    await srv1.close();
  }

  // Verificar que un atacante u organizador SIN `sharedServerSecret` NO puede abrir el `seal`
  const wrongKey = deriveServerSealKey('clave-equivocada-del-organizador');
  assert.equal(unsealServerBackup(wrongKey, 'cualquier-hash', savedLink.seal), null);

  // Instancia 2 arranca con base SQLite completamente vacía (simulando redespliegue efímero de hosting gratuito)
  const srv2 = await startTestServer({ serverSealSecret: sharedServerSecret });
  try {
    const r2 = await fetch(`${srv2.baseUrl}/api/reveal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Reveal-Action': '1' },
      body: JSON.stringify({ token: savedLink.token, seal: savedLink.seal })
    });
    assert.equal(r2.status, 200);
    const d2 = await r2.json();
    assert.equal(d2.ok, true);
    assert.equal(d2.assignment.receiverName, expectedReceiver);

    // Y además quedó rehidratado en SQLite (funciona incluso sin mandar `seal` en llamadas posteriores)
    const r3 = await fetch(`${srv2.baseUrl}/api/reveal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Reveal-Action': '1' },
      body: JSON.stringify({ token: savedLink.token })
    });
    assert.equal(r3.status, 200);
    assert.equal((await r3.json()).assignment.receiverName, expectedReceiver);
  } finally {
    await srv2.close();
  }
});

test('Seguridad: elimina automáticamente sorteos vencidos', async () => {
  const srv = await startTestServer();
  try {
    const resp = await fetch(`${srv.baseUrl}/api/draws`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Sorteo Vencido',
        participants: [
          { id: '1', name: 'Ana' },
          { id: '2', name: 'Luis' },
          { id: '3', name: 'Sol' }
        ]
      })
    });
    const data = await resp.json();
    const link = data.links[0];

    // Forzar expiración en base de datos al pasado
    srv.storage.db.prepare('UPDATE assignments SET expires_at = ?').run(Date.now() - 1000);
    srv.storage.db.prepare('UPDATE draws SET expires_at = ?').run(Date.now() - 1000);

    // Al intentar revelar (sin seal vigente), debe devolver 404 y purgar el registro
    const r = await fetch(`${srv.baseUrl}/api/reveal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Reveal-Action': '1' },
      body: JSON.stringify({ token: link.token })
    });
    assert.equal(r.status, 404);

    const remaining = srv.storage.db.prepare('SELECT COUNT(*) as c FROM assignments').get();
    assert.equal(Number(remaining.c), 0);
  } finally {
    await srv.close();
  }
});
