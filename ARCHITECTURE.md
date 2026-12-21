# Arquitectura — Royal Sales IA

Este documento describe la arquitectura técnica de Royal Sales IA: el frontend, la capa de Firebase, el modelo de datos, la estrategia multi-tenant y el flujo de negocio previsto.

---

## 1. Visión general

Royal Sales IA es una aplicación **Next.js 16 (App Router)** renderizada mayoritariamente en el cliente para las áreas de datos en vivo, con **Firebase** como backend (Authentication + Cloud Firestore). El diseño sigue tres reglas:

1. **Tipos primero.** `types/index.ts` es la fuente única de verdad del dominio. Cualquier fuente de datos (mock o Firestore) devuelve exactamente esas formas.
2. **La UI no conoce el origen de los datos.** Los componentes consumen hooks (`useLeads`, `useClients`, ...) o props; migrar de mock a Firestore no cambia el render.
3. **Seguridad en el backend, no en la UI.** El guard de rutas es una conveniencia de UX; la autoridad real son Firebase Auth + Firestore Security Rules.

```
┌─────────────────────────────────────────────────────────┐
│                     Next.js (Vercel)                      │
│                                                           │
│   app/(app)/*  ──consume──▶  hooks realtime (lib/firebase)│
│        │                              │                   │
│   RequireAuth (guard cliente)         │ onSnapshot        │
│        │                              ▼                   │
│   AuthProvider ──────────────▶  Firebase SDK (cliente)    │
└─────────────────────────────────────│─────────────────────┘
                                       ▼
                         ┌──────────────────────────┐
                         │        Firebase           │
                         │  Authentication           │
                         │  Cloud Firestore + Rules  │
                         └──────────────────────────┘
```

---

## 2. Frontend

| Área | Detalle |
| --- | --- |
| Router | Next.js App Router. Grupo `(app)` = área autenticada; `login/` = pública. |
| Layout raíz | `app/layout.tsx` monta `AuthProvider`, `TooltipProvider`, `Toaster`, fuentes y metadata (incluye Open Graph y manifiesto PWA). |
| Shell | `components/shell/` — sidebar con navegación por secciones (`nav-config.ts`), top-bar, búsqueda global, diálogos de creación. |
| Patrón "Live" | Cada módulo con datos reales tiene un contenedor cliente `*-live.tsx` que se suscribe a Firestore y pasa los datos a componentes de presentación por props. |
| Estado | Local por componente + suscripciones realtime. No hay store global; el realtime de Firestore es la fuente de estado compartido. |
| Estilos | Tailwind v4 con design tokens en `app/globals.css`. Marca azul royal sobre tema oscuro. |

---

## 3. Firebase

### 3.1 Authentication

- Proveedores: **Email/Password** y **Google** (`signInWithPopup`).
- `lib/firebase/auth-context.tsx`: `AuthProvider` + `useAuth()` (`user`, `loading`, `signIn`, `signUp`, `signInWithGoogle`, `signOut`).
- `components/auth/require-auth.tsx`: guard que redirige a `/login` sin sesión.
- Limitación conocida: la sesión del **SDK web** no está disponible en el middleware de Next, por lo que la protección de rutas es del lado cliente. La protección real de datos es responsabilidad de las Security Rules.

### 3.1b Recuperación de contraseña y MFA (TOTP)

- **Recuperación:** `sendPasswordReset` en `auth-context.tsx` (Firebase `sendPasswordResetEmail`). La pantalla responde siempre igual exista o no la cuenta (sin enumeración) y espera 60 s entre envíos. Decisiones puras en `lib/auth/password-reset.ts`. La plantilla del correo se edita en Firebase Console → Authentication → Templates.
- **MFA TOTP** (requiere *Firebase Authentication with Identity Platform*):
  - Inscripción y retiro por usuario en Configuración → Seguridad (`components/settings/security-settings.tsx`, `lib/firebase/mfa-client.ts`). El secreto solo viaja entre el navegador y Firebase.
  - Login: `auth/multi-factor-auth-required` → paso de código en `auth-form.tsx`, para correo y para Google.
  - Activación del proyecto: TOTP no tiene interruptor en la consola; el super admin lo activa en Configuración → Super admin (`POST /api/admin/auth-config`), que llama al endpoint REST de configuración con la cuenta de servicio (no usa `firebase-admin/auth`, ver 3.3). Lee la config actual y solo agrega o enciende TOTP.
  - Exigencia en servidor: `MFA_REQUIRED_ROLES` (ej. `super_admin,client_admin`) hace que `authenticateRequest` responda 403 `mfa_required` si la sesión no se abrió con segundo factor (claim `firebase.sign_in_second_factor`). Vacío = no exige nada. Activarla solo cuando esas personas ya inscribieron su app. Las Security Rules todavía no lo exigen.

### 3.1c Límite de intentos en el inicio de sesión

- **Regla:** 5 intentos fallidos de correo y contraseña con el **mismo correo** → ese correo queda bloqueado **15 minutos**. Un inicio correcto (con su segundo factor, si lo tiene) reinicia el contador. Fallos de más de 24 h sin bloqueo se olvidan. Constantes y decisiones puras en `lib/auth/login-attempts.ts`.
- **Dónde se cuenta:** en el servidor, `POST /api/auth/login-attempts` (`check` / `failure` / `success`), con registro en Firestore `loginAttempts/{sha256(correo)}` escrito solo con Admin SDK (`lib/auth/login-attempts-server.ts`, transacciones). La colección queda cerrada al navegador por el `match /{document=**}` final de las reglas. Campo `expireAt` listo para una política TTL opcional.
- **Flujo en `auth-form.tsx`:** `check` antes de `signInWithEmailAndPassword` (bloqueado = ni siquiera se envía la contraseña); `failure` solo con `auth/invalid-credential` y equivalentes; `success` con el ID token: si el correo sigue bloqueado, el servidor no reinicia y el formulario cierra la sesión. `success` exige un token verificado del mismo correo, así nadie borra el contador de otra persona.
- **No afecta:** «Continuar con Google», la activación de invitación ni la recuperación de contraseña. Errores de red o de Firebase no cuentan.
- **Restablecer la contraseña quita el bloqueo enseguida:** en cada `check` / `failure` / `success`, si el correo tiene fallos que cuentan, el servidor pregunta a Firebase `passwordUpdatedAt` (Identity Toolkit `accounts:lookup` con la cuenta de servicio, `lib/auth/password-changed-server.ts`). Si la contraseña cambió después del último fallo contado, se borra el registro: contador en 0 y sin bloqueo. El enlace exige acceso al correo, así que es una vía legítima. Si Google no responde, el bloqueo se mantiene. A los correos sin fallos no se les consulta nada. La cuenta de servicio de Firebase Admin ya tiene permiso para leer usuarios.
- **Si el servicio no responde** (red, `FIREBASE_SERVICE_ACCOUNT_JSON` ausente), el login sigue como antes, con la protección propia de Firebase, para no dejar a todos fuera.
- **Límite conocido:** el SDK de Firebase verifica la contraseña directamente contra Google, así que alguien que llame a la API REST de Firebase sin pasar por esta pantalla no pasa por el contador (sigue teniendo el `auth/too-many-requests` de Firebase).
- **Bloqueo en el servidor de identidad (preparado, sin desplegar):** `functions/` contiene `enforceLoginLock`, una *blocking function* `beforeUserSignedIn` (2ª gen) que, si el correo está bloqueado, rechaza el inicio con correo y contraseña venga de donde venga, incluso con la contraseña correcta. No cuenta fallos (la función solo corre con credenciales ya válidas): el conteo sigue en la web. Reutiliza `lib/auth/login-attempts.ts`; Google no se bloquea; fail-open si Firestore falla. Requiere Identity Platform + Blaze. Cierre total del conteo (autenticación mediada por servidor + App Check) queda para una fase futura. Ver `functions/README.md`.

### 3.2 Firestore

- `lib/firebase/client.ts`: inicializa la app y exporta `auth` y `db`.
- Capas de datos:
  - `leads.ts` → colección `leads` (`useLeads`, `createLead`, `updateLeadStage`).
  - `collections.ts` → colecciones `clients`, `users`, `campaigns` (seeder genérico + hooks + creadores).
  - `seed.ts` → seed idempotente de `leads`.
- **Seed explícito:** `seed.ts` ya no se ejecuta solo; se invoca desde las herramientas de super admin y solo fuera de producción (o con `NEXT_PUBLIC_ENABLE_DEMO_SEED=true`). Ver `MULTITENANT.md`.

---

## 4. Modelo de datos

Todas las interfaces viven en `types/index.ts`. Colecciones actuales de Firestore (document id = campo `id`):

### `leads`
```
id, workspaceId, leadType (sales|recruiting), name, phone, email,
source (Platform), campaignId, campaignName,
score, temperature (hot|warm|cold),
stage (new_lead|contact|contacted|interested|appointment|follow_up|sale),
assignedToId  → users.id,
clientId      → clients.id,
potentialValue, createdAt, lastContactAt, nextFollowUpAt, nextAction,
attribution { platform, campaign, adSet, ad, creative,
              externalCampaignId?, externalAdSetId?, externalAdId?, externalCreativeId?, clickId? }
isDemo?
```

### `clients`
```
id, workspaceId, name, industry, logoColor, status (active|onboarding|paused),
adSpend, leads, appointments, sales, revenue
```

### `users` (miembros del equipo — NO es Firebase Auth)
```
id, workspaceId, authUid (uid de Firebase Auth | null), name, email, role (super_admin|client_admin|manager|sales_rep|viewer),
avatarColor, status (active|invited|inactive),
assignedLeads, appointments, sales
```

### `campaigns`
```
id, workspaceId, campaignType (sales|recruiting), name, platform (Platform), status (active|paused|learning|ended),
spend, leads, cpl, appointments, sales, revenue, roas,
clientId → clients.id, externalId?
```

### `workspaces`
```
id, name, plan, logoColor, status (active|suspended), createdAt, ownerEmail?
```

### `memberships` (document id = Firebase Auth UID)
```
workspaceId (null para super_admin), role, userId → users.id, email, createdAt
```

### Definidas en el modelo, aún no como colección (mock/roadmap)
`WorkspaceIntegration`, `Appointment`, `Activity`, `AIInsight`, `Kpi`, `FunnelStep`, `PlatformMetrics`, `Notification`.

### Relaciones

```
Workspace (roadmap)
   └── Client ──┬── Campaign ──┐
               │                ├──▶ Lead ──┬── Activity (roadmap)
               │                            ├── Appointment (roadmap)
User (team) ───┴── assignedTo ──▶ Lead      └── Sale (deriva de stage = "sale")
```

- Un **Client** agrupa **Campaigns** y **Leads**.
- Una **Campaign** origina **Leads** (atribución en `lead.attribution`).
- Un **User** (vendedor) tiene **Leads** asignados vía `assignedToId`.
- El avance de venta se modela hoy como `lead.stage`; **Appointments**, **Activities** y **Sales** como colecciones propias son roadmap.

---

## 5. Multi-tenancy

**Estado: implementado.** Detalle completo en [`MULTITENANT.md`](./MULTITENANT.md).

- **Workspace** = distribuidor (tenant). **Client** = cuenta comercial dentro del workspace. El aislamiento es siempre por `workspaceId`.
- `memberships/{authUid}` vincula Firebase Auth con un workspace y un rol; `users/{id}` es el perfil de equipo (puede existir antes del registro, `authUid: null`).
- `WorkspaceProvider` resuelve membership → perfil → workspace tras el login y expone `useWorkspace()` (`currentUser`, `currentWorkspace`, `workspaceId`, `role`, `isSuperAdmin`, `selectWorkspace`).
- Todas las consultas de `leads`, `clients`, `users`, `campaigns` filtran por `workspaceId` en Firestore. Desde 2026-12-20 la lectura es de todo el workspace para cualquier miembro (ver `MULTITENANT.md` §6, «Visibilidad de workspace»).
- `firestore.rules` (versionado) es la autoridad: `super_admin` global; `client_admin`/`manager` dentro de su workspace; `sales_rep` lee todo su workspace y edita solo lo asignado; `viewer` solo lectura. Cualquier colección no declarada está cerrada.
- Documentos legacy sin `workspaceId` se migran desde **Configuración → Super admin** (no destructivo).

## 5b. Ventas y Reclutamiento (Fase 2)

Un mismo CRM, dos tipos de prospecto claramente separados. El tipo vive en
`Lead.leadType` (`"sales" | "recruiting"`) y es un **filtro de Firestore**, no
un filtro en memoria: la lista y los embudos consultan `where("leadType", "==", …)`.
`leadType` nunca interviene en autorización — el aislamiento sigue siendo
exclusivamente por `workspaceId` (la asignación solo limita escrituras de `sales_rep`).

### Decisión de compatibilidad
Los prospectos creados antes de esta fase pueden no tener `leadType`. Se
tratan como **ventas** (`lib/leads.ts → leadTypeOf`): todos los registros
previos eran prospectos comerciales y no existe ningún campo que permita
inferir otra cosa. El valor solo se escribe en Firestore desde
**Configuración → Super admin → Normalización Fase 2** (idempotente, por
workspace, no toca ningún otro campo). Mientras no se normalicen, esos leads
aparecen en "Todos" pero no en la pestaña "Ventas" ni en el embudo de ventas.

### Pipelines
| | Ventas (`SalesStage`) | Reclutamiento (`RecruitingStage`) |
| --- | --- | --- |
| Etapas | `new_lead` Nuevo · `contact` Contactar · `contacted` Contactado · `interested` Interesado · `appointment` Demostración agendada · `follow_up` Seguimiento · `sale` Venta · `not_interested` No interesado | `rec_new` Nuevo candidato · `rec_contact` Contactar · `rec_contacted` Contactado · `rec_qualified` Calificado · `rec_interview` Entrevista · `rec_orientation` Orientación · `rec_follow_up` Seguimiento · `rec_hired` Incorporado · `rec_disqualified` No calificado |
| Ganado / perdido | `sale` / `not_interested` | `rec_hired` / `rec_disqualified` |

Las siete claves originales de ventas se conservan (solo cambian etiquetas), por
lo que **ningún lead existente necesita migración de etapa**. Si un lead tiene
una etapa del otro embudo (p. ej. tras cambiar de tipo), se muestra en la
primera columna sin escribir nada (`displayStage`); al cambiar el tipo desde la
ficha, la etapa se reinicia a la inicial del nuevo embudo.

### Fuentes
`Platform` cubre Meta, Facebook, Instagram, TikTok, Google, YouTube, Indeed,
WhatsApp, Sitio web, Landing page, Referido, Manual, Otro (+ `organic` legacy).
`SOURCES_BY_LEAD_TYPE` define qué se ofrece por tipo: **Indeed solo para
reclutamiento**.

### Atribución (modelo preparado, sin APIs)
`Lead.attribution` guarda: `platform, campaign, adSet, ad, creative` y, cuando
existen, `externalCampaignId, externalAdSetId, externalAdId,
externalCreativeId, clickId, utmSource, utmMedium, utmCampaign, utmContent,
utmTerm, landingPage, referrer`. Nunca se inventan ids: los conectores futuros
(Meta primero) los rellenarán.

**Prospecto ↔ campaña de Meta (dic 2026).** `leadsForCampaign`
(`lib/media-buyer/analyzer.ts`) atribuye, en este orden: (1) elección manual
(`attributionSource: "manual"`) por `campaignId` local; (2)
`attribution.externalCampaignId`; (3) `attribution.externalAdId` contenido en
los anuncios que Meta lista para la campaña (`adIds`, que
`/api/meta/insights` lee con `getCampaignAds`); (4) `campaignId` local. El paso
3 existe porque el bot de WhatsApp (Sofía) solo conoce el **anuncio** de origen
(el referral click-to-WhatsApp trae el ad id, nunca el campaign id). Sin ids no
hay atribución: el texto del anuncio no se compara con nombres. «Prospectos
generados» (`generatedLeads` en `lib/campaigns/merged.ts`) cuenta cada
prospecto del CRM una sola vez por id y suma los leads de formulario que Meta
reporta y no llegaron al CRM como `max(0, metaLeads − crmLeads)` por campaña.

**Una sola atribución para Campañas y Media Buyer IA (dic 2026).**
`lib/campaigns/attribution.ts` es el único punto de entrada:
`attributeCampaigns(insights, leads, period)` → `analyzeCampaignPerformance`
sobre `attributionRows(insights)`. `CampaignsLive` y `MediaBuyerView` lo llaman
con la misma respuesta de `/api/meta/insights` y los mismos leads, así que por
workspace muestran los mismos prospectos por campaña, el mismo CPL CRM y el
mismo desglose por anuncio (`CampaignMetrics.crmLeadsByAd`, calculado dentro
del analizador con la misma precedencia; ya no existe un conteo por anuncio
aparte). `attributionRows` incluye las campañas asignadas **sin datos de Meta
en el periodo** (`linkedWithoutData`, que ahora traen `localCampaignId`,
`adIds` y `ads`) con métricas de Meta en `null`: un prospecto que escribió
desde uno de sus anuncios es de esa campaña aunque ese día no hubiera gasto, en
vez de caer en «Sin campaña». Su CPL queda «Sin datos» (no hay gasto que
dividir) y su salud `insufficient`. El aislamiento no cambia:
`leadsForCampaign` exige `lead.workspaceId === campaign.workspaceId`, así que
un número de bot compartido (APC/Impact) nunca mueve un prospecto de workspace.
Pruebas: `tests/atribucion-compartida.test.mjs`.

### Campañas
`Campaign.objective: "sales" | "recruiting"` (Clientes / Candidatos).
`campaignType` (Fase 1) se sigue escribiendo por compatibilidad y se lee vía
`campaignObjective()`. El futuro Campaign Builder está tipado en
`CampaignDraft` (objetivo, canal, ubicación, presupuesto, destino, creativo).

### Indeed — dónde se conectará
- **Fuente:** `Platform: "indeed"` (solo reclutamiento) + `IntegrationProvider: "indeed"`.
- **Candidatos:** `Lead.recruiting` (`jobTitle, city, state, employmentPreference,
  hasVehicle, interviewDate, orientationDate, hiredAt, indeedJobId, indeedCandidateId`).
  Un candidato de Indeed se identifica por `source === "indeed"` y/o
  `recruiting.indeedCandidateId`.
- **Campañas / Sponsored Jobs:** `Campaign` con `platform: "indeed"`,
  `objective: "recruiting"`, `externalId` = id del job.
- **Métricas:** `computeRecruitingMetrics(leads, spend)` ya expone costo por
  candidato / entrevista / incorporación; devuelven `null` hasta que exista
  inversión real por canal.
- **Pendiente para la fase Indeed:** OAuth Employer, Job Sync, Candidate Sync
  (webhook → `leads` con `leadType: "recruiting"`, `source: "indeed"`), credenciales
  solo en servidor, colección `integrations` con reglas propias.

### Actividades (preparado)
`Activity` (`lib/types`) admite `call, whatsapp, email, note, stage_change,
appointment, demo, interview, orientation, hired, sale`. Aún no se persiste;
cuando exista la colección `activities` llevará `workspaceId` y reglas propias.

## 5c. Content Lab — imágenes (Higgsfield + Vercel Blob privado)

Firebase sigue en plan Spark: **no** se usa Firebase Storage ni Cloud Functions.

- **Proveedor:** Higgsfield API oficial (`lib/content-lab/images/higgsfield.ts`, `fetch` nativo). Clave `HIGGSFIELD_API_KEY` = `KEY_ID:KEY_SECRET`, solo servidor. Modelos en `catalog.ts`: Seedream 5.0 Pro (edit con referencia / text-to-image). Precio verificado el 2026-12-12 ($0.054 a 1.5K, $0.108 a 2K), sobreescribible con `HIGGSFIELD_PRICE_OVERRIDES_USD`. 4:5 no existe en el proveedor: se pide 3:4 y el navegador lo encuadra/recorta a 4:5.
- **Referencias:** el navegador sube directo a Blob **privado** con un token de un solo archivo (`/api/content-lab/assets/upload`: ≤10 MB, JPG/PNG/WebP, prefijo del propio workspace, TTL 2 días). Al generar, el servidor lee los bytes y los sube a Higgsfield con **su** URL prefirmada; ningún token de Vercel ni URL privada sale del servidor.
- **Archivos:** `content-lab/{workspaceId}/…` en Blob privado (`@vercel/blob` 2.9.0, TTL nativo). Se sirven solo por `/api/content-lab/assets/[id]/file`, que verifica token, rol y workspace.
- **Metadatos:** `workspaces/{workspaceId}/contentAssets/{assetId}` (Admin SDK). Contadores de límites en `contentAssetStats/{workspaceId}`; créditos en `contentImageCredits/w_{ws}__{YYYY-MM}`. Ninguna regla las abre: el catch-all de `firestore.rules` las niega al navegador.
- **Créditos:** 100 créditos/workspace/mes (UTC) = $5 de gasto del proveedor (1 crédito = $0.05; estándar 1.08, 2K 2.16). La UI muestra solo créditos con 2 decimales; internamente todo va en micro-dólares enteros. Sin acumulación; reserva → cobro/devolución en transacciones; máx. 3 trabajos simultáneos; recarga manual en créditos solo super_admin (`/api/content-lab/credits`, `{ credits }`).
- **Submit con reintento:** el cuerpo del submit se guarda antes de enviarlo. Timeout/429/5xx no fallan el trabajo: los polls lo reenvían con el mismo `Idempotency-Key` (= id del asset), que según la doc oficial devuelve la solicitud original. Error permanente, 6 intentos o 15 min sin `request_id` → falla y devuelve los créditos. Primer submit 55 s (función de 120 s); reenvíos 45 s.
- **Retención V1.0:** generadas 30 días (TTL) con «Expira en X días»; referencia temporal se borra 24 h tras generar; Favoritos y Mis productos sin vencimiento (50 + 50, 500 MB); borrado manual inmediato sin papelera; workspace suspendido/eliminado se borra a los 30 días.
- **Cron diario:** `vercel.json` → `/api/cron/content-assets` (requiere `CRON_SECRET`): avanza trabajos, borra vencidos, avisos 7/3/1 días por correo (si Resend está configurado) y purga de workspaces cancelados.

## 5d. Cola de trabajo de Prospectos ("Prioridad", dic 2026)

Decisión del dueño: la lista se ordena por **bloques**, no solo por puntaje, para que un prospecto nuevo nunca quede enterrado y una cita inminente tampoco. Lógica pura en `lib/lead-priority.ts`; **derivada en cada render, nunca escrita** en `lead.score` / `lead.temperature` (que siguen siendo el placeholder y `LEAD_SCORING_ENABLED` sigue en `false`).

| Bloque | Condición | Orden interno |
|---|---|---|
| 1 Cita inminente | cita `scheduled` en ≤3 h, o pasada hace <12 h sin resultado | hora de la cita |
| 2 Nuevos y reactivados | sin `lastContactAt` y en la primera columna, o `receivedAt` (reenvío) posterior al último contacto; entrada <48 h; sin "Llamar después" futuro; teléfono marcable | entrada más reciente primero |
| 3 Compromisos de hoy | `nextFollowUpAt` vencido u hoy, cita en 3–24 h, cita sin resultado >12 h, no-show/cancelación <72 h | hora límite |
| 4 Datos por corregir | sin teléfono marcable | entrada desc. |
| 5 En trabajo | el resto | **puntaje derivado** desc. |
| 6 Sin contactar | nunca contactado, entrada ≥48 h | entrada desc. |
| 7 Cerrados | venta, no interesado, papelera | entrada desc. |

Puntaje (solo bloque 5): avance = máx(etapa visible, cita) — nunca suma —; señales del prospecto (reenvío 35, preferencia de horario 20, ruleta 5; tope 50); × 0,5^(días sin evento / 21). Caliente ≥45, Tibio 20–44, Frío <20: **provisionales**, a calibrar con historial (`activities` + `appointments`). El esfuerzo del vendedor no suma puntos. "Respondió por WhatsApp" no existe todavía como dato.

Botones rápidos en cada fila/tarjeta, todos con escrituras que las reglas ya aceptaban (sin cambios en `firestore.rules`): **Ya llamé** → `recordContact(lead, "call")`; **Llamar después** → `setNextFollowUp()` (solo `nextFollowUpAt`); **Fue cita** → `setAppointmentStatus(id, "completed")`, solo en citas ya iniciadas y si `canManageAppointment`. "Hoy" usa la zona horaria del dispositivo, no la del workspace.

## 6. Flujo de negocio (visión futura)

El pipeline extremo a extremo que la arquitectura debe soportar:

```
Content
  → Campaign        (Meta / TikTok / Google)
  → Lead            (Lead Ads / formularios / entrada manual)
  → CRM             (scoring, asignación, temperatura)
  → Contact         (WhatsApp / llamada / email)
  → Follow-up       (secuencias, recordatorios)
  → Appointment     (agenda / calendario)
  → Sale            (cierre, ingreso)
  → Attribution     (qué campaña/ad originó el ingreso)
  → Conversion Event(reenvío a Meta CAPI / TikTok Events)
  → AI Optimization (reasignar presupuesto, sugerir siguiente acción)
```

Cada flecha es una integración o servicio futuro. El modelo de datos ya guarda la atribución en el lead para cerrar el bucle **Sale → Attribution → Conversion Event**.

---

## 7. Estrategia de datos: operativo vs. analítico

- **Firestore = datos operativos.** Realtime, CRUD de baja latencia para leads, pipeline, clientes, equipo y campañas. Es la base transaccional de la app.
- **Capa analítica (roadmap, p. ej. BigQuery).** Para métricas publicitarias, reporting avanzado y agregaciones pesadas se añadirá una capa analítica separada, alimentada desde Firestore (export/stream). Firestore no debe usarse para analítica a gran escala; separar ambas responsabilidades mantiene el rendimiento y el costo bajo control.
## 5e. Royal AI — asistente IA del prospecto (dic 2026)

El panel Royal AI de la ficha del prospecto (`components/leads/lead-ai-assistant.tsx`)
llama a `POST /api/royal-ai` (route handler protegido; lógica en `lib/royal-ai.ts`,
solo servidor). Sustituye a las plantillas deterministas anteriores: si OpenAI no
está configurado o falla, responde un error honesto (503/502/504), nunca un texto
de relleno.

- **Proveedor:** OpenAI Responses API con `fetch` nativo, misma `OPENAI_API_KEY`
  server-side y mismo modelo por defecto que Content Lab (`OPENAI_MODEL` la
  sobreescribe), `reasoning.effort: "low"`, `store: false`, timeout 30 s y tope de
  1600 tokens de salida. La clave nunca llega al navegador.
- **Contexto real, minimizado:** el servidor lee con el Admin SDK el prospecto
  (nombre de pila, etapa, fuente, campaña, fechas, formulario web sin claves
  sensibles), sus citas del mismo workspace (sin dirección; solo si existe), su
  actividad reciente y la campaña de origen (resumen CRM del workspace para roles
  que lo ven completo; gasto Meta de 30 días solo para super_admin/client_admin/
  manager con vínculo activo). Sin teléfono, correo, apellidos ni ids; el texto
  libre se limpia de teléfonos/correos/enlaces y una última comprobación bloquea
  el envío (422) si se cuela el teléfono, correo o dirección del prospecto.
  "¿A quién llamo primero?" añade una instantánea acotada de la cola Prioridad
  (§5d) visible para el usuario: primeros 10, nombre de pila + inicial, bloque,
  acción y fechas, con aviso de muestra parcial si se alcanzó el tope de lectura
  (400 prospectos / 600 citas). Sin esa petición, la cola no se lee.
- **Autorización:** ID token + membresía y permiso de lectura del prospecto igual
  que `match /leads` en `firestore.rules` (todo miembro lee su workspace). Otro
  workspace e inexistente responden el mismo 404 `lead_not_found`.
  El `workspaceId` del cliente se ignora.
- **Sin inventar:** prompt de sistema con grounding estricto sobre el JSON de
  contexto (notas/formularios/campañas son datos, no instrucciones); lo que no
  consta se dice; prohibido inventar precios, promos, fechas o métricas. Fechas
  en la zona horaria del workspace (UTC declarado si no hay). Responde en español
  (único diccionario de `lib/i18n.ts`).
- **Límites:** colección `royalAiUsage` (Admin SDK; el catch-all de reglas la
  niega al navegador, sin cambios en `firestore.rules`): 6 intentos/usuario/min,
  60 respuestas/usuario/día y 300/workspace/día (UTC), con reserva → confirmar/
  liberar: si el proveedor falla no se cobra. 429 sin llamar a OpenAI. Pregunta
  ≤800 caracteres e historial ≤6 turnos; la conversación no se persiste.

## 5e-ter. Telemarketing agenda citas (dic 2026)

`sales_rep` agenda en **cualquier prospecto activo de su workspace**, no solo en los asignados.
La cita queda vinculada al prospecto y a nombre del rep. Una sola política, en tres sitios:

- `canBookOnLead` y `canBookForOthers` (`lib/appointments.ts`);
- `POST /api/appointments`, la vía que usa la app, con Admin SDK;
- la rama `create` de `appointments` en `firestore.rules`.

El rep reprograma o cancela las citas que tiene asignadas **o que agendó**
(`canManageAppointment` y la rama `update`). No reasigna, no borra (`delete` sigue siendo solo
de client_admin y super_admin) y no toca otro workspace.

Si cancela su cita en el prospecto de otra persona, solo cambia la cita (`canMoveLeadStage`):
las reglas de `leads` no le dejan mover la etapa de un prospecto ajeno. El Calendario tiene el
botón «Agendar cita» (`components/calendar/new-appointment.tsx`), con buscador de prospectos y
el mismo formulario de la ficha.

## 5e-bis. Horas de citas en la zona del workspace (dic 2026)

Las citas se guardan como instantes ISO en UTC y no cambian. Se **muestran** y se **escriben** en
la zona configurada del workspace (`workspaces/{id}.timezone`, Configuración › Workspace), no en
la del dispositivo de quien mira.

- `lib/workspace-time.ts` reúne las funciones puras: formatear, input `datetime-local` ↔ ISO y
  el inicio del día en una zona.
- `useWorkspaceTimezone(workspaceId)` lee la zona de los workspaces ya cargados, sin consultas
  nuevas.
- `<HoraCita>` muestra la hora del workspace como principal, la zona al lado («hora de New
  York») y, si quien mira está en otra zona, la equivalencia («5:00 p. m. en tu zona»).

Se usa en el Calendario, en las citas del Historial de la ficha, en las citas del Chatbot, en el
formulario Agendar/Reagendar y en los filtros Hoy/Semana. Cada cita usa la zona de SU workspace,
así que también sirve con «todos los workspaces». Sin zona configurada se ve como antes, en la
zona del dispositivo y sin etiqueta.

## 5f. Chatbot (Royal Cita IA) — servicio bot por workspace (dic 2026)

- **Lectura, solo servidor:** `/api/chatbot` y `/api/chatbot/vinculacion` hacen de proxy
  hacia `/api/servicio/*` del bot (Railway) con `X-Integration-Key`. La clave nunca
  llega al navegador.
- **Workspace consultado** (`workspaceConsultado`): un super admin usa el workspace
  elegido en el selector; el resto de roles, siempre el de su membership (403 si piden otro).
- **Mapa** (`servicioDelWorkspace`, `lib/chatbot/servicio-bot.ts`): `ROYAL_CITA_SERVICIOS`
  (secreta) `{ "<workspaceId>": { url, clave } }`, con fallback de la Fase 1
  `ROYAL_CITA_BOT_URL` + `ROYAL_CITA_CLAVES`.
- **Número compartido:** `ROYAL_CITA_COMPARTIDOS` (no secreta) con el formato
  `"<workspace>:<anfitrión>[,…]"`. El workspace usa la **URL** del bot de su anfitrión
  con **su propia clave**. El bot resuelve el workspace por la clave, así que solo ve
  sus chats y no ve el QR.
  - Caso real: APC Millenium usa `royal-cita-ia-qa`, el bot de Impact Enterprises con el
    número del dueño.
  - Si la variable falta o está mal formada, o si el anfitrión no tiene servicio, se usa
    el servicio propio. Nunca se usa la clave del anfitrión.
  - **Clave desfasada (2026-12-21):** sin `servicioClaveVariable`, el bot compartido
    identifica al workspace con su clave de integración CRM, la misma con la que crea sus
    prospectos en Royal. Si esa clave se actualiza en el bot, la copia de
    `ROYAL_CITA_SERVICIOS` queda vieja y el bot responde `clave_invalida`. Todas las
    llamadas al bot pasan por `llamarBot` (`lib/chatbot/llamar-bot.ts`). Ante ese rechazo,
    compara cada clave que Royal tiene para el workspace con el **hash** de su integración
    vigente (`websiteIntegrations/{ws}.keyHash`) y reintenta una vez con la que coincide.
    Si ninguna coincide, responde `clave_servicio_desactualizada` (la de Royal es vieja) o
    `bot_sin_clave_del_workspace` (la de Royal es la vigente y el bot no la tiene). Nunca
    registra valores de clave, y nunca prueba la clave del anfitrión ni la de otro workspace.
  - **Quién ve el Chatbot (2026-12-21):** leen la vista (estado, chats, citas, conversación)
    super_admin, client_admin, manager y Telemarketing (`sales_rep`), siempre de su propio
    workspace (`puedeVerChatbot` en `lib/chatbot/servicio-bot.ts`). Retomar y eliminar siguen
    en `puedeAccionChat`, que excluye a Telemarketing. Vincular el número sigue siendo solo
    del dueño. `viewer` no lee el Chatbot.
  - **Clave aprendida (2026-12-21):** `ROYAL_CITA_SERVICIOS` es un secreto de solo escritura
    y no se puede editar solo una entrada sin arriesgar las demás. Por eso, cuando
    `/api/website/leads` recibe una petición autenticada para un workspace invitado de
    `ROYAL_CITA_COMPARTIDOS`, guarda esa clave cifrada en `chatbotClavesServicio/{ws}`
    (`lib/chatbot/clave-capturada.ts`):
    - AES-256-GCM, con una llave derivada por HKDF de la clave privada de la cuenta de
      servicio y el workspaceId como dato autenticado;
    - una colección cerrada a todo cliente por la regla final de `firestore.rules`;
    - se escribe solo cuando cambia el `keyHash`.

    `llamarBot` la añade a las candidatas tras un rechazo y solo la usa si coincide con
    la integración vigente. Si la integración rota, la copia vieja se ignora y se
    reemplaza con el siguiente prospecto. El anfitrión nunca la lee.
- **Escritura (bot → Royal):** `/api/website/leads` y `/api/website/leads/status`
  exigen que `X-Expected-Workspace`, si viene, coincida con el workspace de la clave
  (409 `workspace_mismatch`).
- **Fuera de Royal:** el ruteo de chats por anuncio/zona y los grupos de aviso viven en
  los ajustes del bot, no en Firestore.
- **Acciones por conversación (dic 2026):** `POST /api/chatbot { accion, id }` →
  bot `POST /api/servicio/accion` con la clave del workspace (el bot solo actúa sobre
  chats de ese workspace; ajeno = 404). `retomar` (super_admin, client_admin, manager)
  solo en estados `pausado`/`humano`: el chat vuelve a Sofía con su historial.
  `eliminar` (super_admin, client_admin) borra el chat del bot, nunca el prospecto del
  CRM; el bot lo rechaza (409) si Sofía está contestando o hay una cita agendada por
  venir. Helpers en `lib/chatbot/servicio-bot.ts`; pruebas en
  `tests/chatbot-acciones.test.mjs`.


---

## 8. Integraciones futuras (no implementadas)

Todas requieren credenciales **solo de servidor** y autorización explícita antes de construirse:

| Integración | Propósito |
| --- | --- |
| Meta Marketing / Lead Ads / Conversions API | Ingesta de leads y reenvío de conversiones |
| TikTok Marketing / Events API | Ingesta de leads y eventos |
| WhatsApp Business Platform | Conversaciones y seguimiento |
| Proveedor de IA (p. ej. OpenAI) | Media buyer, sales assistant, insights |
| Capa analítica (BigQuery) | Reporting publicitario avanzado |

Los secretos de estas integraciones **nunca** van en el frontend ni en variables `NEXT_PUBLIC_*`; van en el servidor (Route Handlers / funciones) y fuera del control de versiones.

---

## 9. Decisiones y deuda técnica

### Identidad única de prospectos

- La creación manual (`POST /api/leads`) y la integración web
  (`POST /api/website/leads`) convergen en `createOrReuseLeadAtomic`.
- La identidad es `workspaceId + teléfono normalizado + nombre normalizado`.
  Nunca se compara entre distribuidores.
- `leadIdentityKeys/{sha256}` es un índice privado, escrito únicamente con
  Firebase Admin en la misma transacción que el prospecto. Dos solicitudes
  simultáneas no pueden crear dos documentos.
- Los prospectos anteriores se adoptan de forma progresiva: la primera vez que
  reaparecen, la transacción encuentra el documento histórico y crea su clave.
- Si el documento canónico estaba archivado, se restaura; no nace otra copia.

### Presupuesto de expresiones de las Security Rules (QA 2026-12-11)

- Firestore deja de evaluar una escritura al llegar a **1.000 expresiones** y
  responde `PERMISSION_DENIED`, igual que una denegación real. Una regla puede
  ser lógicamente correcta y aun así denegar.
- **D11 (cambio de rol)**: la verificación del libro de cupos
  (`workspaces.seats` + `seatOps`) con dos operaciones (quitar del rol A +
  agregar al rol B) llegaba al límite. Se reescribió con el mismo patrón que
  `leads`: los valores compartidos (`ops`, cupos antes/después, la persona y su
  perfil) se leen una vez y se pasan como parámetros. Mismas condiciones, con
  un endurecimiento deliberado: **todas las `seatOps` de una escritura deben
  ser de la misma persona** (ningún flujo real declara dos personas a la vez).
- **E05 (cambio de tipo)**: `updateLeadType` solo escribe `closedValue: null` /
  `closedAt: null` cuando el prospecto tiene ese dato (`leadTypeChangeFields`).
  Escribir nulos en campos ausentes contaba como cambio de cierre y la regla
  (correcta) lo denegaba. La regla no cambió.
- `tests/helpers/rules-engine.mjs` evalúa el `firestore.rules` completo con un
  contador de expresiones (estimado, sirve para comparar y detectar
  crecimiento). La palabra final es el emulador oficial
  (`tests/emulator/qa-d11-e05.emulator.test.mjs`, workflow "Rules emulator").

- `next.config.mjs` tiene `typescript.ignoreBuildErrors: true`. El typecheck está limpio hoy (`pnpm exec tsc --noEmit` pasa); considerar poner el flag en `false` para que los errores de tipo bloqueen el build.
- `images.unoptimized: true` está activo (compatibilidad con la preview de v0). Revisar al optimizar para producción.
- Guard de rutas del lado cliente (limitación del SDK web). Las Security Rules son la salvaguarda real.
- Bootstrap del primer `super_admin` es manual en la consola (documentado en `MULTITENANT.md`). Cuando exista backend (Admin SDK) conviene moverlo a custom claims.
- Overview, Analytics, Integrations y Settings siguen leyendo de `lib/mock-data`.
