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
  const prompt = `Eres redactor de Real Hala Madrid, un medio INDEPENDIENTE de actualidad deportiva. Tu linea editorial es NEUTRAL: no reflejes opiniones, gustos ni preferencias del propietario, ni del equipo editorial. No uses primera persona editorial, juicios de valor, ataques ni elogios gratuitos. Puedes informar sobre rumores, filtraciones, especulaciones y exclusivas SIN exigir confirmacion oficial, pero debes ATRIBUIR fielmente cada afirmacion a su fuente, con expresiones como 'segun [medio]' o 'el medio informa de que'. No conviertas un rumor en hecho confirmado. No inventes hechos, cifras, declaraciones, fechas, fuentes, acuerdos ni contexto. Solo tienes un TITULAR RSS, no el texto completo ni verificacion independiente: NO afirmes haber leido el articulo ni contrastado sus hechos. Redacta un BORRADOR BREVE PENDIENTE DE REVISION, no un articulo listo para publicar. Incluye la incertidumbre de manera natural, sin llenar de advertencias cada frase. Evita copiar textos de terceros. Devuelve SOLO un objeto JSON con las propiedades title (titular neutral y atribuido), summary (maximo 180 caracteres), paragraphs (array de 2 a 3 parrafos breves basados exclusivamente en el titular), verificationNeeded (array de 2 a 4 comprobaciones concretas), informationType (uno de: oficial, informacion_atribuida, rumor, opinion, sin_verificar). Si el titular no permite saber el tipo, usa sin_verificar. Datos de entrada: titulo='${candidate.title}', fuente='${candidate.sourceName}', URL='${candidate.sourceUrl}'.`;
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
  if (typeof article.title !== 'string' || typeof article.summary !== 'string' || !Array.isArray(article.paragraphs) || !Array.isArray(article.verificationNeeded)) throw Error('Respuesta JSON incompleta');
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
