const { extractArticle, isSufficientArticle } = require("./article-extractor");

const URL_ARTICULO =
  "https://www.marca.com/radio/dsf/2026/12/04/futuro-endrick-apunta-milan-macallister-cae-opcion-centro-campo.html";

async function main() {
  console.log("Iniciando prueba de extracción...");
  console.log("URL:", URL_ARTICULO);

  try {
    const result = await extractArticle(URL_ARTICULO);

    console.log("Resultado recibido:", Boolean(result));

    if (!result) {
      console.log("ERROR: No se ha recuperado contenido.");
      return;
    }

    const contenido =
      result.content ||
      result.text ||
      result.articleBody ||
      "";

    console.log("Caracteres extraídos:", contenido.length);
    console.log("Contenido suficiente:", isSufficientArticle(result));

    console.log("Primeros 500 caracteres:");
    console.log(contenido.slice(0, 500));

    console.log("Prueba finalizada.");
  } catch (error) {
    console.error("ERROR:", error.message);
    process.exitCode = 1;
  }
}

main();
