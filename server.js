const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon"
};

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;

  let filePath;

  try {
    filePath = path.resolve(
      PUBLIC_DIR,
      "." + decodeURIComponent(pathname === "/" ? "/index.html" : pathname)
    );
  } catch {
    res.writeHead(400);
    res.end("Solicitud incorrecta");
    return;
  }

  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    res.end("Acceso denegado");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();

  if (!mimeTypes[ext]) {
    res.writeHead(403);
    res.end("Archivo no permitido");
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end("Pagina no encontrada");
      return;
    }

    res.writeHead(200, {
      "Content-Type": mimeTypes[ext]
    });

    res.end(data);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("Real Hala Madrid funcionando en puerto " + PORT);
});
