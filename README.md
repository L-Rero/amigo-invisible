# 🎁 Amigo invisible (versión online)

La página web se publica en **GitHub Pages**. Los datos y el envío de correos están en **Supabase**.
Los datos (participantes, restricciones y el último sorteo) se guardan en la base de datos de Supabase:
no caducan y puedes entrar desde cualquier ordenador o móvil con tu contraseña de organizador.

```
docs/                                  → la página (GitHub Pages)
supabase/tabla.sql                     → la tabla de la base de datos
supabase/functions/amigo-invisible/    → la función que guarda, sortea y envía los correos
.github/workflows/mantener-activo.yml  → visita Supabase cada 3 días para que no se pause
```

---

## Instalación en Supabase (unos 10 minutos, todo desde el panel web)

Puedes usar uno de los proyectos que ya tienes: la tabla se llama `amigo_invisible` y no toca nada más.

### 1. Crear la tabla
1. Abre tu proyecto en https://supabase.com/dashboard.
2. Menú izquierdo → **SQL Editor** → **New query**.
3. Pega el contenido de [`supabase/tabla.sql`](supabase/tabla.sql) y pulsa **Run**. Debe decir *Success*.

### 2. Crear la función
1. Menú izquierdo → **Edge Functions** → **Deploy a new function** → **Via Editor**.
2. Nombre de la función: **`amigo-invisible`** (exactamente así).
3. Borra el código de ejemplo y pega todo el contenido de
   [`supabase/functions/amigo-invisible/index.ts`](supabase/functions/amigo-invisible/index.ts).
4. Pulsa **Deploy function**.
5. Dentro de la función, ve a **Details** (o *Settings*), **desactiva "Verify JWT"**
   (puede llamarse *Enforce JWT verification*) y guarda.
   La función ya está protegida con tu propia contraseña de organizador.
6. Copia la **URL** de la función. Es algo como
   `https://abcdefghijklmno.supabase.co/functions/v1/amigo-invisible`.

### 3. Crear la contraseña de aplicación de Gmail
1. Tu cuenta de Google debe tener activada la **verificación en 2 pasos**.
2. Entra en https://myaccount.google.com/apppasswords, crea una (nombre: "Amigo invisible") y
   copia las 16 letras. **No uses tu contraseña normal de Gmail.**

### 4. Poner los secretos
Menú izquierdo → **Edge Functions** → **Secrets** (o *Manage secrets*). Añade:

| Nombre | Valor |
|---|---|
| `CLAVE_ORGANIZADOR` | la contraseña que tú quieras para entrar en la página |
| `SMTP_USER` | tu correo de Gmail |
| `SMTP_PASS` | la contraseña de aplicación de 16 letras |
| `FROM_NAME` | (opcional) el nombre que verán, p. ej. `Amigo Invisible Familia` |
| `SMTP_HOST` / `SMTP_PORT` | (opcional) solo si no usas Gmail; por defecto `smtp.gmail.com` y `465` |

> Supabase no deja enviar correo por los puertos 25 y 587, así que hay que usar el **465**.
> Gmail y Yahoo (`smtp.mail.yahoo.com`) funcionan. Outlook/Hotmail no, porque solo usa el 587.

### 5. Entrar en la página
1. Abre la página de GitHub Pages.
2. La primera vez pide la **dirección de la función** (la URL del paso 2.6) y tu **contraseña de organizador**.
3. Pulsa **Probar conexión**: debe salir "Conexión correcta".

Para que la página no pida la dirección y funcione el aviso de "mantener activo",
pon la URL en [`docs/config.js`](docs/config.js) (o pásamela y lo hago yo).

---

## ¿Se pueden perder los datos?

- Los datos están en la base de datos de Supabase y **no caducan**.
- En el plan gratuito, Supabase **pausa** los proyectos que no se usan durante 7 días. Pausar no borra
  nada, pero la página deja de funcionar hasta que lo reactives desde el panel (botón *Restore*).
  Para evitarlo, el aviso automático [`mantener-activo`](.github/workflows/mantener-activo.yml)
  visita la función cada 3 días. Solo funciona si la URL está en `docs/config.js`.
- GitHub desactiva los avisos automáticos de un repositorio que lleva 60 días sin cambios. Si eso
  pasa, te avisará por correo y podrás reactivarlo con un clic en la pestaña **Actions**.

## Seguridad

- Sin la contraseña de organizador no se puede ver ni cambiar nada, ni enviar correos.
- La tabla está cerrada: solo la función puede leerla. La clave pública de Supabase no da acceso.
- La página nunca muestra a quién le toca cada uno. Ese dato solo está en los correos y, por si hay
  que reenviarlo, en la columna `sorteo` de la tabla. No la mires si quieres jugar sin saberlo. 😉

## Uso

- Los datos se guardan solos (verás "✓ Guardado").
- **Corregir correo**: si el correo de alguien estaba mal escrito o no le ha llegado, en "Último sorteo"
  pulsa *Corregir correo*, escribe el bueno y pulsa *Guardar y reenviar*. Le llega con la misma pareja,
  sin repetir el sorteo.
- **Reenviar**: vuelve a mandar el mismo correo a esa persona.
- Gmail acepta las direcciones que no existen y después te manda a tu bandeja un aviso de
  "no entregado". Si te llega uno, usa *Corregir correo* con esa persona.

## Pruebas (para desarrolladores)

`test/e2e.test.js` monta en local una copia de Supabase (Postgres + PostgREST), ejecuta la función real
con Deno, usa un servidor de correo de prueba y prueba la página en un navegador.
`test/sorteo.test.ts` prueba el algoritmo del sorteo con Deno.
