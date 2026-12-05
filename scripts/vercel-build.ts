// Packages LifeCheck for Vercel using the Build Output API (v3).
//
// The whole app (API + static files) runs as one Node 24 serverless function
// that calls the same `handle` as `npm start`. Node 24 runs our .ts files
// natively, so Vercel never compiles anything.
//
//   node scripts/vercel-build.ts   -> .vercel/output/
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, ".vercel", "output");
const fn = join(out, "functions", "index.func");

rmSync(out, { recursive: true, force: true });
mkdirSync(fn, { recursive: true });

for (const path of ["server.ts", "server", "shared", "public"]) {
  cpSync(join(root, path), join(fn, path), { recursive: true });
}

const json = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data, null, 2) + "\n");

json(join(fn, "package.json"), { type: "module" });
writeFileSync(join(fn, "index.mjs"), 'export { handle as default } from "./server.ts";\n');
json(join(fn, ".vc-config.json"), {
  runtime: "nodejs24.x",
  handler: "index.mjs",
  launcherType: "Nodejs",
  shouldAddHelpers: false, // we read the request body ourselves
  maxDuration: 60, // CAIMEx calls can take up to ~45 s
});
// Every path goes to the function, which serves both /api/* and the app.
json(join(out, "config.json"), { version: 3, routes: [{ src: "/(.*)", dest: "/index" }] });

console.log(`Vercel build output written to ${out}`);
