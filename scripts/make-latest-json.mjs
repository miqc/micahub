// Gera o `latest.json` do updater oficial do Tauri.
//
// É o asset que o aplicativo consulta em
// `releases/latest/download/latest.json`. O `url` aponta para o instalador
// assinado da mesma versão, e a `signature` é o conteúdo do `.sig` — o updater
// recusa pacote cuja assinatura não confira com a chave pública embutida.
//
//   node scripts/make-latest-json.mjs [repo]

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const bundle = join(root, "src-tauri", "target", "release", "bundle", "nsis");

const version = JSON.parse(
  readFileSync(join(root, "package.json"), "utf8"),
).version;
const file = `MicaHub_${version}_x64-setup.exe`;
const signature = readFileSync(join(bundle, `${file}.sig`), "utf8").trim();

const repository = process.argv[2] ?? "miqc/micahub";
const base = `https://github.com/${repository}/releases/download/v${version}/${file}`;

const manifest = {
  version,
  pub_date: new Date().toISOString(),
  platforms: {
    "windows-x86_64": { signature, url: base },
  },
};

const out = join(bundle, "latest.json");
writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`[updater] ${out} -> v${version}`);
