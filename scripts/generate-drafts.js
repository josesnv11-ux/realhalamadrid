'use strict';
// Real Hala Madrid: investigative draft generator. Never publishes articles.
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'candidates.json');
const OUTPUT = path.join(ROOT, 'data', 'drafts.json');
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const KEY = process.env.GEMINI_API_KEY;
const read = (p, fallback) => fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fallback;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function validateList(value, name) { if (!Array.isArray(value)) throw new Error(name + ' debe ser una lista JSON'); return value; }
async function askGemini(prompt, options = {}) {
  const body = { contents: [{ parts: [{ text: prompt }] }] };
  if (options.search) body.tools = [{ google_search: {} }];
  else body.generationConfig = { responseMimeType: 'application/json' };
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY },
    body: JSON.stringify(body), signal: AbortSignal.timeout(90000)
  });
  if (!response.ok) throw new Error('Gemini HTTP ' + response.status + ': ' + (await response.text()).slice(0, 350));
  const json = await response.json();
  const candidate = json.candidates?.[0];
  const text = (candidate?.content?.parts || []).map(p => p.text || '').join('');
  if (!text) throw new Error('Gemini no devolvio texto');
  return { text, grounding: candidate?.groundingMetadata || null };
}
function parseJSON(text) {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  return JSON.parse(cleaned);
}
function normalizeURL(url) {
  try { const u = new URL(url); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null; }
  catch { return null; }
}
function sourcesFromGrounding(metadata) {
  return [...new Set((metadata?.groundingChunks || []).map(c => c.web?.uri).filter(Boolean))]
    .map(normalizeURL).filter(Boolean).slice(0, 10);
}
async function research(item) {
  const prompt = `Investiga en la web esta noticia de futbol para un borrador de un medio INDEPENDIENTE: ${item.title}. La referencia RSS procede de ${item.sourceName} y apunta a ${item.sourceUrl}. Busca el articulo original si es accesible y otras fuentes independientes cuando sea posible. Distingue hechos, rumores y contradicciones. NO inventes citas, cifras, acuerdos o declaraciones. Si no puedes acceder al articulo original, dilo claramente. Resume en espanol solamente informacion verificable o atribuible a las fuentes que has encontrado, mencionando de que fuente procede cada afirmacion. No copies articulos ni reproduzcas parrafos largos. No redactes aun el articulo final.`;
  return askGemini(prompt, { search: true });
}
async function draft(item, evidence, urls) {
  const prompt = `Eres editor deportivo de Real Hala Madrid, medio INDEPENDIENTE y NEUTRAL. No expreses opiniones del propietario. Redacta un articulo ORIGINAL y bien estructurado a partir de las notas de investigacion siguientes. Estas notas de IA pueden contener errores: no inventes detalles ni afirmes haber verificado lo que no este respaldado. Rumores y exclusivas pueden publicarse como informacion atribuida, nunca como hechos oficiales. No copies textos ajenos. Evita relleno: si hay informacion insuficiente, crea un borrador breve y marca needsMoreReporting=true. Ofrece 3 titulares: informative, engaging, seo; elige title con gancho periodistico sin clickbait falso. Devuelve SOLO JSON con title, headlineOptions (informative, engaging, seo), summary (hasta 180 caracteres), paragraphs (array de 4 a 8 parrafos sustanciales SI hay material; de lo contrario 2 o 3), informationType (oficial, informacion_atribuida, rumor, opinion, sin_verificar), verificationNeeded (array), needsMoreReporting (boolean), claims (array de objetos {statement, sourceUrl}). Toda afirmacion concreta de claims debe tener URL entre las facilitadas; si no hay respaldo, omite la afirmacion. No hagas afirmaciones personales. Fuente RSS original: ${JSON.stringify({title:item.title,sourceName:item.sourceName,sourceUrl:item.sourceUrl})}. Enlaces localizados: ${JSON.stringify(urls)}. Notas de investigacion: ${evidence.slice(0,16000)}.`;
  const {text} = await askGemini(prompt);
  const result = parseJSON(text);
  if (typeof result.title !== 'string' || !Array.isArray(result.paragraphs) || !Array.isArray(result.verificationNeeded) || !result.headlineOptions || !Array.isArray(result.claims)) throw new Error('JSON de borrador incompleto');
  const allowed = new Set(['oficial','informacion_atribuida','rumor','opinion','sin_verificar']);
  const sourceSet = new Set(urls);
  const claims = result.claims.filter(c => c && typeof c.statement === 'string' && sourceSet.has(c.sourceUrl));
  const enough = urls.length >= 1 && claims.length >= 1 && result.paragraphs.length >= 4 && result.needsMoreReporting !== true;
  return {
    sourceId: item.id, sourceTitle: item.title, sourceName: item.sourceName, sourceUrl: item.sourceUrl,
    createdAt: new Date().toISOString(), status: 'needs_fact_check',
    informationType: allowed.has(result.informationType) ? result.informationType : 'sin_verificar',
    title: result.title, headlineOptions: result.headlineOptions, summary: String(result.summary || ''),
    paragraphs: result.paragraphs.filter(p => typeof p === 'string'),
    sourceLinks: urls, claims, verificationNeeded: result.verificationNeeded,
    needsMoreReporting: !enough,
    notice: 'BORRADOR NO VERIFICADO. Revisar manualmente enlaces, afirmaciones y derechos antes de publicar.'
  };
}
async function main() {
  if (!KEY) throw new Error('Falta GEMINI_API_KEY en GitHub Secrets');
  const candidates = validateList(read(INPUT, []), 'candidates.json');
  const drafts = validateList(read(OUTPUT, []), 'drafts.json');
  const item = candidates.find(c => c.status === 'pending_review' && c.id && !drafts.some(d => d.sourceId === c.id));
  if (!item) { console.log('No hay nuevas noticias pendientes'); return; }
  console.log('Investigando candidata:', item.id);
  const investigation = await research(item);
  const links = sourcesFromGrounding(investigation.grounding);
  // Search grounding is not a guarantee of factual accuracy; without citations do not create a long article.
  const draftResult = await draft(item, investigation.text, links);
  drafts.push(draftResult);
  fs.writeFileSync(OUTPUT, JSON.stringify(drafts, null, 2) + '\n');
  console.log('Borrador guardado:', item.id, '| enlaces:', links.length, '| requiere mas informacion:', draftResult.needsMoreReporting);
  console.log('No se ha publicado nada.');
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
