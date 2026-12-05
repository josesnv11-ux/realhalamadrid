'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const key = process.env.GEMINI_API_KEY;
if (!key) { console.error('Falta GEMINI_API_KEY'); process.exit(1); }
const model = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const input = path.join(root,'data','candidates.json');
const output = path.join(root,'data','drafts.json');
const read = (p, fallback) => fs.existsSync(p) ? JSON.parse(fs.readFileSync(p,'utf8')) : fallback;
const candidates = read(input, []);
const drafts = read(output, []);
if (!Array.isArray(candidates) || !Array.isArray(drafts)) throw Error('JSON debe contener listas');
const pending = candidates.filter(c=>c.status==='pending_review' && !drafts.some(d=>d.sourceId===c.id)).slice(0,1);
async function generate(c) {
 const prompt = `Eres editor de una web independiente de noticias de futbol en espanol. Solo recibes un TITULAR RSS, no el articulo completo. NO inventes hechos, citas, fechas, cifras ni detalles. NO afirmes haber contrastado fuentes. Escribe un BORRADOR PARA REVISION HUMANA, NO PUBLICABLE, que explique lo que el titular atribuye al medio y que hechos deberian verificarse. Devuelve un objeto JSON con: title (titulo prudente), summary (maximo 180 caracteres), paragraphs (array de 2 a 3 parrafos breves, sin datos inventados), verificationNeeded (array de 2 a 4 comprobaciones). No copies ni parafrasees extensamente un articulo ajeno. Titular: ${c.title}. Fuente RSS: ${c.sourceName}. Enlace para comprobar manualmente: ${c.sourceUrl}`;
 const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':key},body:JSON.stringify({contents:[{parts:[{text:prompt}]}],generationConfig:{responseMimeType:'application/json'}}),signal:AbortSignal.timeout(60000)});
 if(!response.ok) throw Error(`Gemini HTTP ${response.status}: ${(await response.text()).slice(0,400)}`);
 const data=await response.json();
 const text=(data.candidates?.[0]?.content?.parts||[]).map(p=>p.text||'').join('');
 const article=JSON.parse(text);
 if(typeof article.title!=='string'||typeof article.summary!=='string'||!Array.isArray(article.paragraphs)||!Array.isArray(article.verificationNeeded)) throw Error('Respuesta JSON incompleta');
 return {sourceId:c.id,sourceTitle:c.title,sourceUrl:c.sourceUrl,sourceName:c.sourceName,createdAt:new Date().toISOString(),status:'needs_fact_check',title:article.title,summary:article.summary,paragraphs:article.paragraphs,verificationNeeded:article.verificationNeeded,notice:'BORRADOR NO VERIFICADO. No publicar sin leer la fuente original y confirmar hechos.'};
}
(async()=>{for(const c of pending){const draft=await generate(c);drafts.push(draft);console.log('Borrador creado para:',c.id);}fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(drafts,null,2)+'\n');console.log('Total borradores:',drafts.length);})().catch(e=>{console.error(e.message);process.exitCode=1});
