/**
 * Experiencia del Participante + Generador de Tarjeta Navideña PNG (1080x1350 HD)
 *
 * - Extrae el `token` de `/s/<token>` y el respaldo sellado opcional `#<seal>`.
 * - Solo consulta `POST /api/reveal` (con cabecera `X-Reveal-Action: 1`) cuando la persona
 *   toca el botón «Descubrir mi Amigo Invisible», garantizando inmunidad total frente a los
 *   crawlers de previsualización de WhatsApp, Telegram o iMessage.
 * - Dibuja una tarjeta navideña editorial en alta definición (1080x1350 px) usando HTML5 Canvas
 *   y permite descargarla como PNG directamente en la galería del teléfono.
 */

(function () {
  'use strict';

  const envelopeStage = document.getElementById('envelopeStage');
  const cardStage = document.getElementById('cardStage');
  const openEnvelopeBtn = document.getElementById('openEnvelopeBtn');
  const revealErrorBox = document.getElementById('revealErrorBox');

  const cardDrawLabel = document.getElementById('cardDrawLabel');
  const cardGiverGreeting = document.getElementById('cardGiverGreeting');
  const cardReceiverName = document.getElementById('cardReceiverName');
  const downloadCardBtn = document.getElementById('downloadCardBtn');
  const exportCanvas = document.getElementById('exportCanvas');
  const toastEl = document.getElementById('toast');

  let currentAssignment = null;
  let toastTimer = null;

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('visible');
    }, 2600);
  }

  function showRevealError(msg) {
    revealErrorBox.textContent = '⚠️ ' + msg;
    revealErrorBox.classList.remove('hidden');
  }

  function extractTokenFromLocation() {
    const parts = window.location.pathname.split('/').filter(Boolean);
    // Esperado: ['s', '<token>']
    if (parts.length >= 2 && parts[0] === 's') {
      return decodeURIComponent(parts[1]);
    }
    return '';
  }

  function extractSealFromHash() {
    const raw = window.location.hash || '';
    if (!raw || raw === '#') return '';
    return decodeURIComponent(raw.slice(1));
  }

  openEnvelopeBtn.addEventListener('click', async () => {
    revealErrorBox.classList.add('hidden');
    const token = extractTokenFromLocation();
    const seal = extractSealFromHash();

    if (!token) {
      showRevealError('El enlace está incompleto. Pedile al organizador que te reenvíe tu enlace personal.');
      return;
    }

    openEnvelopeBtn.disabled = true;
    const prevText = openEnvelopeBtn.textContent;
    openEnvelopeBtn.textContent = '✨ Abriendo tu sobre secreto...';

    try {
      const resp = await fetch('/api/reveal', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Reveal-Action': '1'
        },
        body: JSON.stringify({ token, seal })
      });

      const data = await resp.json();
      if (!resp.ok || !data.ok || !data.assignment) {
        showRevealError(
          data.error || 'No pudimos abrir este sobre. Es posible que el enlace sea incorrecto o haya vencido.'
        );
        return;
      }

      currentAssignment = data.assignment;

      cardDrawLabel.textContent = currentAssignment.drawName || 'Amigo Invisible Navidad';
      cardGiverGreeting.textContent = `Hola ${currentAssignment.giverName}, este año le regalás a:`;
      cardReceiverName.textContent = currentAssignment.receiverName;

      envelopeStage.classList.add('hidden');
      cardStage.classList.remove('hidden');
    } catch {
      showRevealError('Error de conexión. Verificá tu acceso a internet y volvé a tocar el botón.');
    } finally {
      openEnvelopeBtn.disabled = false;
      openEnvelopeBtn.textContent = prevText;
    }
  });

  /**
   * Dibuja un rectángulo con esquinas redondeadas compatible con cualquier navegador móvil.
   */
  function drawRoundedRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  /**
   * Dibuja una estrella navideña de N puntas.
   */
  function drawStar(ctx, cx, cy, spikes, outerRadius, innerRadius, fillStyle) {
    let rot = (Math.PI / 2) * 3;
    let x = cx;
    let y = cy;
    const step = Math.PI / spikes;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx, cy - outerRadius);
    for (let i = 0; i < spikes; i++) {
      x = cx + Math.cos(rot) * outerRadius;
      y = cy + Math.sin(rot) * outerRadius;
      ctx.lineTo(x, y);
      rot += step;

      x = cx + Math.cos(rot) * innerRadius;
      y = cy + Math.sin(rot) * innerRadius;
      ctx.lineTo(x, y);
      rot += step;
    }
    ctx.lineTo(cx, cy - outerRadius);
    ctx.closePath();
    ctx.fillStyle = fillStyle;
    ctx.fill();
    ctx.restore();
  }

  /**
   * Divide texto largo en múltiples líneas ajustadas al ancho máximo del Canvas.
   */
  function wrapCanvasText(ctx, text, maxWidth) {
    const words = String(text || '').split(/\s+/);
    const lines = [];
    let current = '';

    for (const word of words) {
      const test = current ? current + ' ' + word : word;
      if (ctx.measureText(test).width <= maxWidth) {
        current = test;
      } else {
        if (current) lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
    return lines.length > 0 ? lines : [''];
  }

  /**
   * Renderiza la tarjeta navideña personalizada en 1080x1350 px (formato retrato ideal para celular).
   * Contiene EXCLUSIVAMENTE la asignación del propio participante.
   */
  function renderChristmasCardToCanvas(assignment) {
    const W = 1080;
    const H = 1350;
    exportCanvas.width = W;
    exportCanvas.height = H;
    const ctx = exportCanvas.getContext('2d');

    // 1. Fondo verde navideño profundo con degradado cálido
    const bgGrad = ctx.createRadialGradient(W / 2, 220, 80, W / 2, H / 2, 980);
    bgGrad.addColorStop(0, '#19543a');
    bgGrad.addColorStop(0.6, '#0d3121');
    bgGrad.addColorStop(1, '#071c13');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // 2. Constelación decorativa de nieve/estrellas suaves
    const sparkles = [
      [140, 160, 3.5], [930, 180, 4], [210, 420, 2.5], [870, 390, 3],
      [130, 760, 3], [945, 810, 3.5], [180, 1120, 2.8], [895, 1150, 3.2],
      [540, 110, 2.5], [330, 220, 2.2], [760, 245, 2.4], [150, 960, 2.5]
    ];
    for (const [sx, sy, sr] of sparkles) {
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(247, 229, 184, 0.35)';
      ctx.fill();
    }

    // 3. Doble marco dorado editorial con esquinas ornamentales
    drawRoundedRect(ctx, 48, 48, W - 96, H - 96, 38);
    ctx.strokeStyle = 'rgba(229, 190, 103, 0.78)';
    ctx.lineWidth = 4;
    ctx.stroke();

    drawRoundedRect(ctx, 68, 68, W - 136, H - 136, 28);
    ctx.strokeStyle = 'rgba(229, 190, 103, 0.32)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Esquinas con pequeñas estrellas de 4 puntas
    drawStar(ctx, 102, 102, 4, 14, 5, '#e5be67');
    drawStar(ctx, W - 102, 102, 4, 14, 5, '#e5be67');
    drawStar(ctx, 102, H - 102, 4, 14, 5, '#e5be67');
    drawStar(ctx, W - 102, H - 102, 4, 14, 5, '#e5be67');

    // 4. Encabezado del evento
    ctx.textAlign = 'center';
    ctx.fillStyle = '#e5be67';
    ctx.font = '600 28px system-ui, -apple-system, Segoe UI, sans-serif';
    const upperDraw = String(assignment.drawName || 'AMIGO INVISIBLE NAVIDAD').toUpperCase();
    ctx.fillText(upperDraw.slice(0, 42), W / 2, 152);

    // Línea divisoria dorada fina
    ctx.beginPath();
    ctx.moveTo(W / 2 - 140, 178);
    ctx.lineTo(W / 2 + 140, 178);
    ctx.strokeStyle = 'rgba(229, 190, 103, 0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 5. Ilustración central: Árbol de Navidad + Estrella + Regalo
    const treeCx = W / 2;
    const treeTopY = 235;

    // Tronco
    drawRoundedRect(ctx, treeCx - 22, treeTopY + 215, 44, 34, 6);
    ctx.fillStyle = '#7c4d25';
    ctx.fill();

    // Capas del pino
    const layers = [
      { top: treeTopY + 115, halfW: 132, h: 108 },
      { top: treeTopY + 62, halfW: 102, h: 92 },
      { top: treeTopY + 16, halfW: 72, h: 76 }
    ];

    for (const layer of layers) {
      ctx.beginPath();
      ctx.moveTo(treeCx, layer.top);
      ctx.lineTo(treeCx - layer.halfW, layer.top + layer.h);
      ctx.lineTo(treeCx + layer.halfW, layer.top + layer.h);
      ctx.closePath();

      const tGrad = ctx.createLinearGradient(treeCx, layer.top, treeCx, layer.top + layer.h);
      tGrad.addColorStop(0, '#277a55');
      tGrad.addColorStop(1, '#14452f');
      ctx.fillStyle = tGrad;
      ctx.fill();

      ctx.strokeStyle = '#e5be67';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // Estrella dorada en la punta
    drawStar(ctx, treeCx, treeTopY + 6, 5, 30, 13, '#f7df9c');

    // Esferas navideñas rojas y doradas
    const ornaments = [
      [treeCx - 32, treeTopY + 72, '#b02933'],
      [treeCx + 36, treeTopY + 86, '#f7df9c'],
      [treeCx - 58, treeTopY + 138, '#f7df9c'],
      [treeCx + 14, treeTopY + 134, '#b02933'],
      [treeCx + 62, treeTopY + 158, '#b02933'],
      [treeCx - 74, treeTopY + 198, '#b02933'],
      [treeCx - 10, treeTopY + 192, '#f7df9c'],
      [treeCx + 76, treeTopY + 202, '#f7df9c']
    ];
    for (const [ox, oy, color] of ornaments) {
      ctx.beginPath();
      ctx.arc(ox, oy, 9, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = '#fae3a4';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Pequeño regalo rojo junto al árbol
    drawRoundedRect(ctx, treeCx + 38, treeTopY + 212, 52, 40, 6);
    ctx.fillStyle = '#9e242f';
    ctx.fill();
    ctx.strokeStyle = '#f7df9c';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#f7df9c';
    ctx.fillRect(treeCx + 60, treeTopY + 212, 8, 40);
    ctx.fillRect(treeCx + 38, treeTopY + 228, 52, 7);

    // 6. Título principal: ¡Tu Amigo Invisible!
    ctx.fillStyle = '#fffdf8';
    ctx.font = 'bold 64px Georgia, "Times New Roman", serif';
    ctx.fillText('¡Tu Amigo Invisible!', W / 2, 580);

    // Saludo al participante
    ctx.fillStyle = 'rgba(251, 248, 241, 0.88)';
    ctx.font = '400 34px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.fillText(`Hola ${assignment.giverName}, te toca regalarle a:`, W / 2, 646);

    // 7. Tarjeta crema central destacando el destinatario
    const boxX = 128;
    const boxY = 696;
    const boxW = W - 256;
    const boxH = 300;

    // Sombra suave
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.36)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 14;
    drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 30);
    const creamGrad = ctx.createLinearGradient(boxX, boxY, boxX, boxY + boxH);
    creamGrad.addColorStop(0, '#fffdf9');
    creamGrad.addColorStop(1, '#f4ead2');
    ctx.fillStyle = creamGrad;
    ctx.fill();
    ctx.restore();

    drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 30);
    ctx.strokeStyle = '#c59638';
    ctx.lineWidth = 5;
    ctx.stroke();

    ctx.fillStyle = '#8b1e27';
    ctx.font = '700 26px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.fillText('✦  TU REGALO ES PARA  ✦', W / 2, boxY + 68);

    // Ajuste dinámico del tamaño de fuente para el nombre del destinatario
    const receiverText = String(assignment.receiverName || '');
    let fontSize = receiverText.length > 18 ? 64 : 80;
    ctx.font = `bold ${fontSize}px Georgia, "Times New Roman", serif`;
    let lines = wrapCanvasText(ctx, receiverText, boxW - 80);
    if (lines.length > 2) {
      fontSize = 52;
      ctx.font = `bold ${fontSize}px Georgia, "Times New Roman", serif`;
      lines = wrapCanvasText(ctx, receiverText, boxW - 80).slice(0, 2);
    }

    ctx.fillStyle = '#0d3121';
    if (lines.length === 1) {
      ctx.fillText(lines[0], W / 2, boxY + 188);
    } else {
      ctx.fillText(lines[0], W / 2, boxY + 154);
      ctx.fillText(lines[1], W / 2, boxY + 224);
    }

    // 8. Píldora roja/dorada: "¡No reveles tu secreto!"
    const pillW = 540;
    const pillH = 82;
    const pillX = (W - pillW) / 2;
    const pillY = 1064;

    drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 41);
    const redGrad = ctx.createLinearGradient(pillX, pillY, pillX + pillW, pillY + pillH);
    redGrad.addColorStop(0, '#9e242f');
    redGrad.addColorStop(1, '#75161e');
    ctx.fillStyle = redGrad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(247, 223, 156, 0.7)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.fillStyle = '#fff9eb';
    ctx.font = '700 34px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.fillText('¡No reveles tu secreto!', W / 2, pillY + 53);

    // 9. Pie festivo
    ctx.fillStyle = 'rgba(247, 231, 191, 0.78)';
    ctx.font = 'italic 28px Georgia, "Times New Roman", serif';
    ctx.fillText('¡Felices Fiestas y Feliz Navidad!', W / 2, 1228);
  }

  downloadCardBtn.addEventListener('click', () => {
    if (!currentAssignment) return;

    downloadCardBtn.disabled = true;
    try {
      renderChristmasCardToCanvas(currentAssignment);

      const safeGiver = String(currentAssignment.giverName || 'participante')
        .toLowerCase()
        .replace(/[^a-z0-9áéíóúñ_-]+/gi, '-')
        .replace(/^-+|-+$/g, '') || 'mi';

      const fileName = `tarjeta-amigo-invisible-${safeGiver}.png`;

      exportCanvas.toBlob((blob) => {
        if (!blob) {
          showToast('No se pudo generar la imagen');
          downloadCardBtn.disabled = false;
          return;
        }

        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);

        setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
        showToast('🎁 ¡Tarjeta navideña descargada!');
        downloadCardBtn.disabled = false;
      }, 'image/png');
    } catch {
      showToast('Ocurrió un error al descargar la tarjeta');
      downloadCardBtn.disabled = false;
    }
  });
})();
