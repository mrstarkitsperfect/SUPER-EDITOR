// Load server/.env (found next to this folder, whatever directory the server is started from).
// Imported first so every module sees it. Tolerates a UTF-8 BOM and Notepad's ".env.txt".
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const candidates = [path.join(serverDir, ".env"), path.join(serverDir, ".env.txt"), path.resolve(".env")];
const file = candidates.find((f) => fs.existsSync(f));

if (file) {
  const text = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
  const loaded: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (!value || process.env[key]) continue;
    process.env[key] = value;
    loaded.push(key);
  }
  console.log(`Settings from ${file}: ${loaded.length ? loaded.join(", ") : "no values filled in yet"}`);
} else {
  console.log(`No settings file found. Copy server/.env.example to ${path.join(serverDir, ".env")} to add API keys.`);
}
