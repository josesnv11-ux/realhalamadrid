"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.join(__dirname, "data");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8"
};

function send(res, status, body = "", headers = {}) {
  res.writeHead(status, headers);
  res.end(body);
}

function sendFile(req, res, filePath) {
  const extension = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[extension];
  if (!contentType) return send(res, 403, "Tipo de archivo no permitido");

  fs.stat(filePath, (statError, stats) => {
    if (statError || !stats.isFile()) return send(res, 404, "No encontrado");

    const headers = {
      "Content-Type": contentType,
      "Content-Length": stats.size,
      "X-Content-Type-Options": "nosniff"
    };
    if (extension === ".json" || extension === ".html") {
      headers["Cache-Control"] = "no-cache";
    } else {
      headers["Cache-Control"] = "public, max-age=3600";
    }

    res.writeHead(200, headers);
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(filePath).on("error", () => res.destroy()).pipe(res);
  });
}

function publicFileFor(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const relative = decoded.replace(/^\/+/, "");
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) return null;
  return filePath;
}

const server = http.createServer((req, res) => {
  try {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return send(res, 405, "Método no permitido", { Allow: "GET, HEAD" });
    }

    const pathname = new URL(req.url, "http://localhost").pathname;

    if (pathname === "/") {
      return sendFile(req, res, path.join(PUBLIC_DIR, "index.html"));
    }

    // Conserva los enlaces antiguos y los dirige a la vista de artículo de la SPA.
    if (pathname.startsWith("/noticias/")) {
      const slug = pathname.slice("/noticias/".length);
      res.writeHead(302, { Location: `/#articulo/${encodeURIComponent(decodeURIComponent(slug))}` });
      return res.end();
    }

    // Fallbacks de la aplicación cuando la copia pública de los JSON no está disponible.
    if (pathname === "/api/news" || pathname === "/api/sports") {
      const name = pathname === "/api/news" ? "news.json" : "sports.json";
      return sendFile(req, res, path.join(DATA_DIR, name));
    }

    const filePath = publicFileFor(pathname);
    if (!filePath) return send(res, 403, "Ruta no permitida");
    return sendFile(req, res, filePath);
  } catch (error) {
    console.error(error);
    return send(res, 500, "Error interno");
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Real Hala Madrid en puerto ${PORT}`);
});
