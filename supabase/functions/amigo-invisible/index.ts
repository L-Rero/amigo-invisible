// Función de Supabase "amigo-invisible".
// Guarda los datos del amigo invisible en la tabla public.amigo_invisible, hace el sorteo
// y envía un correo a cada participante. Todo protegido con la contraseña del organizador.
//
// Secretos necesarios (Supabase → Edge Functions → Secrets):
//   CLAVE_ORGANIZADOR  contraseña para entrar en la página
//   SMTP_USER          tucorreo@gmail.com
//   SMTP_PASS          contraseña de aplicación de Gmail (16 letras)
//   FROM_NAME          (opcional) nombre del remitente, por defecto "Amigo Invisible"
//   SMTP_HOST          (opcional) por defecto smtp.gmail.com
//   SMTP_PORT          (opcional) por defecto 465 (Supabase bloquea los puertos 25 y 587)
// SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los pone Supabase automáticamente.

import { createClient } from 'npm:@supabase/supabase-js@2';
import nodemailer from 'npm:nodemailer@6';

const env = (k: string) => (Deno.env.get(k) ?? '').trim();
const ID = 'principal';
const TABLA = 'amigo_invisible';

type Persona = { nombre: string; email: string };
type Exclusion = { de: string; a: string };
type Asignacion = { de: Persona; a: Persona; enviado: boolean; error: string | null };
type Sorteo = { fecha: string; extra: Record<string, string>; asignaciones: Asignacion[] };

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-clave',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } });

class ErrorUsuario extends Error {
  constructor(msg: string, public status = 400) { super(msg); }
}

// ---------------------------------------------------------------- Sorteo
const clave = (s: unknown) => String(s ?? '').trim().toLowerCase();
const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function barajar<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function validar(ps: Persona[], exs: Exclusion[]) {
  if (!Array.isArray(ps) || ps.length < 3) throw new ErrorUsuario('Hacen falta al menos 3 participantes.');
  const nombres = new Set<string>(), emails = new Set<string>();
  for (const p of ps) {
    if (!String(p?.nombre ?? '').trim()) throw new ErrorUsuario('Hay un participante sin nombre.');
    if (!emailRe.test(String(p.email ?? '').trim())) throw new ErrorUsuario(`El correo de "${p.nombre}" no es válido.`);
    if (nombres.has(clave(p.nombre))) throw new ErrorUsuario(`El nombre "${p.nombre}" está repetido.`);
    if (emails.has(clave(p.email))) throw new ErrorUsuario(`El correo "${p.email}" está repetido.`);
    nombres.add(clave(p.nombre)); emails.add(clave(p.email));
  }
  for (const ex of exs ?? []) {
    if (!nombres.has(clave(ex.de)) || !nombres.has(clave(ex.a))) {
      throw new ErrorUsuario(`La restricción "${ex.de} → ${ex.a}" usa un participante que no existe.`);
    }
  }
}

export function sortear(ps: Persona[], exs: Exclusion[] = []) {
  validar(ps, exs);
  const n = ps.length;
  const idx = new Map(ps.map((p, i) => [clave(p.nombre), i]));
  const prohibido = ps.map((_, i) => new Set([i]));
  for (const ex of exs) prohibido[idx.get(clave(ex.de))!].add(idx.get(clave(ex.a))!);
  const opciones = ps.map((_, i) => [...Array(n).keys()].filter((j) => !prohibido[i].has(j)));
  const sinOpciones = opciones.findIndex((o) => o.length === 0);
  if (sinOpciones !== -1) throw new ErrorUsuario(`"${ps[sinOpciones].nombre}" no puede regalar a nadie con las restricciones actuales.`);

  const orden = barajar([...Array(n).keys()]).sort((x, y) => opciones[x].length - opciones[y].length);
  const asignado = new Array(n).fill(-1);
  const usado = new Array(n).fill(false);
  let pasos = 0;
  const resolver = (k: number): boolean => {
    if (k === n) return true;
    if (++pasos > 2_000_000) return false;
    const i = orden[k];
    for (const j of barajar(opciones[i])) {
      if (usado[j]) continue;
      usado[j] = true; asignado[i] = j;
      if (resolver(k + 1)) return true;
      usado[j] = false; asignado[i] = -1;
    }
    return false;
  };
  if (!resolver(0)) throw new ErrorUsuario('Es imposible hacer el sorteo con estas restricciones. Quita alguna e inténtalo de nuevo.');
  return ps.map((p, i) => ({ de: p, a: ps[asignado[i]] }));
}

// ---------------------------------------------------------------- Correo
const smtpHost = () => env('SMTP_HOST') || 'smtp.gmail.com';
const smtpConfigurado = () => Boolean(env('SMTP_USER') && env('SMTP_PASS'));
const remitente = () => ({ name: env('FROM_NAME') || 'Amigo Invisible', address: env('FROM_EMAIL') || env('SMTP_USER') });

function crearTransporte() {
  if (!smtpConfigurado()) throw new ErrorUsuario('El correo no está configurado: faltan los secretos SMTP_USER o SMTP_PASS en Supabase.');
  const port = Number(env('SMTP_PORT') || 465);
  return nodemailer.createTransport({
    host: smtpHost(),
    port,
    secure: env('SMTP_SECURE') ? env('SMTP_SECURE') === 'true' : port === 465,
    auth: { user: env('SMTP_USER'), pass: env('SMTP_PASS').replace(/\s+/g, '') },
    pool: true,
    maxConnections: 1,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
  });
}

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function construirCorreo({ de, a }: { de: Persona; a: Persona }, extra: Record<string, string>) {
  const lineas: [string, string][] = [];
  if (extra.evento) lineas.push(['Evento', extra.evento]);
  if (extra.presupuesto) lineas.push(['Presupuesto', extra.presupuesto]);
  if (extra.fecha) lineas.push(['Fecha del intercambio', extra.fecha]);
  const text = [
    `¡Hola ${de.nombre}!`, '',
    `En el sorteo del amigo invisible${extra.evento ? ` "${extra.evento}"` : ''} te ha tocado regalar a:`, '',
    `    ${a.nombre}`, '',
    ...lineas.map(([k, v]) => `${k}: ${v}`),
    ...(extra.mensaje ? ['', extra.mensaje] : []),
    '', '¡Shhh! Es un secreto. 🤫',
  ].join('\n');
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f6f1ea;font-family:Arial,Helvetica,sans-serif;color:#2b2b2b">
  <div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px;border:1px solid #e8dfd3">
    <p style="font-size:16px;margin:0 0 12px">¡Hola <strong>${esc(de.nombre)}</strong>!</p>
    <p style="font-size:15px;margin:0 0 20px">En el sorteo del amigo invisible${extra.evento ? ` <strong>${esc(extra.evento)}</strong>` : ''} te ha tocado regalar a:</p>
    <p style="font-size:28px;font-weight:bold;text-align:center;margin:0 0 20px;padding:18px;background:#fbeee6;border-radius:10px;color:#a3321f">🎁 ${esc(a.nombre)}</p>
    ${lineas.map(([k, v]) => `<p style="font-size:14px;margin:0 0 6px"><strong>${esc(k)}:</strong> ${esc(v)}</p>`).join('')}
    ${extra.mensaje ? `<p style="font-size:14px;margin:16px 0 0;white-space:pre-line">${esc(extra.mensaje)}</p>` : ''}
    <p style="font-size:13px;color:#777;margin:24px 0 0">¡Shhh! Es un secreto. 🤫</p>
  </div></body></html>`;
  return {
    from: remitente(),
    to: { name: de.nombre, address: de.email },
    subject: `🎁 Amigo invisible${extra.evento ? ` – ${extra.evento}` : ''}: ¡ya sabes a quién regalas!`,
    text, html,
  };
}

// deno-lint-ignore no-explicit-any
async function enviar(transporte: any, sorteo: Sorteo, filtro: (x: Asignacion) => boolean = () => true) {
  try {
    for (const x of sorteo.asignaciones) {
      if (!filtro(x)) continue;
      try {
        await transporte.sendMail(construirCorreo(x, sorteo.extra));
        x.enviado = true; x.error = null;
      } catch (e) {
        x.enviado = false; x.error = (e as Error).message;
      }
    }
  } finally {
    transporte.close();
  }
}

// ---------------------------------------------------------------- Base de datos
const db = () => createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

async function leer(): Promise<{ datos: Record<string, unknown>; sorteo: Sorteo | null }> {
  const { data, error } = await db().from(TABLA).select('datos, sorteo').eq('id', ID).maybeSingle();
  if (error) throw new Error(`Error de base de datos (¿has creado la tabla?): ${error.message}`);
  return { datos: data?.datos ?? {}, sorteo: data?.sorteo ?? null };
}
async function escribir(campos: { datos?: unknown; sorteo?: unknown }) {
  const { error } = await db().from(TABLA).upsert({ id: ID, ...campos, actualizado: new Date().toISOString() });
  if (error) throw new Error(`Error de base de datos (¿has creado la tabla?): ${error.message}`);
}

// Lo que se devuelve al navegador: nunca incluye a quién le toca cada uno.
const resumenPublico = (s: Sorteo | null) => s && {
  fecha: s.fecha,
  evento: s.extra.evento || '',
  participantes: s.asignaciones.map((x) => ({ nombre: x.de.nombre, email: x.de.email, enviado: x.enviado, error: x.error })),
};

// Limpia y limita lo que llega del navegador.
function limpiarDatos(d: Record<string, unknown> = {}) {
  const txt = (v: unknown, max = 500) => String(v ?? '').slice(0, max);
  const participantes = (Array.isArray(d.participantes) ? d.participantes : []).slice(0, 300).map((p: Record<string, unknown>) => ({
    id: txt(p?.id, 40), nombre: txt(p?.nombre, 100).trim(), email: txt(p?.email, 200).trim(),
  }));
  const exclusiones = (Array.isArray(d.exclusiones) ? d.exclusiones : []).slice(0, 2000).map((e: Record<string, unknown>) => ({
    de: txt(e?.de, 40), a: txt(e?.a, 40),
  }));
  return {
    participantes, exclusiones,
    evento: txt(d.evento, 200), presupuesto: txt(d.presupuesto, 100), fecha: txt(d.fecha, 100), mensaje: txt(d.mensaje, 2000),
  };
}

function igual(a: string, b: string) {
  const ea = new TextEncoder().encode(a), eb = new TextEncoder().encode(b);
  let r = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) r |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return r === 0;
}

// ---------------------------------------------------------------- Acciones
async function accion(nombre: string, body: Record<string, unknown>) {
  switch (nombre) {
    case 'estado': {
      const { datos, sorteo } = await leer();
      return { smtpConfigurado: smtpConfigurado(), remitente: smtpConfigurado() ? remitente().address : null, datos, ultimoSorteo: resumenPublico(sorteo) };
    }
    case 'guardar': {
      const datos = limpiarDatos(body.datos as Record<string, unknown>);
      await escribir({ datos });
      return { ok: true };
    }
    case 'probar-correo': {
      const t = crearTransporte();
      try { await t.verify(); } catch (e) { throw new ErrorUsuario(`No se pudo conectar con el servidor de correo: ${(e as Error).message}`, 502); } finally { t.close(); }
      return { ok: true };
    }
    case 'sorteo': {
      const datos = limpiarDatos(body.datos as Record<string, unknown>);
      await escribir({ datos });
      const nombreDe = new Map(datos.participantes.map((p) => [p.id, p.nombre]));
      const ps = datos.participantes.map(({ nombre, email }) => ({ nombre, email }));
      const exs = datos.exclusiones.map((e) => ({ de: nombreDe.get(e.de) ?? '?', a: nombreDe.get(e.a) ?? '?' }));
      validar(ps, exs);
      const t = crearTransporte();
      try { await t.verify(); } catch (e) {
        t.close();
        throw new ErrorUsuario(`No se pudo conectar con el servidor de correo, no se ha hecho el sorteo: ${(e as Error).message}`, 502);
      }
      let asignaciones;
      try { asignaciones = sortear(ps, exs); } catch (e) { t.close(); throw e; }
      const sorteo: Sorteo = {
        fecha: new Date().toISOString(),
        extra: { evento: datos.evento.trim(), presupuesto: datos.presupuesto.trim(), fecha: datos.fecha.trim(), mensaje: datos.mensaje.trim() },
        asignaciones: asignaciones.map((x) => ({ ...x, enviado: false, error: null })),
      };
      await escribir({ sorteo }); // se guarda antes de enviar, por si algo se corta a mitad
      await enviar(t, sorteo);
      await escribir({ sorteo });
      return resumenPublico(sorteo);
    }
    case 'reenviar': {
      const { sorteo } = await leer();
      if (!sorteo) throw new ErrorUsuario('Todavía no se ha hecho ningún sorteo.', 404);
      const email = clave(body.email);
      const nuevoEmail = String(body.nuevoEmail ?? '').trim();
      if (!email) throw new ErrorUsuario('Falta indicar a qué participante reenviar.');
      if (!sorteo.asignaciones.some((x) => clave(x.de.email) === email)) throw new ErrorUsuario('Ese participante no está en el último sorteo.', 404);
      let destino = email;
      if (nuevoEmail && clave(nuevoEmail) !== email) {
        if (!emailRe.test(nuevoEmail)) throw new ErrorUsuario(`El correo "${nuevoEmail}" no es válido.`);
        if (sorteo.asignaciones.some((x) => clave(x.de.email) === clave(nuevoEmail))) throw new ErrorUsuario(`El correo "${nuevoEmail}" ya lo tiene otro participante.`);
        for (const x of sorteo.asignaciones) {
          if (clave(x.de.email) === email) x.de = { ...x.de, email: nuevoEmail };
          if (clave(x.a.email) === email) x.a = { ...x.a, email: nuevoEmail };
        }
        destino = clave(nuevoEmail);
        // La lista de participantes guardada también se corrige.
        const { datos } = await leer();
        const lista = Array.isArray(datos.participantes) ? datos.participantes as Persona[] : [];
        for (const p of lista) if (clave(p.email) === email) p.email = nuevoEmail;
        await escribir({ datos, sorteo });
      }
      await enviar(crearTransporte(), sorteo, (x) => clave(x.de.email) === destino);
      await escribir({ sorteo });
      return resumenPublico(sorteo);
    }
    default:
      throw new ErrorUsuario('Acción desconocida.');
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    // GET sin contraseña: solo comprueba que todo funciona (lo usa el aviso de "mantener activo").
    if (req.method === 'GET') {
      await leer();
      return json({ ok: true, configurado: Boolean(env('CLAVE_ORGANIZADOR')) && smtpConfigurado() });
    }
    const claveOrg = env('CLAVE_ORGANIZADOR');
    if (!claveOrg) return json({ error: 'Falta el secreto CLAVE_ORGANIZADOR en Supabase.' }, 500);
    if (!igual(req.headers.get('x-clave') ?? '', claveOrg)) {
      await new Promise((r) => setTimeout(r, 800)); // frena a quien intente adivinarla
      return json({ error: 'Contraseña incorrecta.' }, 401);
    }
    const body = await req.json().catch(() => ({}));
    return json(await accion(String(body.accion ?? ''), body));
  } catch (e) {
    if (e instanceof ErrorUsuario) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: (e as Error).message || 'Error inesperado.' }, 500);
  }
});
