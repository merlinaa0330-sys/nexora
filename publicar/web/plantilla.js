/**
 * NEXORA — plantilla de informe para el canal privado
 * ------------------------------------------------------------------
 * Genera dos versiones del mismo informe:
 *   - html : compatible con Telegram (parse_mode HTML)
 *   - texto: para copiar/pegar en cualquier sitio
 */

const p1 = (x) => (x * 100).toFixed(1) + ' %';
const p0 = (x) => Math.round(x * 100) + ' %';
const n2 = (x) => Number(x).toFixed(2);

function fechaLarga(iso) {
  if (!iso) return '';
  const [a, m, d] = iso.split('-');
  const meses = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
    'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  return `${Number(d)} de ${meses[Number(m) - 1]} de ${a}`;
}

function selloHora(iso) {
  if (!iso) return '—';
  const f = new Date(iso);
  if (Number.isNaN(f.getTime())) return '—';
  return f.toLocaleString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function generarInforme(datos) {
  const {
    liga, fecha, hora, local, visita, prediccion, simulacion, evaluacion,
    mercados, fuentes, actualizado,
  } = datos;

  const m = prediccion.mercados;
  const grado = evaluacion.grado;
  const tituloGrado = {
    A: 'A · evidencia sólida',
    B: 'B · evidencia moderada',
    C: 'C · evidencia limitada',
    DESCARTADO: 'descartado · sin base suficiente',
  }[grado];

  const marcador = prediccion.marcadores[0];
  const recomendados = mercados || [];
  const publicable = grado === 'A' || grado === 'B';

  const lineasHtml = [];
  const lineasTexto = [];

  lineasTexto.push(`${local} vs ${visita}`);
  lineasTexto.push(`${liga} · ${fechaLarga(fecha)}${hora ? ' · ' + hora : ''}`);
  lineasTexto.push('');
  lineasTexto.push(`Grado ${tituloGrado}`);
  lineasTexto.push('');

  lineasHtml.push(`🏟 <b>${escapar(local)} vs ${escapar(visita)}</b>`);
  lineasHtml.push(`${escapar(liga)} · ${fechaLarga(fecha)}${hora ? ' · ' + hora : ''}`);
  lineasHtml.push('');
  lineasHtml.push(`📊 <b>Grado ${escapar(tituloGrado)}</b>`);
  lineasHtml.push('');

  if (!publicable) {
    lineasHtml.push('⚠️ <b>No se publica como predicción.</b>');
    lineasHtml.push('La evidencia disponible no alcanza el mínimo exigido.');
    lineasTexto.push('AVISO: no se publica como predicción. Evidencia insuficiente.');
    lineasTexto.push('');
  }

  // --- resultado ---
  lineasHtml.push('━━━━━━━━━━');
  lineasHtml.push('<b>Resultado</b>');
  lineasHtml.push(`${escapar(local)}: <b>${p1(m.resultado.local)}</b>`);
  lineasHtml.push(`Empate: <b>${p1(m.resultado.empate)}</b>`);
  lineasHtml.push(`${escapar(visita)}: <b>${p1(m.resultado.visita)}</b>`);

  lineasTexto.push('Resultado');
  lineasTexto.push(`  ${local}: ${p1(m.resultado.local)}`);
  lineasTexto.push(`  Empate: ${p1(m.resultado.empate)}`);
  lineasTexto.push(`  ${visita}: ${p1(m.resultado.visita)}`);
  lineasTexto.push('');

  // --- goles ---
  lineasHtml.push('');
  lineasHtml.push('<b>Goles</b>');
  lineasHtml.push(`Esperados: ${n2(m.goles.esperadoLocal)} – ${n2(m.goles.esperadoVisita)} (${n2(m.goles.esperadoTotal)})`);
  lineasHtml.push(`Más de 2.5: <b>${p1(m.goles.over25)}</b> · Menos de 2.5: ${p1(m.goles.under25)}`);
  lineasHtml.push(`Ambos marcan: <b>${p1(m.btts.si)}</b>`);
  if (marcador) lineasHtml.push(`Marcador más probable: ${marcador.local}-${marcador.visita} (${p1(marcador.p)})`);

  lineasTexto.push('Goles');
  lineasTexto.push(`  Esperados: ${n2(m.goles.esperadoLocal)} - ${n2(m.goles.esperadoVisita)} (${n2(m.goles.esperadoTotal)})`);
  lineasTexto.push(`  Mas de 2.5: ${p1(m.goles.over25)} | Menos de 2.5: ${p1(m.goles.under25)}`);
  lineasTexto.push(`  Ambos marcan: ${p1(m.btts.si)}`);
  if (marcador) lineasTexto.push(`  Marcador mas probable: ${marcador.local}-${marcador.visita} (${p1(marcador.p)})`);
  lineasTexto.push('');

  // --- secundarios ---
  lineasHtml.push('');
  lineasHtml.push('<b>Otros mercados</b>');
  lineasHtml.push(`Córners: ${n2(m.corners.esperadoTotal)} esperados · +9.5 = ${p0(m.corners.over95)}`);
  lineasHtml.push(`Tarjetas: ${n2(m.tarjetas.esperado)} esperadas · +3.5 = ${p0(m.tarjetas.over35)}`);
  lineasHtml.push(`Tiros a puerta: ${n2(m.tiros.esperadoTotal)} esperados · +9.5 = ${p0(m.tiros.over95)}`);
  lineasHtml.push('<i>Estos tres mercados no se pueden liquidar con el marcador final: quedan fuera del registro de aciertos.</i>');

  lineasTexto.push('Otros mercados');
  lineasTexto.push(`  Corners: ${n2(m.corners.esperadoTotal)} esperados | +9.5 = ${p0(m.corners.over95)}`);
  lineasTexto.push(`  Tarjetas: ${n2(m.tarjetas.esperado)} esperadas | +3.5 = ${p0(m.tarjetas.over35)}`);
  lineasTexto.push(`  Tiros a puerta: ${n2(m.tiros.esperadoTotal)} esperados | +9.5 = ${p0(m.tiros.over95)}`);
  lineasTexto.push('  (córners, tarjetas y tiros no se liquidan con el marcador: fuera del registro)');
  lineasTexto.push('');

  // --- recomendados ---
  if (publicable && recomendados.length) {
    lineasHtml.push('');
    lineasHtml.push('<b>Mercados con mejor fundamento</b>');
    lineasTexto.push('Mercados con mejor fundamento');
    for (const r of recomendados) {
      const ic = r.ic && r.ic[0] != null ? ` (IC ${p0(r.ic[0])}–${p0(r.ic[1])})` : '';
      lineasHtml.push(`· ${escapar(r.nombre)}: <b>${p1(r.prob)}</b>${ic}`);
      lineasTexto.push(`  - ${r.nombre}: ${p1(r.prob)}${ic}`);
    }
    lineasTexto.push('');
  }

  // --- base ---
  lineasHtml.push('');
  lineasHtml.push('━━━━━━━━━━');
  lineasHtml.push('<b>Base del cálculo</b>');
  lineasHtml.push(`· Partidos usados: ${evaluacion.nLocal} (${escapar(local)}) y ${evaluacion.nVisita} (${escapar(visita)})`);
  lineasHtml.push(`· xG disponible: ${evaluacion.tieneXG ? 'sí' : 'no'} (${p0(evaluacion.coberturaXG || 0)} del historial)`);
  lineasHtml.push(`· Cobertura de córners/tiros: ${p0(evaluacion.completitud)}`);
  lineasHtml.push(`· Modelo: Poisson + Dixon-Coles (ρ = ${prediccion.rho.toFixed(2)})`);
  lineasHtml.push(`· Simulación: Monte Carlo, ${simulacion.n.toLocaleString('es-ES')} iteraciones`);

  lineasTexto.push('Base del calculo');
  lineasTexto.push(`  Partidos usados: ${evaluacion.nLocal} (${local}) y ${evaluacion.nVisita} (${visita})`);
  lineasTexto.push(`  xG disponible: ${evaluacion.tieneXG ? 'sí' : 'no'} (${p0(evaluacion.coberturaXG || 0)} del historial)`);
  lineasTexto.push(`  Cobertura de córners/tiros: ${p0(evaluacion.completitud)}`);
  lineasTexto.push(`  Modelo: Poisson + Dixon-Coles (rho = ${prediccion.rho.toFixed(2)})`);
  lineasTexto.push(`  Simulación: Monte Carlo, ${simulacion.n} iteraciones`);
  lineasTexto.push('');

  // --- límites ---
  lineasHtml.push('');
  lineasHtml.push('<b>Límites del análisis</b>');
  lineasHtml.push('· Sin alineaciones ni bajas confirmadas (no hay fuente gratuita fiable).');
  lineasHtml.push('· No incorpora contexto: viajes, rotaciones, motivación, clima.');
  lineasHtml.push('· Las probabilidades son estimaciones, no certezas.');
  lineasTexto.push('Límites del análisis');
  lineasTexto.push('  - Sin alineaciones ni bajas confirmadas.');
  lineasTexto.push('  - No incorpora contexto (viajes, rotaciones, motivación, clima).');
  lineasTexto.push('  - Las probabilidades son estimaciones, no certezas.');
  lineasTexto.push('');

  if (evaluacion.motivos && evaluacion.motivos.length) {
    lineasHtml.push('');
    lineasHtml.push('<b>Por qué este grado</b>');
    lineasTexto.push('Por qué este grado');
    for (const motivo of evaluacion.motivos) {
      lineasHtml.push(`· ${escapar(motivo)}`);
      lineasTexto.push(`  - ${motivo}`);
    }
    lineasTexto.push('');
  }

  // --- fuentes ---
  lineasHtml.push('');
  lineasHtml.push('━━━━━━━━━━');
  lineasHtml.push('<b>Fuentes</b>');
  lineasHtml.push(`· football-data.co.uk (resultados, tiros, córners, tarjetas${evaluacion.tieneXG ? ', xG' : ''})`);
  lineasHtml.push(`· openfootball (calendario)`);
  lineasHtml.push(`· Actualizado: ${selloHora(actualizado)}`);

  lineasTexto.push('Fuentes');
  lineasTexto.push('  - football-data.co.uk (resultados, tiros, corners, tarjetas, xG)');
  lineasTexto.push('  - openfootball (calendario)');
  lineasTexto.push(`  - Actualizado: ${selloHora(actualizado)}`);
  lineasTexto.push('');

  lineasHtml.push('');
  lineasHtml.push('<i>Probabilidad estimada, no certeza. Ningún resultado está garantizado.</i>');
  lineasTexto.push('Probabilidad estimada, no certeza. Ningun resultado esta garantizado.');

  return {
    html: lineasHtml.join('\n').slice(0, 4000),
    texto: lineasTexto.join('\n'),
    publicable,
  };
}

function escapar(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
