const http = require("http");
const fs = require("fs");
const path = require("path");
const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
 if (req.url === "/images/logoh.png") {
  const imagePath = path.join(__dirname, "public", "images", "logoh.png");

  fs.readFile(imagePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end("Imagen no encontrada");
      return;
    }

    res.writeHead(200, {
      "Content-Type": "image/png"
    });

    res.end(data);
  });

  return;
} 
 
 if (req.url === "/images/portada.png") {
  const imagePath = path.join(__dirname, "public", "images", "portada.png");

  fs.readFile(imagePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end("Imagen no encontrada");
      return;
    }

    res.writeHead(200, {
      "Content-Type": "image/png"
    });

    res.end(data);
  });

  return;
}res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8"
  });

  res.end(`
<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">

  <title>Real Hala Madrid | Noticias, fichajes y partidos</title>

  <style>
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }

    body {
      font-family: Arial, Helvetica, sans-serif;
      background: #f4f6f8;
      color: #111827;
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

    /* CABECERA */

    header {
      background: #ffffff;
      border-bottom: 1px solid #e5e7eb;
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
  width: 78px;
  height: 78px;
  object-fit: contain;
}

.logo-text {
  font-size: 30px;
  font-weight: 900;
  color: #122b54;
  letter-spacing: -1px;
  white-space: nowrap;
}

    .logo span {
      color: #c9a227;
    }

    nav {
      display: flex;
      gap: 25px;
      font-weight: 700;
      color: #374151;
    }

    nav a:hover {
      color: #c9a227;
    }

    /* ULTIMA HORA */

    .breaking {
      background: #122b54;
      color: white;
    }

    .breaking-inner {
      min-height: 48px;
      display: flex;
      align-items: center;
      gap: 18px;
    }

    .breaking-label {
      background: #c9a227;
      color: #111827;
      padding: 6px 10px;
      border-radius: 4px;
      font-weight: 900;
      font-size: 13px;
    }

    /* CONTENIDO */

    main {
      padding: 32px 0 50px;
    }

    .hero-grid {
      display: grid;
      grid-template-columns: 2fr 1fr;
      gap: 24px;
    }

    .hero {
      min-height: 430px;
      border-radius: 14px;
      padding: 36px;
      color: white;
      display: flex;
      flex-direction: column;
      justify-content: flex-end;
    background:
  linear-gradient(90deg, rgba(8,22,45,.92) 0%, rgba(8,22,45,.65) 45%, rgba(8,22,45,.18) 100%),
  url("/images/portada.png") center / cover no-repeat;
    }

    .category {
      display: inline-block;
      width: fit-content;
      padding: 6px 9px;
      background: #c9a227;
      color: #111827;
      border-radius: 4px;
      font-size: 12px;
      font-weight: 900;
      margin-bottom: 12px;
    }

    .hero h1 {
      font-size: clamp(30px, 4vw, 50px);
      line-height: 1.05;
      margin-bottom: 14px;
      max-width: 800px;
    }

    .hero p {
      max-width: 720px;
      color: #e5e7eb;
      font-size: 17px;
    }

    .side-news {
      display: grid;
      gap: 18px;
    }

    .news-card {
      background: white;
      border-radius: 12px;
      padding: 22px;
      border: 1px solid #e5e7eb;
    }

    .news-card h2 {
      margin: 7px 0 8px;
      font-size: 21px;
      line-height: 1.2;
    }

    .news-card p {
      color: #6b7280;
      font-size: 14px;
    }

    /* PARTIDO */

    .match {
      margin-top: 28px;
      background: #ffffff;
      border-radius: 14px;
      padding: 26px;
      border: 1px solid #e5e7eb;
    }

    .match-title {
      text-align: center;
      color: #122b54;
      font-weight: 900;
      margin-bottom: 17px;
    }

    .teams {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 42px;
    }

    .team {
      font-size: 21px;
      font-weight: 900;
    }

    .vs {
      background: #122b54;
      color: white;
      width: 44px;
      height: 44px;
      display: grid;
      place-items: center;
      border-radius: 50%;
      font-weight: 900;
    }

    .match-info {
      margin-top: 14px;
      text-align: center;
      color: #6b7280;
    }

    /* SECCIONES */

    .section {
      margin-top: 40px;
    }

    .section-title {
      font-size: 26px;
      color: #122b54;
      border-left: 5px solid #c9a227;
      padding-left: 12px;
      margin-bottom: 20px;
    }

    .latest-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 20px;
    }

    .article {
      background: white;
      border-radius: 12px;
      overflow: hidden;
      border: 1px solid #e5e7eb;
    }

    .article-image {
      height: 160px;
      background: linear-gradient(135deg, #122b54, #617999);
    }

    .article-content {
      padding: 18px;
    }

    .article-content small {
      color: #c9a227;
      font-weight: 900;
    }

    .article-content h3 {
      font-size: 18px;
      margin-top: 7px;
      line-height: 1.25;
    }

    /* FICHAJES */

    .transfer-box {
      background: #122b54;
      color: white;
      border-radius: 14px;
      padding: 30px;
      display: grid;
      grid-template-columns: 1fr 1fr 1fr;
      gap: 20px;
    }

    .transfer-item {
      background: rgba(255,255,255,.08);
      padding: 18px;
      border-radius: 10px;
    }

    .status {
      color: #e6c64a;
      font-size: 12px;
      font-weight: 900;
    }

    .transfer-item h3 {
      margin-top: 6px;
    }

    /* FOOTER */

    footer {
      background: #08162d;
      color: #cbd5e1;
      padding: 38px 0;
      text-align: center;
    }

    .footer-logo {
      color: white;
      font-size: 24px;
      font-weight: 900;
      margin-bottom: 6px;
    }

    .footer-logo span {
      color: #c9a227;
    }

    /* MOVIL */

    @media (max-width: 800px) {
      .top-header {
        flex-direction: column;
        justify-content: center;
        padding: 22px 0;
      }

      .logo {
        font-size: 28px;
      }

      nav {
        width: 100%;
        overflow-x: auto;
        gap: 18px;
        padding-bottom: 5px;
        font-size: 14px;
      }

      .breaking-inner {
        font-size: 13px;
      }

      .hero-grid {
        grid-template-columns: 1fr;
      }

      .hero {
        min-height: 370px;
        padding: 25px;
      }

      .latest-grid {
        grid-template-columns: 1fr;
      }

      .transfer-box {
        grid-template-columns: 1fr;
      }

      .teams {
        gap: 15px;
      }

      .team {
        font-size: 16px;
      }
    }
  </style>
</head>

<body>

<header>
  <div class="container top-header">
 <div class="logo">
  <img src="/images/logoh.png" alt="Real Hala Madrid">
  <div class="logo-text">REAL <span>HALA</span> MADRID</div>
</div>
   

    <nav>
      <a href="#">Inicio</a>
      <a href="#">Noticias</a>
      <a href="#">Fichajes</a>
      <a href="#">Partidos</a>
      <a href="#">Plantilla</a>
    </nav>
  </div>
</header>

<div class="breaking">
  <div class="container breaking-inner">
    <span class="breaking-label">ÚLTIMA HORA</span>
    <span>Todo lo que ocurre alrededor del Real Madrid, al minuto.</span>
  </div>
</div>

<main class="container">

  <section class="hero-grid">

    <article class="hero">
      <span class="category">DESTACADO</span>
      <h1>La actualidad del Real Madrid, en un solo lugar</h1>
      <p>
        Noticias, partidos, mercado de fichajes y toda la información
        madridista que necesitas conocer.
      </p>
    </article>

    <div class="side-news">

      <article class="news-card">
        <span class="category">NOTICIAS</span>
        <h2>Última hora del equipo blanco</h2>
        <p>Las novedades más importantes de la jornada.</p>
      </article>

      <article class="news-card">
        <span class="category">FICHAJES</span>
        <h2>El mercado empieza a moverse</h2>
        <p>Rumores, operaciones y movimientos confirmados.</p>
      </article>

    </div>
  </section>

  <section class="match">
    <div class="match-title">PRÓXIMO PARTIDO</div>

    <div class="teams">
      <div class="team">REAL MADRID</div>
      <div class="vs">VS</div>
      <div class="team">RIVAL</div>
    </div>

    <div class="match-info">
      Fecha y horario pendientes de conectar con datos deportivos
    </div>
  </section>

  <section class="section">
    <h2 class="section-title">Últimas noticias</h2>

    <div class="latest-grid">

      <article class="article">
        <div class="article-image"></div>
        <div class="article-content">
          <small>ACTUALIDAD</small>
          <h3>Las noticias más importantes del Real Madrid</h3>
        </div>
      </article>

      <article class="article">
        <div class="article-image"></div>
        <div class="article-content">
          <small>EQUIPO</small>
          <h3>La plantilla prepara su próximo compromiso</h3>
        </div>
      </article>

      <article class="article">
        <div class="article-image"></div>
        <div class="article-content">
          <small>ANÁLISIS</small>
          <h3>Las claves de la actualidad madridista</h3>
        </div>
      </article>

    </div>
  </section>

  <section class="section">
    <h2 class="section-title">Mercado de fichajes</h2>

    <div class="transfer-box">

      <div class="transfer-item">
        <span class="status">RUMORES</span>
        <h3>Seguimiento del mercado</h3>
      </div>

      <div class="transfer-item">
        <span class="status">NEGOCIACIONES</span>
        <h3>Movimientos y operaciones</h3>
      </div>

      <div class="transfer-item">
        <span class="status">OFICIAL</span>
        <h3>Fichajes confirmados</h3>
      </div>

    </div>
  </section>

</main>

<footer>
  <div class="container">
    <div class="footer-logo">REAL <span>HALA</span> MADRID</div>
    <p>Información y actualidad madridista.</p>
  </div>
</footer>

</body>
</html>
  `);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("Servidor iniciado correctamente");
});
