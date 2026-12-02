/**
 * NEXORA — contratos de mercado
 * ------------------------------------------------------------------
 * Convierte una prediccion del modelo en los "contratos" que se
 * muestran como precios (0-100 ¢). Sin DOM y sin estado: el mismo
 * codigo se usa en la web y en el generador de instantaneas de precios
 * del despliegue, para que nunca se desincronicen.
 */

export function margenesDe(prediccion) {
  let local2 = 0, visita2 = 0, uno = 0;
  const m = prediccion.matriz;
  for (let i = 0; i < m.length; i++) {
    for (let j = 0; j < m[i].length; j++) {
      const d = i - j;
      if (d >= 2) local2 += m[i][j];
      else if (d <= -2) visita2 += m[i][j];
      else if (Math.abs(d) === 1) uno += m[i][j];
    }
  }
  return { local2, visita2, uno };
}

export function contratosDePrediccion(prediccion, local, visita) {
  const m = prediccion.mercados;
  const mg = margenesDe(prediccion);
  return {
    resultado: [
      { id: '1', nombre: `¿Gana ${local}?`, si: m.resultado.local, no: 1 - m.resultado.local, verif: true },
      { id: 'X', nombre: '¿Empate?', si: m.resultado.empate, no: 1 - m.resultado.empate, verif: true },
      { id: '2', nombre: `¿Gana ${visita}?`, si: m.resultado.visita, no: 1 - m.resultado.visita, verif: true },
    ],
    doble: [
      { id: '1X', nombre: `¿${local} o empate?`, si: m.resultado.localOEmpate, no: m.resultado.visita, verif: true },
      { id: '12', nombre: '¿Gana uno de los dos?', si: m.resultado.localOVisita, no: m.resultado.empate, verif: true },
      { id: 'X2', nombre: `¿Empate o ${visita}?`, si: m.resultado.empateOVisita, no: m.resultado.local, verif: true },
    ],
    goles: [
      { id: 'O15', nombre: '¿Más de 1.5 goles?', si: m.goles.over15, no: m.goles.under15, verif: true },
      { id: 'U15', nombre: '¿Menos de 1.5 goles?', si: m.goles.under15, no: m.goles.over15, verif: true },
      { id: 'O25', nombre: '¿Más de 2.5 goles?', si: m.goles.over25, no: m.goles.under25, verif: true },
      { id: 'U25', nombre: '¿Menos de 2.5 goles?', si: m.goles.under25, no: m.goles.over25, verif: true },
      { id: 'O35', nombre: '¿Más de 3.5 goles?', si: m.goles.over35, no: m.goles.under35, verif: true },
      { id: 'U35', nombre: '¿Menos de 3.5 goles?', si: m.goles.under35, no: m.goles.over35, verif: true },
    ],
    btts: [
      { id: 'BTTS', nombre: '¿Marcan los dos equipos?', si: m.btts.si, no: m.btts.no, verif: true },
      { id: 'NOBTTS', nombre: '¿Alguno se queda a cero?', si: m.btts.no, no: m.btts.si, verif: true },
    ],
    exacto: prediccion.marcadores.slice(0, 4).map((x) => ({
      id: `${x.local}-${x.visita}`,
      nombre: `${local} ${x.local} - ${x.visita} ${visita}`,
      corto: `${x.local} - ${x.visita}`,
      si: x.p,
      no: 1 - x.p,
      verif: true,
    })),
    margen: [
      { id: 'L2', nombre: `¿${local} por 2 o más?`, si: mg.local2, no: 1 - mg.local2, verif: true },
      { id: 'V2', nombre: `¿${visita} por 2 o más?`, si: mg.visita2, no: 1 - mg.visita2, verif: true },
      { id: 'D1', nombre: '¿Gana por exactamente 1?', si: mg.uno, no: 1 - mg.uno, verif: true },
    ],
    corners: [
      { id: 'C85', nombre: '¿Más de 8.5 córners?', si: m.corners.over85, no: 1 - m.corners.over85, verif: false },
      { id: 'C95', nombre: '¿Más de 9.5 córners?', si: m.corners.over95, no: 1 - m.corners.over95, verif: false },
      { id: 'C105', nombre: '¿Más de 10.5 córners?', si: m.corners.over105, no: 1 - m.corners.over105, verif: false },
    ],
    tarjetas: [
      { id: 'T25', nombre: '¿Más de 2.5 tarjetas?', si: m.tarjetas.over25, no: 1 - m.tarjetas.over25, verif: false },
      { id: 'T35', nombre: '¿Más de 3.5 tarjetas?', si: m.tarjetas.over35, no: 1 - m.tarjetas.over35, verif: false },
      { id: 'T45', nombre: '¿Más de 4.5 tarjetas?', si: m.tarjetas.over45, no: 1 - m.tarjetas.over45, verif: false },
    ],
    tiros: [
      { id: 'S75', nombre: '¿Más de 7.5 tiros a puerta?', si: m.tiros.over75, no: 1 - m.tiros.over75, verif: false },
      { id: 'S95', nombre: '¿Más de 9.5 tiros a puerta?', si: m.tiros.over95, no: 1 - m.tiros.over95, verif: false },
    ],
  };
}
