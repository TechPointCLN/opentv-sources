// Automated health check for opentv-sources mirrors (runs via GitHub Actions every 12h).
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

async function check(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    console.log(`OK  [${name}] (${Date.now() - t0}ms): ${detail}`);
    return true;
  } catch (e) {
    console.error(`ERR [${name}] (${Date.now() - t0}ms): ${e.message}`);
    return false;
  }
}

const ok1 = await check('AnimeAV1 search + HLS', async () => {
  const s = await fetch('https://animeav1.com/catalogo?search=Ataque+a+los+titanes', { headers: { 'User-Agent': UA } });
  if (!s.ok) throw new Error(`search HTTP ${s.status}`);
  const html = await s.text();
  const slugM = /href="\/media\/([a-z0-9-]+)"/i.exec(html);
  if (!slugM) throw new Error('no media cards found');
  const ep = await fetch(`https://animeav1.com/media/${slugM[1]}/1`, { headers: { 'User-Agent': UA } });
  if (!ep.ok) throw new Error(`ep HTTP ${ep.status}`);
  const epHtml = await ep.text();
  const zillaM = /player\.zilla-networks\.com\/play\/([a-f0-9]+)/i.exec(epHtml);
  if (!zillaM) throw new Error('no zilla HLS embed found');
  const m3u8 = await fetch(`https://player.zilla-networks.com/m3u8/${zillaM[1]}`, {
    headers: { 'User-Agent': UA, Referer: 'https://player.zilla-networks.com/' },
  });
  if (!m3u8.ok) throw new Error(`m3u8 HTTP ${m3u8.status}`);
  const body = await m3u8.text();
  if (!body.includes('#EXTM3U')) throw new Error('invalid m3u8 payload');
  return `slug=${slugM[1]}, m3u8 verified`;
});

const ok2 = await check('TioAnime fallback search', async () => {
  const s = await fetch('https://tioanime.com/directorio?q=shingeki+no+kyojin', { headers: { 'User-Agent': UA } });
  if (!s.ok) throw new Error(`search HTTP ${s.status}`);
  const html = await s.text();
  if (!/href="\/anime\/[a-z0-9-]+"/i.test(html)) throw new Error('no anime links found');
  return 'catalog reachable';
});

const ok3 = await check('FuentesTV (PoseidonHD2) movie + embeds', async () => {
  const s = await fetch('https://www.poseidonhd2.co/search?q=Inception', { headers: { 'User-Agent': UA } });
  if (!s.ok) throw new Error(`search HTTP ${s.status}`);
  const html = await s.text();
  const nextM = /<script\s+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!nextM) throw new Error('missing __NEXT_DATA__');
  const data = JSON.parse(nextM[1]);
  const first = data?.props?.pageProps?.movies?.[0];
  if (!first?.url?.slug) throw new Error('no search hits');
  const path = first.url.slug.replace(/^movies\//, 'pelicula/');
  const d = await fetch(`https://www.poseidonhd2.co/${path}`, { headers: { 'User-Agent': UA } });
  if (!d.ok) throw new Error(`detail HTTP ${d.status}`);
  const dHtml = await d.text();
  const dNextM = /<script\s+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(dHtml);
  const dData = dNextM ? JSON.parse(dNextM[1]) : null;
  const lat = dData?.props?.pageProps?.thisMovie?.videos?.latino || [];
  if (!lat.length) throw new Error('no latino servers');
  return `slug=${path}, ${lat.length} latino servers`;
});

if ((!ok1 && !ok2) || !ok3) {
  console.error('Health check failed!');
  process.exit(1);
}
