/**
 * AnimesTV — Multi-mirror anime source for OpenTV's embedded Rust JS engine.
 * - Zero headless browser (`browser: false`), zero central server.
 * - Mirror 1: AnimeAV1 (`animeav1.com`) -> instant direct HLS (DUB Latino + SUB Español) + resolver fallback.
 * - Mirror 2: TioAnime (`tioanime.com`) -> automatic fallback if Mirror 1 has no match.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const AV1 = 'https://animeav1.com';
const TIO = 'https://tioanime.com';

async function fetchText(url, referer) {
  const headers = { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
  if (referer) headers.Referer = referer;
  const res = await kino.fetch(url, { headers, timeoutMs: 12000 });
  if (!res || res.status < 200 || res.status >= 400) {
    throw new Error(`HTTP ${res ? res.status : 0} ${url}`);
  }
  return typeof res.text === 'function' ? await res.text() : String(res.text || res.body || '');
}

function decodeHtml(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function slugToTitle(slug) {
  return String(slug || '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

// ---------- Mirror 1: AnimeAV1 ----------

function parseAv1Catalog(html) {
  const seen = new Set();
  const out = [];
  // Match each card anchor `/media/<slug>` and grab the nearest <h3> title if present.
  const cardRe = /<article[^>]*>([\s\S]*?)<\/article>/gi;
  let m;
  while ((m = cardRe.exec(html)) !== null) {
    const block = m[1];
    const hrefM = /href="\/media\/([a-z0-9-]+)"/i.exec(block);
    if (!hrefM) continue;
    const slug = hrefM[1];
    if (seen.has(slug)) continue;
    seen.add(slug);
    const titleM = /<h3[^>]*>([^<]+)<\/h3>/i.exec(block);
    const title = titleM ? decodeHtml(titleM[1]) : slugToTitle(slug);
    const imgM = /src="(https?:\/\/[^"]+\.(?:jpg|jpeg|png|webp)[^"]*)"/i.exec(block);
    const isMovie = /pel[ií]cula|\bmovie\b/i.test(block);
    out.push({
      ref: `av1:${slug}`,
      title,
      kind: isMovie ? 'movie' : 'series',
      poster: imgM ? imgM[1] : '',
    });
  }
  if (out.length === 0) {
    const linkRe = /href="\/media\/([a-z0-9-]+)"/gi;
    while ((m = linkRe.exec(html)) !== null) {
      const slug = m[1];
      if (seen.has(slug)) continue;
      seen.add(slug);
      out.push({ ref: `av1:${slug}`, title: slugToTitle(slug), kind: 'series' });
    }
  }
  return out;
}

async function searchAv1(q) {
  const html = await fetchText(`${AV1}/catalogo?search=${encodeURIComponent(q)}`, `${AV1}/`);
  return parseAv1Catalog(html);
}

async function episodesAv1(slug) {
  const html = await fetchText(`${AV1}/media/${slug}`, `${AV1}/`);
  const countM = /episodesCount\s*:\s*(\d+)/.exec(html);
  let maxEp = countM ? parseInt(countM[1], 10) : 0;
  if (!maxEp) {
    const epRe = new RegExp(`href="/media/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(\\d+)"`, 'g');
    let m;
    while ((m = epRe.exec(html)) !== null) {
      const n = parseInt(m[1], 10);
      if (n > maxEp) maxEp = n;
    }
  }
  if (!maxEp) maxEp = 1;
  const eps = [];
  for (let i = 1; i <= maxEp; i++) {
    eps.push({
      ref: `av1ep:${slug}/${i}`,
      season: 1,
      number: i,
      title: `Episodio ${i}`,
    });
  }
  return eps;
}

function parseAv1Embeds(html) {
  const result = { DUB: [], SUB: [] };
  const idx = html.indexOf('embeds:{');
  if (idx === -1) return result;
  const slice = html.slice(idx, idx + 8000);
  for (const key of ['DUB', 'SUB']) {
    const arrM = new RegExp(`${key}\\s*:\\s*\\[([\\s\\S]*?)\\]`).exec(slice);
    if (!arrM) continue;
    const objRe = /server\s*:\s*"([^"]+)"\s*,\s*url\s*:\s*"([^"]+)"/g;
    let m;
    while ((m = objRe.exec(arrM[1])) !== null) {
      result[key].push({ server: m[1], url: m[2].replace(/\\u002F/g, '/') });
    }
  }
  return result;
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

async function resolveEmbedViaHelper(url, langLabel, serverName, referer) {
  try {
    if (!kino.plugins || typeof kino.plugins.call !== 'function') return [];
    const payload = referer ? { url, referer } : { url };
    const res = await kino.plugins.call('resolver', 'resolve', payload);
    const list = Array.isArray(res?.streams) ? res.streams : res?.url ? [res] : [];
    return list
      .filter((s) => s && typeof s.url === 'string' && /^https?:\/\//i.test(s.url))
      .map((s) => ({
        url: s.url,
        label: `${langLabel} · ${serverName}${s.kind === 'mp4' ? ' MP4' : ' HLS'}`,
        quality: s.quality || '1080p',
        mime: s.mime || (/\.m3u8/i.test(s.url) ? 'application/vnd.apple.mpegurl' : /\.mp4/i.test(s.url) ? 'video/mp4' : ''),
        headers: normalizeHeaders(s.headers, s.referer),
      }));
  } catch {
    return [];
  }
}

async function probeZillaM3u8(id) {
  const m3u8Url = `https://player.zilla-networks.com/m3u8/${id}`;
  const headers = { Referer: 'https://player.zilla-networks.com/', 'User-Agent': UA };
  try {
    const res = await kino.fetch(m3u8Url, { headers, timeoutMs: 6000 });
    if (!res || res.status < 200 || res.status >= 300) return null;
    const text = typeof res.text === 'function' ? await res.text() : String(res.text || res.body || '');
    const segM = /#EXT-X-MAP:URI="([^"]+)"/.exec(text) || /^(https?:\/\/[^\s]+)$/m.exec(text);
    if (!segM) return null;
    const segRes = await kino.fetch(segM[1], { headers, timeoutMs: 6000 });
    if (!segRes || segRes.status < 200 || segRes.status >= 300) return null;
    return { url: m3u8Url, headers };
  } catch {
    return null;
  }
}

async function resolveAv1Episode(slug, epNum) {
  const epUrl = `${AV1}/media/${slug}/${epNum}`;
  const html = await fetchText(epUrl, `${AV1}/media/${slug}`);
  const embeds = parseAv1Embeds(html);
  const streams = [];

  // 1. Resolve reliable direct hosts first (Voe / VidHide / StreamTape / Filemoon / StreamWish / MP4Upload / Byse).
  // Try both DUB (Latino) and SUB (Español), taking the first working stream per language for speed.
  for (const [bucket, langLabel] of [
    ['DUB', 'Latino'],
    ['SUB', 'Sub Español'],
  ]) {
    let foundForBucket = 0;
    for (const item of embeds[bucket]) {
      if (!/voe|vidhide|streamtape|filemoon|streamwish|mp4upload|byse/i.test(item.server + ' ' + item.url)) continue;
      const resolved = await resolveEmbedViaHelper(item.url, langLabel, item.server, epUrl);
      for (const s of resolved) {
        streams.push(s);
        foundForBucket += 1;
      }
      if (foundForBucket >= 1) break;
    }
  }

  // 2. Fallback to Zilla-Networks HLS ONLY if its segments actually pass HTTP 200 (not Cloudflare 403).
  if (streams.length === 0) {
    for (const [bucket, langLabel] of [
      ['DUB', 'Latino'],
      ['SUB', 'Sub Español'],
    ]) {
      for (const item of embeds[bucket]) {
        const zillaM = /^https?:\/\/player\.zilla-networks\.com\/play\/([a-f0-9]+)/i.exec(item.url);
        if (!zillaM) continue;
        const ok = await probeZillaM3u8(zillaM[1]);
        if (ok) {
          streams.push({
            url: ok.url,
            label: `${langLabel} · HLS Directo`,
            quality: '1080p',
            mime: 'application/vnd.apple.mpegurl',
            headers: ok.headers,
          });
          break;
        }
      }
    }
  }

  return streams;
}

// ---------- Mirror 2: TioAnime (fallback) ----------

async function searchTio(q) {
  const html = await fetchText(`${TIO}/directorio?q=${encodeURIComponent(q)}`, `${TIO}/`);
  const seen = new Set();
  const out = [];
  const cardRe = /<article[^>]*>([\s\S]*?)<\/article>/gi;
  let m;
  while ((m = cardRe.exec(html)) !== null) {
    const block = m[1];
    const hrefM = /href="\/anime\/([a-z0-9-]+)"/i.exec(block);
    if (!hrefM) continue;
    const slug = hrefM[1];
    if (seen.has(slug)) continue;
    seen.add(slug);
    const titleM = /<h3[^>]*>([^<]+)<\/h3>/i.exec(block);
    const title = titleM ? decodeHtml(titleM[1]) : slugToTitle(slug);
    out.push({ ref: `tio:${slug}`, title, kind: 'series' });
  }
  return out;
}

async function episodesTio(slug) {
  const html = await fetchText(`${TIO}/anime/${slug}`, `${TIO}/`);
  const epsM = /var\s+episodes\s*=\s*\[([^\]]+)\]/i.exec(html);
  const nums = epsM
    ? epsM[1]
        .split(',')
        .map((n) => parseInt(n.trim(), 10))
        .filter((n) => n > 0)
        .sort((a, b) => a - b)
    : [1];
  return nums.map((n) => ({
    ref: `tioep:${slug}/${n}`,
    season: 1,
    number: n,
    title: `Episodio ${n}`,
  }));
}

async function resolveTioEpisode(slug, epNum) {
  const html = await fetchText(`${TIO}/ver/${slug}-${epNum}`, `${TIO}/anime/${slug}`);
  const vidM = /var\s+videos\s*=\s*(\[\[[\s\S]*?\]\]);/i.exec(html);
  if (!vidM) return [];
  let list = [];
  try {
    list = JSON.parse(vidM[1]);
  } catch {
    return [];
  }
  const streams = [];
  for (const row of list) {
    const server = String(row[0] || '');
    const url = String(row[1] || '');
    if (!/^https?:\/\//i.test(url)) continue;
    if (!/voe|streamwish|filemoon|vidhide|streamtape|mp4upload|okru/i.test(server + ' ' + url)) continue;
    const resolved = await resolveEmbedViaHelper(url, 'Sub Español', server || 'TioAnime');
    for (const s of resolved) streams.push(s);
    if (streams.length >= 2) break;
  }
  return streams;
}

// ---------- Exported Kino API ----------

export async function home() {
  try {
    const html = await fetchText(`${AV1}/catalogo`, `${AV1}/`);
    return [{ title: 'Animes populares', items: parseAv1Catalog(html).slice(0, 16) }];
  } catch {
    return [];
  }
}

export async function search(arg) {
  const q = typeof arg === 'string' ? arg : String(arg?.q || arg?.query || '').trim();
  if (!q) return [];
  let av1Hits = [];
  try {
    av1Hits = await searchAv1(q);
  } catch {
    av1Hits = [];
  }
  if (av1Hits.length > 0) return av1Hits;
  // Automatic fallback to Mirror 2 (TioAnime) when Mirror 1 returns 0 hits or fails.
  try {
    return await searchTio(q);
  } catch {
    return [];
  }
}

export async function episodes(ref) {
  const r = String(ref || '');
  if (r.startsWith('av1:')) return await episodesAv1(r.slice(4));
  if (r.startsWith('tio:')) return await episodesTio(r.slice(4));
  return await episodesAv1(r);
}

export async function resolve(ref) {
  const r = String(ref || '');
  let streams = [];
  if (r.startsWith('av1ep:')) {
    const [slug, ep] = r.slice(6).split('/');
    streams = await resolveAv1Episode(slug, ep || '1');
  } else if (r.startsWith('av1:')) {
    streams = await resolveAv1Episode(r.slice(4), '1');
  } else if (r.startsWith('tioep:')) {
    const [slug, ep] = r.slice(6).split('/');
    streams = await resolveTioEpisode(slug, ep || '1');
  } else if (r.startsWith('tio:')) {
    streams = await resolveTioEpisode(r.slice(4), '1');
  }
  if (!streams.length) throw new Error('Sin enlaces disponibles para este episodio');
  return { streams };
}
