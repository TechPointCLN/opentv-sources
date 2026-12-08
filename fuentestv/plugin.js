/**
 * FuentesTV — Películas y series en español latino, castellano y subtitulado.
 * Runs 100 % inside OpenTV's embedded Rust JS engine (`browser: false`, zero central server).
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const BASE = 'https://www.poseidonhd2.co';

async function fetchText(url, referer) {
  const headers = {
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    'Accept-Language': 'es-MX,es;q=0.9,en;q=0.7',
  };
  if (referer) headers.Referer = referer;
  const res = await kino.fetch(url, { headers, timeoutMs: 12000 });
  if (!res || res.status < 200 || res.status >= 400) {
    throw new Error(`HTTP ${res ? res.status : 0} ${url}`);
  }
  return typeof res.text === 'function' ? await res.text() : String(res.text || res.body || '');
}

function extractNextData(html) {
  const m = /<script\s+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

function parseSlugInfo(rawSlug) {
  const clean = String(rawSlug || '').replace(/^\/+/, '');
  if (clean.startsWith('movies/')) {
    return { kind: 'movie', path: `pelicula/${clean.slice(7)}` };
  }
  if (clean.startsWith('series/')) {
    return { kind: 'series', path: `serie/${clean.slice(7)}` };
  }
  if (clean.startsWith('pelicula/')) {
    return { kind: 'movie', path: clean };
  }
  if (clean.startsWith('serie/')) {
    return { kind: 'series', path: clean };
  }
  return { kind: 'movie', path: `pelicula/${clean}` };
}

function mapCard(m) {
  const slug = m?.url?.slug || m?.slug || '';
  if (!slug) return null;
  const info = parseSlugInfo(slug);
  const title = String(m?.titles?.name || m?.title || '').trim();
  if (!title) return null;
  const year = parseInt(String(m?.releaseDate || m?.year || '').slice(0, 4), 10) || 0;
  return {
    ref: `${info.kind === 'series' ? 's' : 'm'}:${info.path}`,
    title,
    originalTitle: String(m?.titles?.original?.name || '').trim(),
    year,
    kind: info.kind,
    poster: String(m?.images?.poster || '').trim(),
  };
}

async function unwrapPlayerUrl(playerUrl, referer) {
  const html = await fetchText(playerUrl, referer);
  const m =
    /\burl\s*=\s*['"](https?:\/\/[^'"]+)['"]/i.exec(html) ||
    /window\.location(?:\.href)?\s*=\s*['"](https?:\/\/[^'"]+)['"]/i.exec(html) ||
    /<iframe[^>]+src=["'](https?:\/\/[^"']+)["']/i.exec(html);
  return m ? m[1].replace(/\\\//g, '/') : '';
}

function isSupportedResolverServer(name, url) {
  return /streamwish|voe|vidhide|filemoon|streamtape|goodstream|vidoza|mixdrop|dood/i.test(`${name} ${url}`);
}

function prettyServerName(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('streamwish')) return 'StreamWish';
  if (s.includes('voe')) return 'VOE';
  if (s.includes('vidhide')) return 'VidHide';
  if (s.includes('filemoon')) return 'Filemoon';
  if (s.includes('streamtape')) return 'StreamTape';
  if (s.includes('goodstream')) return 'GoodStream';
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'Directo';
}

function normalizeHeaders(raw, referer) {
  const out = {};
  if (Array.isArray(raw)) {
    for (const h of raw) {
      if (h && typeof h.name === 'string' && typeof h.value === 'string') {
        out[h.name] = h.value;
      }
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string') out[k] = v;
    }
  }
  if (typeof referer === 'string' && referer && !out.Referer && !out.referer) {
    out.Referer = referer;
  }
  return out;
}

async function resolveVideoBuckets(videosObj, pageUrl) {
  const buckets = [
    ['latino', 'Latino'],
    ['spanish', 'Castellano'],
    ['english', 'Sub Español'],
  ];
  const streams = [];
  const seenUrls = new Set();

  for (const [key, langLabel] of buckets) {
    const list = Array.isArray(videosObj?.[key]) ? videosObj[key] : [];
    // Sort preferred fast resolvers first (StreamWish, VOE, VidHide, Filemoon, StreamTape).
    const ordered = [...list].sort((a, b) => {
      const rank = (x) => {
        const n = String(x?.cyberlocker || '').toLowerCase();
        if (n.includes('streamwish')) return 1;
        if (n.includes('voe')) return 2;
        if (n.includes('vidhide')) return 3;
        if (n.includes('filemoon')) return 4;
        if (n.includes('streamtape')) return 5;
        return 9;
      };
      return rank(a) - rank(b);
    });

    let foundInLang = 0;
    for (const entry of ordered) {
      if (foundInLang >= 2 || streams.length >= 4) break;
      const serverName = String(entry?.cyberlocker || '');
      const playerUrl = String(entry?.result || '');
      if (!playerUrl || !isSupportedResolverServer(serverName, playerUrl)) continue;
      try {
        const embedUrl = playerUrl.includes('poseidonhd2.co')
          ? await unwrapPlayerUrl(playerUrl, pageUrl)
          : playerUrl;
        if (!embedUrl) continue;
        if (!kino.plugins || typeof kino.plugins.call !== 'function') continue;
        const resolved = await kino.plugins.call('resolver', 'resolve', {
          url: embedUrl,
          referer: pageUrl,
        });
        const items = Array.isArray(resolved?.streams)
          ? resolved.streams
          : resolved?.url
            ? [resolved]
            : [];
        for (const s of items) {
          if (!s || typeof s.url !== 'string' || !/^https?:\/\//i.test(s.url)) continue;
          if (seenUrls.has(s.url)) continue;
          seenUrls.add(s.url);
          streams.push({
            url: s.url,
            label: `${langLabel} · ${prettyServerName(serverName)}`,
            quality: s.quality || entry?.quality || '1080p',
            mime: s.mime || (/\.m3u8/i.test(s.url) ? 'application/vnd.apple.mpegurl' : /\.mp4/i.test(s.url) ? 'video/mp4' : ''),
            headers: normalizeHeaders(s.headers, s.referer),
          });
          foundInLang++;
        }
      } catch {
        /* try next server */
      }
    }
    // If we already got 2 working Latino streams, return immediately for speed!
    if (key === 'latino' && foundInLang >= 2) break;
  }

  return streams;
}

// ---------- Exported Kino API ----------

export async function home() {
  try {
    const html = await fetchText(`${BASE}/`, `${BASE}/`);
    const next = extractNextData(html);
    const movies = (next?.props?.pageProps?.movies || []).map(mapCard).filter(Boolean).slice(0, 16);
    return movies.length ? [{ title: 'Estrenos Latino', items: movies }] : [];
  } catch {
    return [];
  }
}

export async function search(arg) {
  const q = typeof arg === 'string' ? arg : String(arg?.q || arg?.query || '').trim();
  if (!q) return [];
  const html = await fetchText(`${BASE}/search?q=${encodeURIComponent(q)}`, `${BASE}/`);
  const next = extractNextData(html);
  const raw = next?.props?.pageProps?.movies || [];
  return raw.map(mapCard).filter(Boolean);
}

export async function episodes(ref) {
  const clean = String(ref || '').replace(/^[ms]:/, '');
  const pageUrl = `${BASE}/${clean}`;
  const html = await fetchText(pageUrl, `${BASE}/`);
  const next = extractNextData(html);
  const serie = next?.props?.pageProps?.thisSerie;
  const seasons = Array.isArray(serie?.seasons) ? serie.seasons : [];
  const out = [];
  for (const s of seasons) {
    const sNum = Number(s?.number || 0);
    if (sNum <= 0) continue;
    const eps = Array.isArray(s?.episodes) ? s.episodes : [];
    for (const ep of eps) {
      const eNum = Number(ep?.number || 0);
      if (eNum <= 0) continue;
      out.push({
        ref: `ep:${clean}/temporada/${sNum}/episodio/${eNum}`,
        season: sNum,
        number: eNum,
        title: String(ep?.title || `Episodio ${eNum}`),
      });
    }
  }
  return out;
}

export async function resolve(ref) {
  const r = String(ref || '');
  let pageUrl = '';
  let videosObj = null;

  if (r.startsWith('ep:')) {
    pageUrl = `${BASE}/${r.slice(3)}`;
    const html = await fetchText(pageUrl, `${BASE}/`);
    const next = extractNextData(html);
    videosObj = next?.props?.pageProps?.episode?.videos || null;
  } else {
    const clean = r.replace(/^[ms]:/, '');
    pageUrl = `${BASE}/${clean}`;
    const html = await fetchText(pageUrl, `${BASE}/`);
    const next = extractNextData(html);
    videosObj = next?.props?.pageProps?.thisMovie?.videos || next?.props?.pageProps?.episode?.videos || null;
  }

  if (!videosObj) throw new Error('No se encontraron servidores para este título');
  const streams = await resolveVideoBuckets(videosObj, pageUrl);
  if (!streams.length) throw new Error('Sin enlaces reproducibles disponibles');
  return { streams };
}
