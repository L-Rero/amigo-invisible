// Pruebas del algoritmo del sorteo (se ejecutan con Deno, sobre el mismo archivo que usa Supabase).
import { assert, assertEquals, assertNotEquals, assertThrows } from 'jsr:@std/assert@1';

Deno.serve = (() => ({})) as never; // evita arrancar el servidor al importar
const { sortear } = await import('../supabase/functions/amigo-invisible/index.ts');

const gente = (n: number) => Array.from({ length: n }, (_, i) => ({ nombre: `P${i}`, email: `p${i}@x.com` }));

Deno.test('cada uno regala a una persona distinta y nadie a sí mismo', () => {
  for (let r = 0; r < 2000; r++) {
    const ps = gente(3 + (r % 15));
    const res = sortear(ps);
    assert(res.every((x) => x.de !== x.a));
    assertEquals(new Set(res.map((x) => x.a.nombre)).size, ps.length);
  }
});

Deno.test('respeta restricciones', () => {
  const ps = [{ nombre: 'Miguel', email: 'm@x.com' }, { nombre: 'Jorge', email: 'j@x.com' }, { nombre: 'Ana', email: 'a@x.com' }, { nombre: 'Lucía', email: 'l@x.com' }];
  for (let r = 0; r < 3000; r++) {
    const m = Object.fromEntries(sortear(ps, [{ de: 'Miguel', a: 'Jorge' }, { de: 'Jorge', a: 'Miguel' }]).map((x) => [x.de.nombre, x.a.nombre]));
    assertNotEquals(m.Miguel, 'Jorge');
    assertNotEquals(m.Jorge, 'Miguel');
  }
});

Deno.test('es aleatorio (9 combinaciones posibles con 4)', () => {
  const vistas = new Set();
  for (let r = 0; r < 2000; r++) vistas.add(sortear(gente(4)).map((x) => x.a.nombre).join());
  assertEquals(vistas.size, 9);
});

Deno.test('detecta imposibles y datos erróneos', () => {
  assertThrows(() => sortear(gente(3), [{ de: 'P1', a: 'P0' }, { de: 'P2', a: 'P0' }]), Error, 'imposible');
  assertThrows(() => sortear(gente(2)), Error, 'al menos 3');
  assertThrows(() => sortear([...gente(3), { nombre: 'p0', email: 'z@x.com' }]), Error, 'repetido');
  assertThrows(() => sortear([...gente(3), { nombre: 'Z', email: 'malo' }]), Error, 'no es válido');
});
