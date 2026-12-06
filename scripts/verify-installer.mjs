// Confere que o instalador NSIS realmente contém a WebView2Loader.dll x64,
// ao lado do MicaHub.exe.
//
// No toolchain GNU o WebView2 é linkado dinamicamente: um instalador sem essa
// DLL instala um aplicativo que não inicia. A checagem é feita no próprio
// pacote (e não só no diretório de build) para que uma regressão no
// empacotamento falhe o release em vez de chegar ao usuário.
//
//   node scripts/verify-installer.mjs [caminho-do-instalador]
//
// Sem argumento, usa o *-setup.exe mais recente em
// src-tauri/target/release/bundle/nsis. Requer o 7-Zip (PATH, MICAHUB_7Z ou a
// instalação padrão em Program Files) para ler o conteúdo do NSIS.

import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import process from "node:process";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const X64 = 0x8664;

function fail(message) {
  console.error(`[installer] ${message}`);
  process.exit(1);
}

function defaultInstaller() {
  const directory = join(root, "src-tauri", "target", "release", "bundle", "nsis");
  if (!existsSync(directory)) {
    fail(`pasta do instalador não encontrada: ${directory}`);
  }
  const files = readdirSync(directory)
    .filter((name) => name.toLowerCase().endsWith("-setup.exe"))
    .map((name) => join(directory, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (files.length === 0) {
    fail(`nenhum *-setup.exe em ${directory}`);
  }
  return files[0];
}

function sevenZip() {
  const candidates = [
    process.env.MICAHUB_7Z,
    "7z",
    "7za",
    process.env.ProgramFiles && join(process.env.ProgramFiles, "7-Zip", "7z.exe"),
    process.env["ProgramFiles(x86)"] &&
      join(process.env["ProgramFiles(x86)"], "7-Zip", "7z.exe"),
  ].filter(Boolean);

  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["i"], { encoding: "utf8", windowsHide: true });
    if (!probe.error && probe.status === 0) {
      return candidate;
    }
  }

  fail("7-Zip não encontrado; defina MICAHUB_7Z ou instale em Program Files\\7-Zip");
}

function peMachine(bytes) {
  if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) {
    return null;
  }
  const offset = bytes.readUInt32LE(0x3c);
  if (bytes.length < offset + 6 || bytes.toString("latin1", offset, offset + 4) !== "PE\0\0") {
    return null;
  }
  return bytes.readUInt16LE(offset + 4);
}

const installer = process.argv[2] ?? defaultInstaller();
if (!existsSync(installer)) {
  fail(`instalador não encontrado: ${installer}`);
}

const zip = sevenZip();
const listing = spawnSync(zip, ["l", "-slt", installer], {
  encoding: "utf8",
  windowsHide: true,
});
if (listing.error || listing.status !== 0) {
  fail(`7-Zip não conseguiu ler ${installer}: ${listing.error?.message ?? listing.stderr}`);
}

const files = [...listing.stdout.matchAll(/^Path = (.+)$/gm)].map((match) =>
  basename(match[1].trim()),
);
if (!files.includes("MicaHub.exe")) {
  fail(`MicaHub.exe não está em ${installer}`);
}
if (!files.includes("WebView2Loader.dll")) {
  fail(
    `WebView2Loader.dll não está em ${installer}: o aplicativo instalado não iniciaria.\n` +
      "Confira se o build Release gerou target/release/WebView2Loader.dll e se o " +
      "tauri-bundler a incluiu (toolchain GNU).",
  );
}

const temporary = mkdtempSync(join(tmpdir(), "micahub-installer-"));
try {
  const extraction = spawnSync(
    zip,
    ["e", "-y", `-o${temporary}`, installer, "WebView2Loader.dll"],
    { encoding: "utf8", windowsHide: true },
  );
  if (extraction.error || extraction.status !== 0) {
    fail(`7-Zip não conseguiu extrair a DLL de ${installer}: ${extraction.stderr}`);
  }

  const extracted = join(temporary, "WebView2Loader.dll");
  if (!existsSync(extracted)) {
    fail(`a DLL listada em ${installer} não pôde ser extraída`);
  }

  const bytes = readFileSync(extracted);
  const machine = peMachine(bytes);
  if (machine !== X64) {
    const found = machine === null ? "arquivo não-PE" : `0x${machine.toString(16).padStart(4, "0")}`;
    fail(`WebView2Loader.dll do instalador não é x64 (encontrado: ${found})`);
  }

  const built =
    process.env.MICAHUB_BUILT_DLL ??
    join(root, "src-tauri", "target", "release", "WebView2Loader.dll");
  if (!existsSync(built)) {
    fail(`DLL do build não encontrada em ${built}; o build Release não produziu a DLL`);
  }

  const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
  if (hash(extracted) !== hash(built)) {
    fail(`a DLL do instalador difere da DLL do build (${built})`);
  }

  console.log(`[installer] WebView2Loader.dll x64 presente em ${installer}`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
