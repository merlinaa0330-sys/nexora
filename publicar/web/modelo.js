/**
 * NEXORA — motor estadístico propio
 * ------------------------------------------------------------------
 * Sin dependencias. Funciona en el navegador y en Node.
 *
 * Pipeline:
 *   1. construirPerfil()  -> ratings de ataque/defensa por equipo con
 *                            ponderación temporal exponencial y
 *                            contracción bayesiana hacia la media.
 *   2. predecir()         -> matriz de marcadores Poisson + corrección
 *                            Dixon-Coles, agregados de mercado.
 *   3. simular()          -> Monte Carlo determinista (PRNG con semilla)
 *                            para intervalos de confianza.
 *   4. evaluar()          -> clasificación A / B / C / DESCARTADO.
 *   5. backtest()         -> validación walk-forward sobre temporadas
 *                            ya jugadas (sin fuga de información).
 */

const DIA_MS = 86400000;

export const CONFIG = {
  vidaMediaDias: 180,        // half-life del peso temporal
  pesoOtraTemporada: 0.55,   // factor extra para partidos de la temporada anterior
  kShrink: 5,                // pseudo-partidos que empujan hacia la media de la liga
  rho: -0.08,                // corrección Dixon-Coles para marcadores bajos
  maxGoles: 12,
  simulaciones: 20000,
  minPartidosDescarte: 5,
  probMinimaPublicable: 0.55,
  probMaximaPublicable: 0.94,
  mezclaXG: 0.2,             // peso máximo del xG frente a los goles reales
};

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/* ------------------------------------------------------------------ */
/* Distribuciones                                                      */
/* ------------------------------------------------------------------ */

export function poissonPmf(k, lambda) {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  let logp = -lambda + k * Math.log(lambda);
  let logFact = 0;
  for (let i = 2; i <= k; i++) logFact += Math.log(i);
  return Math.exp(logp - logFact);
}

/** P(X > k) para X ~ Poisson(lambda) */
export function poissonSobrevive(k, lambda) {
  let acum = 0;
  for (let i = 0; i <= k; i++) acum += poissonPmf(i, lambda);
  return clamp(1 - acum, 0, 1);
}

/** Intervalo de Wilson al 95 % */
export function wilson(aciertos, n, z = 1.96) {
  if (n === 0) return [0, 1];
  const p = aciertos / n;
  const den = 1 + (z * z) / n;
  const centro = (p + (z * z) / (2 * n)) / den;
  const margen = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return [clamp(centro - margen, 0, 1), clamp(centro + margen, 0, 1)];
}

/** PRNG determinista (mulberry32) para que una simulación sea reproducible */
function prng(semilla) {
  let a = semilla >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function semillaDe(texto) {
  let h = 2166136261;
  for (let i = 0; i < texto.length; i++) {
    h ^= texto.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/* ------------------------------------------------------------------ */
/* 1. Perfil de la liga y ratings por equipo                           */
/* ------------------------------------------------------------------ */

function acumuladorVacio() {
  return {
    w: 0, n: 0,
    gf: 0, ga: 0, puntos: 0,
    corF: 0, corC: 0,
    tarF: 0, tarC: 0,
    sotF: 0, sotC: 0,
    tirF: 0, tirC: 0,
    xgN: 0, xgW: 0, xgF: 0, xgC: 0,
    conCorners: 0, conTarjetas: 0, conTot: 0,
    goles: [],
  };
}

function sumar(acc, m, lado, w) {
  const gf = lado === 'local' ? m.gl : m.gv;
  const ga = lado === 'local' ? m.gv : m.gl;
  acc.gf += w * gf; acc.ga += w * ga; acc.n++;
  acc.puntos += w * (gf > ga ? 3 : gf === ga ? 1 : 0);
  acc.goles.push(gf);
  if (Number.isFinite(lado === 'local' ? m.cornersL : m.cornersV)) {
    acc.corF += w * (lado === 'local' ? m.cornersL : m.cornersV);
    acc.corC += w * (lado === 'local' ? m.cornersV : m.cornersL);
    acc.conCorners++;
  }
  if (Number.isFinite(lado === 'local' ? m.amarL : m.amarV)) {
    const tf = (lado === 'local' ? m.amarL : m.amarV) + (lado === 'local' ? m.rojaL : m.rojaV);
    const tc = (lado === 'local' ? m.amarV : m.amarL) + (lado === 'local' ? m.rojaV : m.rojaL);
    acc.tarF += w * tf; acc.tarC += w * tc; acc.conTarjetas++;
  }
  if (Number.isFinite(lado === 'local' ? m.totL : m.totV)) {
    acc.sotF += w * (lado === 'local' ? m.totL : m.totV);
    acc.sotC += w * (lado === 'local' ? m.totV : m.totL);
    acc.conTot++;
  }
  if (Number.isFinite(lado === 'local' ? m.tirosL : m.tirosV)) {
    acc.tirF += w * (lado === 'local' ? m.tirosL : m.tirosV);
    acc.tirC += w * (lado === 'local' ? m.tirosV : m.tirosL);
  }
  if (Number.isFinite(m.xgL) && Number.isFinite(m.xgV)) {
    acc.xgF += w * (lado === 'local' ? m.xgL : m.xgV);
    acc.xgC += w * (lado === 'local' ? m.xgV : m.xgL);
    acc.xgW += w;
    acc.xgN++;
  }
}

function nivel(suma, peso, prior, k) {
  return (suma + k * prior) / (peso + k);
}

/**
 * Construye el perfil de una liga a partir de los partidos disponibles.
 * @param {Array} partidos partidos con {fecha, local, visita, gl, gv, ...}
 * @param {Object} opciones {fechaRef, temporadaActual, ...CONFIG}
 */
export function construirPerfil(partidos, opciones = {}) {
  const cfg = { ...CONFIG, ...opciones };
  const ref = opciones.fechaRef ? new Date(opciones.fechaRef + 'T23:59:59') : new Date();
  const tempActual = opciones.temporadaActual || null;

  const equipos = new Map();
  const liga = {
    w: 0, gCasa: 0, gFuera: 0, n: 0,
    cor: 0, corN: 0, tar: 0, tarN: 0, sot: 0, sotN: 0, tir: 0, tirN: 0,
  };

  const equipo = (nombre) => {
    if (!equipos.has(nombre)) {
      equipos.set(nombre, { nombre, casa: acumuladorVacio(), fuera: acumuladorVacio() });
    }
    return equipos.get(nombre);
  };

  for (const m of partidos) {
    if (!m || !m.local || !m.visita) continue;
    const fecha = new Date(m.fecha + 'T12:00:00');
    if (Number.isNaN(fecha.getTime())) continue;
    const dias = (ref - fecha) / DIA_MS;
    if (dias < -1) continue; // partido futuro: no entra al perfil
    let w = Math.pow(0.5, Math.max(0, dias) / cfg.vidaMediaDias);
    if (tempActual && m.temporada && m.temporada !== tempActual) w *= cfg.pesoOtraTemporada;
    if (!(w > 0)) continue;

    const L = equipo(m.local);
    const V = equipo(m.visita);
    sumar(L.casa, m, 'local', w);
    sumar(V.fuera, m, 'visita', w);
    L.casa.w += w;
    V.fuera.w += w;

    liga.w += w;
    liga.gCasa += w * m.gl;
    liga.gFuera += w * m.gv;
    liga.n++;
    if (Number.isFinite(m.cornersL) && Number.isFinite(m.cornersV)) {
      liga.cor += w * (m.cornersL + m.cornersV); liga.corN += w;
    }
    if (Number.isFinite(m.amarL) && Number.isFinite(m.amarV)) {
      liga.tar += w * (m.amarL + m.amarV + m.rojaL + m.rojaV); liga.tarN += w;
    }
    if (Number.isFinite(m.totL) && Number.isFinite(m.totV)) {
      liga.sot += w * (m.totL + m.totV); liga.sotN += w;
    }
    if (Number.isFinite(m.tirosL) && Number.isFinite(m.tirosV)) {
      liga.tir += w * (m.tirosL + m.tirosV); liga.tirN += w;
    }
  }

  if (liga.w === 0) return { equipos, liga: null, cfg };

  const muCasa = liga.gCasa / liga.w;
  const muFuera = liga.gFuera / liga.w;
  const k = cfg.kShrink;

  const mediaCornersLocal = liga.corN ? (liga.cor / liga.corN) * 0.55 : 5.5;
  const mediaCornersVisita = liga.corN ? (liga.cor / liga.corN) * 0.45 : 4.5;
  const mediaTarjetas = liga.tarN ? liga.tar / liga.tarN : 4.2;
  const mediaSot = liga.sotN ? liga.sot / liga.sotN : 9.0;
  const mediaTiros = liga.tirN ? liga.tir / liga.tirN : 24.0;

  for (const e of equipos.values()) {
    const c = e.casa, f = e.fuera;

    e.ataqueCasa = nivel(c.gf, c.w, muCasa, k) / muCasa;
    e.defensaCasa = nivel(c.ga, c.w, muFuera, k) / muFuera;
    e.ataqueFuera = nivel(f.gf, f.w, muFuera, k) / muFuera;
    e.defensaFuera = nivel(f.ga, f.w, muCasa, k) / muCasa;

    // ratings globales (por si un equipo no tiene partidos en un rol)
    const wTotal = c.w + f.w;
    e.ataqueGlobal = nivel(c.gf + f.gf, wTotal, (muCasa + muFuera) / 2, k) / ((muCasa + muFuera) / 2);
    e.defensaGlobal = nivel(c.ga + f.ga, wTotal, (muCasa + muFuera) / 2, k) / ((muCasa + muFuera) / 2);
    if (c.w < 0.75) { e.ataqueCasa = e.ataqueGlobal; e.defensaCasa = e.defensaGlobal; }
    if (f.w < 0.75) { e.ataqueFuera = e.ataqueGlobal; e.defensaFuera = e.defensaGlobal; }

    // Mezcla con xG cuando hay muestra suficiente (el xG predice mejor que el gol)
    const wXg = c.xgW + f.xgW;
    e.coberturaXG = wTotal > 0 ? wXg / wTotal : 0;
    if (wXg >= 4) {
      const atH = nivel(c.xgF, c.xgW, muCasa, k) / muCasa;
      const deH = nivel(c.xgC, c.xgW, muFuera, k) / muFuera;
      const atF = nivel(f.xgF, f.xgW, muFuera, k) / muFuera;
      const deF = nivel(f.xgC, f.xgW, muCasa, k) / muCasa;
      const mezcla = cfg.mezclaXG * Math.min(1, wXg / 12);
      e.ataqueCasa = (1 - mezcla) * e.ataqueCasa + mezcla * atH;
      e.defensaCasa = (1 - mezcla) * e.defensaCasa + mezcla * deH;
      e.ataqueFuera = (1 - mezcla) * e.ataqueFuera + mezcla * atF;
      e.defensaFuera = (1 - mezcla) * e.defensaFuera + mezcla * deF;
    }

    // ritmos de corners / tarjetas / tiros a puerta por partido y equipo
    const mediaCornersEquipo = (mediaCornersLocal + mediaCornersVisita) / 2;
    e.cornersFavor = nivel(c.corF + f.corF, wTotal, mediaCornersEquipo, k);
    e.cornersContra = nivel(c.corC + f.corC, wTotal, mediaCornersEquipo, k);
    e.tarjetasFavor = nivel(c.tarF + f.tarF, wTotal, mediaTarjetas / 2, k);
    e.tarjetasContra = nivel(c.tarC + f.tarC, wTotal, mediaTarjetas / 2, k);
    e.sotFavor = nivel(c.sotF + f.sotF, wTotal, mediaSot / 2, k);
    e.sotContra = nivel(c.sotC + f.sotC, wTotal, mediaSot / 2, k);
    e.tirosFavor = nivel(c.tirF + f.tirF, wTotal, mediaTiros / 2, k);
    e.xgFavor = c.xgN + f.xgN > 0 ? nivel(c.xgF + f.xgF, wTotal, (muCasa + muFuera) / 2, k) : null;

    e.partidosCasa = c.n;
    e.partidosFuera = f.n;
    e.pesoCasa = c.w;
    e.pesoFuera = f.w;
    e.pesoTotal = wTotal;
    e.goles = c.goles.concat(f.goles);

    const media = e.goles.length ? e.goles.reduce((a, b) => a + b, 0) / e.goles.length : 0;
    const varianza = e.goles.length > 1
      ? e.goles.reduce((a, b) => a + (b - media) ** 2, 0) / (e.goles.length - 1)
      : 0;
    e.coefVariacion = media > 0 ? Math.sqrt(varianza) / media : 0;

    const completitud = e.goles.length
      ? (c.conCorners + f.conCorners + c.conTot + f.conTot) / (2 * e.goles.length)
      : 0;
    e.completitud = clamp(completitud, 0, 1);
    e.tieneXG = Boolean(e.xgFavor);
  }

  return {
    equipos,
    liga: {
      muCasa,
      muFuera,
      mediaGoles: muCasa + muFuera,
      mediaCorners: mediaCornersLocal + mediaCornersVisita,
      mediaTarjetas,
      mediaSot,
      mediaTiros,
      partidos: liga.n,
    },
    cfg,
    fechaRef: ref.toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* 2. Predicción                                                       */
/* ------------------------------------------------------------------ */

export function matrizMarcadores(lh, la, rho = CONFIG.rho, max = CONFIG.maxGoles) {
  const ph = [], pa = [];
  for (let i = 0; i <= max; i++) {
    ph.push(poissonPmf(i, lh));
    pa.push(poissonPmf(i, la));
  }
  const m = [];
  for (let i = 0; i <= max; i++) {
    const fila = [];
    for (let j = 0; j <= max; j++) fila.push(ph[i] * pa[j]);
    m.push(fila);
  }
  // Corrección Dixon-Coles en marcadores 0-0, 0-1, 1-0, 1-1
  m[0][0] *= 1 - lh * la * rho;
  m[0][1] *= 1 + lh * rho;
  m[1][0] *= 1 + la * rho;
  m[1][1] *= 1 - rho;

  let total = 0;
  for (const fila of m) for (const v of fila) total += v;
  for (const fila of m) for (let j = 0; j < fila.length; j++) fila[j] /= total;
  return m;
}

/**
 * Calcula todos los mercados para un enfrentamiento.
 */
export function predecir(perfil, local, visita, opciones = {}) {
  const cfg = { ...CONFIG, ...opciones };
  const L = perfil.equipos.get(local);
  const V = perfil.equipos.get(visita);
  if (!L || !V) {
    throw new Error('Equipo sin datos suficientes en el perfil: ' + (!L ? local : visita));
  }
  if (!perfil.liga) throw new Error('La liga no tiene partidos suficientes.');

  const lh = clamp(perfil.liga.muCasa * L.ataqueCasa * V.defensaFuera, 0.15, 4.5);
  const la = clamp(perfil.liga.muFuera * V.ataqueFuera * L.defensaCasa, 0.15, 4.5);
  const matriz = matrizMarcadores(lh, la, cfg.rho, cfg.maxGoles);

  let p1 = 0, px = 0, p2 = 0, over15 = 0, over25 = 0, over35 = 0, btts = 0;
  const marcadores = [];
  for (let i = 0; i < matriz.length; i++) {
    for (let j = 0; j < matriz[i].length; j++) {
      const p = matriz[i][j];
      if (i > j) p1 += p; else if (i === j) px += p; else p2 += p;
      const total = i + j;
      if (total > 1) over15 += p;
      if (total > 2) over25 += p;
      if (total > 3) over35 += p;
      if (i > 0 && j > 0) btts += p;
      if (p > 0.002) marcadores.push({ local: i, visita: j, p });
    }
  }
  marcadores.sort((a, b) => b.p - a.p);

  // ---- corners ----
  const corLocal = (L.cornersFavor + V.cornersContra) / 2;
  const corVisita = (V.cornersFavor + L.cornersContra) / 2;
  const corTotal = corLocal + corVisita;

  // ---- tarjetas ----
  const tarLocal = (L.tarjetasFavor + V.tarjetasContra) / 2;
  const tarVisita = (V.tarjetasFavor + L.tarjetasContra) / 2;
  const tarTotal = tarLocal + tarVisita;

  // ---- tiros a puerta ----
  const sotLocal = (L.sotFavor + V.sotContra) / 2;
  const sotVisita = (V.sotFavor + L.sotContra) / 2;
  const sotTotal = sotLocal + sotVisita;

  const mercados = {
    resultado: {
      local: p1,
      empate: px,
      visita: p2,
      localOEmpate: p1 + px,
      localOVisita: p1 + p2,
      empateOVisita: px + p2,
    },
    goles: {
      esperadoLocal: lh,
      esperadoVisita: la,
      esperadoTotal: lh + la,
      over15,
      under15: 1 - over15,
      over25,
      under25: 1 - over25,
      over35,
      under35: 1 - over35,
    },
    btts: { si: btts, no: 1 - btts },
    corners: {
      esperadoLocal: corLocal,
      esperadoVisita: corVisita,
      esperadoTotal: corTotal,
      over85: poissonSobrevive(8, corTotal),
      over95: poissonSobrevive(9, corTotal),
      over105: poissonSobrevive(10, corTotal),
    },
    tarjetas: {
      esperado: tarTotal,
      over25: poissonSobrevive(2, tarTotal),
      over35: poissonSobrevive(3, tarTotal),
      over45: poissonSobrevive(4, tarTotal),
    },
    tiros: {
      esperadoLocal: sotLocal,
      esperadoVisita: sotVisita,
      esperadoTotal: sotTotal,
      over75: poissonSobrevive(7, sotTotal),
      over95: poissonSobrevive(9, sotTotal),
    },
  };

  return {
    local, visita,
    lambdaLocal: lh,
    lambdaVisita: la,
    matriz,
    marcadores: marcadores.slice(0, 8),
    mercados,
    rho: cfg.rho,
  };
}

/* ------------------------------------------------------------------ */
/* 3. Monte Carlo                                                      */
/* ------------------------------------------------------------------ */

export function simular(prediccion, n = CONFIG.simulaciones, semillaTexto = '') {
  const rnd = prng(semillaDe(semillaTexto || (prediccion.local + '|' + prediccion.visita)));
  const m = prediccion.matriz;
  const filas = m.length;

  // tabla acumulada sobre la matriz conjunta
  const acum = [];
  let acc = 0;
  for (let i = 0; i < filas; i++) {
    for (let j = 0; j < m[i].length; j++) { acc += m[i][j]; acum.push({ i, j, c: acc }); }
  }
  const maxAcum = acc;

  const mCor = prediccion.mercados.corners.esperadoTotal;
  const mTar = prediccion.mercados.tarjetas.esperado;
  const mSot = prediccion.mercados.tiros.esperadoTotal;

  const muestrearPoisson = (lambda) => {
    const L = Math.exp(-lambda);
    let k = 0, p = 1;
    do { k++; p *= rnd(); } while (p > L && k < 40);
    return k - 1;
  };

  const buscar = (u) => {
    let lo = 0, hi = acum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (acum[mid].c < u) lo = mid + 1; else hi = mid;
    }
    return acum[lo];
  };

  let victorias = 0, empates = 0, derrotas = 0, over25 = 0, btts = 0, overCor = 0, overTar = 0, overSot = 0;
  let golesTotales = 0;

  for (let s = 0; s < n; s++) {
    const { i, j } = buscar(rnd() * maxAcum);
    if (i > j) victorias++; else if (i === j) empates++; else derrotas++;
    if (i + j > 2) over25++;
    if (i > 0 && j > 0) btts++;
    golesTotales += i + j;
    if (muestrearPoisson(mCor) > 9) overCor++;
    if (muestrearPoisson(mTar) > 3) overTar++;
    if (muestrearPoisson(mSot) > 9) overSot++;
  }

  return {
    n,
    resultado: {
      local: victorias / n,
      empate: empates / n,
      visita: derrotas / n,
    },
    over25: over25 / n,
    btts: btts / n,
    cornersOver95: overCor / n,
    tarjetasOver35: overTar / n,
    tirosOver95: overSot / n,
    mediaGoles: golesTotales / n,
    ic: {
      local: wilson(victorias, n),
      empate: wilson(empates, n),
      visita: wilson(derrotas, n),
      over25: wilson(over25, n),
      btts: wilson(btts, n),
    },
    semilla: semillaTexto,
  };
}

/* ------------------------------------------------------------------ */
/* 4. Evaluación de la evidencia                                       */
/* ------------------------------------------------------------------ */

export function evaluar(prediccion, perfil, opciones = {}) {
  const cfg = { ...CONFIG, ...opciones };
  const L = perfil.equipos.get(prediccion.local);
  const V = perfil.equipos.get(prediccion.visita);
  if (!L || !V) throw new Error('Equipos no presentes en el perfil');

  const motivos = [];
  const nLocal = L.partidosCasa + L.partidosFuera;
  const nVisita = V.partidosCasa + V.partidosFuera;
  const nMin = Math.min(nLocal, nVisita);
  const pesoMin = Math.min(L.pesoTotal, V.pesoTotal);

  const completitud = (L.completitud + V.completitud) / 2;
  const cv = (L.coefVariacion + V.coefVariacion) / 2;
  const coberturaXG = ((L.coberturaXG || 0) + (V.coberturaXG || 0)) / 2;
  const tieneXG = coberturaXG >= 0.2;

  const probs = prediccion.mercados.resultado;
  const probMax = Math.max(probs.local, probs.empate, probs.visita);

  let puntos = 0;

  if (nMin < cfg.minPartidosDescarte) {
    return {
      grado: 'DESCARTADO',
      puntos: 0,
      nLocal,
      nVisita,
      pesoMin,
      completitud,
      cv,
      coberturaXG,
      tieneXG,
      motivos: [
        `Solo ${nMin} partidos del equipo con menos historial (mínimo ${cfg.minPartidosDescarte}).`,
        'Sin base muestral suficiente para estimar fuerzas con fiabilidad.',
      ],
    };
  }

  if (nMin >= 15) { puntos += 3; motivos.push(`${nMin} partidos del equipo con menos historial: muestra amplia.`); }
  else if (nMin >= 10) { puntos += 2; motivos.push(`${nMin} partidos del equipo con menos historial: muestra razonable.`); }
  else { puntos += 1; motivos.push(`${nMin} partidos del equipo con menos historial: muestra justa.`); }

  if (probMax >= 0.6) { puntos += 2; motivos.push(`Máxima probabilidad ${(probMax * 100).toFixed(1)} %: escenario relativamente definido.`); }
  else if (probMax >= 0.55) { puntos += 1; motivos.push(`Máxima probabilidad ${(probMax * 100).toFixed(1)} %: ligera inclinación.`); }
  else { motivos.push(`Máxima probabilidad ${(probMax * 100).toFixed(1)} %: el modelo no separa claramente los resultados.`); }

  if (completitud >= 0.8) { puntos += 1; motivos.push('Corners y tiros a puerta disponibles en casi todos los partidos.'); }
  else if (completitud < 0.5) { motivos.push('Faltan métricas secundarias (corners/tiros) en parte del historial.'); }

  if (tieneXG) {
    puntos += 1;
    motivos.push(coberturaXG >= 0.9
      ? 'Se dispone de goles esperados (xG) en todo el historial usado.'
      : `Se dispone de xG en el ${Math.round(coberturaXG * 100)} % del historial: mezcla parcial con goles reales.`);
  } else { motivos.push('Sin xG: el modelo de goles se basa solo en goles reales.'); }

  if (cv > 1.15) { motivos.push('Alta volatilidad goleadora reciente en alguno de los equipos.'); }
  if (pesoMin < 3.5) { motivos.push('Poco peso temporal acumulado: el historial reciente es escaso.'); }

  let grado;
  if (puntos >= 6 && nMin >= 12) grado = 'A';
  else if (puntos >= 4 && nMin >= 8) grado = 'B';
  else if (puntos >= 2) grado = 'C';
  else grado = 'DESCARTADO';

  if (!tieneXG && grado === 'A') grado = 'B';
  if (completitud < 0.5 && (grado === 'A' || grado === 'B')) grado = 'C';
  if (cv > 1.4 && grado === 'A') grado = 'B';

  if (grado === 'C') motivos.push('Grado C: evidencia limitada. No publicar como recomendación.');
  if (grado === 'DESCARTADO') motivos.push('Descartado: incertidumbre demasiado alta.');

  return {
    grado, puntos, nLocal, nVisita, pesoMin, completitud, cv, coberturaXG, tieneXG, motivos,
  };
}

/**
 * Selecciona los mercados con mejor fundamento estadístico.
 * Nunca devuelve mercados por debajo del umbral de probabilidad.
 */
export function mercadosRecomendados(prediccion, simulacion, evaluacion, opciones = {}) {
  const cfg = { ...CONFIG, ...opciones };
  const p = prediccion.mercados;
  const candidatos = [
    { id: '1', nombre: `Victoria ${prediccion.local}`, prob: p.resultado.local },
    { id: 'X', nombre: 'Empate', prob: p.resultado.empate },
    { id: '2', nombre: `Victoria ${prediccion.visita}`, prob: p.resultado.visita },
    { id: '1X', nombre: `Doble oportunidad ${prediccion.local} o empate`, prob: p.resultado.localOEmpate },
    { id: 'X2', nombre: `Doble oportunidad empate o ${prediccion.visita}`, prob: p.resultado.empateOVisita },
    { id: 'O25', nombre: 'Más de 2.5 goles', prob: p.goles.over25 },
    { id: 'U25', nombre: 'Menos de 2.5 goles', prob: p.goles.under25 },
    { id: 'BTTS', nombre: 'Ambos equipos marcan', prob: p.btts.si },
    { id: 'C95', nombre: 'Más de 9.5 córners', prob: p.corners.over95 },
    { id: 'T35', nombre: 'Más de 3.5 tarjetas', prob: p.tarjetas.over35 },
    { id: 'S95', nombre: 'Más de 9.5 tiros a puerta', prob: p.tiros.over95 },
  ];

  return candidatos
    .filter((c) => c.prob >= cfg.probMinimaPublicable && c.prob <= cfg.probMaximaPublicable)
    .filter((c) => {
      // descartar si el intervalo de confianza del Monte Carlo es demasiado ancho
      const ic = idIntervalo(c.id, simulacion);
      return !ic || (ic[1] - ic[0]) <= 0.22;
    })
    .map((c) => {
      const ic = idIntervalo(c.id, simulacion) || [null, null];
      const verificable = !['C95', 'T35', 'S95'].includes(c.id);
      return { ...c, ic, verificable };
    })
    .sort((a, b) => b.prob - a.prob)
    .slice(0, 4);
}

function idIntervalo(id, sim) {
  if (!sim || !sim.ic) return null;
  switch (id) {
    case '1': return sim.ic.local;
    case 'X': return sim.ic.empate;
    case '2': return sim.ic.visita;
    case 'O25': return sim.ic.over25;
    case 'BTTS': return sim.ic.btts;
    default: return null;
  }
}

/* ------------------------------------------------------------------ */
/* 5. Backtest walk-forward                                            */
/* ------------------------------------------------------------------ */

export function backtest(partidos, opciones = {}) {
  const cfg = { ...CONFIG, ...opciones };
  const orden = [...partidos].sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0));

  const historial = [];
  const detalle = [];
  let errores = 0;
  let n1 = 0, ok1 = 0, brier1 = 0, logloss = 0;
  let nOU = 0, okOU = 0, brierOU = 0;
  let nBT = 0, okBT = 0, brierBT = 0;
  const porGrado = new Map();
  const calibracion = Array.from({ length: 10 }, () => ({ n: 0, aciertos: 0, sumaProb: 0 }));

  for (const m of orden) {
    const dentro = !cfg.soloDesde || m.fecha >= cfg.soloDesde;
    if (dentro && historial.length >= 25) {
      let pred = null;
      try {
        const perfil = construirPerfil(historial, {
          fechaRef: m.fecha,
          temporadaActual: cfg.temporadaActual,
          mezclaXG: cfg.mezclaXG,
          vidaMediaDias: cfg.vidaMediaDias,
          kShrink: cfg.kShrink,
          pesoOtraTemporada: cfg.pesoOtraTemporada,
        });
        if (perfil.liga && perfil.equipos.has(m.local) && perfil.equipos.has(m.visita)) {
          pred = predecir(perfil, m.local, m.visita, cfg);
          const ev = evaluar(pred, perfil, cfg);
          const p = pred.mercados.resultado;

          const real = m.gl > m.gv ? 'local' : m.gl === m.gv ? 'empate' : 'visita';
          const pick = p.local >= p.empate && p.local >= p.visita ? 'local'
            : p.visita >= p.empate ? 'visita' : 'empate';
          const probPick = p[pick];

          n1++;
          if (pick === real) ok1++;
          brier1 += (p.local - (real === 'local' ? 1 : 0)) ** 2
            + (p.empate - (real === 'empate' ? 1 : 0)) ** 2
            + (p.visita - (real === 'visita' ? 1 : 0)) ** 2;
          logloss += -Math.log(Math.max(1e-9, probPick));

          const bin = Math.min(9, Math.floor(probPick * 10));
          calibracion[bin].n++;
          calibracion[bin].sumaProb += probPick;
          if (pick === real) calibracion[bin].aciertos++;

          const over = m.gl + m.gv > 2 ? 1 : 0;
          const pOver = pred.mercados.goles.over25;
          nOU++;
          if ((pOver > 0.5 ? 1 : 0) === over) okOU++;
          brierOU += (pOver - over) ** 2;

          const btts = m.gl > 0 && m.gv > 0 ? 1 : 0;
          const pBtts = pred.mercados.btts.si;
          nBT++;
          if ((pBtts > 0.5 ? 1 : 0) === btts) okBT++;
          brierBT += (pBtts - btts) ** 2;

          const g = porGrado.get(ev.grado) || { n: 0, aciertos: 0 };
          g.n++;
          if (pick === real) g.aciertos++;
          porGrado.set(ev.grado, g);

          detalle.push({
            fecha: m.fecha,
            local: m.local,
            visita: m.visita,
            marcador: `${m.gl}-${m.gv}`,
            pick,
            prob: probPick,
            acierto: pick === real,
            grado: ev.grado,
            over25: pred.mercados.goles.over25,
            btts: pred.mercados.btts.si,
          });
        }
      } catch (e) {
        // Partido sin datos suficientes: no entra en las métricas, pero se cuenta.
        errores++;
      }
    }
    historial.push(m);
  }

  const grados = {};
  for (const [g, v] of porGrado.entries()) {
    grados[g] = { n: v.n, acierto: v.n ? v.aciertos / v.n : 0 };
  }

  return {
    n: n1,
    errores,
    acierto1x2: n1 ? ok1 / n1 : 0,
    brier1x2: n1 ? brier1 / n1 : 0,
    logloss: n1 ? logloss / n1 : 0,
    over25: { n: nOU, acierto: nOU ? okOU / nOU : 0, brier: nOU ? brierOU / nOU : 0 },
    btts: { n: nBT, acierto: nBT ? okBT / nBT : 0, brier: nBT ? brierBT / nBT : 0 },
    porGrado: grados,
    calibracion: calibracion.map((b, i) => ({
      intervalo: `${i * 10}-${i * 10 + 10} %`,
      n: b.n,
      probMedia: b.n ? b.sumaProb / b.n : 0,
      frecuencia: b.n ? b.aciertos / b.n : 0,
    })),
    detalle,
  };
}

/* ------------------------------------------------------------------ */
/* Utilidades de formato                                               */
/* ------------------------------------------------------------------ */

export const pct = (x, d = 1) => (x * 100).toFixed(d) + ' %';
