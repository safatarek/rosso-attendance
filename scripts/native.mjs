// Puts the current web app inside the iPhone and Android projects.
// Usage: npm run native -- https://the-live-address     (or http://localhost:8787 to test)
import { execFileSync } from "node:child_process";
const address = process.argv[2]?.replace(/\/$/, "");
if (!/^https:\/\/|^http:\/\/(localhost|10\.0\.2\.2)(:|$)/.test(address ?? "")) {
  console.error("Give the server's address, for example: npm run native -- https://attendance.example.com");
  process.exit(1);
}
const run = (args) => execFileSync("npx", args, { stdio: "inherit", env: { ...process.env, VITE_API_BASE: address } });
run(["vite", "build"]);
run(["cap", "sync"]);
