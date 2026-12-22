# Amigo Invisible Navidad 🎄

> *“Un sorteo, un enlace por persona, cero registros y ningún papelito. Que la tecnología se encargue del sorteo y la familia de disfrutar la Navidad.”*

Aplicación web moderna, responsive, 100% gratuita y con **anonimato criptográfico absoluto** para organizar sorteos de Amigo Invisible de Navidad y enviar cada sobre secreto por WhatsApp.

---

## ✨ Características Principales

1. **Panel del Organizador ultra simple (sin cuentas ni contraseñas)**:
   - Nombre personalizado del sorteo (ej. *Amigo Invisible Navidad 2026*) y nombre del organizador.
   - Selector rápido de cantidad de participantes, alta/baja dinámica y teléfono opcional (usado únicamente en memoria del navegador para abrir el chat directo `wa.me`, **jamás se envía ni almacena en el servidor**).
   - **Exclusiones bidireccionales** (por ejemplo, parejas que no quieran regalarse entre sí).
   - Algoritmo exacto de emparejamiento bipartito aleatorio con CSPRNG (`src/drawEngine.js`) que garantiza:
     - Nadie se regala a sí mismo.
     - Cada participante entrega exactamente 1 regalo y recibe exactamente 1 regalo.
     - Se respetan todas las exclusiones configuradas.
     - Si una combinación de exclusiones es matemáticamente imposible, avisa al organizador sin generar un sorteo inválido.

2. **Anonimato Absoluto (Zero-Knowledge)**:
   - Una vez generado el sorteo, el organizador **solo recibe los enlaces individuales** de cada participante.
   - No existe tabla de resultados ni endpoint administrativo para consultar asignaciones.
   - Cada asignación se cifra con **AES-256-GCM** usando una clave derivada exclusivamente del token aleatorio de 256 bits (`SHA-256("ai:enc:v1:" + token)`), mientras que en SQLite solo se guarda el hash separado `SHA-256("ai:lookup:v1:" + token)`. Ni siquiera un volcado de la base de datos revela quién regala a quién.

3. **Protección contra Previsualizaciones de WhatsApp**:
   - `GET /s/:token` sirve una página estática con metadatos OpenGraph genéricos (*“🎄 ¡Sobre Secreto de Amigo Invisible!”*) sin consultar ni exponer el destinatario.
   - El sobre solo se abre cuando el participante real toca el botón **«Descubrir mi Amigo Invisible»** (`POST /api/reveal` con cabecera `X-Reveal-Action: 1`).
   - El resultado es idempotente: el participante puede volver a abrir su enlace todas las veces que necesite y siempre verá su misma asignación.

4. **Tarjeta Navideña Descargable (PNG HD 1080×1350)**:
   - Diseño navideño elegante (verde bosque, rojo oscuro, dorado y blanco cálido).
   - Botón **«Descargar mi tarjeta (PNG)»** que genera localmente una tarjeta personalizada en alta definición lista para guardar en la galería del teléfono.

5. **Persistencia Dual Resiliente (SQLite + Sello Criptográfico de Servidor)**:
   - Almacenamiento en **SQLite (`node:sqlite` nativo en modo WAL)** con limpieza automática de sorteos vencidos.
   - Además, cada enlace incluye en el fragmento `#...` (que los navegadores jamás envían a bots de previsualización) una **cápsula de respaldo doblemente cifrada con `SERVER_SEAL_SECRET` (AES-256-GCM exclusivo del servidor)**.
   - El organizador no puede descifrar esa cápsula aunque inspeccione el código o la URL (no posee `SERVER_SEAL_SECRET`), pero si el contenedor gratuito de Render se suspende o redespliega tras semanas de inactividad, el servidor verifica la firma criptográfica, restaura el registro en SQLite transparentemente y **los enlaces jamás dejan de funcionar**.

---

## 🏗️ Análisis de Alternativas Gratuitas de Alojamiento (2026)

| Plataforma | Costo | Límites Reales del Plan Gratuito | Persistencia / Suspensión | Veredicto |
| :--- | :--- | :--- | :--- | :--- |
| **Render Web Service** *(Desplegado)* | **$0** | 512 MB RAM, 750 hs/mes por workspace, 5 GB transferencia/mes. | Se duerme tras 15 min sin tráfico (~30-50 s en despertar); disco efímero en redeploy. **Resuelto al 100%** con nuestra persistencia dual SQLite + `SERVER_SEAL_SECRET` permanente en variables de entorno. | ✅ **Excelente y ya desplegado** con integración automática a GitHub. |
| **Render Postgres Free** | $0 (30 días) | 1 GB. **Expira a los 30 días** y se borra a los 44 días. | Pierde todos los datos al mes si no pasás a pago. | ❌ Descartado por vencimiento a los 30 días. |
| **Supabase Free** | $0 | 500 MB Postgres, 2 proyectos activos. | **Se pausa tras 7 días de inactividad** (requiere entrar al panel a reactivarlo). | ⚠️ Riesgoso para enlaces navideños abiertos semanas después. |
| **Cloudflare Workers + Assets (+ D1)** *(Incluido listo para usar)* | **$0** | Assets estáticos **ilimitados**, 100.000 req dinámicas/día, D1 SQLite 5 GB gratis. | **Nunca se duerme** (0 ms cold start) y **nunca expira**. | ✅ **La mejor alternativa serverless pura** (adaptador incluido en `cloudflare/worker.mjs` y `wrangler.toml`). |

---

## 🚀 Ejecución Local y Pruebas

Requisitos: **Node.js 22 o superior** (cero dependencias externas de `npm`: utiliza `node:http`, `node:crypto`, `node:sqlite` y `node:test` nativos).

```bash
# Ejecutar la suite completa de pruebas automatizadas
npm test

# Iniciar el servidor localmente en http://localhost:3000
npm start
```

---

## ☁️ Guía de Despliegue y Mantenimiento

### Opción 1: Render + GitHub (Despliegue Activo)

El repositorio incluye `render.yaml` preconfigurado:
- **Runtime**: Node.js (`node src/server.js`)
- **Health Check**: `/api/health`
- **Variables de entorno**:
  - `NODE_ENV=production`
  - `DEFAULT_EXPIRATION_DAYS=90`
  - `SERVER_SEAL_SECRET`: Clave aleatoria de 256 bits persistida en la configuración del servicio de Render. **Importante**: mantener el mismo `SERVER_SEAL_SECRET` garantiza que todos los enlaces generados sigan funcionando durante toda la Navidad incluso tras cualquier reinicio o redespliegue del contenedor gratuito.

Cada `git push` a la rama `main` en GitHub actualiza automáticamente el servicio en Render.

### Opción 2: Cloudflare Workers (Espejo Serverless 0 ms cold-start opcional)

Si en cualquier momento querés alojar una copia adicional sin tiempo de despertar:

```bash
npx wrangler login
npx wrangler secret put SERVER_SEAL_SECRET
npm run cf:deploy
```

---

## 🔒 Resumen de Seguridad

- **HTTPS obligatorio**: Redirección automática `308` cuando `X-Forwarded-Proto: http` en producción.
- **Headers de seguridad**: `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` (evita fugas del token por cabecera `Referer`).
- **No indexación**: `robots.txt` y `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet` en `/s/*` y `/api/*`.
- **Rate Limiting**: Protección en memoria por IP contra abuso automatizado tanto en creación de sorteos (`POST /api/draws`) como en apertura de sobres (`POST /api/reveal`).
- **Vencimiento automático**: Purga automática al iniciar y cada 30 minutos de cualquier sorteo cuya fecha `expires_at` haya caducado.
