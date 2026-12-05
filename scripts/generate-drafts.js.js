'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) { console.error('Falta GEMINI_API_KEY'); process.exit(1); }
const model = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const input = path.join(root, 'data', 'candidates.json');
const output = path.join(root, 'data', 'drafts.json');
const read = (file, fallback) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
const candidates = read(input, []);
const drafts = read(output, []);
if (!Array.isArray(candidates) || !Array.isArray(drafts)) throw Error('Los archivos JSON deben contener listas');
const pending = candidates.filter(c => c.status === 'pending_review' && !drafts.some(d => d.sourceId === c.id)).slice(0, 1);
async function generate(candidate) {
  const prompt = `Eres editor de Real Hala Madrid, un medio deportivo INDEPENDIENTE y NEUTRAL. No expreses opiniones del propietario ni del equipo editorial. Puedes cubrir rumores y exclusivas, siempre atribuyendolos fielmente a su fuente. Solo dispones de un TITULAR RSS, no del articulo original: NO inventes datos, declaraciones, fichajes, fechas ni contexto. NO afirmes haber verificado la informacion. Redacta un BORRADOR BREVE, NO PUBLICABLE, que requiera contrastar la fuente. Genera TRES titulares distintos: (1) informativo, (2) atractivo con gancho periodistico, (3) orientado a busquedas SEO. Todos deben ser especificos, fieles al titular disponible, sin sensacionalismo enganoso y sin convertir especulaciones en hechos. Elige como title el mas atractivo de los tres que no sobrepase la evidencia. No uses expresiones genericas como "distintas informaciones" si hay un enfoque concreto respaldado. Devuelve SOLO JSON con title, headlineOptions (objeto con informative, engaging, seo), summary (maximo 180 caracteres), paragraphs (array de 2 a 3 parrafos prudentes), verificationNeeded (array de comprobaciones), informationType (oficial, informacion_atribuida, rumor, opinion o sin_verificar). No agrupar noticias solo porque mencionen al mismo jugador. Datos: titular='${candidate.title}', fuente='${candidate.sourceName}', URL='${candidate.sourceUrl}'.`;
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: {'Content-Type':'application/json','x-goog-api-key':apiKey},
    body: JSON.stringify({contents:[{parts:[{text:prompt}]}],generationConfig:{responseMimeType:'application/json'}}),
    signal: AbortSignal.timeout(60000)
  });
  if (!response.ok) throw Error(`Gemini HTTP ${response.status}: ${(await response.text()).slice(0, 400)}`);
  const data = await response.json();
  const text = (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  const article = JSON.parse(text);
  if (typeof article.title !== 'string' || !article.headlineOptions || typeof article.headlineOptions.engaging !== 'string' || typeof article.summary !== 'string' || !Array.isArray(article.paragraphs) || !Array.isArray(article.verificationNeeded)) throw Error('Respuesta JSON incompleta');
  const allowed = new Set(['oficial','informacion_atribuida','rumor','opinion','sin_verificar']);
  return {
    sourceId: candidate.id,
    sourceTitle: candidate.title,
    sourceUrl: candidate.sourceUrl,
    sourceName: candidate.sourceName,
    createdAt: new Date().toISOString(),
    status: 'needs_fact_check',
    informationType: allowed.has(article.informationType) ? article.informationType : 'sin_verificar',
    title: article.title,
    headlineOptions: article.headlineOptions,
    summary: article.summary,
    paragraphs: article.paragraphs,
    verificationNeeded: article.verificationNeeded,
    notice: 'BORRADOR NO VERIFICADO. No publicar sin leer la fuente original y confirmar que la atribucion es fiel.'
  };
}
(async () => {
  for (const c of pending) { const draft = await generate(c); drafts.push(draft); console.log('Borrador neutral creado:', c.id); }
  fs.mkdirSync(path.dirname(output), {recursive:true});
  fs.writeFileSync(output, JSON.stringify(drafts, null, 2) + '\n');
  console.log('Total borradores:', drafts.length);
})().catch(e => { console.error(e.message); process.exitCode = 1; });
