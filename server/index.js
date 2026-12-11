// One Node service. It serves the page and it is the only thing that writes records.
import path from "node:path";
import {fileURLToPath} from "node:url";
import express from "express";
import {api} from "./api.js";
import {NoDatabaseError, databaseConfigured} from "./db.js";
import {startAutoSync} from "./sync.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({limit: "100kb"}));

  app.use("/api", api);

  app.use(express.static(root, {
    index: "index.html",
    setHeaders(response, filePath) {
      // A deploy must reach the browser. Code, CSS and CSV are always checked.
      if (/\.(csv|js|css|html)$/.test(filePath)) {
        response.setHeader("Cache-Control", "no-cache");
      }
    },
  }));

  app.use("/api", (req, res) => {
    res.status(404).json({error: "No such endpoint."});
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    // A database that is down must read the same as a database that is missing.
    const offlineCode = String(error.code || "");
    const databaseDown = /^(ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ERR_INVALID_URL|28P01|3D000|57P03|080)/
      .test(offlineCode);
    if (error instanceof NoDatabaseError || error.status === 503 || databaseDown) {
      return res.status(503).json({error: "The database is not connected."});
    }
    if (error.status && error.status < 500) {
      return res.status(error.status).json({error: error.message});
    }
    console.error(error);
    res.status(500).json({error: "The server could not finish that request."});
  });

  return app;
}

const runDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (runDirectly) {
  const port = Number(process.env.PORT) || 3000;
  const app = createApp();
  app.listen(port, "0.0.0.0", () => {
    console.log("Hotspot 311 on http://localhost:" + port);
    console.log(databaseConfigured()
      ? "Database: DATABASE_URL is set. Run npm run seed once if the tables are empty."
      : "Database: DATABASE_URL is not set. The page will read data/requests.csv.");
    startAutoSync(120_000);
  });
}
