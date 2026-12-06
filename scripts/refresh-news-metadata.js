"use strict";

const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const newsFile = process.env.NEWS_FILE || path.join(root, "data", "news.json");
const publicNewsFile = process.env.PUBLIC_NEWS_FILE || path.join(root, "public", "data", "news.json");
const MAX_REMOTE_IMAGES = Math.max(0, Math.min(30, Number.parseInt(process.env.IMAGE_REFRESH_LIMIT || "12", 10) || 12));
const TIMEOUT_MS = 10_000;
const DEFAULT_IMAGE = "/assets/news-default.svg";
const TRANSFER_IMAGE = "/assets/transfer-default.svg";

function clean(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function decodeEntities(value) {
  return clean(value)
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function safeHttpUrl(value, base) {
  try {
    const url = new URL(decodeEntities(value), base);
    if (!/^https?:$/.test(url.protocol)) return "";
    return url.href;
  } catch {
    return "";
  }
}

function metaContent(html, propertyNames) {
  for (const name of propertyNames) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const patterns = [
      new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["'][^>]*>`, "i"),
      new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`, "i")
    ];
    for (const pattern of patterns) {
      const match = String(html || "").match(pattern);
      if (match?.[1]) return decodeEntities(match[1]);
    }
  }
  return "";
}

function extractImageFromHtml(html, pageUrl) {
  const candidate = metaContent(html, ["og:image:secure_url", "og:image", "twitter:image", "twitter:image:src"]);
  return safeHttpUrl(candidate, pageUrl);
}

function existingImage(article) {
  const candidates = [
    article.imageUrl,
    article.image,
    article.coverImage,
    article.thumbnail,
    article.heroImage,
    ...(Array.isArray(article.images) ? article.images : []),
    ...(article.sources || []).flatMap((source) => [source.imageUrl, source.image, source.thumbnail])
  ];
  return candidates.map((value) => safeHttpUrl(value)).find(Boolean) || "";
}

function articleSourceUrl(article) {
  const candidates = [
    article.sourceUrl,
    ...(Array.isArray(article.sourceUrls) ? article.sourceUrls : []),
    ...(article.sources || []).flatMap((source) => [source.sourceUrl, source.url])
  ];
  return candidates.map((value) => safeHttpUrl(value)).find(Boolean) || "";
}

function isDemoArticle(article) {
  const text = `${clean(article.category)} ${clean(article.title)} ${clean(article.summary)}`.toLowerCase();
  return /demostraci[oó]n|art[ií]culo de ejemplo|as[ií] se ver[aá] una noticia completa/.test(text);
}

function isTransferArticle(article) {
  const text = [article.category, article.informationType, article.title, article.summary, article.excerpt]
    .map(clean).join(" ").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return /\b(fichaje|fichajes|traspaso|mercado|rumor|renovacion|cesion|cedido|agente|contrato|clausula|oferta)\b/.test(text);
}

function bestDate(article) {
  for (const value of [article.publishedAt, article.date, article.createdAt, article.updatedAt]) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return null;
}

async function fetchImage(sourceUrl, customFetch = fetch) {
  if (!sourceUrl) return "";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await customFetch(sourceUrl, {
      headers: { "user-agent": "Mozilla/5.0 (compatible; RealHalaMadrid/1.0; +metadata)" },
      redirect: "follow",
      signal: controller.signal
    });
    if (!response.ok) return "";
    const type = response.headers?.get?.("content-type") || "";
    if (type && !/html|xhtml/i.test(type)) return "";
    const html = (await response.text()).slice(0, 1_000_000);
    return extractImageFromHtml(html, response.url || sourceUrl);
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

function openNews(file = newsFile) {
  const rootValue = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
  if (Array.isArray(rootValue)) return { root: rootValue, items: rootValue };
  for (const key of ["news", "articles", "items", "posts"]) {
    if (Array.isArray(rootValue?.[key])) return { root: rootValue, items: rootValue[key] };
  }
  throw new Error("data/news.json debe contener un array o un objeto con news, articles, items o posts.");
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
}

async function refreshArticles(items, options = {}) {
  const filtered = items.filter((article) => article && typeof article === "object" && !isDemoArticle(article));
  const candidates = filtered
    .filter((article) => !existingImage(article) && articleSourceUrl(article))
    .slice(0, options.limit ?? MAX_REMOTE_IMAGES);
  const remoteImages = new Map();

  for (let index = 0; index < candidates.length; index += 3) {
    const batch = candidates.slice(index, index + 3);
    const results = await Promise.all(batch.map(async (article) => [article, await fetchImage(articleSourceUrl(article), options.fetch)]));
    results.forEach(([article, image]) => { if (image) remoteImages.set(article, image); });
  }

  return filtered.map((article) => {
    const transfer = isTransferArticle(article);
    const imageUrl = existingImage(article) || remoteImages.get(article) || (transfer ? TRANSFER_IMAGE : DEFAULT_IMAGE);
    const publishedAt = bestDate(article);
    return {
      ...article,
      category: transfer ? "Fichajes" : clean(article.category) || "Noticias",
      imageUrl,
      publishedAt: publishedAt || article.publishedAt || null,
      date: publishedAt || article.date || null
    };
  });
}

async function main(options = {}) {
  const file = options.newsFile || newsFile;
  const container = openNews(file);
  const before = container.items.length;
  const updated = await refreshArticles(container.items, options);
  container.items.splice(0, container.items.length, ...updated);
  writeJsonAtomic(file, container.root);
  const mirrorFile = options.publicNewsFile !== undefined
    ? options.publicNewsFile
    : (options.newsFile || (process.env.NEWS_FILE && !process.env.PUBLIC_NEWS_FILE) ? null : publicNewsFile);
  if (mirrorFile) writeJsonAtomic(mirrorFile, container.root);
  const images = updated.filter((item) => item.imageUrl && !item.imageUrl.startsWith("/assets/")).length;
  console.log(`Noticias normalizadas: ${updated.length}. Demostraciones eliminadas: ${before - updated.length}. Imágenes reales disponibles: ${images}.`);
  return { before, after: updated.length, images, items: updated };
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  articleSourceUrl,
  bestDate,
  existingImage,
  extractImageFromHtml,
  isDemoArticle,
  isTransferArticle,
  main,
  metaContent,
  refreshArticles
};
