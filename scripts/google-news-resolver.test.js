'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  articleIdFromUrl,
  batchexecuteBody,
  clearResolverCache,
  decodeGoogleIdLocally,
  isGoogleNewsUrl,
  parseBatchexecute,
  resolveArticleUrl,
  resolveGoogleNewsUrlDetailed,
  resolveMany,
  validatePublisherUrl,
} = require('./google-news-resolver');

function varint(number) {
  const bytes = [];
  let value = number;
  do {
    let byte = value & 0x7f;
    value = Math.floor(value / 128);
    if (value) byte |= 0x80;
    bytes.push(byte);
  } while (value);
  return Buffer.from(bytes);
}

function legacyGoogleNewsUrl(publisherUrl) {
  const value = Buffer.from(publisherUrl, 'utf8');
  const protobuf = Buffer.concat([Buffer.from([0x08, 0x13, 0x22]), varint(value.length), value]);
  const id = protobuf.toString('base64url');
  return `https://news.google.com/rss/articles/${id}?oc=5`;
}

function fakeResponse({ body = '', status = 200, url, headers = {} }) {
  const lowerHeaders = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), String(value)])
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: { get: (name) => lowerHeaders[String(name).toLowerCase()] ?? null },
    text: async () => body,
  };
}

function opaqueUrl(
  id =
    'CBMiqwFBVV95cUxNMTRqdUZpNl9hQldXbGo2YVVLOGFQdkFLYldlMUxUVlNEaElsYjRRODVUMkF3R1RYdWxvT1NoVzdUYS0xSHg3eVdpTjdVODQ5cVJJLWt4dk9vZFBScVp2ZmpzQXZZRy1ncDM5c2tRbXBVVHVrQnpmMGVrQXNkQVItV3h4dVQ1V1BTbjhnM3k2ZUdPdnhVOFk1NmllNTZkdGJTbW9NX0k5U3E2Tkk'
) {
  return `https://news.google.com/rss/articles/${id}?oc=5&hl=es&gl=ES&ceid=ES:es`;
}

test.beforeEach(() => clearResolverCache());

test('reconoce los formatos /rss/articles y /read', () => {
  assert.equal(isGoogleNewsUrl(opaqueUrl()), true);
  assert.equal(
    isGoogleNewsUrl(
      'https://news.google.com/read/CBMiiwFBVV95cUxOTzZaM2JEQkFsZG9wYXF1ZV9vcGFxdWVfdG9rZW5fZm9yX3Rlc3Rz'
    ),
    true
  );
  assert.equal(isGoogleNewsUrl('https://www.marca.com/futbol/real-madrid.html'), false);
});

test('extrae el identificador sin depender de parámetros de consulta', () => {
  const url = opaqueUrl();
  assert.match(articleIdFromUrl(url), /^CBMi/);
});

test('descodifica localmente los enlaces heredados protobuf', async () => {
  const publisher = 'https://www.marca.com/futbol/real-madrid/prueba.html';
  const googleUrl = legacyGoogleNewsUrl(publisher);
  assert.equal(decodeGoogleIdLocally(googleUrl), publisher);

  const result = await resolveGoogleNewsUrlDetailed(googleUrl, {
    fetch: async () => {
      throw new Error('No debe usar la red para el formato heredado');
    },
  });
  assert.equal(result.url, publisher);
  assert.equal(result.method, 'legacy-protobuf');
});

test('construye un payload firmado Fbv4je', () => {
  const body = batchexecuteBody('CBMi_TEST_ID', { ts: 1796472000, sg: 'firma-prueba' }, { ceid: 'ES:es' });
  assert.match(body, /^f\.req=/);
  const decoded = decodeURIComponent(body.slice('f.req='.length));
  assert.match(decoded, /Fbv4je/);
  assert.match(decoded, /garturlreq/);
  assert.match(decoded, /firma-prueba/);
  assert.match(decoded, /1796472000/);
});

test('parsea la respuesta batchexecute y obtiene la URL del periódico', () => {
  const publisher = 'https://www.marca.com/futbol/real-madrid/prueba.html';
  const inner = JSON.stringify(['garturlres', publisher, 1]);
  const response = `)]}'\n\n123\n${JSON.stringify([['wrb.fr', 'Fbv4je', inner, null, null, null, 'generic']])}`;
  assert.equal(parseBatchexecute(response), publisher);
});

test('usa los parámetros firmados y nunca elige lh3.googleusercontent.com', async () => {
  const input = opaqueUrl();
  const publisher = 'https://www.marca.com/futbol/real-madrid/prueba-rpc.html';
  const calls = [];

  const fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body || '' });
    if ((options.method || 'GET') === 'GET') {
      return fakeResponse({
        url: String(url),
        body:
          '<html><img src="https://lh3.googleusercontent.com/example">' +
          '<c-wiz data-n-a-id="CBMi_SIGNED_TEST_ID_1234567890" ' +
          'data-n-a-ts="1796472000" data-n-a-sg="firma&amp;segura"></c-wiz></html>',
      });
    }

    const inner = JSON.stringify(['garturlres', publisher, 1]);
    return fakeResponse({
      url: 'https://news.google.com/_/DotsSplashUi/data/batchexecute?rpcids=Fbv4je',
      body: `)]}'\n\n${JSON.stringify([['wrb.fr', 'Fbv4je', inner, null, null, null, 'generic']])}`,
    });
  };

  const result = await resolveGoogleNewsUrlDetailed(input, {
    fetch,
    retries: 0,
    backoffMs: 0,
  });

  assert.equal(result.url, publisher);
  assert.equal(result.method, 'google-news-rpc');
  assert.equal(calls.length, 2);
  assert.match(calls[1].body, /firma%26segura|firma%2526segura/);
  assert.doesNotMatch(result.url, /googleusercontent\.com/);
});

test('acepta una redirección HTTP directa al editor', async () => {
  const publisher = 'https://as.com/futbol/real_madrid/prueba.html';
  const fetch = async () => fakeResponse({ body: '<html></html>', url: publisher });
  const result = await resolveGoogleNewsUrlDetailed(opaqueUrl(), { fetch, retries: 0 });
  assert.equal(result.url, publisher);
  assert.equal(result.method, 'http-redirect');
});

test('rechaza expresamente recursos de Google como artículos finales', () => {
  assert.throws(
    () => validatePublisherUrl('https://lh3.googleusercontent.com/imagen'),
    (error) => error.code === 'GOOGLE_ASSET_NOT_ARTICLE'
  );
  assert.throws(
    () => validatePublisherUrl('https://news.google.com/rss/articles/CBMi_TEST'),
    (error) => error.code === 'GOOGLE_ASSET_NOT_ARTICLE'
  );
});

test('reintenta tras HTTP 429 y después resuelve', async () => {
  let getCalls = 0;
  const publisher = 'https://www.lavanguardia.com/deportes/real-madrid-prueba.html';
  const fetch = async (url, options = {}) => {
    if ((options.method || 'GET') === 'GET') {
      getCalls += 1;
      if (getCalls === 1) {
        return fakeResponse({ status: 429, url: String(url), headers: { 'retry-after': '0' } });
      }
      return fakeResponse({
        url: String(url),
        body: '<div data-n-a-id="CBMi_SIGNED_TEST_ID_1234567890" data-n-a-ts="1796472000" data-n-a-sg="sg"></div>',
      });
    }
    const inner = JSON.stringify(['garturlres', publisher, 1]);
    return fakeResponse({
      url: String(url),
      body: JSON.stringify([['wrb.fr', 'Fbv4je', inner]]),
    });
  };

  const result = await resolveGoogleNewsUrlDetailed(opaqueUrl(), {
    fetch,
    retries: 1,
    backoffMs: 0,
  });
  assert.equal(result.url, publisher);
  assert.equal(getCalls, 2);
});

test('el adaptador de Real Hala Madrid devuelve metadatos coherentes', async () => {
  const publisher = 'https://www.marca.com/futbol/real-madrid/directa.html';
  const result = await resolveArticleUrl(publisher);
  assert.deepEqual(
    {
      url: result.url,
      resolvedUrl: result.resolvedUrl,
      finalUrl: result.finalUrl,
      resolutionMethod: result.resolutionMethod,
      usable: result.usable,
    },
    {
      url: publisher,
      resolvedUrl: publisher,
      finalUrl: publisher,
      resolutionMethod: 'direct',
      usable: true,
    }
  );
});

test('el lote conserva el orden y aísla los fallos', async () => {
  const first = 'https://www.marca.com/futbol/real-madrid/uno.html';
  const second = 'https://as.com/futbol/real_madrid/dos.html';
  const results = await resolveMany([first, 'entrada-no-valida', second], {
    concurrency: 2,
    delayMs: 0,
    retries: 0,
  });
  assert.equal(results.length, 3);
  assert.equal(results[0].url, first);
  assert.equal(results[1].url, null);
  assert.equal(results[1].error.code, 'INVALID_INPUT');
  assert.equal(results[2].url, second);
});
