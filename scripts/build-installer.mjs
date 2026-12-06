// Gera o instalador assinado do Windows.
//
// A chave privada de assinatura nunca entra no repositório: o build lê
// `src-tauri/.tauri/micahub.key` e a injeta em `TAURI_SIGNING_PRIVATE_KEY`
// como conteúdo (o Tauri não aceita caminho relativo nessa variável). Sem a
// chave, `createUpdaterArtifacts` faria o build falhar no final, depois de
// compilar tudo — por isso a checagem acontece antes.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const keyFile = join(root, "src-tauri", ".tauri", "micahub.key");

if (!existsSync(keyFile)) {
  console.error(
    `[build] chave de assinatura ausente: ${keyFile}\n` +
      "Gere uma com: npx tauri signer generate -w src-tauri/.tauri/micahub.key",
  );
  process.exit(1);
}

const env = {
  ...process.env,
  TAURI_SIGNING_PRIVATE_KEY: readFileSync(keyFile, "utf8"),
};

const result = spawnSync(
  process.execPath,
  [join(root, "node_modules", "@tauri-apps", "cli", "tauri.js"), "build", "--bundles", "nsis"],
  { cwd: root, env, stdio: "inherit" },
);
if (result.error) {
  console.error(`[build] falha ao executar o Tauri CLI: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

// O instalador só é aceito se trouxer a WebView2Loader.dll x64 ao lado do
// executável: no toolchain GNU o WebView2 é linkado dinamicamente e, sem ela,
// o aplicativo instalado não inicia.
const verify = spawnSync(
  process.execPath,
  [join(root, "scripts", "verify-installer.mjs")],
  { cwd: root, stdio: "inherit" },
);
process.exit(verify.status ?? 1);
