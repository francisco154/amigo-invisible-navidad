/**
 * Panel del Organizador — Amigo Invisible
 *
 * - Gestiona participantes, selector de cantidad, teléfonos opcionales (solo en memoria local)
 *   y exclusiones entre participantes.
 * - Llama a `POST /api/draws` enviando ÚNICAMENTE nombres y exclusiones (jamás envía teléfonos).
 * - Recibe `{ participantId, token, seal }` sin ninguna información sobre quién regala a quién.
 * - Construye los enlaces privados `/s/<token>#<seal>` y genera el mensaje navideño para WhatsApp.
 */

(function () {
  'use strict';

  // Estado en memoria del navegador (nunca expone asignaciones porque el servidor jamás las devuelve)
  let nextIdCounter = 1;
  let participants = [
    { id: 'p_1', name: '', phone: '' },
    { id: 'p_2', name: '', phone: '' },
    { id: 'p_3', name: '', phone: '' },
    { id: 'p_4', name: '', phone: '' }
  ];
  nextIdCounter = 5;

  /** @type {Array<{ id: string, fromId: string, toId: string }>} */
  let exclusions = [];

  // Referencias DOM
  const setupView = document.getElementById('setupView');
  const distributionView = document.getElementById('distributionView');
  const errorAlert = document.getElementById('errorAlert');

  const drawNameInput = document.getElementById('drawNameInput');
  const organizerNameInput = document.getElementById('organizerNameInput');
  const expirationDaysSelect = document.getElementById('expirationDaysSelect');

  const participantCountLabel = document.getElementById('participantCountLabel');
  const quickCountControls = document.getElementById('quickCountControls');
  const customCountInput = document.getElementById('customCountInput');

  const newParticipantName = document.getElementById('newParticipantName');
  const newParticipantPhone = document.getElementById('newParticipantPhone');
  const addParticipantBtn = document.getElementById('addParticipantBtn');
  const participantsList = document.getElementById('participantsList');

  const exclusionFromSelect = document.getElementById('exclusionFromSelect');
  const exclusionToSelect = document.getElementById('exclusionToSelect');
  const addExclusionBtn = document.getElementById('addExclusionBtn');
  const exclusionsTags = document.getElementById('exclusionsTags');

  const generateDrawBtn = document.getElementById('generateDrawBtn');
  const resultDrawTitle = document.getElementById('resultDrawTitle');
  const shareList = document.getElementById('shareList');
  const newDrawBtn = document.getElementById('newDrawBtn');
  const toastEl = document.getElementById('toast');

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('visible');
    }, 2600);
  }

  function showError(msg) {
    errorAlert.textContent = '⚠️ ' + msg;
    errorAlert.classList.remove('hidden');
    errorAlert.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function clearError() {
    errorAlert.textContent = '';
    errorAlert.classList.add('hidden');
  }

  function createParticipantObj(name = '', phone = '') {
    return {
      id: 'p_' + nextIdCounter++,
      name,
      phone
    };
  }

  /**
   * Ajusta la cantidad de filas de participantes conservando los ya escritos.
   */
  function setParticipantTargetCount(targetCount) {
    const count = Math.min(100, Math.max(3, Number(targetCount) || 3));
    while (participants.length < count) {
      participants.push(createParticipantObj('', ''));
    }
    while (participants.length > count) {
      // Priorizar quitar filas vacías del final antes de borrar nombres ya cargados
      let emptyIdx = -1;
      for (let i = participants.length - 1; i >= 0; i--) {
        if (!participants[i].name.trim() && !participants[i].phone.trim()) {
          emptyIdx = i;
          break;
        }
      }
      const removeIdx = emptyIdx !== -1 ? emptyIdx : participants.length - 1;
      const removed = participants.splice(removeIdx, 1)[0];
      if (removed) {
        exclusions = exclusions.filter(
          (ex) => ex.fromId !== removed.id && ex.toId !== removed.id
        );
      }
    }
    renderAll();
  }

  function updateCountUI() {
    const count = participants.length;
    participantCountLabel.textContent = String(count);
    customCountInput.value = String(count);

    const chips = quickCountControls.querySelectorAll('.count-chip');
    chips.forEach((chip) => {
      const chipVal = Number(chip.getAttribute('data-count'));
      chip.classList.toggle('active', chipVal === count);
    });
  }

  function renderParticipants() {
    participantsList.innerHTML = '';
    const placeholders = ['Paula', 'Sebastián', 'Santiago', 'Mamá', 'Papá', 'Lucía', 'Martín', 'Abuela'];

    participants.forEach((p, index) => {
      const row = document.createElement('div');
      row.className = 'participant-item';

      const idxBadge = document.createElement('span');
      idxBadge.className = 'participant-index';
      idxBadge.textContent = String(index + 1);

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.maxLength = 50;
      nameInput.value = p.name;
      nameInput.placeholder = `Participante ${index + 1} (ej: ${placeholders[index % placeholders.length]})`;
      nameInput.setAttribute('aria-label', `Nombre del participante ${index + 1}`);
      nameInput.addEventListener('input', (e) => {
        p.name = e.target.value;
        renderExclusionSelects();
        renderExclusionTags();
      });

      const phoneWrap = document.createElement('div');
      phoneWrap.className = 'phone-input-wrap';
      const phoneInput = document.createElement('input');
      phoneInput.type = 'tel';
      phoneInput.maxLength = 24;
      phoneInput.value = p.phone;
      phoneInput.placeholder = 'Teléfono opcional (WhatsApp)';
      phoneInput.setAttribute('aria-label', `Teléfono opcional del participante ${index + 1}`);
      phoneInput.addEventListener('input', (e) => {
        p.phone = e.target.value;
      });
      phoneWrap.appendChild(phoneInput);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-icon-danger';
      delBtn.title = 'Eliminar participante';
      delBtn.setAttribute('aria-label', `Eliminar participante ${index + 1}`);
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', () => {
        if (participants.length <= 3) {
          showToast('Se necesitan al menos 3 participantes para el sorteo');
          return;
        }
        participants = participants.filter((item) => item.id !== p.id);
        exclusions = exclusions.filter((ex) => ex.fromId !== p.id && ex.toId !== p.id);
        renderAll();
      });

      row.appendChild(idxBadge);
      row.appendChild(nameInput);
      row.appendChild(phoneWrap);
      row.appendChild(delBtn);
      participantsList.appendChild(row);
    });
  }

  function renderExclusionSelects() {
    const prevFrom = exclusionFromSelect.value;
    const prevTo = exclusionToSelect.value;

    const namedParticipants = participants.filter((p) => p.name.trim().length > 0);

    exclusionFromSelect.innerHTML = '';
    exclusionToSelect.innerHTML = '';

    if (namedParticipants.length < 2) {
      const opt1 = document.createElement('option');
      opt1.value = '';
      opt1.textContent = 'Escribí al menos 2 nombres arriba...';
      const opt2 = opt1.cloneNode(true);
      exclusionFromSelect.appendChild(opt1);
      exclusionToSelect.appendChild(opt2);
      addExclusionBtn.disabled = true;
      return;
    }

    addExclusionBtn.disabled = false;

    namedParticipants.forEach((p) => {
      const optA = document.createElement('option');
      optA.value = p.id;
      optA.textContent = p.name.trim();
      exclusionFromSelect.appendChild(optA);

      const optB = document.createElement('option');
      optB.value = p.id;
      optB.textContent = p.name.trim();
      exclusionToSelect.appendChild(optB);
    });

    if (namedParticipants.some((p) => p.id === prevFrom)) {
      exclusionFromSelect.value = prevFrom;
    } else {
      exclusionFromSelect.value = namedParticipants[0].id;
    }

    if (namedParticipants.some((p) => p.id === prevTo) && prevTo !== exclusionFromSelect.value) {
      exclusionToSelect.value = prevTo;
    } else {
      const other = namedParticipants.find((p) => p.id !== exclusionFromSelect.value);
      if (other) exclusionToSelect.value = other.id;
    }
  }

  function renderExclusionTags() {
    exclusionsTags.innerHTML = '';
    if (exclusions.length === 0) return;

    const byId = new Map(participants.map((p) => [p.id, p.name.trim() || 'Sin nombre']));

    exclusions.forEach((ex) => {
      const tag = document.createElement('span');
      tag.className = 'exclusion-tag';
      const label = document.createElement('span');
      label.textContent = `${byId.get(ex.fromId)} ⇄ ${byId.get(ex.toId)}`;

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.setAttribute('aria-label', 'Quitar exclusión');
      removeBtn.textContent = '✕';
      removeBtn.addEventListener('click', () => {
        exclusions = exclusions.filter((item) => item.id !== ex.id);
        renderExclusionTags();
      });

      tag.appendChild(label);
      tag.appendChild(removeBtn);
      exclusionsTags.appendChild(tag);
    });
  }

  function renderAll() {
    updateCountUI();
    renderParticipants();
    renderExclusionSelects();
    renderExclusionTags();
  }

  // Eventos de agregar participante rápido
  function handleQuickAddParticipant() {
    const name = newParticipantName.value.trim();
    const phone = newParticipantPhone.value.trim();

    if (!name) {
      newParticipantName.focus();
      showToast('Escribí el nombre del participante');
      return;
    }

    // Si hay una fila vacía disponible, ocuparla primero para comodidad del usuario
    const emptySlot = participants.find((p) => !p.name.trim() && !p.phone.trim());
    if (emptySlot) {
      emptySlot.name = name;
      emptySlot.phone = phone;
    } else {
      participants.push(createParticipantObj(name, phone));
    }

    newParticipantName.value = '';
    newParticipantPhone.value = '';
    newParticipantName.focus();
    renderAll();
  }

  addParticipantBtn.addEventListener('click', handleQuickAddParticipant);
  newParticipantName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleQuickAddParticipant();
    }
  });
  newParticipantPhone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleQuickAddParticipant();
    }
  });

  // Selector de cantidad
  quickCountControls.addEventListener('click', (e) => {
    const btn = e.target.closest('.count-chip');
    if (!btn) return;
    setParticipantTargetCount(Number(btn.getAttribute('data-count')));
  });

  customCountInput.addEventListener('change', () => {
    setParticipantTargetCount(Number(customCountInput.value));
  });

  // Agregar exclusión
  addExclusionBtn.addEventListener('click', () => {
    const fromId = exclusionFromSelect.value;
    const toId = exclusionToSelect.value;

    if (!fromId || !toId) return;
    if (fromId === toId) {
      showToast('Seleccioná dos personas distintas para la exclusión');
      return;
    }

    const exists = exclusions.some(
      (ex) =>
        (ex.fromId === fromId && ex.toId === toId) ||
        (ex.fromId === toId && ex.toId === fromId)
    );
    if (exists) {
      showToast('Esa exclusión ya está agregada');
      return;
    }

    exclusions.push({
      id: 'ex_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      fromId,
      toId
    });
    renderExclusionTags();
  });

  /**
   * Limpia un número telefónico para formato internacional `wa.me` (solo dígitos).
   */
  function normalizePhoneForWhatsApp(rawPhone) {
    if (!rawPhone) return '';
    return String(rawPhone).replace(/[^\d]/g, '');
  }

  /**
   * Construye el mensaje navideño exacto sugerido para WhatsApp.
   */
  function buildWhatsAppMessage(organizerName, personalUrl) {
    const greetingLine = organizerName
      ? `¡Hola! 🎄 Soy ${organizerName}.`
      : '¡Hola! 🎄';

    return [
      greetingLine,
      '',
      'Ya tenemos el sorteo del Amigo Invisible de Navidad.',
      '',
      'Entrá en este enlace para descubrir a quién te toca regalarle:',
      '',
      personalUrl,
      '',
      '¡No reveles tu secreto! 🤫',
      '',
      '¡Felices fiestas! 🎁❤️'
    ].join('\n');
  }

  /**
   * Copia texto al portapapeles con fallback compatible con móviles antiguos.
   */
  async function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }

  /**
   * Renderiza la lista administrativa de distribución por WhatsApp.
   * NOTA: En ningún lugar existe ni puede existir el destinatario asignado.
   */
  function renderDistributionList(drawInfo, links) {
    resultDrawTitle.textContent = `${drawInfo.name} — ¡Enlaces listos!`;
    shareList.innerHTML = '';

    const localById = new Map(participants.map((p) => [p.id, p]));
    const origin = window.location.origin;

    links.forEach((item) => {
      const person = localById.get(item.participantId);
      if (!person) return;

      const name = person.name.trim();
      const cleanDigits = normalizePhoneForWhatsApp(person.phone);
      // El fragmento `#<seal>` jamás se transmite en previsualizaciones y ofrece respaldo cifrado por el servidor
      const personalUrl = `${origin}/s/${encodeURIComponent(item.token)}#${encodeURIComponent(item.seal)}`;
      const waMessage = buildWhatsAppMessage(drawInfo.organizerName, personalUrl);
      const waHref = cleanDigits
        ? `https://wa.me/${cleanDigits}?text=${encodeURIComponent(waMessage)}`
        : `https://wa.me/?text=${encodeURIComponent(waMessage)}`;

      const row = document.createElement('div');
      row.className = 'share-row';

      const personDiv = document.createElement('div');
      personDiv.className = 'share-person';

      const avatar = document.createElement('span');
      avatar.className = 'person-avatar';
      avatar.textContent = name.charAt(0).toUpperCase();

      const info = document.createElement('div');
      info.className = 'person-info';
      const strong = document.createElement('strong');
      strong.textContent = name;
      const statusText = document.createElement('span');
      statusText.textContent = cleanDigits
        ? `📱 WhatsApp directo (${person.phone.trim()})`
        : 'Enlace privado individual listo';

      info.appendChild(strong);
      info.appendChild(statusText);
      personDiv.appendChild(avatar);
      personDiv.appendChild(info);

      const actions = document.createElement('div');
      actions.className = 'share-actions';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-outline';
      copyBtn.textContent = '🔗 Copiar enlace';
      copyBtn.addEventListener('click', async () => {
        try {
          await copyToClipboard(personalUrl);
          row.classList.add('sent');
          copyBtn.textContent = '✓ Enlace copiado';
          showToast(`Enlace de ${name} copiado`);
          setTimeout(() => {
            copyBtn.textContent = '🔗 Copiar enlace';
          }, 2200);
        } catch {
          showToast('No se pudo copiar automáticamente');
        }
      });

      const waBtn = document.createElement('a');
      waBtn.href = waHref;
      waBtn.target = '_blank';
      waBtn.rel = 'noopener noreferrer';
      waBtn.className = 'btn btn-whatsapp';
      waBtn.textContent = '💬 Compartir por WhatsApp';
      waBtn.addEventListener('click', () => {
        row.classList.add('sent');
        statusText.textContent = '✓ Abierto en WhatsApp';
      });

      actions.appendChild(copyBtn);
      actions.appendChild(waBtn);

      row.appendChild(personDiv);
      row.appendChild(actions);
      shareList.appendChild(row);
    });
  }

  // Generar el sorteo
  generateDrawBtn.addEventListener('click', async () => {
    clearError();

    // Filtrar filas que tengan nombre cargado (o avisar si hay filas incompletas)
    const activeParticipants = participants
      .map((p) => ({
        id: p.id,
        name: p.name.trim(),
        phone: p.phone.trim()
      }))
      .filter((p) => p.name.length > 0);

    if (activeParticipants.length < 3) {
      showError('Ingresá al menos 3 participantes con nombre para realizar el sorteo.');
      return;
    }

    // Validar nombres duplicados antes de enviar
    const seen = new Set();
    for (const p of activeParticipants) {
      const key = p.name.toLowerCase();
      if (seen.has(key)) {
        showError(`El nombre "${p.name}" está repetido. Agregale una inicial o apodo para diferenciarlos.`);
        return;
      }
      seen.add(key);
    }

    // Filtrar exclusiones válidas entre participantes con nombre
    const validIds = new Set(activeParticipants.map((p) => p.id));
    const activeExclusions = exclusions
      .filter((ex) => validIds.has(ex.fromId) && validIds.has(ex.toId))
      .map((ex) => ({
        fromId: ex.fromId,
        toId: ex.toId,
        bidirectional: true
      }));

    // Sincronizar lista local con los participantes activos
    participants = activeParticipants;
    renderAll();

    generateDrawBtn.disabled = true;
    const originalBtnText = generateDrawBtn.textContent;
    generateDrawBtn.textContent = '✨ Realizando sorteo secreto...';

    try {
      // PRIVACIDAD: Solo enviamos { id, name } al servidor; el teléfono jamás sale del navegador
      const payload = {
        name: drawNameInput.value.trim() || 'Amigo Invisible Navidad 🎄',
        organizerName: organizerNameInput.value.trim(),
        expirationDays: Number(expirationDaysSelect.value) || 60,
        participants: activeParticipants.map((p) => ({
          id: p.id,
          name: p.name
        })),
        exclusions: activeExclusions
      };

      const resp = await fetch('/api/draws', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        showError(data.error || 'No se pudo generar el sorteo. Revisá los datos e intentá nuevamente.');
        return;
      }

      renderDistributionList(data.draw, data.links);
      setupView.classList.add('hidden');
      distributionView.classList.remove('hidden');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      showError('Error de conexión con el servidor. Verificá tu conexión a internet e intentá de nuevo.');
    } finally {
      generateDrawBtn.disabled = false;
      generateDrawBtn.textContent = originalBtnText;
    }
  });

  // Volver a crear otro sorteo nuevo
  newDrawBtn.addEventListener('click', () => {
    const confirmReset = window.confirm(
      '¿Querés preparar un nuevo sorteo? Asegurate de haber enviado o copiado primero todos los enlaces actuales, ya que no se pueden recuperar después.'
    );
    if (!confirmReset) return;

    distributionView.classList.add('hidden');
    setupView.classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Inicializar interfaz
  renderAll();
})();
