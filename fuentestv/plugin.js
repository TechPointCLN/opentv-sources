/**
 * FuentesTV — Películas y series en español latino, castellano y subtitulado.
 * Runs 100 % inside OpenTV's embedded Rust JS engine (browser: false, zero central server).
 *
 * Fuente primaria: PoseidonHD2. Si Poseidon no entrega un resultado usable
 * (caída, título/episodio ausente, sin servidores o sin streams reproducibles),
 * se intenta respaldo automático (PelisPlusHD) y solo entonces se devuelve vacío.
 * Si Poseidon responde con streams válidos, NO se consulta ningún respaldo.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const BASE = 'https://www.poseidonhd2.co';
const PELISPLUS_BASES = ['https://pelisplushd.la', 'https://www.pelisplushd.la', 'https://pelisplushd.mx'];

async function fetchText(url, referer, timeoutMs = 12000) {
  const headers = {
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    'Accept-Language': 'es-MX,es;q=0.9,en;q=0.7',
  };
  if (referer) headers.Referer = referer;
  const res = await kino.fetch(url, { headers, timeoutMs });
  if (!res || res.status < 200 || res.status >= 400) {
    throw new Error('HTTP ' + (res ? res.status : 0) + ' ' + url);
  }
  return typeof res.text === 'function' ? await res.text() : String(res.text || res.body || '');
}

function hasUsableStreams(result) {
  return !!(result && Array.isArray(result.streams) && result.streams.length > 0);
}

function dedupeStreams(streams) {
  const out = [];
  const seen = new Set();
  for (const s of streams || []) {
    if (!s || typeof s.url !== 'string') continue;
    const url = s.url.trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ ...s, url });
  }
  return out;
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
    return { kind: 'movie', path: 'pelicula/' + clean.slice(7) };
  }
  if (clean.startsWith('series/')) {
    return { kind: 'series', path: 'serie/' + clean.slice(7) };
  }
  if (clean.startsWith('pelicula/')) {
    return { kind: 'movie', path: clean };
  }
  if (clean.startsWith('serie/')) {
    return { kind: 'series', path: clean };
  }
  return { kind: 'movie', path: 'pelicula/' + clean };
}

function mapCard(m) {
  const slug = m?.url?.slug || m?.slug || '';
  if (!slug) return null;
  const info = parseSlugInfo(slug);
  const title = String(m?.titles?.name || m?.title || '').trim();
  if (!title) return null;
  const year = parseInt(String(m?.releaseDate || m?.year || '').slice(0, 4), 10) || 0;
  return {
    ref: (info.kind === 'series' ? 's:' : 'm:') + info.path,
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
  return /streamwish|voe|vidhide|filemoon|streamtape|goodstream|vidoza|mixdrop|dood|uqload|fastream/i.test(String(name) + ' ' + String(url));
}

function prettyServerName(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('streamwish') || s.includes('swish') || s.includes('hlswish')) return 'StreamWish';
  if (s.includes('voe')) return 'VOE';
  if (s.includes('vidhide') || s.includes('filelions')) return 'VidHide';
  if (s.includes('filemoon')) return 'Filemoon';
  if (s.includes('streamtape')) return 'StreamTape';
  if (s.includes('goodstream')) return 'GoodStream';
  if (s.includes('uqload')) return 'Uqload';
  if (s.includes('dood')) return 'Dood';
  if (s.includes('fastream')) return 'Fastream';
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

async function resolveEmbedUrl(embedUrl, pageUrl, serverName, langLabel, qualityHint) {
  if (!embedUrl || !/^https?:\/\//i.test(embedUrl)) return [];
  if (!kino.plugins || typeof kino.plugins.call !== 'function') return [];
  try {
    const resolved = await kino.plugins.call('resolver', 'resolve', {
      url: embedUrl,
      referer: pageUrl,
    });
    const items = Array.isArray(resolved?.streams)
      ? resolved.streams
      : resolved?.url
        ? [resolved]
        : [];
    const out = [];
    for (const s of items) {
      if (!s || typeof s.url !== 'string' || !/^https?:\/\//i.test(s.url)) continue;
      out.push({
        url: s.url,
        label: langLabel + ' · ' + prettyServerName(serverName),
        quality: s.quality || qualityHint || '1080p',
        mime: s.mime || (/\.m3u8/i.test(s.url) ? 'application/vnd.apple.mpegurl' : /\.mp4/i.test(s.url) ? 'video/mp4' : ''),
        headers: normalizeHeaders(s.headers, s.referer),
      });
    }
    return out;
  } catch {
    return [];
  }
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
        const resolved = await resolveEmbedUrl(embedUrl, pageUrl, serverName, langLabel, entry?.quality);
        for (const s of resolved) {
          if (seenUrls.has(s.url)) continue;
          seenUrls.add(s.url);
          streams.push(s);
          foundInLang++;
          if (foundInLang >= 2 || streams.length >= 4) break;
        }
      } catch {
        /* try next server */
      }
    }
    if (key === 'latino' && foundInLang >= 2) break;
  }

  return dedupeStreams(streams);
}

// -------------------- Poseidon (primario) --------------------

async function poseidonHome() {
  const html = await fetchText(BASE + '/', BASE + '/');
  const next = extractNextData(html);
  const movies = (next?.props?.pageProps?.movies || []).map(mapCard).filter(Boolean).slice(0, 16);
  return movies.length ? [{ title: 'Estrenos Latino', items: movies }] : [];
}

async function poseidonSearch(q) {
  const html = await fetchText(BASE + '/search?q=' + encodeURIComponent(q), BASE + '/');
  const next = extractNextData(html);
  const raw = next?.props?.pageProps?.movies || [];
  return raw.map(mapCard).filter(Boolean);
}

async function poseidonEpisodes(ref) {
  const clean = String(ref || '').replace(/^[ms]:/, '');
  const pageUrl = BASE + '/' + clean;
  const html = await fetchText(pageUrl, BASE + '/');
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
        ref: 'ep:' + clean + '/temporada/' + sNum + '/episodio/' + eNum,
        season: sNum,
        number: eNum,
        title: String(ep?.title || 'Episodio ' + eNum),
      });
    }
  }
  return out;
}

async function poseidonResolve(ref) {
  const r = String(ref || '');
  let pageUrl = '';
  let videosObj = null;

  if (r.startsWith('ep:')) {
    pageUrl = BASE + '/' + r.slice(3);
    const html = await fetchText(pageUrl, BASE + '/');
    const next = extractNextData(html);
    videosObj = next?.props?.pageProps?.episode?.videos || null;
  } else {
    const clean = r.replace(/^[ms]:/, '');
    pageUrl = BASE + '/' + clean;
    const html = await fetchText(pageUrl, BASE + '/');
    const next = extractNextData(html);
    videosObj = next?.props?.pageProps?.thisMovie?.videos || next?.props?.pageProps?.episode?.videos || null;
  }

  if (!videosObj) return { streams: [] };
  const streams = await resolveVideoBuckets(videosObj, pageUrl);
  return { streams };
}

// -------------------- PelisPlusHD (respaldo) --------------------

function slugifyTitle(title) {
  let t = String(title || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  t = t.toLowerCase();
  t = t.replace(/[^a-z0-9\s-]/g, '');
  t = t.replace(/[\s_]+/g, '-').trim();
  t = t.replace(/-+/g, '-').replace(/^-|-$/g, '');
  t = t.replace(/-\d{4}$/, '');
  return t;
}

function isPelisPlusRef(ref) {
  return String(ref || '').startsWith('pp:');
}

function parsePoseidonRef(ref) {
  const r = String(ref || '');
  if (r.startsWith('ep:')) {
    const clean = r.slice(3);
    const m = /^serie\/([^/]+)\/temporada\/(\d+)\/episodio\/(\d+)/i.exec(clean);
    if (m) return { kind: 'episode', slug: m[1], season: Number(m[2]), episode: Number(m[3]) };
    return { kind: 'episode', slug: clean.split('/')[1] || '' };
  }
  const clean = r.replace(/^[ms]:/, '');
  if (clean.startsWith('serie/')) return { kind: 'series', slug: clean.slice(6).replace(/\/+$/, '') };
  if (clean.startsWith('pelicula/')) return { kind: 'movie', slug: clean.slice(9).replace(/\/+$/, '') };
  return { kind: 'movie', slug: clean };
}

function pelisPlusPageLooksValid(html, kind) {
  if (!html || html.length < 800) return false;
  const low = html.toLowerCase();
  if (low.includes('no encontrada') || (low.includes('404') && low.includes('not found'))) return false;
  if (kind === 'series' || kind === 'episode') return low.includes('temporada') || low.includes('capitulo') || low.includes('/serie/');
  return low.includes('videoplayer') || low.includes('tbvideonv') || low.includes('voe') || low.includes('streamwish') || low.includes('pelicula');
}

function extractPelisPlusEmbeds(html) {
  const out = [];
  const re = /https?:\/\/(?:www\.)?(?:streamwish|flaswish|strwish|hlswish|swishsrv|vidhide|vidhidepro|vidhideplus|filelions|morencius|voe|voe-unblock|voeunblock|filemoon|kerapoxy|bysekoze|fastream|streamtape|streamta|uqload|dood|doodstream)\.[a-z.]+\/[^\s"'<>]+/ig;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const url = m[0].replace(/&amp;/g, '&');
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

function detectPelisPlusLangNear(html, url) {
  const idx = html.indexOf(url);
  const ctx = idx >= 0 ? html.slice(Math.max(0, idx - 220), idx + 80).toLowerCase() : '';
  if (/latino|lat\b|mx\b/.test(ctx)) return 'Latino';
  if (/castellano|espana|español\s*cast|spa\b/.test(ctx)) return 'Castellano';
  if (/sub|vose|eng/.test(ctx)) return 'Sub Español';
  return 'Latino';
}

async function pelisPlusResolveMovieSlug(slug) {
  for (const base of PELISPLUS_BASES) {
    const pageUrl = base + '/pelicula/' + slug;
    let html = '';
    try { html = await fetchText(pageUrl, base + '/', 10000); } catch { continue; }
    if (!pelisPlusPageLooksValid(html, 'movie')) continue;
    const embeds = extractPelisPlusEmbeds(html).slice(0, 8);
    const streams = [];
    const seen = new Set();
    let latinoCount = 0;
    for (const embed of embeds) {
      if (streams.length >= 4) break;
      const lang = detectPelisPlusLangNear(html, embed);
      if (lang === 'Latino' && latinoCount >= 2) continue;
      const resolved = await resolveEmbedUrl(embed, pageUrl, embed, lang, '');
      for (const s of resolved) {
        if (seen.has(s.url)) continue;
        seen.add(s.url);
        streams.push(s);
        if (lang === 'Latino') latinoCount++;
        if (streams.length >= 4 || (lang === 'Latino' && latinoCount >= 2)) break;
      }
      if (latinoCount >= 2 && streams.length >= 2) break;
    }
    if (streams.length) return { streams: dedupeStreams(streams) };
  }
  return { streams: [] };
}

async function pelisPlusResolveEpisode(slug, season, episode) {
  for (const base of PELISPLUS_BASES) {
    const pageUrl = base + '/serie/' + slug + '/temporada/' + season + '/capitulo/' + episode;
    let html = '';
    try { html = await fetchText(pageUrl, base + '/', 10000); } catch { continue; }
    if (!pelisPlusPageLooksValid(html, 'episode')) continue;
    const embeds = extractPelisPlusEmbeds(html).slice(0, 8);
    const streams = [];
    const seen = new Set();
    let latinoCount = 0;
    for (const embed of embeds) {
      if (streams.length >= 4) break;
      const lang = detectPelisPlusLangNear(html, embed);
      if (lang === 'Latino' && latinoCount >= 2) continue;
      const resolved = await resolveEmbedUrl(embed, pageUrl, embed, lang, '');
      for (const s of resolved) {
        if (seen.has(s.url)) continue;
        seen.add(s.url);
        streams.push(s);
        if (lang === 'Latino') latinoCount++;
        if (streams.length >= 4 || (lang === 'Latino' && latinoCount >= 2)) break;
      }
      if (latinoCount >= 2 && streams.length >= 2) break;
    }
    if (streams.length) return { streams: dedupeStreams(streams) };
  }
  return { streams: [] };
}

function mapPelisPlusCard(kind, slug, title, year) {
  const cleanSlug = String(slug || '').replace(/^\/+|\/+$/g, '');
  if (!cleanSlug) return null;
  return {
    ref: 'pp:' + (kind === 'series' ? 's' : 'm') + ':' + cleanSlug,
    title: String(title || cleanSlug).trim(),
    originalTitle: '',
    year: Number(year) || 0,
    kind: kind === 'series' ? 'series' : 'movie',
    poster: '',
  };
}

async function pelisPlusSearch(q) {
  const slug = slugifyTitle(q);
  const out = [];
  const seen = new Set();
  for (const base of PELISPLUS_BASES) {
    // direct slug guesses (movie then series)
    for (const kind of ['movie', 'series']) {
      if (out.length >= 10) break;
      const path = (kind === 'movie' ? '/pelicula/' : '/serie/') + slug;
      try {
        const html = await fetchText(base + path, base + '/', 8000);
        if (!pelisPlusPageLooksValid(html, kind)) continue;
        const titleM = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html) || /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(html);
        const title = titleM ? String(titleM[1]).replace(/<[^>]+>/g, '').replace(/\s*\|.*$/, '').trim() : q;
        const yearM = /\b(19|20)\d{2}\b/.exec(html.slice(0, 5000));
        const card = mapPelisPlusCard(kind, slug, title, yearM ? yearM[0] : 0);
        const key = card ? card.ref : '';
        if (card && !seen.has(key)) { seen.add(key); out.push(card); }
      } catch { /* ignore */ }
    }
    if (out.length) break;

    // search page fallback
    try {
      const html = await fetchText(base + '/?s=' + encodeURIComponent(q), base + '/', 9000);
      const linkRe = /href="https?:\/\/[^"]*pelisplushd\.(?:la|mx)\/(pelicula|serie)\/([a-z0-9-]+)\/?"/ig;
      let m;
      while ((m = linkRe.exec(html)) && out.length < 10) {
        const kind = m[1] === 'serie' ? 'series' : 'movie';
        const s = m[2];
        const key = 'pp:' + (kind === 'series' ? 's' : 'm') + ':' + s;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          ref: key,
          title: s.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
          originalTitle: '',
          year: 0,
          kind,
          poster: '',
        });
      }
    } catch { /* ignore */ }
    if (out.length) break;
  }
  return out;
}

async function pelisPlusEpisodes(ref) {
  const clean = String(ref || '').replace(/^pp:s:/, '').replace(/^\/+/, '');
  const slug = clean.startsWith('serie/') ? clean.slice(6) : clean;
  for (const base of PELISPLUS_BASES) {
    const pageUrl = base + '/serie/' + slug;
    let html = '';
    try { html = await fetchText(pageUrl, base + '/', 10000); } catch { continue; }
    if (!pelisPlusPageLooksValid(html, 'series')) continue;
    const out = [];
    const seen = new Set();
    const re = /\/serie\/[a-z0-9-]+\/temporada\/(\d+)\/capitulo\/(\d+)/ig;
    let m;
    while ((m = re.exec(html))) {
      const season = Number(m[1]);
      const number = Number(m[2]);
      const key = season + ':' + number;
      if (!season || !number || seen.has(key)) continue;
      seen.add(key);
      out.push({
        ref: 'pp:ep:' + slug + '/temporada/' + season + '/capitulo/' + number,
        season,
        number,
        title: 'Episodio ' + number,
      });
    }
    if (out.length) return out.sort((a, b) => a.season - b.season || a.number - b.number);
  }
  return [];
}

async function pelisPlusResolve(ref) {
  const r = String(ref || '');
  if (r.startsWith('pp:ep:')) {
    const body = r.slice(6); // slug/temporada/S/capitulo/E
    const m = /^([^/]+)\/temporada\/(\d+)\/capitulo\/(\d+)/i.exec(body);
    if (!m) return { streams: [] };
    return pelisPlusResolveEpisode(m[1], Number(m[2]), Number(m[3]));
  }
  if (r.startsWith('pp:m:')) {
    const slug = r.slice(5).replace(/^pelicula\//, '').replace(/\/+$/, '');
    return pelisPlusResolveMovieSlug(slug);
  }
  if (r.startsWith('pp:s:')) {
    // should not happen (series resolves by episode), but try first episode page? no.
    return { streams: [] };
  }

  // Fallback for Poseidon refs: convert slug shape.
  const info = parsePoseidonRef(r);
  if (info.kind === 'episode' && info.slug && info.season && info.episode) {
    return pelisPlusResolveEpisode(info.slug, info.season, info.episode);
  }
  if (info.kind === 'movie' && info.slug) {
    return pelisPlusResolveMovieSlug(info.slug);
  }
  return { streams: [] };
}

// -------------------- Exported Kino API --------------------

export async function home() {
  try {
    const primary = await poseidonHome();
    if (Array.isArray(primary) && primary.length > 0) return primary;
  } catch {
    /* fallback below */
  }
  // PelisPlus has no stable home feed; keep behavior safe.
  return [];
}

export async function search(arg) {
  const q = typeof arg === 'string' ? arg : String(arg?.q || arg?.query || '').trim();
  if (!q) return [];

  let primary = [];
  try {
    primary = await poseidonSearch(q);
    if (Array.isArray(primary) && primary.length > 0) return primary;
  } catch {
    /* fallback below */
  }

  try {
    const fb = await pelisPlusSearch(q);
    if (Array.isArray(fb) && fb.length > 0) return fb;
  } catch {
    /* ignore */
  }
  return Array.isArray(primary) ? primary : [];
}

export async function episodes(ref) {
  const r = String(ref || '');
  if (isPelisPlusRef(r)) {
    try { return await pelisPlusEpisodes(r); } catch { return []; }
  }

  let primary = [];
  try {
    primary = await poseidonEpisodes(r);
    if (Array.isArray(primary) && primary.length > 0) return primary;
  } catch {
    /* fallback below */
  }

  try {
    const info = parsePoseidonRef(r);
    if (info.kind === 'series' && info.slug) {
      const fb = await pelisPlusEpisodes('pp:s:' + info.slug);
      if (Array.isArray(fb) && fb.length > 0) return fb;
    }
  } catch {
    /* ignore */
  }
  return Array.isArray(primary) ? primary : [];
}

export async function resolve(ref) {
  const r = String(ref || '');

  // Direct PelisPlus ref (came from fallback search/episodes)
  if (isPelisPlusRef(r)) {
    try {
      const out = await pelisPlusResolve(r);
      if (hasUsableStreams(out)) return { streams: dedupeStreams(out.streams) };
    } catch {
      /* ignore */
    }
    return { streams: [] };
  }

  // 1) Primario: Poseidon (igual que siempre).
  try {
    const primary = await poseidonResolve(r);
    if (hasUsableStreams(primary)) return { streams: dedupeStreams(primary.streams) };
  } catch {
    // Poseidon cayó / timeout / parse error -> fallback abajo.
  }

  // 2) Respaldo: solo cuando Poseidon no dio streams usables.
  try {
    const fb = await pelisPlusResolve(r);
    if (hasUsableStreams(fb)) return { streams: dedupeStreams(fb.streams) };
  } catch {
    /* ignore */
  }

  return { streams: [] };
}
