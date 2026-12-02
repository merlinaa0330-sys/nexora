// ----------------------------------------------------------------------
// NEXORA — instantanea diaria de precios
//
// Calcula las probabilidades de los proximos partidos con el mismo modelo
// que usa la web y las guarda en un historico. La web compara la
// instantanea de hoy con la anterior y muestra la variacion de cada precio
// (estilo Kalshi / Polymarket), ademas de una mini-grafica.
//
// Uso (GitHub Actions ya trae Node; en local hace falta Node 18+):
//   node publicar/despliegue/github/instantanea.mjs --sitio _site --historico historico/historico.json
// ----------------------------------------------------------------------

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(AQUI, '..', '..', 'web');
const modulo = (nombre) => import(pathToFileURL(path.join(WEB, nombre)).href);

const { construirPerfil, predecir } = await modulo('modelo.js');
const { contratosDePrediccion } = await modulo('mercados.js');
const { emparejar } = await modulo('equipos.js');

// Mercados estables: su identidad no cambia de un dia a otro.
const ORDEN = [
  '1', 'X', '2',
  '1X', '12', 'X2',
  'O15', 'U15', 'O25', 'U25', 'O35', 'U35',
  'BTTS', 'NOBTTS',
  'L2', 'V2', 'D1',
  'C85', 'C95', 'C105',
  'T25', 'T35', 'T45',
  'S75', 'S95',
];
const MAX_INSTANTANEAS = 14;
const MAX_DIAS = 7;

function arg(nombre, defecto) {
  const i = process.argv.indexOf(`--${nombre}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : defecto;
}

const sitio = path.resolve(arg('sitio', '_site'));
const rutaHistorico = arg('historico', path.resolve('historico', 'historico.json'));
const dirDatos = path.join(sitio, 'datos');

const leerJson = (ruta, defecto) => {
  try { return JSON.parse(fs.readFileSync(ruta, 'utf8')); } catch { return defecto; }
};

const hoy = new Date();
const isoDia = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hoyIso = isoDia(hoy);
const limite = new Date(hoy.getTime() + MAX_DIAS * 86400000);
const limiteIso = isoDia(limite);

const config = leerJson(path.join(dirDatos, 'config.json'), null);
if (!config) {
  console.error('No encontre datos/config.json. Genera el sitio primero.');
  process.exit(1);
}

const instantaneas = [];
const precios = {};
let partidos = 0;

for (const liga of config.ligas || []) {
  if (!liga.fixtures && !liga.feed) continue;

  const datos = leerJson(path.join(dirDatos, `datos-${liga.id}.json`), null);
  const calendario = leerJson(path.join(dirDatos, `calendario-${liga.id}.json`), null);
  if (!datos || !calendario) continue;

  const historia = (datos.temporadas || []).flatMap((t) =>
    (t.partidos || []).map((p) => ({ ...p, temporada: t.temporada })));
  if (historia.length < 20) continue;

  const equipos = [...new Set(historia.flatMap((p) => [p.local, p.visita]))];
  const perfil = construirPerfil(historia, {
    fechaRef: hoyIso,
    temporadaActual: config.temporadaActual,
  });
  if (!perfil || !perfil.liga) continue;

  const proximos = (calendario.partidos || [])
    .filter((p) => !p.jugado && p.fecha >= hoyIso && p.fecha <= limiteIso)
    .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || String(a.hora || '').localeCompare(String(b.hora || '')));

  for (const p of proximos) {
    const rl = emparejar(p.local, equipos);
    const rv = emparejar(p.visita, equipos);
    if (!rl.nombre || !rv.nombre) continue;
    if (!perfil.equipos.has(rl.nombre) || !perfil.equipos.has(rv.nombre)) continue;

    let prediccion;
    try { prediccion = predecir(perfil, rl.nombre, rv.nombre); } catch { continue; }

    const contratos = contratosDePrediccion(prediccion, rl.nombre, rv.nombre);
    const valores = {};
    for (const lista of Object.values(contratos)) {
      for (const c of lista) {
        if (ORDEN.includes(c.id) && Number.isFinite(c.si)) valores[c.id] = Math.round(c.si * 10000) / 10000;
      }
    }
    if (!Object.keys(valores).length) continue;

    const clave = `${liga.id}|${p.fecha}|${rl.nombre}|${rv.nombre}`;
    precios[clave] = ORDEN.map((id) => (valores[id] === undefined ? -1 : valores[id]));
    partidos += 1;
  }
}

const anterior = leerJson(rutaHistorico, null);
if (anterior && Array.isArray(anterior.instantaneas)) instantaneas.push(...anterior.instantaneas);

const marca = hoy.toISOString();
const ultima = instantaneas[instantaneas.length - 1];
if (ultima && ultima.dia === hoyIso) instantaneas.pop();
instantaneas.push({ ts: marca, dia: hoyIso, p: precios });

while (instantaneas.length > MAX_INSTANTANEAS) instantaneas.shift();

const salida = { generado: marca, orden: ORDEN, instantaneas };

const escribir = (ruta) => {
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  fs.writeFileSync(ruta, JSON.stringify(salida), 'utf8');
};

escribir(path.join(dirDatos, 'historico.json'));
if (rutaHistorico) escribir(rutaHistorico);

const bytes = fs.statSync(path.join(dirDatos, 'historico.json')).size;
console.log(`Instantanea ${marca}: ${partidos} partidos, ${instantaneas.length} instantaneas, ${(bytes / 1024).toFixed(1)} KB`);
if (partidos === 0) console.warn('Aviso: no se calculo ningun partido. Revisa datos y calendarios.');
