// Copia o OMP para dentro do pacote do MicaHub.
//
// O instalador precisa ser autossuficiente: o `omp.exe` embarcado é o mesmo
// binário já instalado na máquina de build, nunca um caminho absoluto gravado
// na configuração. A origem é, nesta ordem:
//
//   1. MICAHUB_OMP_PATH (quando aponta para um .exe)
//   2. %LOCALAPPDATA%\omp\omp.exe
//   3. %ProgramFiles%\omp\omp.exe
//   4. omp.exe no PATH
//
// O destino é `src-tauri/resources/omp/omp.exe`, incluído em
// `bundle.resources` e resolvido em tempo de execução a partir do
// `resource_dir` do Tauri. Cópias idênticas são ignoradas para não repetir
// 300 MB de I/O a cada build.

import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const destination = join(root, "src-tauri", "resources", "omp", "omp.exe");

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function candidates() {
  const list = [];
  const configured = process.env.MICAHUB_OMP_PATH;
  if (configured && configured.toLowerCase().endsWith(".exe")) {
    list.push(configured);
  }
  if (process.env.LOCALAPPDATA) {
    list.push(join(process.env.LOCALAPPDATA, "omp", "omp.exe"));
  }
  if (process.env.ProgramFiles) {
    list.push(join(process.env.ProgramFiles, "omp", "omp.exe"));
  }
  for (const dir of (process.env.PATH ?? "").split(";")) {
    if (dir) list.push(join(dir, "omp.exe"));
  }
  return list;
}

if (process.platform !== "win32") {
  console.log("[omp] empacotamento do OMP é específico do Windows; ignorando.");
  process.exit(0);
}

const source = candidates().find(isFile);
if (!source) {
  console.error(
    "[omp] omp.exe não encontrado. Defina MICAHUB_OMP_PATH ou instale o OMP em %LOCALAPPDATA%\\omp.",
  );
  process.exit(1);
}

if (isFile(destination) && statSync(destination).size === statSync(source).size) {
  console.log(`[omp] já empacotado: ${destination}`);
  process.exit(0);
}

mkdirSync(dirname(destination), { recursive: true });
copyFileSync(source, destination);
console.log(`[omp] empacotado ${source} -> ${destination}`);
