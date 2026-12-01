/**
 * NEXORA — reconciliación de nombres de equipo
 * ------------------------------------------------------------------
 * Las dos fuentes escriben los nombres de forma distinta:
 *   football-data.co.uk -> "Man United", "Nott'm Forest", "QPR"
 *   openfootball        -> "Manchester United FC", "Nottingham Forest FC"
 *
 * Reglas, de más a menos estricta:
 *   1. Alias curado (los casos que ninguna regla automática resuelve bien).
 *   2. Coincidencia exacta tras normalizar y quitar sufijos de club.
 *   3. Contención de tokens ("brighton" dentro de "brighton hove albion").
 *   4. Si hay ambigüedad, NO se adivina: se marca como no reconocido.
 */

const SUFIJOS = new Set([
  'fc', 'afc', 'acf', 'cf', 'cfc', 'sc', 'ac', 'as', 'ss', 'ssc', 'us', 'ud', 'sd', 'sv', 'tsv',
  'vfl', 'vfb', 'tsg', 'fsv', 'bsc', 'spvgg', 'kv', 'rsc', 'sl', 'sk', 'fk', 'if',
  'bk', 'aik', 'calcio', 'club', 'clube', 'the', 'football', 'futbol',
  'de', 'do', 'da', 'dos', 'das', 'cp',
  '1', '2', '04', '05', '07', '65', '1846', '1893', '1899', '1900', '1907', '1909', '1913', '1919',
]);

const EXPANSIONES = {
  man: 'manchester',
  nottm: 'nottingham',
  sheff: 'sheffield',
  weds: 'wednesday',
  wolves: 'wolverhampton',
  spurs: 'tottenham',
  brom: 'bromwich',
  juve: 'juventus',
  barca: 'barcelona',
  gladbach: 'monchengladbach',
  mgladbach: 'monchengladbach',
  lyonnais: 'lyon',
  rennais: 'rennes',
  brestois: 'brest',
  st: 'saint',
  internazionale: 'inter',
  munchen: 'munich',
  milano: 'milan',
  ein: 'eintracht',
  for: 'fortuna',
  sp: 'sporting',
  qpr: 'queens',
};

const ALIAS = {
  'man united': 'manchester united',
  'manchester utd': 'manchester united',
  'man city': 'manchester city',
  'nottm forest': 'nottingham forest',
  'sheff united': 'sheffield united',
  'sheffield utd': 'sheffield united',
  'sheff weds': 'sheffield wednesday',
  'qpr': 'queens park rangers',
  'queens': 'queens park rangers',
  'west brom': 'west bromwich albion',
  'wolves': 'wolverhampton wanderers',
  'spurs': 'tottenham hotspur',
  'psg': 'paris saint germain',
  'paris sg': 'paris saint germain',
  'st etienne': 'saint etienne',
  'ath bilbao': 'athletic bilbao',
  'athletic club': 'athletic bilbao',
  'athletic': 'athletic bilbao',
  'ath madrid': 'atletico madrid',
  'atletico de madrid': 'atletico madrid',
  'club atletico de madrid': 'atletico madrid',
  'inter': 'inter milan',
  'nec': 'nijmegen',
  'rcd espanyol de barcelona': 'espanol',
  'espanyol de barcelona': 'espanol',
  'espanyol': 'espanol',
  'sporting': 'sporting lisbon',
  'sporting portugal': 'sporting lisbon',
  'sporting cp': 'sporting lisbon',
  'monchengladbach': 'borussia monchengladbach',
  'dusseldorf': 'fortuna dusseldorf',
  'hamburg': 'hamburger sv',
};

export function normalizar(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['\u2019`]/g, '')
    .replace(/&/g, ' y ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function canonizar(texto) {
  let t = normalizar(texto);
  if (ALIAS[t]) t = ALIAS[t];
  let tokens = t.split(' ').filter(Boolean);
  tokens = tokens
    .filter((tok) => !SUFIJOS.has(tok))
    .map((tok) => EXPANSIONES[tok] || tok);
  // segunda pasada de alias sobre la cadena reconstruida
  const reconstruido = tokens.join(' ');
  if (ALIAS[reconstruido]) {
    tokens = ALIAS[reconstruido].split(' ');
  }
  return tokens.join(' ');
}

function tokens(texto) {
  return texto.split(' ').filter(Boolean);
}

function puntuacion(a, b) {
  const A = new Set(a);
  const B = new Set(b);
  if (A.size === 0 || B.size === 0) return 0;
  const [chico, grande] = A.size <= B.size ? [A, B] : [B, A];
  let faltan = 0;
  for (const t of chico) if (!grande.has(t)) faltan++;
  if (faltan === 0) return 1 - 0.02 * (grande.size - chico.size);

  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

/**
 * Empareja un nombre externo con la lista de equipos con historial.
 * @param {string} nombreExterno
 * @param {string[]} candidatos
 * @returns {{nombre: string|null, metodo: string, confianza: number, motivo?: string, opciones?: string[]}}
 */
export function emparejar(nombreExterno, candidatos) {
  const objetivo = canonizar(nombreExterno);
  if (!objetivo) return { nombre: null, metodo: 'vacio', confianza: 0, motivo: 'nombre vacío' };

  const canon = candidatos.map((c) => ({ original: c, canon: canonizar(c) }));

  const exactos = canon.filter((c) => c.canon === objetivo);
  if (exactos.length === 1) {
    return { nombre: exactos[0].original, metodo: 'exacto', confianza: 1 };
  }
  if (exactos.length > 1) {
    return {
      nombre: null, metodo: 'ambiguo', confianza: 0,
      motivo: 'varias coincidencias exactas',
      opciones: exactos.map((c) => c.original),
    };
  }

  const tokObjetivo = tokens(objetivo);
  const puntuados = canon
    .map((c) => ({ original: c.original, s: puntuacion(tokObjetivo, tokens(c.canon)) }))
    .filter((x) => x.s >= 0.75)
    .sort((a, b) => b.s - a.s);

  if (puntuados.length === 0) {
    return { nombre: null, metodo: 'sin-coincidencia', confianza: 0, motivo: 'ningún equipo similar' };
  }
  if (puntuados.length === 1) {
    return { nombre: puntuados[0].original, metodo: 'similitud', confianza: puntuados[0].s };
  }
  if (puntuados[0].s - puntuados[1].s >= 0.3) {
    return { nombre: puntuados[0].original, metodo: 'similitud', confianza: puntuados[0].s };
  }
  return {
    nombre: null, metodo: 'ambiguo', confianza: 0,
    motivo: 'varios equipos parecidos',
    opciones: puntuados.slice(0, 3).map((x) => x.original),
  };
}

export function listarEquipos(partidos) {
  const set = new Set();
  for (const p of partidos) {
    if (p.local) set.add(p.local);
    if (p.visita) set.add(p.visita);
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'es'));
}
