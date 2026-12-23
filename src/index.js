import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createApp } from "./app.js";
import { getConfig } from "./config.js";
import { createPool } from "./db.js";
import { createMailer } from "./mail.js";
import { sendPendingWorkflowMail } from "./workflow-notifications.js";

const config = getConfig();
const pool = createPool(config.databaseUrl);
const sendMail = createMailer(config);
const app = createApp({ pool, config, sendMail });
let mailWorker;
const serveFrontend = process.argv.includes("--serve");
const port = Number(process.env.PORT || (serveFrontend ? 3000 : config.apiPort));
const host = process.env.API_HOST || "127.0.0.1";

if (serveFrontend) {
  const dist = fileURLToPath(new URL("../../frontend/dist", import.meta.url));
  if (!existsSync(path.join(dist, "index.html"))) {
    console.error("Build the frontend first with npm run build.");
    process.exit(1);
  }
  app.use(express.static(dist));
  app.get("/{*path}", (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

const server = app.listen(port, host, () => {
  const address = host.includes(":") ? `[${host}]` : host;
  console.log(`WeConnect ${serveFrontend ? "app" : "API"}: http://${address}:${port}`);
  if (!config.production || (config.mailMode === "smtp" && config.smtpHost && config.mailFrom)) {
    mailWorker = setInterval(() => {
      sendPendingWorkflowMail(pool, sendMail).catch(error => {
        if (error.code !== "42P01") console.error("Workflow mail:", error.code || error.name);
      });
    }, 15000);
    mailWorker.unref();
  }
  if (!config.databaseUrl) console.log("Set DATABASE_URL in backend/.env after creating PostgreSQL and running backend/database/weconnect_weeks_1_4.sql.");
});
server.on("error", error => {
  console.error(error.code === "EADDRINUSE" ? `Port ${port} is already in use. Stop the existing server before restarting.` : error.message);
  process.exitCode = 1;
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    clearInterval(mailWorker);
    server.close(async () => { await pool.end(); process.exit(0); });
  });
}
