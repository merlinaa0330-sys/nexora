import {
  CONFIG, construirPerfil, predecir, simular, evaluar,
  mercadosRecomendados, backtest, pct,
} from './modelo.js';
import { emparejar } from './equipos.js';
import { contratosDePrediccion } from './mercados.js';
import { generarInforme } from './plantilla.js';

// La versión publicada en GitHub Pages no tiene servidor: lee JSON estáticos.
const MODO_ESTATICO = !!window.NEXORA_ESTATICO;

/* ------------------------------------------------------------------ */
/* Estado                                                              */
/* ------------------------------------------------------------------ */

const estado = {
  config: null,
  porLiga: {},
  fixtures: [],
  fechas: [],
  fechaSel: null,
  fechaMercados: null,
  ligaFiltro: 'todas',
  ligaMercado: 'todas',
  ligaFoco: 'E0',
  mercadoTipo: 'resultado',
  partido: null,
  tabPartido: 'resumen',
  analisis: null,
  registrando: false,
  rol: 'admin',
  historico: null,
  auth: false,
  cachePerfil: new Map(),
  cachePred: new Map(),
  registro: { predicciones: [], resultados: [] },
  // espejo de la liga en foco (compatibilidad con fuentes/backtest)
  partidos: [],
  calendario: [],
  equipos: [],
  porTemporada: {},
  actualizado: null,
  resolucion: new Map(),
};

const $ = (s, raiz = document) => raiz.querySelector(s);
const $$ = (s, raiz = document) => Array.from(raiz.querySelectorAll(s));

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

async function api(ruta, opciones = {}) {
  if (MODO_ESTATICO) return apiEstatica(ruta, opciones);

  const r = await fetch(ruta, opciones);
  let json = null;
  try { json = await r.json(); } catch { }
  if (r.status === 401) {
    mostrarLogin();
    throw new Error('Necesitas iniciar sesión');
  }
  if (!r.ok || (json && json.ok === false)) {
    throw new Error((json && (json.error || json.mensaje)) || `Error ${r.status}`);
  }
  return json;
}

function archivoEstatico(ruta) {
  const u = new URL(ruta, location.href);
  const liga = u.searchParams.get('liga');
  switch (u.pathname) {
    case '/api/config': return 'datos/config.json';
    case '/api/estado': return 'datos/estado.json';
    case '/api/datos': return liga ? `datos/datos-${liga}.json` : null;
    case '/api/calendario': return liga ? `datos/calendario-${liga}.json` : null;
    case '/api/registro': return 'datos/registro.json';
    case '/api/verificar': return 'datos/verificacion.json';
    default: return null;
  }
}

async function apiEstatica(ruta, opciones = {}) {
  if ((opciones.method || 'GET').toUpperCase() !== 'GET') {
    throw new Error('Esta versión es de solo lectura.');
  }
  const archivo = archivoEstatico(ruta);
  if (!archivo) throw new Error('No disponible en la versión pública.');
  const r = await fetch(archivo, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`No se pudo cargar ${archivo}`);
  return r.json();
}

const soloLectura = () => estado.rol !== 'admin';

function mostrarLogin() {
  const caja = $('#login');
  if (!caja) return;
  caja.classList.remove('oculto');
  document.body.classList.add('con-login');
  const input = $('#login-clave');
  if (input) {
    input.value = '';
    setTimeout(() => input.focus(), 60);
  }
}

function ocultarLogin() {
  const caja = $('#login');
  if (caja) caja.classList.add('oculto');
  document.body.classList.remove('con-login');
}

function aplicarRol() {
  const solo = soloLectura();
  $('#btn-actualizar').classList.toggle('oculto', solo);
  $('#btn-publicar-resumen').classList.toggle('oculto', solo);
  const badge = $('#rol-badge');
  if (badge) {
    badge.classList.toggle('oculto', !solo);
    badge.textContent = 'solo lectura';
  }
  if (estado.analisis) renderPartido();
}

function toast(mensaje, tipo = '') {
  const t = $('#toast');
  t.textContent = mensaje;
  t.className = 'toast ' + tipo;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.className = 'toast oculto'; }, 4200);
}

const hoyISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function fechaLarga(iso) {
  if (!iso) return '';
  const [a, m, d] = iso.split('-');
  const meses = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
    'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  return `${Number(d)} de ${meses[Number(m) - 1]} de ${a}`;
}

const fechaCorta = (iso) => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '';

function horaLocal(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

function diaCorto(iso) {
  const d = new Date(iso + 'T12:00:00');
  return d.toLocaleDateString('es-ES', { weekday: 'short' }).replace('.', '');
}

function temporadaTexto(t) {
  const a = 2000 + Number(t.slice(0, 2));
  const b = 2000 + Number(t.slice(2, 4));
  return `${a}/${String(b).slice(2)}`;
}

const ligaInfo = (id) => estado.config?.ligas.find((x) => x.id === id) || { id, nombre: id, pais: '' };
const nombreLiga = (id) => ligaInfo(id).nombre;

const PALETA_ESCUDOS = [
  ['#0b3d2e', '#0b7a53'], // verde
  ['#6e1423', '#b01e28'], // rojo
  ['#0b2545', '#1d4e89'], // azul marino
  ['#4a1d1f', '#8d2f2a'], // granate
  ['#0e4f6b', '#0e7490'], // petróleo
  ['#4a3600', '#9a6b00'], // dorado
  ['#1a1f2b', '#455168'], // grafito
  ['#5c1a2e', '#9d2235'], // burdeos
  ['#123c2c', '#1f7a5a'], // esmeralda
  ['#2f1b4d', '#5b3a8e'], // violeta
  ['#5a2a00', '#b45309'], // naranja
  ['#4b1120', '#a3122f'], // carmesí
  ['#0b3a4a', '#12768c'], // azul hondo
  ['#3b3f00', '#7a8412'], // oliva
  ['#2a2a2a', '#5a5a5a'], // acero
  ['#12305c', '#2563a8'], // azul real
  ['#5b1230', '#b3245a'], // fucsia oscuro
  ['#14453a', '#2f8f6b'], // jade
];

function hashEquipo(nombre) {
  let h = 2166136261;
  for (let i = 0; i < nombre.length; i++) {
    h ^= nombre.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function disenoDe(nombre) {
  const h = hashEquipo(nombre);
  const [c1, c2] = PALETA_ESCUDOS[h % PALETA_ESCUDOS.length];
  return { c1, c2, patron: (h >>> 8) % 3 };
}

/* Banderas dibujadas aquí mismo: sin depender de ningún servidor externo. */
const BANDERAS = {
  'gb-eng': `<rect width="24" height="16" fill="#fff"/><rect x="9.6" width="4.8" height="16" fill="#CE1124"/><rect y="5.6" width="24" height="4.8" fill="#CE1124"/>`,
  'gb-sct': `<rect width="24" height="16" fill="#005EB8"/><path d="M0 0 24 16M24 0 0 16" stroke="#fff" stroke-width="3.4"/>`,
  es: `<rect width="24" height="16" fill="#AA151B"/><rect y="4" width="24" height="8" fill="#F1BF00"/>`,
  de: `<rect width="24" height="16" fill="#000"/><rect y="5.33" width="24" height="5.34" fill="#DD0000"/><rect y="10.67" width="24" height="5.33" fill="#FFCE00"/>`,
  it: `<rect width="8" height="16" fill="#009246"/><rect x="8" width="8" height="16" fill="#fff"/><rect x="16" width="8" height="16" fill="#CE2B37"/>`,
  fr: `<rect width="8" height="16" fill="#0055A4"/><rect x="8" width="8" height="16" fill="#fff"/><rect x="16" width="8" height="16" fill="#EF4135"/>`,
  nl: `<rect width="24" height="16" fill="#AE1C28"/><rect y="5.33" width="24" height="5.34" fill="#fff"/><rect y="10.67" width="24" height="5.33" fill="#21468B"/>`,
  pt: `<rect width="24" height="16" fill="#DA291C"/><rect width="9.6" height="16" fill="#046A38"/><circle cx="9.6" cy="8" r="3.2" fill="#FFE900" stroke="#DA291C" stroke-width=".9"/>`,
  tr: `<rect width="24" height="16" fill="#E30A17"/><circle cx="9" cy="8" r="4" fill="#fff"/><circle cx="10.6" cy="8" r="3.2" fill="#E30A17"/><path d="m15.6 8 2.3.75-1.42-1.98v2.46l1.42-1.98z" fill="#fff"/>`,
  be: `<rect width="8" height="16" fill="#000"/><rect x="8" width="8" height="16" fill="#FDDA24"/><rect x="16" width="8" height="16" fill="#EF3340"/>`,
  gr: `<rect width="24" height="16" fill="#0D5EAF"/><g fill="#fff"><rect y="1.78" width="24" height="1.78"/><rect y="5.33" width="24" height="1.78"/><rect y="8.89" width="24" height="1.78"/><rect y="12.44" width="24" height="1.78"/></g><rect width="10.67" height="8.89" fill="#0D5EAF"/><rect x="4.44" width="1.78" height="8.89" fill="#fff"/><rect y="3.56" width="10.67" height="1.78" fill="#fff"/>`,
};

function iniciales(nombre) {
  const ignorar = /^(fc|cf|afc|sc|ac|as|ss|ssc|us|ud|sd|sv|vfl|vfb|tsg|fsv|bsc|club|de|do|da|the|1\.|1900|1907|1909|1913)$/i;
  const partes = String(nombre).replace(/[.'’]/g, '').split(/\s+/).filter((w) => w && !ignorar.test(w));
  const base = partes.length ? partes : String(nombre).split(/\s+/);
  if (base.length === 1) return base[0].slice(0, 3).toUpperCase();
  return base.slice(0, 3).map((w) => w[0]).join('').toUpperCase();
}

let escudoSeq = 0;
const ESCUDO_PATH = 'M17 1.5 31.5 6.6v12.1c0 8.6-5.9 13.9-14.5 17.3C8.4 32.6 2.5 27.3 2.5 18.7V6.6Z';

const escudo = (nombre) => {
  const { c1, c2, patron } = disenoDe(nombre);
  const id = `esc${++escudoSeq}`;
  const dibujo = patron === 1
    ? `<rect x="12" width="10" height="38" fill="${c2}"/>`
    : patron === 2
      ? `<path d="M-4 31 34 5v10L-4 41Z" fill="${c2}"/>`
      : `<path d="M17 0h18v40H17l9-20Z" fill="${c2}"/>`;
  return `<span class="escudo" title="${esc(nombre)}">
    <svg viewBox="0 0 34 38" aria-hidden="true">
      <defs><clipPath id="${id}"><path d="${ESCUDO_PATH}"/></clipPath></defs>
      <path d="${ESCUDO_PATH}" fill="${c1}"/>
      <g clip-path="url(#${id})">${dibujo}
        <path d="${ESCUDO_PATH}" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="6"/>
      </g>
      <path d="${ESCUDO_PATH}" fill="none" stroke="rgba(255,255,255,.62)" stroke-width="1.2"/>
    </svg>
    <b>${esc(iniciales(nombre))}</b>
  </span>`;
};

const bandera = (liga) => {
  const info = ligaInfo(liga);
  const dibujo = info && BANDERAS[info.paisCodigo];
  if (!dibujo) return '';
  return `<svg class="bandera" viewBox="0 0 24 16" role="img" aria-label="${esc(info.pais || '')}">${dibujo}</svg>`;
};

function selloGrado(g) {
  const clase = g === 'A' ? 'sello-a' : g === 'B' ? 'sello-b' : g === 'C' ? 'sello-c' : 'sello-d';
  const texto = g === 'A' ? 'sólida' : g === 'B' ? 'moderada' : g === 'C' ? 'limitada' : 'sin base';
  return `<span class="sello ${clase}">${esc(g)} · ${texto}</span>`;
}

function formaDe(equipo, partidos, fechaRef, n = 5) {
  return partidos
    .filter((p) => (p.local === equipo || p.visita === equipo) && p.fecha < fechaRef)
    .sort((a, b) => b.fecha.localeCompare(a.fecha))
    .slice(0, n)
    .map((p) => {
      const casa = p.local === equipo;
      const gf = casa ? p.gl : p.gv;
      const ga = casa ? p.gv : p.gl;
      return gf > ga ? 'G' : gf === ga ? 'E' : 'P';
    });
}

function formaHtml(letras) {
  if (!letras.length) return '<span class="sutil">sin partidos</span>';
  return `<span class="forma">${letras.map((l) => `<i class="${l === 'G' ? 'g' : l === 'P' ? 'p' : 'e'}">${l}</i>`).join('')}</span>`;
}

const cent = (p) => Math.max(0, Math.min(100, Math.round(p * 100)));

/* ------------------------------------------------------------------ */
/* Navegación                                                          */
/* ------------------------------------------------------------------ */

function cambiarVista(vista) {
  $$('.vista').forEach((v) => v.classList.toggle('activa', v.id === 'vista-' + vista));
  $$('#pestanas button').forEach((b) => b.classList.toggle('activa', b.dataset.vista === vista));

  if (vista === 'registro') cargarRegistro();
  if (vista === 'rendimiento') prepararBacktest();
  if (vista === 'fuentes') { pintarFuentes(); }
  if (vista === 'mercados') renderMercados();
  if (vista === 'partido') renderPartido();

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function barraCarga(activa) {
  $('#barra-carga').classList.toggle('activa', activa);
}

/* ------------------------------------------------------------------ */
/* Arranque                                                            */
/* ------------------------------------------------------------------ */

async function iniciar() {
  try {
    estado.config = await api('/api/config');
  } catch (e) {
    $('#estado-fuente').textContent = MODO_ESTATICO ? 'datos no disponibles' : 'servidor no disponible';
    $('#estado-fuente').className = 'pildora pildora-error';
    $('#aviso-config').className = 'aviso aviso-error';
    $('#aviso-config').textContent = MODO_ESTATICO
      ? 'No se pudieron cargar los datos publicados. Vuelve a intentarlo en unos minutos.'
      : 'No se pudo contactar con el servidor local. Reinicia "Iniciar NEXORA.bat".';
    return;
  }

  $('#estado-fuente').textContent = MODO_ESTATICO ? 'datos publicados' : 'datos en vivo';
  $('#estado-fuente').className = 'pildora pildora-ok';

  if (!estado.config.telegram) {
    if (!soloLectura()) {
      $('#aviso-config').className = 'aviso';
      $('#aviso-config').innerHTML = 'Telegram no está configurado. Puedes analizar y registrar predicciones, pero el botón de publicación quedará desactivado.';
    }
  }

  $$('#pestanas button').forEach((b) => {
    b.addEventListener('click', () => cambiarVista(b.dataset.vista));
  });
  $('#btn-inicio').addEventListener('click', (e) => { e.preventDefault(); cambiarVista('partidos'); });
  $('#btn-actualizar').addEventListener('click', () => cargarTodo(true));
  $('#btn-verificar').addEventListener('click', verificarIntegridad);
  $('#btn-resumen').addEventListener('click', generarResumenSeguimiento);
  $('#btn-copiar-resumen').addEventListener('click', copiarResumen);
  $('#btn-publicar-resumen').addEventListener('click', publicarResumen);
  $('#btn-backtest').addEventListener('click', ejecutarBacktest);
  $('#btn-manual').addEventListener('click', () => {
    const l = $('#sel-manual-local').value;
    const v = $('#sel-manual-visita').value;
    if (!l || !v) return toast('Selecciona los dos equipos', 'error');
    if (l === v) return toast('El local y el visitante no pueden ser el mismo', 'error');
    abrirPartido({ liga: estado.ligaFoco, local: l, visita: v, fecha: hoyISO(), hora: null, manual: true });
  });

  await cargarHistorico();
  await cargarTodo(false);
}

/* ------------------------------------------------------------------ */
/* Carga de datos (todas las ligas con calendario)                     */
/* ------------------------------------------------------------------ */

async function cargarTodo(forzar) {
  const ligas = estado.config.ligas.filter((l) => l.fixtures || l.feed);
  barraCarga(true);
  $('#btn-actualizar').disabled = true;
  $('#resumen-dia').textContent = 'descargando datos de las competiciones…';

  const temps = estado.config.temporadas.join(',');
  const datos = await Promise.all(ligas.map(async (l) => {
    const d = {
      id: l.id, nombre: l.nombre, pais: l.pais,
      partidos: [], calendario: [], equipos: [],
      actualizado: null, errores: [], resolucion: new Map(),
    };

    try {
      const j = await api(`/api/datos?liga=${l.id}&temporadas=${temps}${forzar ? '&forzar=1' : ''}`);
      for (const t of j.temporadas) {
        for (const p of t.partidos) d.partidos.push({ ...p, temporada: t.temporada });
        if (!d.actualizado || t.actualizado > d.actualizado) d.actualizado = t.actualizado;
      }
    } catch (e) {
      d.errores.push(`${l.nombre}: ${e.message}`);
    }

    try {
      const c = await api(`/api/calendario?liga=${l.id}&temporada=${estado.config.temporadaActual}${forzar ? '&forzar=1' : ''}`);
      d.calendario = (c.partidos || []).filter((p) => !p.jugado && p.fecha >= hoyISO());
    } catch (e) {
      d.errores.push(`${l.nombre}: ${e.message}`);
    }

    d.equipos = [...new Set(d.partidos.flatMap((p) => [p.local, p.visita]))];
    return d;
  }));

  estado.porLiga = {};
  estado.fixtures = [];
  estado.cachePerfil.clear();
  estado.cachePred.clear();

  for (const d of datos) {
    estado.porLiga[d.id] = d;
    for (const p of d.calendario) {
      const rl = resolverEn(d, p.local);
      const rv = resolverEn(d, p.visita);
      estado.fixtures.push({
        liga: d.id,
        fecha: p.fecha,
        hora: p.fechaHora ? horaLocal(p.fechaHora) : (p.hora || null),
        jornada: p.jornada || null,
        local: p.local,
        visita: p.visita,
        localR: rl.nombre || null,
        visitaR: rv.nombre || null,
      });
    }
  }

  const fechas = [...new Set(estado.fixtures.map((f) => f.fecha))].sort();
  estado.fechas = fechas;

  const hoy = hoyISO();
  estado.fechaSel = fechas.includes(hoy) ? hoy : (fechas.find((f) => f >= hoy) || fechas[0] || hoy);
  estado.fechaMercados = estado.fechaSel;
  estado.ligaMercado = 'todas';
  estado.ligaFiltro = 'todas';

  enfocarLiga(estado.ligaFoco);

  const conDatos = datos.filter((d) => d.partidos.length);
  const totalPartidos = conDatos.reduce((a, d) => a + d.partidos.length, 0);
  $('#estado-datos').textContent =
    `${conDatos.length} competiciones · ${totalPartidos.toLocaleString('es-ES')} partidos históricos cargados` +
    (datos.some((d) => d.errores.length) ? ' · algunas fuentes fallaron' : '') +
    (actualizadoHtml() ? ` · ${actualizadoHtml()}` : '');

  renderHome();
  renderMercados();
  aplicarRol();

  barraCarga(false);
  $('#btn-actualizar').disabled = false;
}

function resolverEn(d, nombre) {
  if (!d) return { nombre: null };
  if (d.resolucion.has(nombre)) return d.resolucion.get(nombre);
  const r = emparejar(nombre, d.equipos);
  d.resolucion.set(nombre, r);
  return r;
}

function enfocarLiga(id) {
  const d = estado.porLiga[id] || estado.porLiga[Object.keys(estado.porLiga)[0]];
  if (!d) return;
  estado.ligaFoco = d.id;
  estado.partidos = d.partidos;
  estado.calendario = d.calendario;
  estado.equipos = d.equipos;
  estado.resolucion = d.resolucion;
  estado.actualizado = d.actualizado;
  estado.porTemporada = {};
  for (const p of d.partidos) {
    estado.porTemporada[p.temporada] = (estado.porTemporada[p.temporada] || 0) + 1;
  }
  poblarManual();
}

function poblarManual() {
  const opciones = estado.equipos.map((e) => `<option value="${esc(e)}">${esc(e)}</option>`).join('');
  const a = $('#sel-manual-local');
  const b = $('#sel-manual-visita');
  if (!a || !b) return;
  const previoA = a.value;
  const previoB = b.value;
  a.innerHTML = opciones;
  b.innerHTML = opciones;
  if (previoA && estado.equipos.includes(previoA)) a.value = previoA;
  if (previoB && estado.equipos.includes(previoB)) b.value = previoB;
  else if (estado.equipos.length > 1) b.selectedIndex = 1;
}

/* ------------------------------------------------------------------ */
/* Perfiles y predicciones (con caché)                                 */
/* ------------------------------------------------------------------ */

function perfilDe(liga, fechaRef) {
  const clave = `${liga}|${fechaRef}`;
  if (estado.cachePerfil.has(clave)) return estado.cachePerfil.get(clave);
  const d = estado.porLiga[liga];
  if (!d) return null;
  const perfil = construirPerfil(d.partidos, {
    fechaRef,
    temporadaActual: estado.config.temporadaActual,
  });
  estado.cachePerfil.set(clave, perfil);
  return perfil;
}

function prediccionDe(liga, local, visita, fechaRef) {
  if (!local || !visita) return null;
  const clave = `${liga}|${fechaRef}|${local}|${visita}`;
  if (estado.cachePred.has(clave)) return estado.cachePred.get(clave);
  const perfil = perfilDe(liga, fechaRef);
  if (!perfil || !perfil.liga || !perfil.equipos.has(local) || !perfil.equipos.has(visita)) return null;
  const prediccion = predecir(perfil, local, visita);
  const salida = { perfil, prediccion };
  estado.cachePred.set(clave, salida);
  return salida;
}

/* ------------------------------------------------------------------ */
/* Histórico de precios (variación diaria estilo Kalshi/Polymarket)    */
/* ------------------------------------------------------------------ */

async function cargarHistorico() {
  if (!MODO_ESTATICO) return;
  try {
    const r = await fetch('datos/historico.json', { cache: 'no-store' });
    if (!r.ok) return;
    const j = await r.json();
    if (j && Array.isArray(j.instantaneas) && Array.isArray(j.orden)) estado.historico = j;
  } catch { /* sin histórico: la web funciona igual, sin flechas */ }
}

function seriePrecio(ctx, id) {
  const h = estado.historico;
  if (!h || !ctx.fecha || !ctx.local || !ctx.visita) return null;
  const idx = h.orden.indexOf(id);
  if (idx < 0) return null;
  const clave = `${ctx.liga}|${ctx.fecha}|${ctx.local}|${ctx.visita}`;
  const serie = [];
  for (const s of h.instantaneas) {
    const fila = s.p && s.p[clave];
    const v = fila ? fila[idx] : undefined;
    if (typeof v === 'number' && v >= 0) serie.push(v);
  }
  return serie.length ? serie : null;
}

function variacionPrecio(ctx, id, prob) {
  const serie = seriePrecio(ctx, id);
  if (!serie || serie.length < 2) return null;
  const prev = serie[serie.length - 2];
  return { delta: (prob - prev) * 100, serie };
}

function deltaHtml(ctx, id, prob) {
  const v = variacionPrecio(ctx, id, prob);
  if (!v) return '';
  const d = Math.round(v.delta);
  if (d === 0) return '<em class="delta delta-0">0¢</em>';
  return `<em class="delta ${d > 0 ? 'delta-sube' : 'delta-baja'}">${d > 0 ? '▲' : '▼'}${Math.abs(d)}¢</em>`;
}

function chispaHtml(ctx, id, prob) {
  const v = variacionPrecio(ctx, id, prob);
  if (!v || v.serie.length < 2) return '';
  const vals = v.serie.slice(-14);
  vals[vals.length - 1] = prob;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const rango = max - min || 0.01;
  const ancho = 88;
  const alto = 20;
  const puntos = vals.map((x, i) =>
    `${((i / (vals.length - 1)) * ancho).toFixed(1)},${(alto - 2 - ((x - min) / rango) * (alto - 4)).toFixed(1)}`).join(' ');
  const color = vals[vals.length - 1] >= vals[0] ? '#0b7a53' : '#d92d20';
  return `<svg class="chispa" viewBox="0 0 ${ancho} ${alto}" role="img" aria-label="evolución del precio">
    <polyline points="${puntos}" fill="none" stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${ancho}" cy="${(alto - 2 - ((vals[vals.length - 1] - min) / rango) * (alto - 4)).toFixed(1)}" r="2.1" fill="${color}"/>
  </svg>`;
}

function actualizadoHtml() {
  const h = estado.historico;
  if (!h || !h.generado) return '';
  const d = new Date(h.generado);
  if (isNaN(d.getTime())) return '';
  return `precios actualizados ${d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' })} · ${d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`;
}

/* ------------------------------------------------------------------ */
/* Inicio: partidos por fecha                                          */
/* ------------------------------------------------------------------ */

function renderTiraFechas(contenedor, seleccionada, alElegir) {
  if (!contenedor) return;
  const hoy = hoyISO();
  const futuras = estado.fechas.filter((f) => f >= hoy);
  const idx = Math.max(0, futuras.indexOf(seleccionada));
  const ventana = futuras.slice(idx, idx + 42);
  const fechas = [...new Set([...(estado.fechas.includes(hoy) ? [] : [hoy]), ...(seleccionada < hoy ? [seleccionada] : []), ...ventana])].sort();

  contenedor.innerHTML = fechas
    .map((f) => {
      const etiqueta = f === hoy ? 'hoy' : diaCorto(f);
      return `<button class="fecha-chip ${f === seleccionada ? 'activa' : ''}" data-fecha="${f}">
        <small>${esc(etiqueta)}</small><b>${fechaCorta(f)}</b>
      </button>`;
    }).join('');

  $$('button[data-fecha]', contenedor).forEach((b) => {
    b.addEventListener('click', () => alElegir(b.dataset.fecha));
  });
}

function jornadaTexto(j) {
  if (!j) return '';
  return String(j).replace(/^Matchday\s*/i, 'Jornada ');
}

function renderHome() {
  const cont = $('#lista-partidos');
  const hoy = hoyISO();
  const fecha = estado.fechaSel;
  const delDia = estado.fixtures.filter((f) => f.fecha === fecha);
  const visibles = delDia.filter((f) => estado.ligaFiltro === 'todas' || f.liga === estado.ligaFiltro);

  renderTiraFechas($('#tira-fechas'), fecha, (f) => {
    estado.fechaSel = f;
    renderHome();
  });

  $('#titulo-dia').textContent = fecha === hoy ? 'Hoy' : fechaLarga(fecha);

  const ligasConPartidos = new Set(visibles.map((f) => f.liga));
  const nombreFiltro = estado.ligaFiltro === 'todas' ? null : nombreLiga(estado.ligaFiltro);
  $('#resumen-dia').textContent = visibles.length
    ? `${visibles.length} partido${visibles.length === 1 ? '' : 's'} · ${ligasConPartidos.size} competición${ligasConPartidos.size === 1 ? '' : 'es'}` + (fecha === hoy ? '' : ' · próxima jornada')
    : (delDia.length && nombreFiltro
      ? `sin partidos de ${nombreFiltro} este día`
      : 'sin partidos para esta fecha');

  // filtros de competición
  const ligasDisponibles = [...new Set(estado.fixtures.map((f) => f.liga))]
    .sort((a, b) => ligaInfo(a).nombre.localeCompare(ligaInfo(b).nombre));
  $('#filtros-ligas').innerHTML =
    `<button class="chip ${estado.ligaFiltro === 'todas' ? 'activa' : ''}" data-liga="todas">Todas</button>` +
    ligasDisponibles.map((id) =>
      `<button class="chip ${estado.ligaFiltro === id ? 'activa' : ''}" data-liga="${id}">${bandera(id)}${esc(nombreLiga(id))}</button>`).join('');
  $$('#filtros-ligas .chip').forEach((b) => {
    b.addEventListener('click', () => { estado.ligaFiltro = b.dataset.liga; renderHome(); });
  });

  if (!visibles.length) {
    const proxima = estado.fixtures.filter((f) => f.fecha > fecha).map((f) => f.fecha).sort()[0];
    cont.innerHTML = `<div class="vacio">
      <h2>No hay partidos</h2>
      <p>${nombreFiltro
        ? `No hay encuentros de ${esc(nombreFiltro)} en esta fecha.`
        : (fecha === hoy ? 'Hoy no se juega en las competiciones disponibles.' : 'No hay encuentros programados para este día.')}</p>
      ${nombreFiltro && delDia.length ? `<p class="sutil">${delDia.length} partido${delDia.length === 1 ? '' : 's'} de otras competiciones este día.</p>` : ''}
      ${proxima ? `<p class="sutil">Próxima fecha: ${fechaLarga(proxima)}</p>` : ''}
    </div>`;
    return;
  }

  const porLiga = new Map();
  for (const f of visibles) {
    if (!porLiga.has(f.liga)) porLiga.set(f.liga, []);
    porLiga.get(f.liga).push(f);
  }

  const orden = [...estado.config.ligas.map((l) => l.id)];
  let html = '';

  for (const liga of [...porLiga.keys()].sort((a, b) => orden.indexOf(a) - orden.indexOf(b))) {
    const lista = porLiga.get(liga).sort((a, b) => (a.hora || '').localeCompare(b.hora || ''));
    const jornada = (lista.find((f) => f.jornada) || {}).jornada;
    html += `<div class="bloque-liga">
      <div class="bloque-liga-cabecera">${bandera(liga)}<span class="punto"></span>${esc(nombreLiga(liga))} · ${esc(ligaInfo(liga).pais)}${jornada ? ' · ' + esc(jornadaTexto(jornada)) : ''}</div>`;

    for (const f of lista) {
      const pred = prediccionDe(liga, f.localR, f.visitaR, hoy);
      const row = filaPartido(f, pred);
      html += row;
    }
    html += '</div>';
  }

  cont.innerHTML = html;

  $$('#lista-partidos button[data-abrir]').forEach((b) => {
    b.addEventListener('click', () => {
      abrirPartido({
        liga: b.dataset.liga,
        local: b.dataset.local,
        visita: b.dataset.visita,
        fecha: b.dataset.fecha,
        hora: b.dataset.hora || null,
      });
    });
  });
}

function filaPartido(f, pred) {
  const ok = f.localR && f.visitaR && pred;
  const r = pred ? pred.prediccion.mercados.resultado : null;
  const hora = f.hora ? `<b>${esc(f.hora)}</b>` : '<b>—</b>';

  const prob = r ? `
    <div class="prob-segmentos">
      <span class="p1" style="width:${cent(r.local)}%"></span>
      <span class="px" style="width:${cent(r.empate)}%"></span>
      <span class="p2" style="width:${cent(r.visita)}%"></span>
    </div>
    <div class="prob-texto"><span>1 · ${cent(r.local)} %${deltaHtml({ liga: f.liga, fecha: f.fecha, local: f.localR, visita: f.visitaR }, '1', r.local)}</span><span>X · ${cent(r.empate)} %${deltaHtml({ liga: f.liga, fecha: f.fecha, local: f.localR, visita: f.visitaR }, 'X', r.empate)}</span><span>2 · ${cent(r.visita)} %${deltaHtml({ liga: f.liga, fecha: f.fecha, local: f.localR, visita: f.visitaR }, '2', r.visita)}</span></div>`
    : '<div class="sutil">sin datos para este cruce</div>';

  return `<div class="partido-fila">
    <div class="hora">${hora}</div>
    <div class="equipos">
      <div class="equipo-linea">${escudo(f.localR || f.local)}<b>${esc(f.local)}</b></div>
      <div class="equipo-linea">${escudo(f.visitaR || f.visita)}<b>${esc(f.visita)}</b></div>
    </div>
    <div class="prob-col">${prob}</div>
    <button class="boton boton-fila" data-abrir data-liga="${esc(f.liga)}"
      data-local="${esc(f.localR || '')}" data-visita="${esc(f.visitaR || '')}"
      data-fecha="${esc(f.fecha)}" data-hora="${esc(f.hora || '')}"
      ${ok ? '' : 'disabled title="Faltan datos de este equipo"'}>Mercados</button>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Vista de mercados (estilo Polymarket/Kalshi)                        */
/* ------------------------------------------------------------------ */

const TIPOS_MERCADO = [
  { id: 'resultado', nombre: 'Resultado' },
  { id: 'doble', nombre: 'Doble oportunidad' },
  { id: 'goles', nombre: 'Goles' },
  { id: 'btts', nombre: 'Ambos marcan' },
  { id: 'exacto', nombre: 'Resultado exacto' },
  { id: 'margen', nombre: 'Margen' },
  { id: 'corners', nombre: 'Córners' },
  { id: 'tarjetas', nombre: 'Tarjetas' },
  { id: 'tiros', nombre: 'Tiros' },
];

function contratosDe(liga, local, visita, fechaRef) {
  const p = prediccionDe(liga, local, visita, fechaRef);
  if (!p) return null;
  return contratosDePrediccion(p.prediccion, local, visita);
}

function renderMercados() {
  if (!estado.fechas.length) return;

  const fecha = estado.fechaMercados || estado.fechaSel;
  const visibles = estado.fixtures
    .filter((f) => f.fecha === fecha)
    .filter((f) => estado.ligaMercado === 'todas' || f.liga === estado.ligaMercado);

  renderTiraFechas($('#tira-fechas-mercados'), fecha, (f) => {
    estado.fechaMercados = f;
    renderMercados();
  });

  $('#filtros-mercado').innerHTML = TIPOS_MERCADO
    .map((t) => `<button class="chip ${estado.mercadoTipo === t.id ? 'activa' : ''}" data-tipo="${t.id}">${t.nombre}</button>`)
    .join('');
  $$('#filtros-mercado .chip').forEach((b) => {
    b.addEventListener('click', () => { estado.mercadoTipo = b.dataset.tipo; renderMercados(); });
  });

  const ligasDisponibles = [...new Set(estado.fixtures.map((f) => f.liga))]
    .sort((a, b) => ligaInfo(a).nombre.localeCompare(ligaInfo(b).nombre));
  $('#filtros-ligas-mercado').innerHTML =
    `<button class="chip ${estado.ligaMercado === 'todas' ? 'activa' : ''}" data-liga="todas">Todas</button>` +
    ligasDisponibles.map((id) =>
      `<button class="chip ${estado.ligaMercado === id ? 'activa' : ''}" data-liga="${id}">${bandera(id)}${esc(nombreLiga(id))}</button>`).join('');
  $$('#filtros-ligas-mercado .chip').forEach((b) => {
    b.addEventListener('click', () => { estado.ligaMercado = b.dataset.liga; renderMercados(); });
  });

  const cont = $('#rejilla-mercados');
  if (!visibles.length) {
    cont.innerHTML = '<div class="vacio"><h2>Sin mercados</h2><p>No hay partidos con datos para esta fecha y filtro.</p></div>';
    return;
  }

  let html = '';
  for (const f of visibles) {
    const contratos = contratosDe(f.liga, f.localR, f.visitaR, hoyISO());
    if (!contratos) continue;
    html += tarjetaMercado(f, contratos[estado.mercadoTipo], estado.mercadoTipo);
  }

  cont.innerHTML = html || '<div class="vacio"><h2>Sin mercados</h2><p>Faltan datos para calcular estos cruces.</p></div>';
  const aviso = $('#aviso-precios');
  if (aviso) aviso.textContent = actualizadoHtml();

  $$('#rejilla-mercados .contrato').forEach((c) => {
    c.addEventListener('click', () => {
      abrirPartido({
        liga: c.dataset.liga, local: c.dataset.local, visita: c.dataset.visita,
        fecha: c.dataset.fecha, hora: c.dataset.hora || null,
      }, 'mercados');
    });
  });
}

function tarjetaMercado(f, contratos, tipo) {
  if (!contratos || !contratos.length) return '';
  const meta = `<span>${bandera(f.liga)}${esc(nombreLiga(f.liga))} · ${esc(f.hora || '—')}</span><span>${esc(fechaCorta(f.fecha))}</span>`;
  const ctx = { liga: f.liga, fecha: f.fecha, local: f.localR, visita: f.visitaR };

  if (tipo === 'resultado') {
    const [a, x, b] = contratos;
    const max = Math.max(a.si, x.si, b.si);
    const clase = (c) => (c.si === max ? 'precio-si' : 'precio-no');
    return `<div class="contrato" data-liga="${esc(f.liga)}" data-local="${esc(f.localR || '')}"
        data-visita="${esc(f.visitaR || '')}" data-fecha="${esc(f.fecha)}" data-hora="${esc(f.hora || '')}">
      <div class="contrato-meta">${meta}</div>
      <div class="contrato-titulo">${esc(f.local)} <span class="sutil">vs</span> ${esc(f.visita)}</div>
      <div class="contrato-precios">
        <div class="precio-caja ${clase(a)}"><small>1</small><span class="precio-bloque"><b>${cent(a.si)}¢</b>${deltaHtml(ctx, '1', a.si)}</span></div>
        <div class="precio-caja ${clase(x)}"><small>X</small><span class="precio-bloque"><b>${cent(x.si)}¢</b>${deltaHtml(ctx, 'X', x.si)}</span></div>
        <div class="precio-caja ${clase(b)}"><small>2</small><span class="precio-bloque"><b>${cent(b.si)}¢</b>${deltaHtml(ctx, '2', b.si)}</span></div>
      </div>
      <div class="prob-segmentos">
        <span class="p1" style="width:${cent(a.si)}%"></span>
        <span class="px" style="width:${cent(x.si)}%"></span>
        <span class="p2" style="width:${cent(b.si)}%"></span>
      </div>
      <div class="contrato-pie"><span>precio = probabilidad</span><span>abrir ficha →</span></div>
    </div>`;
  }

  const filas = contratos.slice(0, tipo === 'exacto' ? 4 : 3).map((c) => {
    const nombre = tipo === 'exacto' ? c.corto : c.nombre;
    return `<div class="linea-mercado">
      <span>${esc(nombre)}</span>
      <b>${cent(c.si)}¢</b>
      ${deltaHtml(ctx, c.id, c.si)}
      <i><em style="width:${cent(c.si)}%"></em></i>
    </div>`;
  }).join('');

  return `<div class="contrato" data-liga="${esc(f.liga)}" data-local="${esc(f.localR || '')}"
      data-visita="${esc(f.visitaR || '')}" data-fecha="${esc(f.fecha)}" data-hora="${esc(f.hora || '')}">
    <div class="contrato-meta">${meta}</div>
    <div class="contrato-titulo">${esc(f.local)} <span class="sutil">vs</span> ${esc(f.visita)}</div>
    <div class="lineas-mercado">${filas}</div>
    <div class="contrato-pie">
      <span>${contratos[0].verif ? 'liquidable' : 'no liquidable'} · ${contratos.length} mercados</span>
      <span>abrir ficha →</span>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Ficha de partido (estilo BeSoccer)                                  */
/* ------------------------------------------------------------------ */

async function abrirPartido(datos, tab = 'resumen') {
  const { liga, local, visita, fecha, hora } = datos;
  if (!local || !visita) return toast('Faltan datos para abrir el partido', 'error');

  enfocarLiga(liga);
  const d = estado.porLiga[liga];
  if (!d) return toast('Competición sin datos cargados', 'error');

  const hoy = hoyISO();
  const fechaRef = fecha && fecha < hoy ? fecha : hoy;

  const perfil = perfilDe(liga, fechaRef);
  if (!perfil || !perfil.liga) return toast('No hay historial suficiente en esta competición', 'error');
  if (!perfil.equipos.has(local) || !perfil.equipos.has(visita)) {
    return toast('Alguno de los equipos no tiene historial en esta competición', 'error');
  }

  const prediccion = predecir(perfil, local, visita);
  const simulacion = simular(prediccion, CONFIG.simulaciones, `${local}|${visita}|${fecha}`);
  const evaluacion = evaluar(prediccion, perfil);
  const mercados = mercadosRecomendados(prediccion, simulacion, evaluacion);

  const fixture = estado.fixtures.find((f) => f.liga === liga && f.localR === local && f.visitaR === visita && f.fecha === fecha) || null;

  estado.partido = {
    liga, ligaNombre: nombreLiga(liga), local, visita, fecha, hora,
    jornada: fixture ? fixture.jornada : null,
    jugado: false, gl: null, gv: null,
  };
  estado.analisis = {
    liga, ligaNombre: nombreLiga(liga), temporada: estado.config.temporadaActual,
    local, visita, fecha, hora,
    jornada: fixture ? fixture.jornada : null,
    prediccion, simulacion, evaluacion, mercados, perfil,
    actualizado: d.actualizado,
    registrada: null,
  };
  estado.tabPartido = tab;
  estado.registrando = false;

  renderPartido();
  cambiarVista('partido');
}

function renderPartido() {
  const vacio = $('#partido-vacio');
  const cont = $('#partido-contenido');

  if (!estado.analisis) {
    vacio.classList.remove('oculto');
    cont.classList.add('oculto');
    return;
  }

  vacio.classList.add('oculto');
  cont.classList.remove('oculto');

  const a = estado.analisis;
  const ev = a.evaluacion;
  const fechaRef = a.fecha && a.fecha < hoyISO() ? a.fecha : hoyISO();
  const d = estado.porLiga[a.liga];

  const formaL = formaHtml(formaDe(a.local, d.partidos, fechaRef));
  const formaV = formaHtml(formaDe(a.visita, d.partidos, fechaRef));

  const tabs = [
    ['resumen', 'Resumen'],
    ['mercados', 'Mercados'],
    ['estadisticas', 'Estadísticas'],
    ['historial', 'Historial'],
    ['clasificacion', 'Clasificación'],
  ];

  cont.innerHTML = `
    <div class="partido-cabecera">
      <div class="partido-barra-sup">
        <button class="volver" id="btn-volver">← Volver</button>
        <span class="sello sello-neutro">${bandera(a.liga)}${esc(a.ligaNombre)} · ${a.jornada ? esc(jornadaTexto(a.jornada)) + ' · ' : ''}${fechaLarga(a.fecha)}${a.hora ? ' · ' + esc(a.hora) : ''}</span>
        ${selloGrado(ev.grado)}
      </div>
      <div class="partido-centro">
        <div class="equipo-grande">
          ${escudo(a.local)}
          <b>${esc(a.local)}</b>
          ${formaL}
        </div>
        <div class="marcador-grande">
          VS
          <small>${a.hora ? esc(a.hora) : 'por jugar'}</small>
        </div>
        <div class="equipo-grande">
          ${escudo(a.visita)}
          <b>${esc(a.visita)}</b>
          ${formaV}
        </div>
      </div>
      <div class="partido-tabs" id="tabs-partido">
        ${tabs.map(([id, nombre]) => `<button class="${estado.tabPartido === id ? 'activa' : ''}" data-tab="${id}">${nombre}</button>`).join('')}
      </div>
    </div>

    <div class="tab-panel" id="tab-panel">
      ${contenidoTab(a, ev, d)}
    </div>`;

  $('#btn-volver').addEventListener('click', () => cambiarVista('partidos'));
  $$('#tabs-partido button').forEach((b) => {
    b.addEventListener('click', () => { estado.tabPartido = b.dataset.tab; renderPartido(); });
  });

  const reg = $('#btn-registrar');
  if (reg) reg.addEventListener('click', registrarPrediccion);
  const cop = $('#btn-copiar');
  if (cop) cop.addEventListener('click', copiarInforme);
  const desc = $('#btn-descargar');
  if (desc) desc.addEventListener('click', descargarInforme);
  const tg = $('#btn-telegram');
  if (tg) tg.addEventListener('click', publicarTelegram);
}

function contenidoTab(a, ev, d) {
  switch (estado.tabPartido) {
    case 'mercados': return tabMercadosPartido(a);
    case 'estadisticas': return tabEstadisticas(a, d);
    case 'historial': return tabHistorial(a, d);
    case 'clasificacion': return tabClasificacion(a, d);
    default: return tabResumen(a, ev);
  }
}

function barra(nombre, prob, clase = '') {
  return `<div class="mercado">
    <div class="mercado-cabecera"><span>${esc(nombre)}</span><b>${pct(prob)}</b></div>
    <div class="barra-prob ${clase}"><span style="width:${Math.max(2, Math.min(100, prob * 100))}%"></span></div>
  </div>`;
}

function tabResumen(a, ev) {
  const m = a.prediccion.mercados;
  const sim = a.simulacion;
  const publicable = ev.grado === 'A' || ev.grado === 'B';
  const solo = soloLectura();

  const destacados = a.mercados.length
    ? a.mercados.map((r) => `
      <div class="mercado">
        <div class="mercado-cabecera">
          <span>${esc(r.nombre)}${r.verificable === false ? ' <span class="sutil">· no liquidable</span>' : ''}</span>
          <b>${pct(r.prob)}</b>
        </div>
        <div class="barra-prob"><span style="width:${Math.max(2, Math.min(100, r.prob * 100))}%"></span></div>
      </div>`).join('')
    : '<p class="sutil">Ningún mercado supera el umbral mínimo de fundamento estadístico.</p>';

  return `
    <div class="rejilla-tres">
      <div class="tarjeta">
        <div class="tarjeta-cabecera"><h2>Resultado</h2><span class="sutil">modelo 1X2</span></div>
        ${barra(a.local, m.resultado.local)}
        ${barra('Empate', m.resultado.empate, 'ambar')}
        ${barra(a.visita, m.resultado.visita, 'azul')}
        <p class="sutil">Monte Carlo (${sim.n.toLocaleString('es-ES')} iteraciones): ${pct(sim.resultado.local)} / ${pct(sim.resultado.empate)} / ${pct(sim.resultado.visita)}</p>
      </div>

      <div class="tarjeta">
        <div class="tarjeta-cabecera"><h2>Goles</h2><span class="sutil">Poisson + Dixon-Coles</span></div>
        <div class="rejilla-metricas" style="margin-bottom:.8rem;grid-template-columns:repeat(3,1fr)">
          <div class="metrica"><div class="valor">${m.goles.esperadoLocal.toFixed(2)}</div><div class="etiqueta">${esc(a.local)}</div></div>
          <div class="metrica"><div class="valor">${m.goles.esperadoVisita.toFixed(2)}</div><div class="etiqueta">${esc(a.visita)}</div></div>
          <div class="metrica"><div class="valor">${m.goles.esperadoTotal.toFixed(2)}</div><div class="etiqueta">total</div></div>
        </div>
        ${barra('Más de 2.5 goles', m.goles.over25)}
        ${barra('Menos de 2.5 goles', m.goles.under25, 'ambar')}
        ${barra('Ambos equipos marcan', m.btts.si, 'azul')}
      </div>

      <div class="tarjeta">
        <div class="tarjeta-cabecera"><h2>Mercados destacados</h2><span class="sutil">≥ ${Math.round(CONFIG.probMinimaPublicable * 100)} %</span></div>
        ${destacados}
      </div>
    </div>

    <div class="rejilla-dos" style="margin-top:.8rem">
      <div class="tarjeta">
        <div class="tarjeta-cabecera"><h2>Por qué este grado</h2>${selloGrado(ev.grado)}</div>
        <ul class="lista-simple">${ev.motivos.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      </div>
      <div class="tarjeta">
        <div class="tarjeta-cabecera"><h2>Acciones</h2></div>
        ${solo ? '<div class="aviso">Modo lectura: puedes consultar todo, pero solo el administrador registra predicciones y publica.</div>'
          : (!publicable ? '<div class="aviso">Sin evidencia suficiente: no se emite recomendación. Solo estudio.</div>' : '')}
        <div class="acciones">
          ${solo ? '' : `<button class="boton boton-primario" id="btn-registrar" ${a.registrada ? 'disabled' : ''}>${a.registrada ? 'Registrada ✓' : 'Registrar predicción'}</button>`}
          <button class="boton" id="btn-copiar">Copiar informe</button>
          <button class="boton" id="btn-descargar">Descargar .txt</button>
          ${solo ? '' : `<button class="boton" id="btn-telegram" ${publicable && estado.config.telegram ? '' : 'disabled'}>Publicar en Telegram</button>`}
        </div>
        ${solo ? '' : `<p class="sutil" style="margin-top:.5rem">
          ${!publicable ? 'La publicación está bloqueada por falta de evidencia.'
            : (estado.config.telegram ? 'Se enviará al canal privado configurado.' : 'Configura Telegram para habilitar la publicación.')}
        </p>`}
      </div>
    </div>

    <div class="tarjeta" style="margin-top:.8rem">
      <div class="tarjeta-cabecera"><h2>Trazabilidad del cálculo</h2><span class="sutil">sin datos inventados</span></div>
      <ul class="lista-simple">
        <li><b>Fuentes:</b> football-data.co.uk (resultados, goles, tiros, córners, tarjetas y xG) y openfootball (calendario). No se usan casas de apuestas.</li>
        <li><b>Datos actualizados:</b> ${a.actualizado ? new Date(a.actualizado).toLocaleString('es-ES') : '—'}.</li>
        <li><b>Muestra:</b> ${ev.nLocal} partidos de ${esc(a.local)} y ${ev.nVisita} de ${esc(a.visita)}; cobertura de xG ${pct(ev.coberturaXG)}.</li>
        <li><b>Cálculo:</b> goles esperados ${a.prediccion.lambdaLocal.toFixed(2)} – ${a.prediccion.lambdaVisita.toFixed(2)}, matriz Poisson con corrección Dixon-Coles (ρ = ${a.prediccion.rho}) y ${a.simulacion.n.toLocaleString('es-ES')} iteraciones Monte Carlo con semilla determinista.</li>
        <li><b>No disponible:</b> alineaciones, bajas, estadísticas individuales y minuto a minuto (no hay fuente gratuita fiable).</li>
        <li><b>Límite:</b> el grado mide cuánta información sostiene el cálculo, no la certeza. Un 70 % falla unas 30 veces de cada 100.</li>
      </ul>
    </div>`;
}

function tabMercadosPartido(a) {
  const contratos = contratosDe(a.liga, a.local, a.visita, a.fecha && a.fecha < hoyISO() ? a.fecha : hoyISO());
  if (!contratos) return '<div class="aviso">No se pudieron calcular los mercados de este partido.</div>';
  const ctx = { liga: a.liga, fecha: a.fecha, local: a.local, visita: a.visita };

  const bloques = TIPOS_MERCADO.map((t) => {
    const lista = contratos[t.id] || [];
    if (!lista.length) return '';
    const contenido = t.id === 'resultado'
      ? `<div class="contrato-precios">
           ${lista.map((c) => `<div class="precio-caja ${c.si === Math.max(...lista.map((x) => x.si)) ? 'precio-si' : 'precio-no'}"><small>${c.id}</small><span class="precio-bloque"><b>${cent(c.si)}¢</b>${deltaHtml(ctx, c.id, c.si)}</span></div>`).join('')}
         </div>
         <div class="prob-segmentos">
           <span class="p1" style="width:${cent(lista[0].si)}%"></span>
           <span class="px" style="width:${cent(lista[1].si)}%"></span>
           <span class="p2" style="width:${cent(lista[2].si)}%"></span>
         </div>
         <div class="chispas">${lista.map((c) => `<div class="chispa-caja"><small>${c.id}</small>${chispaHtml(ctx, c.id, c.si)}</div>`).join('')}</div>
         <div class="contrato-pie"><span>${esc(a.local)} ${cent(lista[0].si)}¢ · X ${cent(lista[1].si)}¢ · ${esc(a.visita)} ${cent(lista[2].si)}¢</span></div>`
      : lista.map((c) => `
         <div class="contrato-titulo" style="font-weight:600;font-size:.9rem;margin:.2rem 0">${esc(c.nombre)}</div>
         <div class="contrato-precios">
           <div class="precio-caja precio-si"><small>Sí</small><span class="precio-bloque"><b>${cent(c.si)}¢</b>${deltaHtml(ctx, c.id, c.si)}</span></div>
           <div class="precio-caja precio-no"><small>No</small><b>${cent(c.no)}¢</b></div>
         </div>
         <div class="barra-contrato"><span style="width:${cent(c.si)}%"></span></div>
         <div class="contrato-pie"><span>${c.verif ? 'liquidable con el marcador' : 'no liquidable con el marcador'}</span></div>`).join('');

    return `<div class="tarjeta">
      <div class="tarjeta-cabecera"><h2>${esc(t.nombre)}</h2></div>
      ${contenido}
    </div>`;
  }).join('');

  return `<div class="rejilla-mercados">${bloques}</div>
    <p class="sutil" style="margin-top:.8rem">El precio 0–100 representa la probabilidad estimada. No es una cuota ni una recomendación de apuesta.</p>`;
}

function mediaDe(lista, fn) {
  const vals = lista.map(fn).filter((v) => Number.isFinite(v));
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

function mediasEquipo(d, equipo, fechaRef, n = 15) {
  const rel = d.partidos
    .filter((p) => (p.local === equipo || p.visita === equipo) && p.fecha < fechaRef)
    .sort((a, b) => b.fecha.localeCompare(a.fecha))
    .slice(0, n);

  const casa = (p) => p.local === equipo;
  return {
    pj: rel.length,
    gf: mediaDe(rel, (p) => (casa(p) ? p.gl : p.gv)),
    ga: mediaDe(rel, (p) => (casa(p) ? p.gv : p.gl)),
    xg: mediaDe(rel, (p) => (casa(p) ? p.xgL : p.xgV)),
    xga: mediaDe(rel, (p) => (casa(p) ? p.xgV : p.xgL)),
    tiros: mediaDe(rel, (p) => (casa(p) ? p.tirosL : p.tirosV)),
    tot: mediaDe(rel, (p) => (casa(p) ? p.totL : p.totV)),
    corners: mediaDe(rel, (p) => (casa(p) ? p.cornersL : p.cornersV)),
    tarjetas: mediaDe(rel, (p) => {
      const a = casa(p) ? p.amarL : p.amarV;
      const r = casa(p) ? p.rojaL : p.rojaV;
      return Number.isFinite(a) ? a + (Number.isFinite(r) ? r : 0) : null;
    }),
  };
}

function tabEstadisticas(a, d) {
  const fechaRef = a.fecha && a.fecha < hoyISO() ? a.fecha : hoyISO();
  const L = mediasEquipo(d, a.local, fechaRef);
  const V = mediasEquipo(d, a.visita, fechaRef);
  const perfil = a.perfil;
  const liga = perfil.liga;

  const fila = (etiqueta, l, v, media, entero = false) => `<tr>
    <td>${etiqueta}</td>
    <td class="num"><b>${l == null ? '—' : (entero ? Math.round(l) : l.toFixed(2))}</b></td>
    <td class="num"><b>${v == null ? '—' : (entero ? Math.round(v) : v.toFixed(2))}</b></td>
    <td class="num sutil">${media == null ? '—' : media.toFixed(2)}</td>
  </tr>`;

  return `<div class="tarjeta">
    <div class="tarjeta-cabecera"><h2>Estadísticas recientes</h2><span class="sutil">últimos ${Math.max(L.pj, V.pj)} partidos · media por partido</span></div>
    <div class="tabla-envoltura">
      <table class="tabla">
        <thead><tr><th>Métrica</th><th class="num">${esc(a.local)}</th><th class="num">${esc(a.visita)}</th><th class="num">Media liga</th></tr></thead>
        <tbody>
          ${fila('Partidos usados', L.pj, V.pj, null, true)}
          ${fila('Goles a favor', L.gf, V.gf, liga.mediaGoles / 2)}
          ${fila('Goles en contra', L.ga, V.ga, liga.mediaGoles / 2)}
          ${fila('xG a favor', L.xg, V.xg, null)}
          ${fila('xG en contra', L.xga, V.xga, null)}
          ${fila('Tiros', L.tiros, V.tiros, liga.mediaTiros / 2)}
          ${fila('Tiros a puerta', L.tot, V.tot, liga.mediaSot / 2)}
          ${fila('Córners', L.corners, V.corners, liga.mediaCorners / 2)}
          ${fila('Tarjetas', L.tarjetas, V.tarjetas, liga.mediaTarjetas / 2)}
        </tbody>
      </table>
    </div>
    <p class="sutil" style="margin-top:.6rem">Los xG solo existen desde 2026/27; cuando faltan se muestra —. La media de liga es el promedio por equipo.</p>
  </div>`;
}

function tabHistorial(a, d) {
  const fechaRef = a.fecha && a.fecha < hoyISO() ? a.fecha : hoyISO();
  const rel = d.partidos
    .filter((p) => p.fecha < fechaRef && ((p.local === a.local && p.visita === a.visita) || (p.local === a.visita && p.visita === a.local)))
    .sort((x, y) => y.fecha.localeCompare(x.fecha));

  let gl = 0, e = 0, gv = 0;
  for (const p of rel) {
    const gf = p.local === a.local ? p.gl : p.gv;
    const ga = p.local === a.local ? p.gv : p.gl;
    if (gf > ga) gl++; else if (gf === ga) e++; else gv++;
  }

  if (!rel.length) {
    return `<div class="tarjeta"><div class="tarjeta-cabecera"><h2>Historial directo</h2></div>
      <p class="sutil">No hay enfrentamientos anteriores registrados entre estos equipos.</p></div>`;
  }

  const filas = rel.slice(0, 10).map((p) => {
    const gf = p.local === a.local ? p.gl : p.gv;
    const ga = p.local === a.local ? p.gv : p.gl;
    const color = gf > ga ? 'var(--verde-oscuro)' : gf === ga ? 'var(--muted)' : 'var(--rojo)';
    return `<tr>
      <td class="sutil">${fechaCorta(p.fecha)}</td>
      <td>${esc(p.local)} <b style="color:${color}">${p.gl}-${p.gv}</b> ${esc(p.visita)}</td>
      <td class="num sutil">${esc(p.temporada === estado.config.temporadaActual ? 'actual' : temporadaTexto(p.temporada))}</td>
    </tr>`;
  }).join('');

  return `<div class="tarjeta">
    <div class="tarjeta-cabecera"><h2>Historial directo</h2><span class="sutil">${rel.length} partidos</span></div>
    <div class="rejilla-metricas" style="margin-bottom:.8rem">
      <div class="metrica"><div class="valor">${gl}</div><div class="etiqueta">${esc(a.local)}</div></div>
      <div class="metrica"><div class="valor">${e}</div><div class="etiqueta">empates</div></div>
      <div class="metrica"><div class="valor">${gv}</div><div class="etiqueta">${esc(a.visita)}</div></div>
    </div>
    <div class="tabla-envoltura">
      <table class="tabla">
        <thead><tr><th>Fecha</th><th>Partido</th><th class="num">Temporada</th></tr></thead>
        <tbody>${filas}</tbody>
      </table>
    </div>
  </div>`;
}

function tablaLiga(d, temporada) {
  const filas = new Map();
  const equipo = (n) => {
    if (!filas.has(n)) filas.set(n, { equipo: n, pj: 0, g: 0, e: 0, p: 0, gf: 0, gc: 0, pts: 0 });
    return filas.get(n);
  };

  for (const p of d.partidos) {
    if (temporada && p.temporada !== temporada) continue;
    const L = equipo(p.local);
    const V = equipo(p.visita);
    L.pj++; V.pj++;
    L.gf += p.gl; L.gc += p.gv;
    V.gf += p.gv; V.gc += p.gl;
    if (p.gl > p.gv) { L.g++; L.pts += 3; V.p++; }
    else if (p.gl === p.gv) { L.e++; V.e++; L.pts++; V.pts++; }
    else { V.g++; V.pts += 3; L.p++; }
  }

  return [...filas.values()]
    .sort((a, b) => b.pts - a.pts || (b.gf - b.gc) - (a.gf - a.gc) || b.gf - a.gf || a.equipo.localeCompare(b.equipo));
}

function tabClasificacion(a, d) {
  const tabla = tablaLiga(d, estado.config.temporadaActual);
  if (!tabla.length) return '<div class="tarjeta"><p class="sutil">Sin partidos suficientes para construir la clasificación.</p></div>';

  const filas = tabla.map((t, i) => {
    const destacado = t.equipo === a.local || t.equipo === a.visita;
    return `<tr class="${destacado ? 'destacado' : ''}">
      <td class="num sutil">${i + 1}</td>
      <td><b>${esc(t.equipo)}</b></td>
      <td class="num">${t.pj}</td>
      <td class="num">${t.g}</td>
      <td class="num">${t.e}</td>
      <td class="num">${t.p}</td>
      <td class="num">${t.gf}</td>
      <td class="num">${t.gc}</td>
      <td class="num">${t.gf - t.gc > 0 ? '+' : ''}${t.gf - t.gc}</td>
      <td class="num"><b>${t.pts}</b></td>
    </tr>`;
  }).join('');

  return `<div class="tarjeta">
    <div class="tarjeta-cabecera"><h2>Clasificación · ${esc(a.ligaNombre)}</h2><span class="sutil">${temporadaTexto(estado.config.temporadaActual)}</span></div>
    <div class="tabla-envoltura">
      <table class="tabla">
        <thead><tr><th class="num">#</th><th>Equipo</th><th class="num">PJ</th><th class="num">G</th><th class="num">E</th><th class="num">P</th><th class="num">GF</th><th class="num">GC</th><th class="num">DG</th><th class="num">Pts</th></tr></thead>
        <tbody>${filas}</tbody>
      </table>
    </div>
    <p class="sutil" style="margin-top:.6rem">Calculada con los resultados disponibles de la temporada actual.</p>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Informe                                                             */
/* ------------------------------------------------------------------ */

function informeActual() {
  const a = estado.analisis;
  return generarInforme({
    liga: a.ligaNombre,
    fecha: a.fecha,
    hora: a.hora,
    local: a.local,
    visita: a.visita,
    prediccion: a.prediccion,
    simulacion: a.simulacion,
    evaluacion: a.evaluacion,
    mercados: a.mercados,
    actualizado: a.actualizado,
  });
}

async function copiarInforme() {
  const { texto } = informeActual();
  try {
    await navigator.clipboard.writeText(texto);
    toast('Informe copiado al portapapeles', 'ok');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = texto;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast('Informe copiado', 'ok');
  }
}

function descargarInforme() {
  const a = estado.analisis;
  const { texto } = informeActual();
  const blob = new Blob([texto], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = `nexora_${a.fecha}_${a.local}_${a.visita}.txt`.replace(/\s+/g, '_');
  enlace.click();
  URL.revokeObjectURL(url);
}

async function publicarTelegram() {
  const a = estado.analisis;
  if (!(a.evaluacion.grado === 'A' || a.evaluacion.grado === 'B')) {
    return toast('Evidencia insuficiente para publicar', 'error');
  }
  if (!confirm('¿Publicar este informe en el canal privado de Telegram?')) return;
  try {
    const { html } = informeActual();
    const r = await api('/api/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texto: html }),
    });
    toast('Informe publicado (mensaje ' + r.message_id + ')', 'ok');
  } catch (e) {
    toast(e.message, 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Registro de predicciones                                            */
/* ------------------------------------------------------------------ */

async function registrarPrediccion() {
  const a = estado.analisis;
  if (!a || a.registrada || estado.registrando) return;
  estado.registrando = true;
  const boton = $('#btn-registrar');
  if (boton) { boton.disabled = true; boton.textContent = 'Registrando…'; }

  const payload = {
    version: estado.config.version,
    registrado: new Date().toISOString(),
    liga: { id: a.liga, nombre: a.ligaNombre },
    temporada: a.temporada,
    partido: { local: a.local, visita: a.visita, fecha: a.fecha, hora: a.hora },
    modelo: {
      tipo: 'poisson-dixon-coles',
      rho: a.prediccion.rho,
      lambdaLocal: a.prediccion.lambdaLocal,
      lambdaVisita: a.prediccion.lambdaVisita,
      simulaciones: a.simulacion.n,
    },
    probabilidades: {
      local: a.prediccion.mercados.resultado.local,
      empate: a.prediccion.mercados.resultado.empate,
      visita: a.prediccion.mercados.resultado.visita,
      over25: a.prediccion.mercados.goles.over25,
      btts: a.prediccion.mercados.btts.si,
      cornersOver95: a.prediccion.mercados.corners.over95,
      tarjetasOver35: a.prediccion.mercados.tarjetas.over35,
      tirosOver95: a.prediccion.mercados.tiros.over95,
    },
    evaluacion: {
      grado: a.evaluacion.grado,
      puntos: a.evaluacion.puntos,
      nLocal: a.evaluacion.nLocal,
      nVisita: a.evaluacion.nVisita,
      completitud: a.evaluacion.completitud,
      coberturaXG: a.evaluacion.coberturaXG,
      tieneXG: a.evaluacion.tieneXG,
    },
    mercados: a.mercados.map((r) => ({ id: r.id, nombre: r.nombre, prob: r.prob })),
    fuentes: [
      { nombre: 'football-data.co.uk', actualizado: a.actualizado },
      { nombre: 'openfootball', actualizado: null },
    ],
  };

  try {
    const r = await api('/api/registro', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    estado.registrando = false;
    a.registrada = r.id;
    if (boton) { boton.disabled = true; boton.textContent = 'Registrada ✓'; }
    toast('Predicción registrada · ' + r.id, 'ok');
  } catch (e) {
    estado.registrando = false;
    if (boton) { boton.disabled = false; boton.textContent = 'Registrar predicción'; }
    toast(e.message, 'error');
  }
}

async function cargarRegistro() {
  try {
    const j = await api('/api/registro');
    estado.registro = { predicciones: j.predicciones || [], resultados: j.resultados || [] };
    pintarRegistro();
  } catch (e) {
    $('#tabla-registro').innerHTML = `<p class="sutil">${esc(e.message)}</p>`;
  }
}

function resultadoDe(prediccionId) {
  return estado.registro.resultados.find((r) => r.payload && r.payload.prediccionId === prediccionId);
}

function evaluarPick(pick, gl, gv) {
  switch (pick) {
    case '1': return gl > gv;
    case 'X': return gl === gv;
    case '2': return gl < gv;
    case '1X': return gl >= gv;
    case 'X2': return gl <= gv;
    case 'O25': return gl + gv > 2;
    case 'U25': return gl + gv < 3;
    case 'BTTS': return gl > 0 && gv > 0;
    default: return null;
  }
}

function pintarRegistro() {
  const { predicciones, resultados } = estado.registro;
  const cont = $('#tabla-registro');

  if (!predicciones.length) {
    cont.innerHTML = '<p class="sutil">Todavía no hay predicciones registradas.</p>';
    $('#resumen-registro').innerHTML = '';
    return;
  }

  const filas = predicciones
    .slice()
    .sort((a, b) => (b.ts || '').localeCompare(a.ts || ''))
    .map((p) => {
      const d = p.payload;
      const res = resultadoDe(p.id);
      const mercados = (d.mercados || []).map((m) => m.nombre).join(' · ') || '—';
      const marcadorReal = res ? `${res.payload.golesLocal}-${res.payload.golesVisita}` : '';
      const estadoTxt = res
        ? (res.payload.acierto === true ? '<span class="pildora pildora-ok">acertado</span>'
          : res.payload.acierto === false ? '<span class="pildora pildora-error">fallado</span>'
            : '<span class="pildora">parcial</span>')
        : '<span class="pildora">pendiente</span>';

      const formulario = (res || soloLectura()) ? '' : `
        <div class="marcador-input">
          <input type="number" min="0" max="15" class="in-gl" data-id="${p.id}" placeholder="L">
          <span class="sutil">-</span>
          <input type="number" min="0" max="15" class="in-gv" data-id="${p.id}" placeholder="V">
          <button class="boton boton-mini" data-liquidar="${p.id}">OK</button>
        </div>`;

      return `<tr class="fila-registro">
        <td class="sutil">${esc(fechaCorta(d.partido.fecha))}</td>
        <td><b>${esc(d.partido.local)}</b> vs <b>${esc(d.partido.visita)}</b>
          <div class="sutil">${esc(d.liga.nombre)}</div></td>
        <td>${selloGrado(d.evaluacion.grado)}</td>
        <td class="sutil">${esc(mercados)}</td>
        <td class="num">${marcadorReal}</td>
        <td>${estadoTxt}</td>
        ${soloLectura() ? '' : `<td>${formulario}</td>`}
      </tr>`;
    }).join('');

  cont.innerHTML = `
    <table class="tabla">
      <thead><tr>
        <th>Fecha</th><th>Partido</th><th>Grado</th><th>Mercados</th>
        <th class="num">Real</th><th>Estado</th>${soloLectura() ? '' : '<th>Liquidar</th>'}
      </tr></thead>
      <tbody>${filas}</tbody>
    </table>`;

  $$('button[data-liquidar]').forEach((b) => {
    b.addEventListener('click', () => liquidar(b.dataset.liquidar));
  });

  pintarResumenRegistro();
}

function pintarResumenRegistro() {
  const { predicciones, resultados } = estado.registro;
  const liquidadas = resultados.filter((r) => r.payload && r.payload.acierto != null);
  const aciertos = liquidadas.filter((r) => r.payload.acierto === true).length;
  const total = liquidadas.length;
  const pendientes = predicciones.length - resultados.length;

  const porGrado = {};
  for (const r of liquidadas) {
    const pred = predicciones.find((p) => p.id === r.payload.prediccionId);
    const g = pred?.payload?.evaluacion?.grado || '?';
    porGrado[g] = porGrado[g] || { n: 0, ok: 0 };
    porGrado[g].n++;
    if (r.payload.acierto) porGrado[g].ok++;
  }

  const gradoHtml = Object.entries(porGrado)
    .sort()
    .map(([g, v]) => `<div class="metrica"><div class="valor">${v.ok}/${v.n}</div><div class="etiqueta">grado ${esc(g)}</div></div>`)
    .join('');

  $('#resumen-registro').innerHTML = `
    <div class="metrica"><div class="valor">${total}</div><div class="etiqueta">liquidadas</div></div>
    <div class="metrica"><div class="valor">${total ? Math.round((aciertos / total) * 100) + ' %' : '—'}</div><div class="etiqueta">acierto</div></div>
    <div class="metrica"><div class="valor">${pendientes}</div><div class="etiqueta">pendientes</div></div>
    ${gradoHtml}
  `;
}

function generarResumenSeguimiento() {
  const { predicciones, resultados } = estado.registro;
  const porMercado = {};
  const porLiga = {};
  let total = 0;
  let aciertos = 0;

  for (const r of resultados) {
    const p = r.payload;
    if (!p || p.acierto == null) continue;
    const pred = predicciones.find((x) => x.id === p.prediccionId);
    total++;
    if (p.acierto) aciertos++;

    const pick = pred?.payload?.mercados?.[0];
    const mercado = pick ? pick.nombre : 'sin clasificar';
    porMercado[mercado] = porMercado[mercado] || { n: 0, ok: 0 };
    porMercado[mercado].n++;
    if (p.acierto) porMercado[mercado].ok++;

    const liga = pred?.payload?.liga?.nombre || 'sin liga';
    porLiga[liga] = porLiga[liga] || { n: 0, ok: 0 };
    porLiga[liga].n++;
    if (p.acierto) porLiga[liga].ok++;
  }

  const pct = (a, b) => (b ? Math.round((a / b) * 100) + ' %' : '—');
  const ordenar = (obj) =>
    Object.entries(obj)
      .sort((a, b) => b[1].n - a[1].n)
      .map(([k, v]) => `  ${k}: ${v.ok}/${v.n} (${pct(v.ok, v.n)})`);

  const texto = [
    'NEXORA · Seguimiento del registro',
    `Actualizado: ${new Date().toLocaleString('es-ES')}`,
    '',
    `Predicciones liquidadas: ${total}`,
    `Aciertos: ${aciertos}`,
    `Precisión: ${pct(aciertos, total)}`,
    '',
    'Por mercado',
    ...(ordenar(porMercado).length ? ordenar(porMercado) : ['  sin datos todavía']),
    '',
    'Por competición',
    ...(ordenar(porLiga).length ? ordenar(porLiga) : ['  sin datos todavía']),
    '',
    'Las predicciones originales no se modifican: este informe se calcula',
    'leyendo el registro encadenado de predicciones y sus resultados.',
  ].join('\n');

  $('#resumen-texto').textContent = texto;
  $('#tarjeta-resumen').classList.remove('oculto');
}

async function copiarResumen() {
  const texto = $('#resumen-texto').textContent;
  try {
    await navigator.clipboard.writeText(texto);
    toast('Informe de seguimiento copiado', 'ok');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = texto;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast('Informe copiado', 'ok');
  }
}

async function publicarResumen() {
  const texto = $('#resumen-texto').textContent;
  if (!estado.config.telegram) return toast('Telegram no está configurado', 'error');
  if (!confirm('¿Publicar el informe de seguimiento en el canal privado de Telegram?')) return;
  try {
    const r = await api('/api/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texto: esc(texto) }),
    });
    toast('Seguimiento publicado (mensaje ' + r.message_id + ')', 'ok');
  } catch (e) {
    toast(e.message, 'error');
  }
}

const VERIFICABLES = ['1', 'X', '2', '1X', 'X2', 'O25', 'U25', 'BTTS'];

async function liquidar(id) {
  const fila = estado.registro.predicciones.find((p) => p.id === id);
  if (!fila) return;
  const gl = Number($(`.in-gl[data-id="${id}"]`).value);
  const gv = Number($(`.in-gv[data-id="${id}"]`).value);
  if (!Number.isFinite(gl) || !Number.isFinite(gv) || gl < 0 || gv < 0) {
    return toast('Introduce un marcador válido', 'error');
  }

  const elegido = (fila.payload.mercados || []).find((m) => VERIFICABLES.includes(m.id));
  if (!elegido) return toast('Esta predicción no tiene ningún mercado liquidable con el marcador final', 'error');

  const acierto = evaluarPick(elegido.id, gl, gv);

  try {
    await api('/api/resultado', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prediccionId: id,
        partido: fila.payload.partido,
        golesLocal: gl,
        golesVisita: gv,
        acierto,
        mercadoEvaluado: elegido.id,
        liquidado: new Date().toISOString(),
      }),
    });
    toast('Resultado registrado', 'ok');
    await cargarRegistro();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function verificarIntegridad() {
  try {
    const r = await api('/api/verificar');
    const caja = $('#registro-integridad');
    const malos = [...(r.predicciones.problemas || []), ...(r.resultados.problemas || [])];
    caja.classList.remove('oculto');
    if (malos.length === 0) {
      caja.className = 'aviso aviso-ok';
      caja.innerHTML = `Cadena intacta · ${r.predicciones.entradas} predicciones y ${r.resultados.entradas} resultados verificados.`;
    } else {
      caja.className = 'aviso aviso-error';
      caja.innerHTML = 'Se detectaron alteraciones:<br>' + malos.map(esc).join('<br>');
    }
  } catch (e) {
    toast(e.message, 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Backtest                                                            */
/* ------------------------------------------------------------------ */

function prepararBacktest() {
  const liga = $('#sel-liga-backtest');
  const temp = $('#sel-temporada-backtest');
  if (!liga.options.length) {
    liga.innerHTML = estado.config.ligas.map((l) => `<option value="${l.id}">${esc(l.nombre)}</option>`).join('');
    temp.innerHTML = [...estado.config.temporadas].reverse()
      .map((t) => `<option value="${t}">${temporadaTexto(t)}</option>`).join('');
  }
  liga.value = estado.ligaFoco;
  enfocarLiga(estado.ligaFoco);
}

async function ejecutarBacktest() {
  const liga = $('#sel-liga-backtest').value;
  const temporada = $('#sel-temporada-backtest').value;
  const estadoEl = $('#backtest-estado');
  const cont = $('#backtest-resultado');

  estadoEl.textContent = 'cargando datos…';
  cont.innerHTML = '';

  try {
    let partidos;
    if (estado.porLiga[liga]) {
      partidos = estado.porLiga[liga].partidos;
    } else {
      const j = await api(`/api/datos?liga=${liga}&temporadas=${estado.config.temporadas.join(',')}`);
      partidos = [];
      for (const t of j.temporadas) {
        for (const p of t.partidos) partidos.push({ ...p, temporada: t.temporada });
      }
    }

    estadoEl.textContent = 'ejecutando walk-forward…';
    await new Promise((r) => setTimeout(r, 30));

    const res = backtest(partidos, {
      temporadaActual: temporada,
      soloDesde: `${2000 + Number(temporada.slice(0, 2))}-07-01`,
    });

    estadoEl.textContent = `${res.n} partidos evaluados`;
    pintarBacktest(res, liga, temporada);
  } catch (e) {
    estadoEl.textContent = '';
    cont.innerHTML = `<div class="aviso aviso-error">${esc(e.message)}</div>`;
  }
}

function pintarBacktest(res, liga, temporada) {
  if (!res.n) {
    $('#backtest-resultado').innerHTML = '<div class="aviso">No hay partidos suficientes para evaluar en esa temporada.</div>';
    return;
  }

  const grados = Object.entries(res.porGrado).sort()
    .map(([g, v]) => `<tr><td>${selloGrado(g)}</td><td class="num">${v.n}</td><td class="num">${pct(v.acierto)}</td></tr>`)
    .join('');

  const calib = res.calibracion.filter((b) => b.n > 0).map((b) => `
    <tr>
      <td>${b.intervalo}</td>
      <td class="num">${b.n}</td>
      <td class="num">${pct(b.probMedia, 0)}</td>
      <td class="num">${pct(b.frecuencia, 0)}</td>
    </tr>`).join('');

  $('#backtest-resultado').innerHTML = `
    <div class="rejilla-metricas" style="margin:.9rem 0">
      <div class="metrica"><div class="valor">${res.n}</div><div class="etiqueta">partidos</div></div>
      <div class="metrica"><div class="valor">${pct(res.acierto1x2)}</div><div class="etiqueta">acierto 1X2</div></div>
      <div class="metrica"><div class="valor">${res.brier1x2.toFixed(3)}</div><div class="etiqueta">Brier 1X2</div></div>
      <div class="metrica"><div class="valor">${res.logloss.toFixed(3)}</div><div class="etiqueta">log-loss</div></div>
      <div class="metrica"><div class="valor">${res.over25.n ? pct(res.over25.acierto) : '—'}</div><div class="etiqueta">acierto +2.5</div></div>
      <div class="metrica"><div class="valor">${res.btts.n ? pct(res.btts.acierto) : '—'}</div><div class="etiqueta">acierto BTTS</div></div>
    </div>

    <p class="sutil">
      Referencia: un modelo aleatorio obtiene 33 % en 1X2 y un Brier de 0.667.
      Cuanto más bajo el Brier, mejor calibradas están las probabilidades.
      ${res.errores ? ' · ' + res.errores + ' partidos omitidos por falta de datos.' : ''}
    </p>

    <div class="rejilla-dos" style="margin-top:1rem">
      <div>
        <h3>Acierto por grado</h3>
        <table class="tabla">
          <thead><tr><th>Grado</th><th class="num">Partidos</th><th class="num">Acierto</th></tr></thead>
          <tbody>${grados}</tbody>
        </table>
      </div>
      <div>
        <h3>Calibración</h3>
        <table class="tabla">
          <thead><tr><th>Prob. estimada</th><th class="num">n</th><th class="num">Media</th><th class="num">Real</th></tr></thead>
          <tbody>${calib}</tbody>
        </table>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Fuentes                                                             */
/* ------------------------------------------------------------------ */

function pintarFuentes() {
  enfocarLiga(estado.ligaFoco);
  const cont = $('#lista-fuentes');
  const total = estado.partidos.length;
  const porTemp = Object.entries(estado.porTemporada)
    .map(([t, n]) => `${temporadaTexto(t)}: ${n}`).join(' · ') || 'sin datos';

  cont.innerHTML = `
    <div class="fuente-item">
      <div class="fuente-icono">FD</div>
      <div>
        <b>football-data.co.uk</b>
        <div class="sutil">Resultados, goles, tiros, córners, tarjetas y xG</div>
        <div class="sutil">${total} partidos cargados · ${esc(porTemp)}</div>
        <div class="sutil">Actualizado: ${estado.actualizado ? new Date(estado.actualizado).toLocaleString('es-ES') : '—'}</div>
      </div>
    </div>
    <div class="fuente-item">
      <div class="fuente-icono">OF</div>
      <div>
        <b>openfootball</b>
        <div class="sutil">Calendario de partidos por disputar</div>
        <div class="sutil">${estado.calendario.length} partidos próximos</div>
      </div>
    </div>
    <div class="fuente-item">
      <div class="fuente-icono">TG</div>
      <div>
        <b>Telegram</b>
        <div class="sutil">${estado.config.telegram ? 'Canal privado configurado' : 'No configurado'}</div>
      </div>
    </div>
  `;

  const externos = [...new Set(estado.calendario.flatMap((p) => [p.local, p.visita]))];
  if (externos.length) {
    const filas = externos.sort().map((n) => {
      const r = resolverEn(estado.porLiga[estado.ligaFoco], n);
      const metodo = r.nombre ? (r.metodo === 'exacto' ? 'exacto' : 'similitud') : r.metodo;
      return `<tr>
        <td>${esc(n)}</td>
        <td>${r.nombre ? esc(r.nombre) : '<span class="sutil">sin coincidencia</span>'}</td>
        <td class="sutil">${esc(metodo)}</td>
      </tr>`;
    }).join('');

    cont.innerHTML += `
      <div class="fuente-item" style="display:block;border-bottom:0">
        <b>Emparejamiento de nombres · ${esc(nombreLiga(estado.ligaFoco))}</b>
        <p class="sutil">Traducción entre el nombre del calendario y el de la base de datos.</p>
        <div class="tabla-envoltura" style="max-height:280px;overflow-y:auto">
          <table class="tabla">
            <thead><tr><th>Calendario</th><th>Datos</th><th>Método</th></tr></thead>
            <tbody>${filas}</tbody>
          </table>
        </div>
      </div>`;
  }
}

/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Acceso                                                              */
/* ------------------------------------------------------------------ */

async function entrar(e) {
  e.preventDefault();
  const clave = $('#login-clave').value;
  const cajaError = $('#login-error');
  const boton = $('#login-boton');
  cajaError.textContent = '';
  boton.disabled = true;
  boton.textContent = 'Entrando…';

  try {
    const r = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clave }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) {
      cajaError.textContent = j.error || 'No se pudo entrar.';
      $('#login-clave').select();
      return;
    }
    location.reload();
  } catch {
    cajaError.textContent = 'No se pudo contactar con el servidor.';
  } finally {
    boton.disabled = false;
    boton.textContent = 'Entrar';
  }
}

async function salir() {
  try { await fetch('/api/logout', { method: 'POST' }); } catch { }
  location.reload();
}

async function arrancar() {
  $('#login-form').addEventListener('submit', entrar);
  $('#btn-salir').addEventListener('click', salir);

  if (MODO_ESTATICO) {
    estado.rol = 'ver';
    estado.auth = false;
    ocultarLogin();
    try {
      await iniciar();
    } catch (e) {
      $('#estado-fuente').textContent = 'datos no disponibles';
      $('#estado-fuente').className = 'pildora pildora-error';
      const aviso = $('#aviso-config');
      aviso.className = 'aviso aviso-error';
      aviso.textContent = 'No se pudieron cargar los datos publicados.';
    }
    return;
  }

  try {
    const r = await fetch('/api/sesion');
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { mostrarLogin(); return; }
    if (!r.ok) throw new Error(j.error || 'No se pudo comprobar la sesión');

    estado.rol = j.rol || 'admin';
    estado.auth = !!j.auth;
    if (estado.auth && !j.local) $('#btn-salir').classList.remove('oculto');

    await iniciar();
  } catch (e) {
    $('#estado-fuente').textContent = 'servidor no disponible';
    $('#estado-fuente').className = 'pildora pildora-error';
    const aviso = $('#aviso-config');
    aviso.className = 'aviso aviso-error';
    aviso.textContent = 'No se pudo conectar con el servidor local. Reinicia "Iniciar NEXORA.bat".';
  }
}

arrancar().catch((e) => {
  console.error(e);
  toast('Error al iniciar: ' + e.message, 'error');
  barraCarga(false);
});

window.NEXORA = {
  estado,
  emparejar,
  construirPerfil,
  predecir,
  simular,
  evaluar,
  backtest,
  abrirPartido,
  renderHome,
  renderMercados,
};
