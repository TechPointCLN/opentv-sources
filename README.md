# opentv-sources

Fuentes `kino-js` ligeras y multi-espejo diseñadas para el motor embebido en Rust de OpenTV (sin navegador oculto y sin servidor central).

## Fuentes disponibles

- **FuentesTV** (`fuentestv/kino-plugin.json`): Películas y series en español latino, castellano y subtitulado en HD por enlace directo.
- **AnimesTV** (`animestv/kino-plugin.json`): Anime en español latino y subtitulado en HD por enlace directo HLS (espejo principal AnimeAV1 + respaldo automático TioAnime).

## Monitoreo automático

El flujo `.github/workflows/health-check.yml` verifica los espejos cada 12 horas con `node scripts/health-check.mjs`.
