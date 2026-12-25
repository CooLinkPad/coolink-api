import fs from "node:fs";
import path from "node:path";
import type { Logger } from "@raymondfox/ts-toolbox/logger";
import cors from "cors";
import express from "express";
import type { ApiConfig } from "./config";
import { errorHandlerMiddleware } from "./errors/AppError";
import routes from "./routes";

export function createApp(config: ApiConfig, httpLogger?: Logger) {
  const app = express();
  app.disable("x-powered-by");
  app.locals["wsPath"] = config.wsPath;

  app.use(express.json({ limit: "64kb" }));
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || config.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new Error(`Origin not allowed: ${origin}`));
      },
      credentials: true,
    }),
  );

  app.use("/api", routes);

  if (config.staticWebDir && fs.existsSync(config.staticWebDir)) {
    app.use(express.static(config.staticWebDir));
    app.use((req, res, next) => {
      if (
        req.method !== "GET" ||
        req.path.startsWith("/api") ||
        req.path === "/health" ||
        req.path === config.wsPath
      ) {
        next();
        return;
      }
      const indexHtml = path.join(config.staticWebDir!, "index.html");
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
        return;
      }
      next();
    });
    httpLogger?.info("Serving static mobile client", {
      dir: config.staticWebDir,
    });
  } else {
    httpLogger?.debug(
      "Static mobile client build not found (run coolink-web build when ready)",
      { dir: config.staticWebDir },
    );
  }

  app.use(errorHandlerMiddleware);
  return app;
}
