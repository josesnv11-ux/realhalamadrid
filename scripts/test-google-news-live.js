'use strict';

const {
  isGoogleNewsUrl,
  isRejectedFinalHost,
  resolveMany,
} = require('./google-news-resolver');

function decodeXml(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function itemLinks(xml) {
  const links = [];
  for (const item of String(xml || '').matchAll(/<item\b[\s\S]*?<\/item>/gi)) {
    const link = item[0].match(/<link>([\s\S]*?)<\/link>/i)?.[1];
    const decoded = decodeXml(link).trim();
    if (isGoogleNewsUrl(decoded)) links.push(decoded);
  }
  return [...new Set(links)];
}

async function main() {
  const requested = Math.max(1, Math.min(5, Number(process.argv[2]) || 3));
  const feed =
    process.env.GOOGLE_NEWS_TEST_FEED ||
    'https://news.google.com/rss/search?q=Real%20Madrid%20when%3A1d&hl=es&gl=ES&ceid=ES:es';

  const response = await fetch(feed, {
    headers: {
      accept: 'application/rss+xml,application/xml,text/xml',
      'user-agent': 'realhalamadrid-google-news-resolver-live-test/1.0',
    },
  });
  if (!response.ok) throw new Error(`No se pudo leer el RSS: HTTP ${response.status}`);

  const links = itemLinks(await response.text()).slice(0, requested);
  if (!links.length) throw new Error('El RSS no contenía enlaces de artículos de Google Noticias.');

  const results = await resolveMany(links, {
    concurrency: 1,
    delayMs: 800,
    retries: 3,
    backoffMs: 900,
  });

  let success = 0;
  for (const result of results) {
    const summary = result.url
      ? {
          ok: true,
          method: result.method,
          host: new URL(result.url).hostname,
          url: result.url,
        }
      : { ok: false, error: result.error };
    console.log(JSON.stringify(summary));

    if (result.url && !isRejectedFinalHost(new URL(result.url).hostname)) success += 1;
  }

  console.log(`Resultado: ${success}/${results.length} enlaces resueltos a un editor.`);
  if (success === 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.stack || error.message || error);
  process.exitCode = 1;
});
