# Maksy To-Do List

Aplicación web de gestión de tareas construida con HTML, CSS y JavaScript vanilla.
Usa Firebase Auth (Google) para el login y Cloud Firestore para persistir las tareas.

Demo: https://maksy-todo-list-db.vercel.app/

<img width="1903" height="992" alt="Captura de la aplicación" src="https://github.com/user-attachments/assets/75bd3289-c59b-4bd6-a019-1a6aa6b4dc6f" />

## Funcionalidad

- Login con Google y cierre de sesión.
- Varias listas ("cards"), normales o de regalos, cada una con días activos opcionales.
- Listas de regalos con moneda (pesos argentinos o dólares), alta de regalos con nombre, precio y link, y total al final de la card.
- Detección automática del precio desde el link del producto (JSON-LD, OpenGraph o microdata), siempre editable a mano.
- En las listas de regalos, marcar un regalo descuenta su precio del total.
- Tareas por día, con progreso, edición de texto y link, y borrado.
- Mover una tarea o todas las del día a otro día/lista.
- Estado de error visible con botón para reintentar.

No incluye integraciones de terceros más allá de Firebase.

## Estructura

```text
index.html        Estructura, configuración pública de Firebase y CDN
styles.css        Tokens y estilos (responsive en 450px)
script.js         Estado, render del DOM y eventos
auth.js           Login/logout con Google
firebase.js       CRUD de tareas y cards en Firestore
utils.js          Generador de UUID
api/price.js      Función serverless que detecta precio y moneda desde un link
firestore.rules   Reglas de seguridad de Firestore
firebase.json     Configuración para desplegar las reglas
.firebaserc       Proyecto por defecto de la CLI (todo-f9a42)
Assets/           Iconos de la interfaz
```

## Ejecutar en local

Al ser archivos estáticos alcanza con cualquier servidor HTTP:

```sh
python3 -m http.server 5173
```

También sirve la extensión **Live Server** de VS Code, que por defecto abre en
`http://127.0.0.1:5500`. En ese caso conviene entrar por
`http://localhost:5500`, porque `127.0.0.1` no está entre los dominios
autorizados de Firebase Auth (se puede agregar en Authentication → Settings →
Authorized domains).

El puerto que uses tiene que estar también en las restricciones por referrer de
la API key (ver Seguridad). El login con Google requiere que el dominio esté
autorizado en Firebase Console → Authentication → Settings → Authorized domains
(`localhost` suele estar incluido). No abras el HTML con `file://`: no hay
origen y el login no funciona.

## Detección automática de precio

Al pegar el link de un producto en el modal de regalo, la app consulta
`/api/price?url=...` e intenta completar precio y moneda. También hay un botón
para ejecutarlo a mano desde el modal y desde la edición del regalo.

La detección es *best-effort* y nunca bloquea el alta: si la tienda no expone el
precio (o lo renderiza con JavaScript, bloquea bots o usa una moneda distinta de
ARS/USD), se muestra un aviso y el precio se completa manualmente. Fuentes, en
orden de prioridad: `product:price:amount`, JSON-LD (`Product`/`Offer`),
`og:price:amount` y microdata.

La función `api/price.js` es la única que descarga la página (el navegador no
puede hacerlo por CORS). Valida que la URL sea `http/https` pública, resuelve el
DNS y bloquea redes privadas, `localhost` y redirecciones internas para evitar
SSRF; además limita el tamaño y el tiempo de respuesta.

Con `python3 -m http.server` el endpoint `/api/price` no existe, así que la
detección muestra el aviso de fallback. Para probarla en local hace falta
[Vercel CLI](https://vercel.com/docs/cli):

```sh
vercel dev
```

## Seguridad

### Reglas de Firestore

Con la CLI instalada (`firebase --version`):

```sh
firebase login
firebase deploy --only firestore:rules
```

Las reglas permiten a cada usuario solo sus documentos y, además, impiden
cambiar `userid` en un update: sin eso, una cuenta podría reasignar sus
documentos a otra cuenta.

### Restringir la API key

La `apiKey` de Firebase es pública por diseño, pero debe limitarse en
Google Cloud Console → APIs & Services → Credentials → la key del proyecto:

- **Application restrictions** → HTTP referrers:
  - `https://maksy-todo-list-db.vercel.app/*`
  - `https://todo-f9a42.firebaseapp.com/*` ← el iframe de Firebase Auth
  - `http://localhost:5500/*` ← Live Server (usar `localhost`, no `127.0.0.1`)
  - `http://127.0.0.1:5500/*`
  - Si usás `python3 -m http.server 5173`, agregá también
    `http://localhost:5173/*` y `http://127.0.0.1:5173/*`.
  - Si usás previews de Vercel, agregá el patrón que corresponda
    (`https://*.vercel.app/*` funciona pero es amplio).
  - Si cambiás el `authDomain`, agregá también ese dominio.

> Sin el patrón de `firebaseapp.com` el login falla con
> `API_KEY_HTTP_REFERRER_BLOCKED`, porque el popup de Google Auth se sirve
> desde el `authDomain` y no desde el dominio del sitio.
- **API restrictions** (opcional): limitar a Identity Toolkit, Token Service,
  Firebase Installations y Cloud Firestore. Probar el login después de aplicarlo.

### App Check

El código ya carga el SDK y activa App Check cuando hay una site key
(`APP_CHECK_SITE_KEY` en `index.html`). Se usa el proveedor
**reCAPTCHA Enterprise**, dentro de **Google Cloud Fraud Defense**; las claves
de "reCAPTCHA Classic" (v3) ya no se pueden crear.

1. En Google Cloud Console → [Fraud Defense](https://console.cloud.google.com/security/recaptcha),
   con el proyecto `todo-f9a42`: habilitar la API de reCAPTCHA Enterprise si lo
   pide y crear una clave de tipo **Web** para el dominio de producción.
   No agregar `localhost` a una clave de producción y dejar sin marcar
   "Use checkbox challenge".
2. Firebase Console → App Check → Apps → registrar la app web con
   **reCAPTCHA Enterprise**, pegando esa clave.
3. Pegar la site key (es pública) en `APP_CHECK_SITE_KEY`.
4. Verificar en App Check → APIs → Cloud Firestore que llegan tokens
   (modo monitoreo).
5. Recién entonces activar **Enforce** para Firestore, para no bloquear la app.

Para probar en local sin clave de producción se usa el proveedor de depuración
(ver App Check → Apps → *Manage debug tokens*). `index.html` lo activa **solo**
cuando el host es `localhost` o `127.0.0.1`, así que no afecta a producción:

```html
<script>
    if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
        self.FIREBASE_APPCHECK_DEBUG_TOKEN =
            localStorage.getItem("appcheck-debug-token") || true;
    }
</script>
```

La consola imprime un token que hay que registrar en App Check. Para fijarlo y
que no se regenere (por ejemplo al borrar datos del sitio), ejecutar una vez en
la consola del navegador:

```js
localStorage.setItem("appcheck-debug-token", "el-uuid-registrado")
```

El mensaje `Firebase App Check debug token: ...` se imprime siempre mientras el
modo depuración esté activo; es informativo, no un error.

### Otros

- El SDK de Firebase se carga por CDN (build **compat** 13.3.0, que mantiene la
  API v8 y añade `ReCaptchaEnterpriseProvider`) con `integrity` (SRI) y versión
  fijada.
- No se registran usuarios ni tokens en consola.
- Si usaste una versión anterior con integración de Habitica, la app borra
  automáticamente las credenciales que habían quedado en `localStorage`.
