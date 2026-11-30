// Load server/.env if present (Node 22+). Imported first so every module sees it.
import fs from "node:fs";
if (fs.existsSync(".env")) process.loadEnvFile(".env");
