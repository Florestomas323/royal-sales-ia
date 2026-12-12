# functions/ — blocking function de inicio de sesión

Proyecto separado del build de Next/Vercel (excluido en `tsconfig.json`, sin dependencias en el `package.json` raíz). Una sola función:

- **`enforceLoginLock`** — `beforeUserSignedIn` (2ª gen, `us-central1`). Si el correo está bloqueado en `loginAttempts/{sha256(correo)}` (5 fallos → 15 min), rechaza el inicio con correo y contraseña **venga de donde venga** (pantalla web o API REST de Identity Toolkit), incluso con la contraseña correcta.

## Qué hace y qué no

- **No cuenta fallos.** Identity Platform solo llama a la función cuando la contraseña ya es correcta; los fallos los sigue contando la app web (`POST /api/auth/login-attempts`). La función solo lee, nunca escribe.
- **Mismas reglas que la web:** importa `lib/auth/login-attempts.ts` (lógica pura). La decisión está en `src/lock-decision.ts` y la prueba la suite raíz (`tests/login-lock-blocking.test.mjs`).
- **Restablecer la contraseña quita el bloqueo:** usa `tokensValidAfterTime` del evento (cambia cuando cambia la contraseña). Resolución de 1 s.
- **Google y otros proveedores** no se bloquean (igual que hoy en la web).
- **Fail-open:** si Firestore falla o tarda más de 3 s, deja entrar y registra `login lock check failed open`. Nunca registra el correo.

## Requisitos (acción del dueño, una sola vez)

1. Firebase Console → Authentication → **Upgrade a Identity Platform**.
2. Plan **Blaze** con facturación y **alerta de presupuesto** (las alertas avisan, no cortan).

## Desplegar (todavía NO)

```bash
firebase deploy --only functions:auth-blocking --project <id-del-proyecto>
```

`predeploy` instala y compila (`npm install && npm run build`). La CLI registra la función como *before sign-in* del proyecto. Usar siempre `--only functions:auth-blocking`: un `firebase deploy` sin filtro también publicaría las reglas de Firestore, que se publican a mano en la consola.

Si la región de Firestore no es `us-central1`, cambiar `region` en `src/index.ts` a la misma región antes del primer despliegue.

## Verificación tras desplegar (cuenta QA)

1. Bloquear un correo QA desde la web (5 contraseñas incorrectas).
2. `POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=<apiKey pública>` con la contraseña **correcta** → debe responder error con «Cuenta bloqueada por demasiados intentos…».
3. Tras 15 min, o tras restablecer la contraseña, el mismo POST entra.
4. Un correo sin bloqueo entra normal; «Continuar con Google» entra aunque el correo esté bloqueado.

## Quitarla (rollback)

Firebase Console → Authentication → Settings → Blocking functions → *Before sign in*: ninguna. Luego `firebase functions:delete enforceLoginLock --region us-central1`.
