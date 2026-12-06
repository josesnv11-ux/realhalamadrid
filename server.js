const http = require('http');
const fs = require('fs');
const path = require('path');
const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const NEWS = path.join(__dirname, 'data', 'news.json');
const mime = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.svg':'image/svg+xml','.json':'application/json; charset=utf-8'};
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function getNews() { const list = JSON.parse(fs.readFileSync(NEWS,'utf8')); return Array.isArray(list) ? list.filter(n => n.status === 'published') : []; }
function layout(title, body, description) {
 return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHTML(title)} | Real Hala Madrid</title><meta name="description" content="${escapeHTML(description || title)}"><link rel="stylesheet" href="/styles.css"></head><body><header><div class="container top-header"><a class="logo" href="/"><img src="/images/logoh.png" alt="Logo Real Hala Madrid"><span>REAL <strong>HALA</strong> MADRID</span></a><nav><a href="/">Inicio</a><a href="/#noticias">Noticias</a><a href="/#fichajes">Fichajes</a><a href="/#partidos">Partidos</a></nav></div></header><div class="breaking"><div class="container"><strong>ACTUALIDAD</strong> Sitio independiente de información madridista</div></div><main class="container">${body}</main><footer><div class="container"><b>REAL HALA MADRID</b><p>Web independiente, no oficial ni afiliada al Real Madrid C.F.</p></div></footer></body></html>`;
}
function card(n) { return `<article class="article"><a href="/noticias/${encodeURIComponent(n.slug)}"><div class="article-image" ${n.image ? `style="background-image:linear-gradient(0deg,rgba(8,22,45,.22),rgba(8,22,45,.22)),url('${escapeHTML(n.image)}')"` : ''}></div><div class="article-content"><small>${escapeHTML(n.category)}</small><h3>${escapeHTML(n.title)}</h3><p>${escapeHTML(n.summary)}</p><span class="date">${escapeHTML(n.date)}</span></div></a></article>`; }
function home(news) {
 const cards = news.length ? news.map(card).join('') : '<p>No hay noticias publicadas todavía.</p>';
 const hero = `<section class="hero-grid"><div class="hero"><span class="category">DESTACADO</span><h1>La actualidad del Madrid, en un solo lugar</h1><p>Noticias, fichajes, partidos y análisis.</p></div><div class="side-news"><div class="side-card"><span class="category">NOTICIAS</span><h2>Actualidad madridista</h2><p>Consulta nuestros últimos artículos.</p></div><div class="side-card transfers"><span class="category">FICHAJES</span><h2>Mercado de fichajes</h2><p>Rumores y operaciones contrastadas.</p></div></div></section>`;
 return layout('Noticias, fichajes y partidos',`${hero}<section class="match" id="partidos"><h2>PRÓXIMO PARTIDO</h2><p>Próximamente: datos deportivos verificados.</p></section><section class="section" id="noticias"><h2 class="section-title">Últimas noticias</h2><div class="latest-grid">${cards}</div></section><section class="section" id="fichajes"><h2 class="section-title">Mercado de fichajes</h2><p>Noticias confirmadas y rumores diferenciados claramente.</p></section>`,'Noticias y actualidad del Real Madrid desde un sitio independiente.');
}
function article(n) { return layout(n.title,`<article class="story"><a href="/">← Volver a portada</a><p class="category">${escapeHTML(n.category)}</p><h1>${escapeHTML(n.title)}</h1><p class="lead">${escapeHTML(n.summary)}</p><p class="date">${escapeHTML(n.date)} · Contenido de demostración</p>${n.image ? `<img src="${escapeHTML(n.image)}" alt="Ilustración del artículo">` : ''}${n.paragraphs.map(p=>`<p>${escapeHTML(p)}</p>`).join('')}<p class="source">${n.sourceUrl ? `Fuente: <a href="${escapeHTML(n.sourceUrl)}" rel="nofollow noopener noreferrer" target="_blank">Consultar origen</a>` : 'Artículo de prueba sin fuente externa.'}</p></article>`,n.summary); }
const server = http.createServer((req,res)=>{
 try {
  const pathname = new URL(req.url,'http://localhost').pathname;
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  if (pathname === '/') {
   // Serve the current frontend instead of the obsolete server-rendered homepage.
   return fs.readFile(path.join(PUBLIC, 'index.html'), (err, data) => {
    if (err) { res.writeHead(500); return res.end('No se encuentra public/index.html'); }
    res.writeHead(200, {'Content-Type': mime['.html'], 'Cache-Control': 'no-cache'});
    res.end(req.method === 'HEAD' ? '' : data);
   });
  }
  if (pathname.startsWith('/noticias/')) {
   const news = getNews(); const slug = pathname.slice('/noticias/'.length);
   const n = news.find(item=>item.slug === slug);
   const html = pathname === '/' ? home(news) : n ? article(n) : layout('No encontrada','<h1>Noticia no encontrada</h1>');
   res.writeHead(pathname !== '/' && !n ? 404 : 200,{'Content-Type':mime['.html']}); return res.end(req.method==='HEAD'?'':html);
  }
  const decoded = decodeURIComponent(pathname);
  const file = path.resolve(PUBLIC,'.'+decoded);
  if (!file.startsWith(PUBLIC + path.sep) || !mime[path.extname(file).toLowerCase()]) {res.writeHead(403);return res.end();}
  fs.readFile(file,(err,data)=>{if(err){res.writeHead(404);return res.end('No encontrado');}res.writeHead(200,{'Content-Type':mime[path.extname(file).toLowerCase()]});res.end(req.method==='HEAD'?'':data);});
 } catch(err) {console.error(err);res.writeHead(500);res.end('Error interno');}
});
server.listen(PORT,'0.0.0.0',()=>console.log('Real Hala Madrid en puerto '+PORT));
