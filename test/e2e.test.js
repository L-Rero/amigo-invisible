// Prueba completa en local de la versión online, imitando Supabase:
//   Postgres + PostgREST (la API de datos de Supabase) + la función real ejecutada con Deno
//   + un servidor SMTP de prueba + la página servida desde otro origen (como GitHub Pages).
// Requiere: Postgres en marcha con la base "supa" preparada, y las rutas en POSTGREST_BIN / DENO_BIN.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execSync } = require('child_process');
const { SMTPServer } = require('smtp-server');
const { simpleParser } = require('mailparser');
const { chromium } = require('playwright');

const RAIZ = path.join(__dirname, '..');
const JWT_SECRET = 'secreto-de-pruebas-de-al-menos-32-caracteres!!';
const CLAVE = 'turrón-2026';
const P = { pgrst: 3001, gateway: 54321, deno: 8000, web: 4000, smtp: 2525 };
const API = `http://localhost:${P.gateway}/functions/v1/amigo-invisible`;
const procesos = [];
const servidores = [];
const recibidos = [];

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(payload) {
  const h = b64({ alg: 'HS256', typ: 'JWT' }), p = b64(payload);
  return `${h}.${p}.${crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url')}`;
}
const SERVICE_KEY = jwt({ role: 'service_role', iss: 'supabase' });
const ANON_KEY = jwt({ role: 'anon', iss: 'supabase' });

const psql = (sql) => execSync(`su postgres -c "psql -qtA supa -c \\"${sql}\\""`).toString().trim();

async function esperar(url, ms = 60000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    try { const r = await fetch(url); if (r.status < 500) return; } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('No arranca ' + url);
}

function lanzar(cmd, args, env) {
  const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => process.env.VERBOSE && process.stdout.write(d));
  p.stderr.on('data', (d) => process.env.VERBOSE && process.stderr.write(d));
  procesos.push(p);
  return p;
}

let denoEnv;
async function arrancarFuncion(extra = {}) {
  const viejo = procesos.find((p) => p.esFuncion);
  if (viejo) { viejo.kill(); await new Promise((r) => viejo.once('exit', r)); procesos.splice(procesos.indexOf(viejo), 1); }
  const p = lanzar(process.env.DENO_BIN, ['run', '-A', '--quiet', '--node-modules-dir=none', path.join(RAIZ, 'supabase/functions/amigo-invisible/index.ts')], { ...denoEnv, ...extra });
  p.esFuncion = true;
  await esperar(`http://localhost:${P.deno}/`, 120000);
}

test.before(async () => {
  psql('delete from amigo_invisible');

  lanzar(process.env.POSTGREST_BIN, [], {
    PGRST_DB_URI: 'postgres://authenticator:auth@localhost:5432/supa', PGRST_DB_SCHEMAS: 'public',
    PGRST_DB_ANON_ROLE: 'anon', PGRST_JWT_SECRET: JWT_SECRET, PGRST_SERVER_PORT: String(P.pgrst),
  });

  // "Pasarela" que imita las URLs de Supabase: /rest/v1/* y /functions/v1/amigo-invisible
  const gw = http.createServer((req, res) => {
    let destino;
    if (req.url.startsWith('/rest/v1/')) destino = { port: P.pgrst, path: req.url.slice('/rest/v1'.length) };
    else if (req.url.startsWith('/functions/v1/amigo-invisible')) destino = { port: P.deno, path: '/' };
    else { res.writeHead(404); return res.end(); }
    const pr = http.request({ host: '127.0.0.1', port: destino.port, path: destino.path, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode, r.headers); r.pipe(res);
    });
    pr.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(pr);
  });
  await new Promise((r) => gw.listen(P.gateway, r));
  servidores.push(gw);

  // La página, servida desde otro origen (como GitHub Pages), con config.js apuntando a la función
  const web = http.createServer((req, res) => {
    const f = req.url.split('?')[0];
    if (f === '/config.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(`window.AMIGO_API_URL = '${API}';`); }
    const file = path.join(RAIZ, 'docs', f === '/' ? 'index.html' : f);
    if (!file.startsWith(path.join(RAIZ, 'docs')) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => web.listen(P.web, r));
  servidores.push(web);

  const smtp = new SMTPServer({
    disabledCommands: ['STARTTLS'],
    onAuth(a, _s, cb) { a.username === 'org@test.com' && a.password === 'apppassword' ? cb(null, { user: a.username }) : cb(new Error('Credenciales incorrectas')); },
    onRcptTo(addr, _s, cb) { addr.address.endsWith('@rebota.com') ? cb(new Error('Buzón inexistente')) : cb(); },
    onData(stream, s, cb) { simpleParser(stream).then((m) => { recibidos.push({ rcpt: s.envelope.rcptTo.map((r) => r.address), mail: m }); cb(); }, cb); },
  });
  await new Promise((r) => smtp.listen(P.smtp, '127.0.0.1', r));
  servidores.push(smtp);

  denoEnv = {
    SUPABASE_URL: `http://localhost:${P.gateway}`, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, CLAVE_ORGANIZADOR: CLAVE,
    SMTP_HOST: '127.0.0.1', SMTP_PORT: String(P.smtp), SMTP_USER: 'org@test.com', SMTP_PASS: 'app password', FROM_NAME: 'Amigo Invisible',
  };
  await esperar(`http://localhost:${P.pgrst}/`);
  await arrancarFuncion();
});

test.after(async () => {
  for (const p of procesos) p.kill();
  for (const s of servidores) await new Promise((r) => s.close(r));
});

const PERSONAS = [['Miguel', 'miguel@test.com'], ['Jorge', 'jorge@test.com'], ['Ana', 'ana@gmial.com'], ['Lucía', 'lucia@test.com'], ['Pepe', 'pepe@rebota.com']];

async function nuevaPagina(browser) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  page.errores = [];
  page.on('pageerror', (e) => page.errores.push(e.message));
  await page.goto(`http://localhost:${P.web}/`);
  return page;
}
async function entrar(page, clave = CLAVE) {
  await page.fill('#loginClave', clave);
  await page.click('#btnEntrar');
}

test('seguridad: sin contraseña no se puede hacer nada, y la tabla no es accesible desde fuera', async () => {
  let r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"accion":"estado"}' });
  assert.equal(r.status, 401);
  r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-clave': 'mala' }, body: '{"accion":"sorteo"}' });
  assert.equal(r.status, 401);
  // CORS para la página en otro dominio
  r = await fetch(API, { method: 'OPTIONS', headers: { Origin: 'https://l-rero.github.io', 'Access-Control-Request-Headers': 'x-clave,content-type' } });
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.match(r.headers.get('access-control-allow-headers'), /x-clave/);
  // GET de "mantener activo"
  r = await fetch(API);
  assert.deepEqual(await r.json(), { ok: true, configurado: true });
  // La clave pública (anon) de Supabase no puede leer ni escribir la tabla
  psql("insert into amigo_invisible(id, datos) values ('x', '{}')");
  r = await fetch(`http://localhost:${P.gateway}/rest/v1/amigo_invisible?select=*`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` } });
  assert.ok(r.status === 401 || r.status === 403 || (await r.json()).length === 0, 'anon no debe ver datos');
  r = await fetch(`http://localhost:${P.gateway}/rest/v1/amigo_invisible`, { method: 'POST', headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}`, 'Content-Type': 'application/json' }, body: '{"id":"hack"}' });
  assert.ok(r.status >= 400);
  psql("delete from amigo_invisible where id='x'");
});

test('flujo completo online: entrar, guardar en Supabase, sortear, corregir correo', async () => {
  const browser = await chromium.launch();
  try {
    let page = await nuevaPagina(browser);
    // Contraseña incorrecta
    await entrar(page, 'otra');
    await page.waitForSelector('#loginMsg .msg.err');
    assert.match(await page.textContent('#loginMsg'), /incorrecta/);
    assert.equal(await page.isHidden('#app'), true);
    // Correcta
    await entrar(page);
    await page.waitForSelector('#app:not([hidden])');
    await page.waitForSelector('#smtpText:has-text("org@test.com")');
    await page.click('#btnProbar');
    await page.waitForSelector('#smtpMsg .msg.ok');

    await page.fill('#evento', 'Navidad online');
    await page.fill('#presupuesto', '25 €');
    for (const [n, e] of PERSONAS) {
      await page.fill('#nuevoNombre', n); await page.fill('#nuevoEmail', e); await page.click('#formPart button');
    }
    await page.selectOption('#excDe', { label: 'Miguel' }); await page.selectOption('#excA', { label: 'Jorge' });
    await page.check('#excAmbos'); await page.click('#formExc button');
    await page.waitForSelector('#guardado:has-text("✓ Guardado")');

    // Se guarda en la base de datos
    const guardado = JSON.parse(psql("select datos from amigo_invisible where id='principal'"));
    assert.equal(guardado.participantes.length, 5);
    assert.equal(guardado.exclusiones.length, 2);
    assert.equal(guardado.evento, 'Navidad online');

    // "Otro dispositivo": navegador nuevo, sin nada guardado localmente -> ve los mismos datos
    const otro = await nuevaPagina(browser);
    await entrar(otro);
    await otro.waitForSelector('#app:not([hidden])');
    assert.equal(await otro.textContent('#numPart'), '5');
    assert.equal(await otro.textContent('#numExc'), '2');
    assert.equal(await otro.inputValue('#evento'), 'Navidad online');
    await otro.context().close();

    // Recordar la contraseña al volver a abrir
    await page.reload();
    await page.waitForSelector('#app:not([hidden])');
    assert.equal(await page.textContent('#numPart'), '5');

    // Sorteo
    await page.click('#btnSorteo');
    await page.waitForSelector('#sorteoMsg .msg:not(.info)', { timeout: 30000 });
    assert.match(await page.textContent('#sorteoMsg'), /1 correo\(s\) no se pudieron enviar/); // pepe@rebota.com
    assert.equal(await page.locator('#listaRes .tag.ok').count(), 4);
    assert.equal(recibidos.length, 4);
    assert.doesNotMatch(await page.content(), /te ha tocado/);

    const asign = {};
    for (const { rcpt, mail } of recibidos) {
      const de = PERSONAS.find((p) => p[1] === rcpt[0]);
      assert.ok(de);
      assert.match(mail.subject, /Navidad online/);
      assert.match(mail.text, new RegExp(`Hola ${de[0]}!`));
      assert.match(mail.text, /Presupuesto: 25 €/);
      asign[de[0]] = PERSONAS.find((p) => mail.text.includes(`    ${p[0]}\n`))[0];
    }
    assert.notEqual(asign.Miguel, 'Jorge');
    assert.notEqual(asign.Jorge, 'Miguel');
    for (const [d, a] of Object.entries(asign)) assert.notEqual(d, a);
    const paraPepe = PERSONAS.map((p) => p[0]).find((n) => n !== 'Pepe' && !Object.values(asign).includes(n));

    // Corregir el correo de Pepe -> le llega con la misma asignación
    const fila = page.locator('#listaRes li', { hasText: 'pepe@rebota.com' });
    await fila.locator('.b-edit').click();
    await fila.locator('.res-edit input').fill('pepe@test.com');
    await fila.locator('.res-edit button[type=submit]').click();
    await page.waitForSelector('#resMsg .msg.ok', { timeout: 20000 });
    assert.equal(recibidos.length, 5);
    assert.deepEqual(recibidos[4].rcpt, ['pepe@test.com']);
    assert.ok(recibidos[4].mail.text.includes(`    ${paraPepe}\n`));
    assert.equal(await page.locator('#listaRes .tag.ok').count(), 5);

    // Corregir el de Ana (Gmail lo dio por enviado pero estaba mal escrito)
    const filaAna = page.locator('#listaRes li', { hasText: 'ana@gmial.com' });
    await filaAna.locator('.b-edit').click();
    await filaAna.locator('.res-edit input').fill('ana@gmail.com');
    await filaAna.locator('.res-edit button[type=submit]').click();
    await page.waitForSelector('#resMsg:has-text("ana@gmail.com")', { timeout: 20000 });
    assert.deepEqual(recibidos[5].rcpt, ['ana@gmail.com']);
    assert.ok(recibidos[5].mail.text.includes(`    ${asign.Ana}\n`));

    // Las correcciones quedan guardadas en la base de datos (lista y sorteo)
    const datos = JSON.parse(psql("select datos from amigo_invisible where id='principal'"));
    assert.ok(datos.participantes.some((p) => p.email === 'pepe@test.com'));
    assert.ok(datos.participantes.some((p) => p.email === 'ana@gmail.com'));
    assert.equal(psql("select count(*) from amigo_invisible where sorteo is not null"), '1');

    // Reiniciar la función (como hace Supabase entre peticiones) no pierde nada
    await arrancarFuncion();
    page = await nuevaPagina(browser);
    await entrar(page);
    await page.waitForSelector('#resultado:not([hidden])');
    assert.equal(await page.locator('#listaRes .tag.ok').count(), 5);
    assert.equal(await page.locator('#listaRes li', { hasText: 'pepe@test.com' }).count(), 1);
    assert.equal(await page.textContent('#numPart'), '5');
    if (process.env.CAPTURA) await page.screenshot({ path: process.env.CAPTURA, fullPage: true });

    // Salir pide la contraseña de nuevo
    await page.click('#btnSalir');
    await page.waitForSelector('#login:not([hidden])');
    await page.reload();
    await page.waitForSelector('#login:not([hidden])');
    assert.deepEqual(page.errores, []);
  } finally {
    await browser.close();
  }
});

test('contraseña de Gmail mal puesta: avisa y no hace el sorteo', async () => {
  await arrancarFuncion({ SMTP_PASS: 'mala' });
  const antes = recibidos.length;
  const fechaAntes = psql("select sorteo->>'fecha' from amigo_invisible where id='principal'");
  const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-clave': CLAVE }, body: JSON.stringify({ accion: 'sorteo', datos: JSON.parse(psql("select datos from amigo_invisible where id='principal'")) }) });
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /no se ha hecho el sorteo/);
  assert.equal(recibidos.length, antes);
  assert.equal(psql("select sorteo->>'fecha' from amigo_invisible where id='principal'"), fechaAntes);
  await arrancarFuncion();
});

test('sorteo imposible por restricciones: avisa y no envía nada', async () => {
  const antes = recibidos.length;
  const datos = {
    participantes: [{ id: 'a', nombre: 'A', email: 'a@t.com' }, { id: 'b', nombre: 'B', email: 'b@t.com' }, { id: 'c', nombre: 'C', email: 'c@t.com' }],
    exclusiones: [{ de: 'b', a: 'a' }, { de: 'c', a: 'a' }],
  };
  const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-clave': CLAVE }, body: JSON.stringify({ accion: 'sorteo', datos }) });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /imposible/);
  assert.equal(recibidos.length, antes);
});
