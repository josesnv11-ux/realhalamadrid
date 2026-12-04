const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const IMAGES_DIR = path.join(__dirname, "public", "images");

const mimeTypes = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif"
};

function serveImage(req, res) {
  if (!req.url.startsWith("/images/")) return false;

  const fileName = path.basename(decodeURIComponent(req.url.split("?")[0]));
  const filePath = path.join(IMAGES_DIR, fileName);
  const ext = path.extname(fileName).toLowerCase();

  if (!mimeTypes[ext]) {
    res.writeHead(415);
    res.end("Tipo de archivo no permitido");
    return true;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end("Imagen no encontrada");
      return;
    }

    res.writeHead(200, {
      "Content-Type": mimeTypes[ext],
      "Cache-Control": "public, max-age=86400"
    });
    res.end(data);
  });

  return true;
}

const server = http.createServer((req, res) => {
  if (serveImage(req, res)) return;

  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8"
  });

  res.end(`
<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">

<title>Real Hala Madrid | Noticias, fichajes y partidos</title>

<meta
  name="description"
  content="Actualidad madridista, noticias, fichajes, partidos y análisis."
>

<style>
:root {
  --navy: #122b54;
  --navy-dark: #08162d;
  --gold: #c9a227;
  --bg: #f4f6f8;
  --text: #111827;
  --muted: #6b7280;
  --border: #e5e7eb;
  --white: #ffffff;
}

* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

body {
  font-family: Arial, Helvetica, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.5;
}

a {
  color: inherit;
  text-decoration: none;
}

.container {
  width: min(1180px, 92%);
  margin: auto;
}

/* HEADER */

header {
  background: var(--white);
  border-bottom: 1px solid var(--border);
}

.top-header {
  min-height: 105px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 30px;
}

.logo {
  display: flex;
  align-items: center;
  gap: 14px;
}

.logo img {
  width: 76px;
  height: 76px;
  object-fit: contain;
}

.logo-text {
  font-size: 30px;
  font-weight: 900;
  color: var(--navy);
  letter-spacing: -1px;
  white-space: nowrap;
}

.logo-text span {
  color: var(--gold);
}

nav {
  display: flex;
  gap: 24px;
  font-weight: 700;
  color: #374151;
}

nav a:hover {
  color: var(--gold);
}

/* BREAKING */

.breaking {
  background: var(--navy);
  color: var(--white);
}

.breaking-inner {
  min-height: 48px;
  display: flex;
  align-items: center;
  gap: 16px;
}

.breaking-label {
  background: var(--gold);
  color: var(--text);
  padding: 6px 10px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 900;
  white-space: nowrap;
}

/* GENERAL */

main {
  padding: 32px 0 50px;
}

.category {
  display: inline-block;
  width: fit-content;
  padding: 6px 9px;
  background: var(--gold);
  color: var(--text);
  border-radius: 4px;
  font-size: 11px;
  font-weight: 900;
  margin-bottom: 11px;
}

.hero-grid {
  display: grid;
  grid-template-columns: 2fr 1fr;
  gap: 22px;
}

/* HERO */

.hero {
  min-height: 430px;
  border-radius: 15px;
  padding: 36px;
  color: var(--white);
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  overflow: hidden;
  background:
    linear-gradient(
      90deg,
      rgba(8,22,45,.94) 0%,
      rgba(8,22,45,.68) 48%,
      rgba(8,22,45,.18) 100%
    ),
    url("/images/portada.png") center / cover no-repeat;
  box-shadow: 0 8px 25px rgba(8,22,45,.12);
}

.hero h1 {
  font-size: clamp(31px, 4vw, 50px);
  line-height: 1.04;
  max-width: 760px;
  margin-bottom: 14px;
}

.hero p {
  max-width: 670px;
  color: #e5e7eb;
  font-size: 17px;
}

/* SIDE NEWS */

.side-news {
  display: grid;
  grid-template-rows: 1fr 1fr;
  gap: 18px;
}

.side-card {
  position: relative;
  min-height: 205px;
  border-radius: 14px;
  overflow: hidden;
  color: var(--white);
  display: flex;
  align-
