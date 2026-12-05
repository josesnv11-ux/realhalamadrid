'use strict';
// Manual RSS discovery: creates review-only candidates; never publishes.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const sourceFile = path.join(root, 'data', 'sources.json');
const outputFile = path.join(root, 'data', 'candidates.json');
const decode = text => String(text || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(?:amp|lt|gt|quot|apos|#39|#x27);/g, x => ({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",'&#39;':"'",'&#x27;':"'"}[x] || x)).replace(/<[^>]+>/g, '').trim();
const field = (xml, name) => decode((xml.match(new RegExp('<'+name+'(?:\\s[^>]*)?>([\\s\\S]*?)<\\/'+name+'>', 'i')) || [,''])[1]);
const hash = text => crypto.createHash('sha256').update(text).digest('hex').slice(0,20);
const readJSON = (file, fallback) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : fallback;
async function main() {
 const cfg = readJSON(sourceFile, {});
 const sources = (cfg.sources || []).filter(s => s.enabled && s.type === 'rss');
 const settings = cfg.settings || {};
 const max = Math.min(50, Math.max(1, Number(settings.maxArticlesPerRun) || 5));
 const existing = readJSON(outputFile, []);
 if (!Array.isArray(existing)) throw new Error('candidates.json debe contener una lista');
 const published = readJSON(path.join(root,'data','news.json'), []);
 const known = new Set([...existing.map(x=>x.id), ...published.map(x=>x.sourceId)].filter(Boolean));
 let added = 0;
 for (const source of sources) {
  if (added >= max) break;
  const url = new URL(source.url);
  if (url.protocol !== 'https:') throw new Error('Solo se admiten fuentes HTTPS');
  console.log('Consultando:', source.name);
  try {
   const response = await fetch(url, {headers:{'User-Agent':'RealHalaMadridRSSReader/1.0'}, signal:AbortSignal.timeout(15000)});
   if (!response.ok) throw new Error('HTTP '+response.status);
   const xml = await response.text();
   if (!/<rss\b|<feed\b/i.test(xml)) throw new Error('Respuesta no parece RSS');
   const items = [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].map(m=>m[1]);
   for (const item of items) {
    if (added >= max) break;
    const title = field(item,'title');
    const link = field(item,'link');
    if (!title || !link) continue;
    let cleanURL; try { cleanURL = new URL(link); } catch { continue; }
    if (!['https:','http:'].includes(cleanURL.protocol)) continue;
    const id = hash(link);
    if (known.has(id)) continue;
    existing.push({id, title, sourceName:source.name, sourceUrl:link, originalDate:field(item,'pubDate'), discoveredAt:new Date().toISOString(), status:'pending_review', category:source.category || 'Noticias', note:'Referencia RSS: no es un articulo redactado ni una noticia verificada.'});
    known.add(id); added++;
   }
  } catch(e) { console.error('Error en '+source.name+': '+e.message); }
 }
 fs.mkdirSync(path.dirname(outputFile), {recursive:true});
 fs.writeFileSync(outputFile, JSON.stringify(existing,null,2)+'\n');
 console.log('Candidatas nuevas:',added,'| Total pendientes/registradas:',existing.length);
 console.log('Guardadas en data/candidates.json. No se publica nada.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
