# NEXORA Sports Intelligence

Analisis deportivo con modelos propios (Poisson, Dixon-Coles, simulacion de
Monte Carlo) sobre datos publicos de football-data.co.uk y openfootball.

Esta version es **publica y de solo lectura**: los datos se actualizan solos
cada dia con GitHub Actions y la web se publica en GitHub Pages.

- Cada prediccion se registra en una cadena de hashes SHA-256
  (`registro/predicciones.jsonl`).
- Los precios muestran ademas su variacion diaria (`historico/historico.json`,
  generado por `despliegue/github/instantanea.mjs`).
- No se usan cuotas de casas de apuestas ni pronosticos de terceros.
- Los precios que se muestran son probabilidades del modelo, sin dinero real.

## Estructura

- `web/`: interfaz (se ejecuta en el navegador).
- `servidor.ps1`: descarga y sirve los datos; solo se usa al generar el sitio.
- `despliegue/github/generar-sitio.ps1`: genera la version estatica.
- `.github/workflows/publicar.yml`: tarea diaria que reconstruye y publica.