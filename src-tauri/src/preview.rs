//! Instant Preview: espelho de arquivos de UM workspace de conversa.
//!
//! O agente escreve no workspace exclusivo da conversa. Este módulo copia os
//! arquivos visualizáveis desse workspace para
//! `<workspace>/.micahub/preview`, descreve o conteúdo em `manifest.json` e
//! serve a cópia por um protocolo interno (`micahub-preview`) que o WebView2
//! carrega dentro do painel — sem servidor, sem build e sem processo externo.
//!
//! Regras:
//! - o preview é de um chat, nunca do projeto inteiro: dois chats com
//!   `index.html` têm espelhos e entradas independentes;
//! - nada é copiado de fora do workspace (caminho canônico conferido);
//! - o espelho é somente leitura para a página visualizada;
//! - a sincronização é idempotente: o conteúdo só é reescrito quando a
//!   assinatura (caminho + tamanho + mtime) muda, e arquivos que deixaram de
//!   existir saem do espelho;
//! - a entrada é explícita: o agente/usuário declara o documento principal; o
//!   catálogo começa vazio e não herda páginas originais do projeto.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;

pub const EVENT_NAME: &str = "preview://event";
/// Esquema do protocolo interno. No Windows o WebView2 o expõe como
/// `http://micahub-preview.localhost/…`; nos demais sistemas,
/// `micahub-preview://localhost/…`.
pub const SCHEME: &str = "micahub-preview";
/// Diretório do espelho, relativo à raiz do workspace.
const MIRROR: &str = ".micahub/preview";
const MANIFEST: &str = "manifest.json";
/// Arquivo maior que isto não é duplicado no espelho.
const MAX_FILE_BYTES: u64 = 12 * 1024 * 1024;
/// Teto do fecho de dependências de uma página.
const MAX_FILES: usize = 400;
/// Teto de candidatos guardados no manifesto.
const MAX_CANDIDATES: usize = 200;
/// Texto lido para descobrir referências (o resto do arquivo não é parseado).
const MAX_PARSE_BYTES: u64 = 2 * 1024 * 1024;

/// Recursos que acompanham uma página (copiados quando referenciados).
const ASSET: &[&str] = &[
    "html", "htm", "css", "js", "mjs", "cjs", "json", "svg", "png", "jpg", "jpeg", "gif", "webp",
    "avif", "ico", "bmp", "woff", "woff2", "ttf", "otf", "eot", "wasm", "txt", "pdf", "mp4",
    "webm", "mp3", "wav", "ogg", "xml", "csv", "md",
];

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PreviewStatus {
    /// Há um arquivo de entrada válido no espelho.
    Ready,
    /// Nada visualizável (nenhum arquivo criado nesta conversa).
    Empty,
    /// Falha ao preparar o espelho.
    Error,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PreviewKind {
    Html,
    Pdf,
    Image,
}

/// Estado do preview de uma conversa. Os identificadores acompanham todo
/// evento para que o frontend descarte atualizações de outro chat/projeto.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewState {
    pub project_id: String,
    pub chat_id: String,
    pub workspace_id: String,
    pub status: PreviewStatus,
    pub kind: Option<PreviewKind>,
    /// URL servida pelo protocolo interno (com `?v=` para invalidar cache).
    pub url: Option<String>,
    /// Arquivo de entrada, relativo ao workspace.
    pub entry: Option<String>,
    /// Páginas HTML produzidas nesta conversa, para o seletor do painel.
    pub pages: Vec<String>,
    /// Arquivos sincronizados, relativos ao workspace.
    pub files: Vec<String>,
    /// Sobe a cada alteração real de conteúdo.
    pub revision: u64,
    /// Instante da última alteração, em milissegundos desde a época.
    pub updated_at: u64,
    pub error: Option<String>,
}

impl PreviewState {
    fn base(project_id: &str, chat_id: &str, workspace_id: &str) -> Self {
        Self {
            project_id: project_id.to_string(),
            chat_id: chat_id.to_string(),
            workspace_id: workspace_id.to_string(),
            status: PreviewStatus::Empty,
            kind: None,
            url: None,
            entry: None,
            pages: Vec::new(),
            files: Vec::new(),
            revision: 0,
            updated_at: 0,
            error: None,
        }
    }
}

/// `manifest.json` de um workspace: entrada, tipo, arquivos associados,
/// catálogo produzido nesta conversa e assinatura do conteúdo.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Manifest {
    version: u64,
    entry: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    files: Vec<String>,
    candidates: Vec<String>,
    updated_at: u64,
    /// Caminho + tamanho + mtime de cada arquivo do espelho.
    signature: String,
}

pub struct PreviewWorkspace {
    /// `None` em teste: o workspace funciona sem uma janela para emitir.
    app: Option<AppHandle>,
    /// Token da URL → raiz do workspace (lido pelo handler do protocolo).
    roots: RwLock<BTreeMap<String, PathBuf>>,
    /// Um gate por chat: sincronizações de conversas diferentes não se
    /// bloqueiam; as da mesma conversa não se intercalam.
    gates: Mutex<BTreeMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

impl PreviewWorkspace {
    pub fn new(app: AppHandle) -> Arc<Self> {
        Arc::new(Self {
            app: Some(app),
            roots: RwLock::new(BTreeMap::new()),
            gates: Mutex::new(BTreeMap::new()),
        })
    }

    #[cfg(test)]
    pub(crate) fn headless() -> Arc<Self> {
        Arc::new(Self {
            app: None,
            roots: RwLock::new(BTreeMap::new()),
            gates: Mutex::new(BTreeMap::new()),
        })
    }

    /// Estado atual da conversa, sempre sincronizado.
    #[cfg(test)]
    pub async fn state(
        self: &Arc<Self>,
        project_id: &str,
        chat_id: &str,
        workspace_id: &str,
        root: &Path,
    ) -> PreviewState {
        self.refresh(project_id, chat_id, workspace_id, root, None, None, None)
            .await
    }

    /// Re-sincroniza o preview da conversa sem mexer na entrada escolhida.
    ///
    /// `hint` registra um documento recém-produzido como candidato (vira
    /// entrada apenas quando ainda não há uma); sem ele, só o espelho e os
    /// arquivos associados são atualizados.
    pub async fn sync_chat(
        self: &Arc<Self>,
        project_id: &str,
        chat_id: &str,
        workspace_id: &str,
        root: &Path,
        hint: Option<&str>,
    ) -> PreviewState {
        let hint = hint.and_then(normalize_rel);
        self.refresh(project_id, chat_id, workspace_id, root, hint, None, None)
            .await
    }

    /// Abre usando a entrada persistida no workspace quando o manifesto do
    /// espelho ainda não existe (migração/reinício).
    pub async fn open_with_entry(
        self: &Arc<Self>,
        project_id: &str,
        chat_id: &str,
        workspace_id: &str,
        root: &Path,
        initial_entry: Option<&str>,
    ) -> PreviewState {
        self.refresh(
            project_id,
            chat_id,
            workspace_id,
            root,
            None,
            None,
            initial_entry.map(str::to_string),
        )
        .await
    }

    /// Arquivo alterado pelo agente: entra no catálogo quando é visualizável e
    /// dispara uma sincronização. Extensões que não participam de uma página
    /// (`.ts`, `.rs`…) não custam nada.
    pub async fn touch(
        self: &Arc<Self>,
        project_id: &str,
        chat_id: &str,
        workspace_id: &str,
        root: &Path,
        changed: &Path,
    ) {
        let Some(rel) = relative_to(root, changed) else {
            return;
        };
        if rel.starts_with(".micahub/") {
            return;
        }
        let ext = extension(&rel);
        if !ASSET.contains(&ext.as_str()) {
            return;
        }
        // CSS/JS/imagens de apoio disparam a sincronização, mas não entram no
        // catálogo: só documentos visualizáveis disputam a entrada.
        let hint = kind_of(&rel).map(|_| rel);
        self.refresh(project_id, chat_id, workspace_id, root, hint, None, None)
            .await;
    }

    /// Registra a entrada produzida por um turno desta conversa.
    pub async fn claim(
        self: &Arc<Self>,
        project_id: &str,
        chat_id: &str,
        workspace_id: &str,
        root: &Path,
        entry: &str,
    ) -> Result<PreviewState, String> {
        let root = canonical_dir(root)?;
        let rel = normalize_rel(entry)
            .ok_or_else(|| "Caminho de entrada inválido.".to_string())?;
        if kind_of(&rel).is_none() || !root.join(&rel).is_file() {
            return Err("O arquivo reivindicado não existe no workspace.".into());
        }
        Ok(self
            .refresh(
                project_id,
                chat_id,
                workspace_id,
                &root,
                None,
                Some(rel),
                None,
            )
            .await)
    }

    /// Entrada escolhida pelo usuário no painel.
    pub async fn set_entry(
        self: &Arc<Self>,
        project_id: &str,
        chat_id: &str,
        workspace_id: &str,
        root: &Path,
        entry: &str,
    ) -> Result<PreviewState, String> {
        self.claim(project_id, chat_id, workspace_id, root, entry)
            .await
    }

    /// Abre o arquivo do espelho no aplicativo padrão do sistema.
    pub async fn reveal(&self, root: &Path) -> Result<(), String> {
        let root = canonical_dir(root)?;
        let manifest = read_manifest(&root.join(MIRROR).join(MANIFEST));
        let entry = manifest
            .entry
            .and_then(|rel| valid_entry(&root, Some(&rel)))
            .ok_or_else(|| "Nenhum conteúdo sincronizado para abrir.".to_string())?;
        let file = resolve_request(&root, &entry)
            .ok_or_else(|| "O arquivo do preview não existe mais.".to_string())?;
        tauri_plugin_opener::open_path(&file, None::<&str>).map_err(|error| error.to_string())
    }

    async fn gate(&self, chat_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut gates = self.gates.lock().await;
        gates
            .entry(chat_id.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    /// Sincroniza o workspace e publica o resultado.
    async fn refresh(
        self: &Arc<Self>,
        project_id: &str,
        chat_id: &str,
        workspace_id: &str,
        root: &Path,
        hint: Option<String>,
        forced_entry: Option<String>,
        initial_entry: Option<String>,
    ) -> PreviewState {
        let token = token_of(&format!("{project_id}|{chat_id}"));
        let gate = self.gate(chat_id).await;
        let _gate = gate.lock().await;
        let root = root.to_path_buf();
        let token_for_sync = token.clone();
        let result = tokio::task::spawn_blocking(move || {
            if let Some(entry) = forced_entry {
                set_manifest_entry(&root, &entry)?;
            }
            sync_blocking(
                &root,
                hint.as_deref(),
                &token_for_sync,
                initial_entry.as_deref(),
            )
        })
        .await
        .unwrap_or_else(|error| Err(format!("Falha ao preparar o preview: {error}")));

        let mut state = match result {
            Ok((root, mut state)) => {
                state.project_id = project_id.to_string();
                state.chat_id = chat_id.to_string();
                state.workspace_id = workspace_id.to_string();
                if let Ok(mut roots) = self.roots.write() {
                    roots.insert(token, root);
                }
                state
            }
            Err(message) => {
                let mut state = PreviewState::base(project_id, chat_id, workspace_id);
                state.status = PreviewStatus::Error;
                state.error = Some(message);
                state
            }
        };
        if state.updated_at == 0 {
            state.updated_at = now_ms();
        }
        self.emit_state(&state);
        state
    }

    fn emit_state(&self, state: &PreviewState) {
        let Some(app) = &self.app else { return };
        if let Err(error) = app.emit(EVENT_NAME, state) {
            eprintln!("[micahub] falha ao emitir evento do preview: {error}");
        }
    }

    /// Raiz do workspace a partir do token da URL (usado pelo protocolo).
    pub fn root_of(&self, token: &str) -> Option<PathBuf> {
        self.roots.read().ok()?.get(token).cloned()
    }
}

/// Handler do protocolo interno. Lê apenas o espelho do workspace indicado
/// pelo token da URL; nada fora de `.micahub/preview` é servido.
pub fn serve(
    app: &AppHandle,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{header, Method, Response, StatusCode};

    fn text(status: StatusCode, body: &str) -> tauri::http::Response<Vec<u8>> {
        Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store")
            .body(body.as_bytes().to_vec())
            .unwrap_or_else(|_| Response::new(Vec::new()))
    }

    let method = request.method();
    if method != Method::GET && method != Method::HEAD {
        return text(StatusCode::METHOD_NOT_ALLOWED, "método não permitido");
    }

    let Some(workspace) = app.try_state::<Arc<PreviewWorkspace>>() else {
        return text(StatusCode::SERVICE_UNAVAILABLE, "preview indisponível");
    };
    // `/<token>/<caminho relativo>`
    let path = request.uri().path().trim_start_matches('/');
    let mut parts = path.splitn(2, '/');
    let token = parts.next().unwrap_or("");
    let rest = parts.next().unwrap_or("");
    let Some(root) = workspace.root_of(token) else {
        return text(StatusCode::NOT_FOUND, "workspace desconhecido");
    };
    let Some(file) = resolve_request(&root, rest) else {
        return text(StatusCode::NOT_FOUND, "arquivo não encontrado");
    };
    let Ok(bytes) = std::fs::read(&file) else {
        return text(StatusCode::NOT_FOUND, "arquivo indisponível");
    };

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type(&file))
        // O espelho muda a cada edição do agente: nada de cache.
        .header(header::CACHE_CONTROL, "no-store")
        // A página roda em sandbox de origem opaca; liberar CORS permite que
        // ela busque os próprios arquivos (`fetch('./dados.json')`).
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header("X-Content-Type-Options", "nosniff")
        .body(if method == Method::HEAD { Vec::new() } else { bytes })
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

/// Resolve o caminho de uma requisição do protocolo dentro do espelho.
///
/// Só devolve arquivos cujo caminho canônico está sob `.micahub/preview`:
/// `..`, caminhos absolutos e links simbólicos que saem do espelho são
/// recusados.
pub fn resolve_request(root: &Path, uri_path: &str) -> Option<PathBuf> {
    let mirror = std::fs::canonicalize(root.join(MIRROR)).ok()?;
    let decoded = percent_decode(uri_path);
    let rel = normalize_rel(decoded.trim_start_matches('/'))?;
    let target = std::fs::canonicalize(mirror.join(&rel)).ok()?;
    if !target.starts_with(&mirror) || !target.is_file() {
        return None;
    }
    Some(target)
}

/// Tipo de conteúdo pelo sufixo do arquivo.
pub fn content_type(path: &Path) -> &'static str {
    match extension(&path.display().to_string()).as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "xml" => "application/xml",
        "csv" => "text/csv; charset=utf-8",
        "md" | "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

// ---------------------------------------------------------------------------
// Sincronização
// ---------------------------------------------------------------------------

/// Grava a entrada escolhida/reivindicada no manifesto, sob o gate do chat.
fn set_manifest_entry(root: &Path, entry: &str) -> Result<(), String> {
    let rel = normalize_rel(entry)
        .ok_or_else(|| "Caminho de entrada inválido.".to_string())?;
    if kind_of(&rel).is_none() || !root.join(&rel).is_file() {
        return Err("O arquivo de entrada não existe no workspace.".into());
    }
    let mirror = root.join(MIRROR);
    sanitize_mirror(&mirror);
    let path = mirror.join(MANIFEST);
    let mut manifest = read_manifest(&path);
    manifest.entry = Some(rel.clone());
    if !manifest.candidates.iter().any(|item| item == &rel) {
        manifest.candidates.push(rel);
        manifest.candidates.truncate(MAX_CANDIDATES);
    }
    manifest.signature.clear();
    write_manifest(&path, &manifest)
}

/// Prepara o espelho do workspace e devolve `(raiz, estado)`.
fn sync_blocking(
    cwd: &Path,
    hint: Option<&str>,
    token: &str,
    initial_entry: Option<&str>,
) -> Result<(PathBuf, PreviewState), String> {
    let root = canonical_dir(cwd)?;
    let mirror = root.join(MIRROR);
    // O espelho é gerado; qualquer link simbólico plantado nele é removido
    // antes de ler/gravar, para não escapar do workspace.
    sanitize_mirror(&mirror);
    let manifest_path = mirror.join(MANIFEST);
    let mut manifest = read_manifest(&manifest_path);

    // Catálogo: só o que esta conversa produziu. O snapshot do projeto pode
    // conter HTML original; ele não vira entrada do preview sem um turno que
    // o altere ou uma escolha explícita.
    let mut candidates: BTreeSet<String> = manifest
        .candidates
        .iter()
        .filter_map(|raw| normalize_rel(raw))
        .filter(|rel| !rel.starts_with(".micahub/"))
        .filter(|rel| kind_of(rel).is_some())
        .filter(|rel| safe_file(&root, rel).is_some())
        .collect();

    if let Some(rel) = hint.and_then(normalize_rel) {
        if root.join(&rel).is_file() && kind_of(&rel).is_some() {
            candidates.insert(rel);
        }
    }

    let entry = manifest
        .entry
        .as_deref()
        .and_then(|rel| valid_entry(&root, Some(rel)))
        .or_else(|| initial_entry.and_then(|rel| valid_entry(&root, Some(rel))))
        .or_else(|| pick_entry(&candidates));

    let Some(entry) = entry else {
        if !candidates.is_empty() || manifest_path.exists() {
            manifest.candidates = candidates.into_iter().take(MAX_CANDIDATES).collect();
            manifest.entry = None;
            manifest.kind = None;
            manifest.files.clear();
            manifest.signature.clear();
            manifest.updated_at = now_ms();
            write_manifest(&manifest_path, &manifest)?;
        }
        let mut state = PreviewState::base("", "", "");
        state.revision = manifest.version;
        state.updated_at = manifest.updated_at;
        return Ok((root, state));
    };

    candidates.insert(entry.clone());
    let pages = html_pages(&root, &candidates);
    let prepared = prepare(&root, &entry);
    let kind = prepared.kind;
    let desired = prepared.desired;
    let skipped = prepared.skipped;
    let signature = prepared.signature;
    // Assinatura igual, mas espelho incompleto (arquivo apagado por fora):
    // recopia em vez de servir uma URL quebrada.
    let missing = desired
        .keys()
        .any(|rel| !mirror.join(rel).is_file());
    let changed = signature != manifest.signature || missing;
    let revision = if changed {
        manifest.version + 1
    } else {
        manifest.version.max(1)
    };
    let updated_at = if changed {
        now_ms()
    } else {
        manifest.updated_at
    };

    if changed {
        for (rel, source) in &desired {
            let dest = mirror.join(rel);
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|error| format!("Falha ao criar o espelho: {error}"))?;
            }
            let bytes = std::fs::read(source)
                .map_err(|error| format!("Falha ao ler {rel}: {error}"))?;
            let same = std::fs::read(&dest).map(|old| old == bytes).unwrap_or(false);
            if !same {
                std::fs::write(&dest, &bytes)
                    .map_err(|error| format!("Falha ao escrever {rel}: {error}"))?;
            }
        }
    }

    prune(&mirror, &desired);

    manifest.version = revision;
    manifest.entry = Some(entry.clone());
    if !manifest.candidates.iter().any(|item| item == &entry) {
        manifest.candidates.push(entry.clone());
        manifest.candidates.truncate(MAX_CANDIDATES);
    }
    manifest.kind = Some(match kind {
        PreviewKind::Html => "html".into(),
        PreviewKind::Pdf => "pdf".into(),
        PreviewKind::Image => "image".into(),
    });
    manifest.files = desired.keys().cloned().collect();
    manifest.candidates = candidates.into_iter().take(MAX_CANDIDATES).collect();
    manifest.updated_at = updated_at;
    manifest.signature = signature;
    write_manifest(&manifest_path, &manifest)?;

    let mut state = PreviewState::base("", "", "");
    state.status = PreviewStatus::Ready;
    state.kind = Some(kind);
    state.entry = Some(entry.clone());
    state.pages = pages;
    state.files = manifest.files.clone();
    state.revision = revision;
    state.updated_at = updated_at;
    state.url = Some(format!(
        "{}/{}/{}?v={}",
        origin(),
        token,
        encode_path(&entry),
        revision
    ));
    if !skipped.is_empty() {
        state.error = Some(format!(
            "{} arquivo(s) acima do limite de {} MB não foram copiados: {}",
            skipped.len(),
            MAX_FILE_BYTES / (1024 * 1024),
            skipped.join(", ")
        ));
    }
    Ok((root, state))
}

/// Caminho de um arquivo do workspace, canonicalizado e confirmado dentro da
/// raiz. Um link simbólico para fora do workspace não é servido nem copiado.
fn safe_file(root: &Path, rel: &str) -> Option<PathBuf> {
    let root = std::fs::canonicalize(root).ok()?;
    let path = std::fs::canonicalize(root.join(rel)).ok()?;
    if path.starts_with(&root) && path.is_file() {
        Some(path)
    } else {
        None
    }
}

fn valid_entry(root: &Path, entry: Option<&str>) -> Option<String> {
    let rel = normalize_rel(entry?)?;
    if kind_of(&rel).is_some() && safe_file(root, &rel).is_some() {
        Some(rel)
    } else {
        None
    }
}

/// Espelho de uma entrada: tipo, arquivos do fecho e assinatura.
struct Prepared {
    kind: PreviewKind,
    desired: BTreeMap<String, PathBuf>,
    skipped: Vec<String>,
    signature: String,
}

fn prepare(root: &Path, entry: &str) -> Prepared {
    let kind = kind_of(entry).expect("entrada sempre tem tipo visualizável");
    let mut desired: BTreeMap<String, PathBuf> = BTreeMap::new();
    let mut skipped: Vec<String> = Vec::new();

    match kind {
        PreviewKind::Html => collect_closure(root, entry, &mut desired, &mut skipped),
        _ => {
            let Some(source) = safe_file(root, entry) else {
                skipped.push(entry.to_string());
                return Prepared {
                    kind,
                    desired,
                    skipped,
                    signature: String::new(),
                };
            };
            if within_limit(&source) {
                desired.insert(entry.to_string(), source);
            } else {
                skipped.push(entry.to_string());
            }
        }
    }

    let signature = signature_of(entry, kind, &desired);
    Prepared {
        kind,
        desired,
        skipped,
        signature,
    }
}

/// Documento que o turno produziu, entre os arquivos criados/alterados.
///
/// A escolha é determinística e não depende de `mtime` para decidir
/// propriedade (o workspace já diz a qual conversa o arquivo pertence):
/// `index.html` na raiz, `index.html` em subpasta, outra página HTML, e por
/// fim PDF/imagem. Sem documento visualizável, `None`.
pub fn previewable_entry(files: &[crate::workspaces::TurnFile]) -> Option<String> {
    let mut best: Option<(u8, String)> = None;
    for file in files {
        let Some(kind) = kind_of(&file.rel) else {
            continue;
        };
        let rank = match kind {
            PreviewKind::Html if file.rel == "index.html" => 0,
            PreviewKind::Html if file.rel.ends_with("/index.html") => 1,
            PreviewKind::Html => 2,
            PreviewKind::Pdf => 3,
            PreviewKind::Image => 4,
        };
        // Empate no mesmo tipo: o menor caminho, para a escolha não depender
        // da ordem em que o disco devolveu os arquivos.
        let candidate = (rank, file.rel.clone());
        if best
            .as_ref()
            .is_none_or(|current| candidate < *current)
        {
            best = Some(candidate);
        }
    }
    best.map(|(_, rel)| rel)
}

/// Prioridade determinística: `index.html` na raiz; `index.html` em subpasta;
/// demais páginas em ordem de caminho. Sem HTML, PDF/imagem em ordem de
/// caminho.
fn pick_entry(candidates: &BTreeSet<String>) -> Option<String> {
    let mut pages: Vec<(u8, String)> = candidates
        .iter()
        .filter(|rel| is_html(rel))
        .map(|rel| {
            let rank = if rel == "index.html" {
                0
            } else if rel.ends_with("/index.html") {
                1
            } else {
                2
            };
            (rank, rel.clone())
        })
        .collect();
    pages.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    if let Some((_, rel)) = pages.first() {
        return Some(rel.clone());
    }

    let mut media: Vec<String> = candidates
        .iter()
        .filter(|rel| matches!(kind_of(rel), Some(PreviewKind::Pdf) | Some(PreviewKind::Image)))
        .cloned()
        .collect();
    media.sort();
    media.first().cloned()
}

fn html_pages(root: &Path, candidates: &BTreeSet<String>) -> Vec<String> {
    let mut pages: Vec<(u8, String)> = candidates
        .iter()
        .filter(|rel| is_html(rel) && safe_file(root, rel).is_some())
        .map(|rel| {
            (
                if rel == "index.html" {
                    0
                } else if rel.ends_with("/index.html") {
                    1
                } else {
                    2
                },
                rel.clone(),
            )
        })
        .collect();
    pages.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    pages.into_iter().map(|(_, rel)| rel).collect()
}

/// Fecho de dependências de uma página: HTML → CSS/JS/imagens → fontes etc.,
/// com os caminhos relativos preservados.
fn collect_closure(
    root: &Path,
    entry: &str,
    desired: &mut BTreeMap<String, PathBuf>,
    skipped: &mut Vec<String>,
) {
    let mut queue: Vec<String> = vec![entry.to_string()];
    let mut seen: BTreeSet<String> = BTreeSet::new();

    while let Some(rel) = queue.pop() {
        if !seen.insert(rel.clone()) || desired.len() >= MAX_FILES {
            continue;
        }
        let Some(source) = safe_file(root, &rel) else {
            continue;
        };
        if !within_limit(&source) {
            skipped.push(rel);
            continue;
        }
        let text = if matches!(
            extension(&rel).as_str(),
            "html" | "htm" | "css" | "js" | "mjs" | "cjs"
        ) {
            read_for_parse(&source)
        } else {
            None
        };
        desired.insert(rel.clone(), source);
        let Some(text) = text else { continue };
        for value in refs_of(&rel, &text) {
            if let Some(next) = resolve_ref(&rel, &value) {
                if !seen.contains(&next) {
                    queue.push(next);
                }
            }
        }
    }
}

fn within_limit(path: &Path) -> bool {
    std::fs::metadata(path)
        .map(|meta| meta.is_file() && meta.len() <= MAX_FILE_BYTES)
        .unwrap_or(false)
}

fn read_for_parse(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() > MAX_PARSE_BYTES {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

/// Referências locais de um arquivo, conforme o tipo.
fn refs_of(rel: &str, text: &str) -> Vec<String> {
    match extension(rel).as_str() {
        "html" | "htm" => {
            let mut refs = attr_refs(text);
            refs.extend(url_refs(text));
            refs
        }
        "css" => {
            let mut refs = url_refs(text);
            refs.extend(import_refs(text));
            refs
        }
        "js" | "mjs" | "cjs" => module_refs(text),
        _ => Vec::new(),
    }
}

/// `src="…"`, `href="…"`, `poster="…"`, `data-src="…"`.
fn attr_refs(text: &str) -> Vec<String> {
    let lower = text.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut refs = Vec::new();
    let mut index = 0;
    while let Some(found) = lower[index..].find('=') {
        let equals = index + found;
        let mut start = equals;
        while start > 0 {
            let ch = bytes[start - 1] as char;
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == ':' {
                start -= 1;
            } else {
                break;
            }
        }
        let name = &lower[start..equals];
        if matches!(name, "src" | "href" | "poster" | "data-src") {
            if let Some(value) = quoted_value(&text[equals + 1..]) {
                refs.push(value);
            }
        }
        index = equals + 1;
    }
    refs
}

/// Valor de atributo: com aspas (`src="a.css"`) ou sem (`href=a.css`).
fn quoted_value(text: &str) -> Option<String> {
    let trimmed = text.trim_start();
    let quote = trimmed.chars().next()?;
    if quote != '"' && quote != '\'' {
        let end = trimmed
            .find(|ch: char| ch.is_whitespace() || ch == '>' || ch == '<')
            .unwrap_or(trimmed.len());
        if end == 0 || end > 400 {
            return None;
        }
        return Some(trimmed[..end].to_string());
    }
    let rest = &trimmed[1..];
    let end = rest.find(quote)?;
    if end > 400 {
        return None;
    }
    Some(rest[..end].to_string())
}

/// `url(…)` em CSS e em `style` inline.
fn url_refs(text: &str) -> Vec<String> {
    let lower = text.to_ascii_lowercase();
    let mut refs = Vec::new();
    let mut index = 0;
    while let Some(found) = lower[index..].find("url(") {
        let open = index + found + 4;
        let Some(close) = lower[open..].find(')') else {
            break;
        };
        if close > 400 {
            index = open;
            continue;
        }
        let raw = text[open..open + close].trim();
        let value = raw.trim_matches(|ch| ch == '"' || ch == '\'');
        if !value.is_empty() {
            refs.push(value.to_string());
        }
        index = open + close + 1;
    }
    refs
}

/// `@import "…"` e `@import url(…)` (o `url` já é coberto por `url_refs`).
fn import_refs(text: &str) -> Vec<String> {
    let lower = text.to_ascii_lowercase();
    let mut refs = Vec::new();
    let mut index = 0;
    while let Some(found) = lower[index..].find("@import") {
        let after = index + found + "@import".len();
        let rest = text[after..].trim_start();
        if let Some(value) = quoted_value(rest) {
            refs.push(value);
        }
        index = after;
    }
    refs
}

/// `import … from "…"`, `import "…"` e `new URL("…", import.meta.url)`.
fn module_refs(text: &str) -> Vec<String> {
    let mut refs = Vec::new();
    for (keyword, offset) in [("from", 4), ("import", 6)] {
        let mut index = 0;
        while let Some(found) = text[index..].find(keyword) {
            let after = index + found + offset;
            if let Some(value) = quoted_value(&text[after..]) {
                refs.push(value);
            }
            index = after;
        }
    }
    refs
}

/// Junta um caminho relativo com `..` resolvido lexicalmente. Recusa qualquer
/// resultado que escape da raiz do workspace.
fn normalize_join(raw: &str) -> Option<String> {
    let value = raw.trim().replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for part in value.split('/') {
        match part {
            "" | "." => continue,
            ".." => {
                parts.pop()?;
            }
            _ => {
                if part.contains(':') {
                    return None;
                }
                parts.push(part);
            }
        }
    }
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("/"))
}

/// Resolve uma referência relativa contra o arquivo que a contém.
fn resolve_ref(base: &str, value: &str) -> Option<String> {
    let raw = value.trim();
    if raw.is_empty() || raw.starts_with('#') || raw.starts_with("//") {
        return None;
    }
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("data:")
        || lower.starts_with("http:")
        || lower.starts_with("https:")
        || lower.starts_with("mailto:")
        || lower.starts_with("tel:")
        || lower.starts_with("javascript:")
        || lower.starts_with("blob:")
        || lower.starts_with("about:")
    {
        return None;
    }
    let path = raw
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .replace('\\', "/");
    if path.is_empty() {
        return None;
    }
    let joined = if let Some(rooted) = path.strip_prefix('/') {
        rooted.to_string()
    } else {
        let dir = base.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("");
        if dir.is_empty() {
            path.clone()
        } else {
            format!("{dir}/{path}")
        }
    };
    let rel = normalize_join(&joined)?;
    let ext = extension(&rel);
    if !ASSET.contains(&ext.as_str()) {
        return None;
    }
    Some(rel)
}

/// Assinatura do conteúdo: caminho + tamanho + mtime de cada arquivo.
fn signature_of(
    entry: &str,
    kind: PreviewKind,
    desired: &BTreeMap<String, PathBuf>,
) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut mix = |bytes: &[u8]| {
        for byte in bytes {
            hash ^= *byte as u64;
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    mix(entry.as_bytes());
    mix(match kind {
        PreviewKind::Html => b"html",
        PreviewKind::Pdf => b"pdf",
        PreviewKind::Image => b"image",
    });
    for (rel, path) in desired {
        mix(rel.as_bytes());
        let meta = std::fs::metadata(path);
        let len = meta.as_ref().map(|meta| meta.len()).unwrap_or(0);
        mix(&len.to_le_bytes());
        let mtime = meta
            .ok()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_nanos() as u64)
            .unwrap_or(0);
        mix(&mtime.to_le_bytes());
    }
    format!("{hash:016x}")
}

/// Remove links simbólicos do espelho antes de qualquer leitura/escrita.
fn sanitize_mirror(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            let _ = std::fs::remove_file(&path);
            let _ = std::fs::remove_dir(&path);
            continue;
        }
        if meta.is_dir() {
            sanitize_mirror(&path);
        }
    }
}

/// Remove do espelho o que não pertence mais à visualização.
fn prune(mirror: &Path, desired: &BTreeMap<String, PathBuf>) {
    prune_dir(mirror, mirror, desired);
}

fn prune_dir(mirror: &Path, dir: &Path, desired: &BTreeMap<String, PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            let _ = std::fs::remove_file(&path);
            let _ = std::fs::remove_dir(&path);
            continue;
        }
        if path.is_dir() {
            prune_dir(mirror, &path, desired);
            let empty = std::fs::read_dir(&path)
                .map(|mut list| list.next().is_none())
                .unwrap_or(false);
            if empty {
                let _ = std::fs::remove_dir(&path);
            }
            continue;
        }
        let name = path.file_name().and_then(|name| name.to_str()).unwrap_or("");
        if name == MANIFEST {
            continue;
        }
        let Ok(rel) = path.strip_prefix(mirror) else {
            continue;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if !desired.contains_key(&rel) {
            let _ = std::fs::remove_file(&path);
        }
    }
}

// ---------------------------------------------------------------------------
// Manifesto e caminhos
// ---------------------------------------------------------------------------

fn read_manifest(path: &Path) -> Manifest {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<Manifest>(&text).ok())
        .unwrap_or_default()
}

fn write_manifest(path: &Path, manifest: &Manifest) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("Falha ao criar o diretório do preview: {error}"))?;
    }
    let text = serde_json::to_string_pretty(manifest)
        .map_err(|error| format!("Falha ao serializar o manifesto: {error}"))?;
    let same = std::fs::read_to_string(path)
        .map(|old| old == text)
        .unwrap_or(false);
    if same {
        return Ok(());
    }
    std::fs::write(path, text).map_err(|error| format!("Falha ao gravar o manifesto: {error}"))
}

fn canonical_dir(cwd: &Path) -> Result<PathBuf, String> {
    let root = std::fs::canonicalize(cwd)
        .map_err(|_| "Diretório do workspace indisponível.".to_string())?;
    if !root.is_dir() {
        return Err("O workspace não é um diretório.".into());
    }
    Ok(root)
}

/// Caminho relativo do arquivo dentro da raiz, em `/`, ou `None` se estiver
/// fora do workspace.
fn relative_to(root: &Path, file: &Path) -> Option<String> {
    let root = std::fs::canonicalize(root).ok()?;
    let file = std::fs::canonicalize(file).ok()?;
    let rel = file.strip_prefix(&root).ok()?;
    let rel = rel.to_string_lossy().replace('\\', "/");
    normalize_rel(&rel)
}

/// Normaliza um caminho relativo e recusa qualquer coisa que escape da raiz.
fn normalize_rel(raw: &str) -> Option<String> {
    let value = raw.trim().replace('\\', "/");
    if value.is_empty() || value.starts_with('/') {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in value.split('/') {
        match part {
            "" | "." => continue,
            ".." => return None,
            _ => {
                if part.contains(':') {
                    // `C:` e afins: caminho absoluto disfarçado.
                    return None;
                }
                parts.push(part);
            }
        }
    }
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("/"))
}

fn extension(rel: &str) -> String {
    Path::new(rel)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn is_html(rel: &str) -> bool {
    matches!(extension(rel).as_str(), "html" | "htm")
}

fn kind_of(rel: &str) -> Option<PreviewKind> {
    match extension(rel).as_str() {
        "html" | "htm" => Some(PreviewKind::Html),
        "pdf" => Some(PreviewKind::Pdf),
        "svg" | "png" | "jpg" | "jpeg" | "webp" | "gif" | "avif" => Some(PreviewKind::Image),
        _ => None,
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// Token estável da URL: FNV-1a de 64 bits de `projeto|chat`.
fn token_of(key: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

#[cfg(windows)]
fn origin() -> String {
    format!("http://{SCHEME}.localhost")
}

#[cfg(not(windows))]
fn origin() -> String {
    format!("{SCHEME}://localhost")
}

/// Percent-encoding mínimo dos segmentos do caminho.
fn encode_path(rel: &str) -> String {
    let mut out = String::with_capacity(rel.len());
    for ch in rel.chars() {
        match ch {
            ' ' => out.push_str("%20"),
            '#' => out.push_str("%23"),
            '?' => out.push_str("%3F"),
            '%' => out.push_str("%25"),
            '"' => out.push_str("%22"),
            '\'' => out.push_str("%27"),
            _ => out.push(ch),
        }
    }
    out
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).unwrap_or("");
            if let Ok(byte) = u8::from_str_radix(hex, 16) {
                out.push(byte);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "micahub-preview-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        fs::remove_dir_all(&dir).ok();
        fs::create_dir_all(&dir).expect("criar diretório temporário");
        dir
    }

    fn write(root: &Path, rel: &str, body: &str) {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, body).unwrap();
    }

    fn sync(root: &Path) -> PreviewState {
        sync_blocking(root, None, "token", None).expect("sincronizar").1
    }

    fn sync_for(root: &Path, hint: Option<&str>) -> PreviewState {
        sync_blocking(root, hint, "token", None).expect("sincronizar").1
    }

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
    }

    fn manifest(root: &Path) -> Manifest {
        read_manifest(&root.join(MIRROR).join(MANIFEST))
    }

    #[test]
    fn detecta_pagina_declarada_pelo_agente() {
        let dir = temp_dir("cria");
        write(&dir, "site/index.html", "<h1>Oi</h1><link rel=stylesheet href=\"styles.css\">");
        write(&dir, "site/styles.css", "body{background:url('img/fundo.png')}");
        write(&dir, "site/img/fundo.png", "png");

        let state = sync_for(&dir, Some("site/index.html"));
        assert_eq!(state.status, PreviewStatus::Ready);
        assert_eq!(state.kind, Some(PreviewKind::Html));
        assert_eq!(state.entry.as_deref(), Some("site/index.html"));
        assert_eq!(
            state.files,
            vec![
                "site/img/fundo.png".to_string(),
                "site/index.html".to_string(),
                "site/styles.css".to_string(),
            ]
        );
        assert!(dir.join(MIRROR).join("site/img/fundo.png").is_file());
        assert!(state.url.unwrap().ends_with("/site/index.html?v=1"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn html_original_nao_vira_preview_sem_producao_da_conversa() {
        let dir = temp_dir("original");
        // O snapshot do projeto pode ter páginas; o preview começa vazio.
        write(&dir, "index.html", "<p>original</p>");
        let state = sync(&dir);
        assert_eq!(state.status, PreviewStatus::Empty);
        assert!(state.entry.is_none());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn sincronizacao_e_idempotente() {
        let dir = temp_dir("idem");
        write(&dir, "index.html", "<p>a</p>");
        let first = sync_for(&dir, Some("index.html"));
        let first_manifest = manifest(&dir);
        let second = sync_for(&dir, Some("index.html"));
        let second_manifest = manifest(&dir);

        assert_eq!(first.revision, second.revision);
        assert_eq!(first.files, second.files);
        assert_eq!(first_manifest.signature, second_manifest.signature);
        assert_eq!(first_manifest.files, second_manifest.files);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn alteracao_de_css_incrementa_revisao_e_atualiza_espelho() {
        let dir = temp_dir("css");
        write(&dir, "index.html", "<link rel=stylesheet href=styles.css>");
        write(&dir, "styles.css", "body{color:red}");
        let first = sync_for(&dir, Some("index.html"));
        write(&dir, "styles.css", "body{color:blue} /* alterado */");
        let second = sync_for(&dir, Some("index.html"));

        assert_eq!(second.revision, first.revision + 1);
        let mirrored = fs::read_to_string(dir.join(MIRROR).join("styles.css")).unwrap();
        assert!(mirrored.contains("blue"));
        assert_ne!(first.url, second.url);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn remocao_tira_arquivo_do_manifesto_e_do_espelho() {
        let dir = temp_dir("remove");
        write(&dir, "index.html", "<link rel=stylesheet href=extra.css><p>x</p>");
        write(&dir, "extra.css", "p{color:red}");
        let first = sync_for(&dir, Some("index.html"));
        assert!(first.files.contains(&"extra.css".to_string()));

        fs::remove_file(dir.join("extra.css")).unwrap();
        let second = sync_for(&dir, Some("index.html"));
        assert!(!second.files.contains(&"extra.css".to_string()));
        assert!(!dir.join(MIRROR).join("extra.css").exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn entrada_escolhida_no_painel_vale_para_a_conversa() {
        let dir = temp_dir("explicit");
        write(&dir, "index.html", "<p>capa</p>");
        write(&dir, "docs/manual.html", "<p>manual</p>");
        let workspace = PreviewWorkspace::headless();
        let runtime = runtime();
        runtime.block_on(async {
            workspace
                .claim("proj", "chat-a", "ws-a", &dir, "index.html")
                .await
                .unwrap();
            let state = workspace
                .set_entry("proj", "chat-a", "ws-a", &dir, "docs/manual.html")
                .await
                .unwrap();
            assert_eq!(state.entry.as_deref(), Some("docs/manual.html"));
            assert!(workspace
                .set_entry("proj", "chat-a", "ws-a", &dir, "../fora.html")
                .await
                .is_err());
        });
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn pdf_e_imagem_sao_visualizaveis_sozinhos() {
        let dir = temp_dir("media");
        fs::write(dir.join("relatorio.pdf"), b"%PDF-1.4").unwrap();
        let state = sync_for(&dir, Some("relatorio.pdf"));
        assert_eq!(state.kind, Some(PreviewKind::Pdf));
        assert_eq!(state.files, vec!["relatorio.pdf".to_string()]);

        let dir2 = temp_dir("imagem");
        fs::write(dir2.join("grafico.png"), b"png").unwrap();
        let state = sync_for(&dir2, Some("grafico.png"));
        assert_eq!(state.kind, Some(PreviewKind::Image));
        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&dir2).ok();
    }

    #[test]
    fn cada_chat_tem_espelho_e_entrada_proprios() {
        let dir_a = temp_dir("chat-a");
        let dir_b = temp_dir("chat-b");
        write(&dir_a, "index.html", "<p>landing</p>");
        write(&dir_b, "index.html", "<p>contato</p>");

        let preview = PreviewWorkspace::headless();
        let rt = runtime();
        let (a, b) = rt.block_on(async {
            let a = preview
                .claim("proj", "chat-a", "ws-a", &dir_a, "index.html")
                .await
                .unwrap();
            let b = preview
                .claim("proj", "chat-b", "ws-b", &dir_b, "index.html")
                .await
                .unwrap();
            (a, b)
        });

        assert_eq!(a.chat_id, "chat-a");
        assert_eq!(b.chat_id, "chat-b");
        assert_ne!(a.url, b.url);
        assert_eq!(fs::read_to_string(dir_a.join(MIRROR).join("index.html")).unwrap(), "<p>landing</p>");
        assert_eq!(fs::read_to_string(dir_b.join(MIRROR).join("index.html")).unwrap(), "<p>contato</p>");
        fs::remove_dir_all(&dir_a).ok();
        fs::remove_dir_all(&dir_b).ok();
    }

    #[test]
    fn alteracao_em_a_nao_atualiza_b() {
        let dir_a = temp_dir("iso-a");
        let dir_b = temp_dir("iso-b");
        write(&dir_a, "index.html", "<p>a</p>");
        write(&dir_b, "index.html", "<p>b</p>");
        let preview = PreviewWorkspace::headless();
        let rt = runtime();
        let (before_a, before_b, after_a) = rt.block_on(async {
            let a = preview
                .claim("proj", "chat-a", "ws-a", &dir_a, "index.html")
                .await
                .unwrap();
            let b = preview
                .claim("proj", "chat-b", "ws-b", &dir_b, "index.html")
                .await
                .unwrap();
            write(&dir_a, "index.html", "<p>a v2</p>");
            let a2 = preview
                .claim("proj", "chat-a", "ws-a", &dir_a, "index.html")
                .await
                .unwrap();
            (a, b, a2)
        });
        assert!(after_a.revision > before_a.revision);
        // B não foi sincronizado de novo: a revisão dele não se move.
        assert_eq!(before_b.revision, 1);
        assert_eq!(
            fs::read_to_string(dir_b.join(MIRROR).join("index.html")).unwrap(),
            "<p>b</p>"
        );
        fs::remove_dir_all(&dir_a).ok();
        fs::remove_dir_all(&dir_b).ok();
    }

    #[test]
    fn arquivo_novo_nao_rouba_a_entrada_de_um_turno_anterior() {
        let dir = temp_dir("hint-keep");
        write(&dir, "index.html", "<p>capa</p>");
        let workspace = PreviewWorkspace::headless();
        let rt = runtime();
        rt.block_on(async {
            let first = workspace
                .claim("proj", "chat-a", "ws-a", &dir, "index.html")
                .await
                .unwrap();
            assert_eq!(first.entry.as_deref(), Some("index.html"));

            // Um PDF criado no meio do turno entra no espelho e fica
            // disponível no seletor, mas a entrada continua a mesma.
            write(&dir, "atestado.pdf", "%PDF-1.4");
            let state = workspace
                .sync_chat("proj", "chat-a", "ws-a", &dir, Some("atestado.pdf"))
                .await;
            assert_eq!(state.entry.as_deref(), Some("index.html"));
            // O documento fica no catálogo (para o seletor/cartão), sem ser
            // copiado para o espelho da página atual.
            assert!(manifest(&dir)
                .candidates
                .iter()
                .any(|item| item == "atestado.pdf"));
        });
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn primeiro_documento_do_chat_vira_entrada_sem_reiniciar() {
        let dir = temp_dir("hint-first");
        write(&dir, "notas.md", "# notas");
        let workspace = PreviewWorkspace::headless();
        let rt = runtime();
        rt.block_on(async {
            // Conversa sem documento visualizável: o preview começa vazio.
            let empty = workspace
                .sync_chat("proj", "chat-a", "ws-a", &dir, None)
                .await;
            assert_eq!(empty.status, PreviewStatus::Empty);

            // O comando de shell cria o PDF; a sincronização do turno o torna
            // a entrada sem esperar o fim do turno nem um reload manual.
            write(&dir, "atestado.pdf", "%PDF-1.4");
            let state = workspace
                .sync_chat("proj", "chat-a", "ws-a", &dir, Some("atestado.pdf"))
                .await;
            assert_eq!(state.status, PreviewStatus::Ready);
            assert_eq!(state.entry.as_deref(), Some("atestado.pdf"));
            assert_eq!(state.kind, Some(PreviewKind::Pdf));
            assert!(state.url.is_some());
        });
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn duas_sincronizacoes_concorrentes_mantem_uma_versao() {
        let dir = temp_dir("concorrente");
        write(&dir, "index.html", "<p>x</p>");
        let workspace = PreviewWorkspace::headless();
        let runtime = runtime();
        let (a, b) = runtime.block_on(async {
            workspace
                .claim("proj", "chat-a", "ws-a", &dir, "index.html")
                .await
                .unwrap();
            let a = workspace
                .open_with_entry("proj", "chat-a", "ws-a", &dir, None)
                .await;
            let b = workspace
                .open_with_entry("proj", "chat-a", "ws-a", &dir, None)
                .await;
            (a, b)
        });
        assert_eq!(a.revision, b.revision);
        assert_eq!(a.url, b.url);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn entrada_persistida_no_workspace_restaura_manifesto_ausente() {
        let dir = temp_dir("restore-entry");
        write(&dir, "index.html", "<p>legado</p>");
        // Nenhum manifesto no espelho: a entrada vem do workspace.json.
        let workspace = PreviewWorkspace::headless();
        let state = runtime().block_on(workspace.open_with_entry(
            "proj",
            "chat-a",
            "ws-a",
            &dir,
            Some("index.html"),
        ));
        assert_eq!(state.status, PreviewStatus::Ready);
        assert_eq!(state.entry.as_deref(), Some("index.html"));
        assert!(dir.join(MIRROR).join("index.html").is_file());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn estado_sobrevive_a_reabertura_do_aplicativo() {
        let dir = temp_dir("persist");
        write(&dir, "site/index.html", "<p>x</p>");
        sync_blocking(&dir, Some("site/index.html"), "token", None).unwrap();
        let runtime = runtime();
        runtime
            .block_on(
                PreviewWorkspace::headless().claim("proj", "chat-a", "ws-a", &dir, "site/index.html"),
            )
            .unwrap();

        let workspace = PreviewWorkspace::headless();
        let state = runtime.block_on(workspace.state("proj", "chat-a", "ws-a", &dir));
        assert_eq!(state.status, PreviewStatus::Ready);
        assert_eq!(state.entry.as_deref(), Some("site/index.html"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn escolha_do_documento_produzido_e_deterministica() {
        use crate::workspaces::TurnFile;
        let file = |rel: &str| TurnFile {
            path: format!("C:/ws/{rel}"),
            rel: rel.to_string(),
            op: "create".into(),
            size: 1,
        };

        // `index.html` vence qualquer outra página; sem ele, a menor página.
        assert_eq!(
            previewable_entry(&[file("b.html"), file("index.html")]).as_deref(),
            Some("index.html")
        );
        assert_eq!(
            previewable_entry(&[file("site/index.html"), file("a.html")]).as_deref(),
            Some("site/index.html")
        );
        assert_eq!(
            previewable_entry(&[file("b.html"), file("a.html")]).as_deref(),
            Some("a.html")
        );
        // Sem HTML, PDF e imagem são visualizáveis (a ordem é a do caminho).
        assert_eq!(
            previewable_entry(&[file("grafico.png"), file("atestado.pdf")]).as_deref(),
            Some("atestado.pdf")
        );
        // Arquivo que não é visualizável não vira entrada.
        assert!(previewable_entry(&[file("notas.md"), file("app.js")]).is_none());
        assert!(previewable_entry(&[]).is_none());
    }

    #[test]
    fn projeto_com_bundler_nao_usa_index_como_entrada() {
        let dir = temp_dir("bundler");
        write(&dir, "package.json", "{\"scripts\":{\"dev\":\"vite\"}}");
        write(&dir, "index.html", "<script type=module src=/src/main.ts></script>");
        let state = sync(&dir);
        assert_eq!(state.status, PreviewStatus::Empty);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn traversal_e_absoluto_sao_recusados() {
        assert!(normalize_rel("../fora.html").is_none());
        assert!(normalize_rel("a/../../fora.html").is_none());
        assert!(normalize_rel("C:/Windows/win.ini").is_none());
        assert!(normalize_rel("/etc/passwd").is_none());
        assert_eq!(normalize_rel("./a/./b.html").as_deref(), Some("a/b.html"));

        let dir = temp_dir("traversal");
        write(&dir, "index.html", "<p>x</p>");
        sync_for(&dir, Some("index.html"));
        assert!(resolve_request(&dir, "/../Cargo.toml").is_none());
        assert!(resolve_request(&dir, "/%2e%2e/Cargo.toml").is_none());
        assert!(resolve_request(&dir, "/index.html").is_some());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn referencias_externas_e_ancoras_sao_ignoradas() {
        assert!(resolve_ref("index.html", "https://exemplo.com/a.css").is_none());
        assert!(resolve_ref("index.html", "//cdn/a.js").is_none());
        assert!(resolve_ref("index.html", "#topo").is_none());
        assert!(resolve_ref("index.html", "data:image/png;base64,AA").is_none());
        assert_eq!(
            resolve_ref("site/index.html", "assets/a.css").as_deref(),
            Some("site/assets/a.css")
        );
        assert_eq!(
            resolve_ref("site/index.html", "../logo.png").as_deref(),
            Some("logo.png")
        );
        assert!(resolve_ref("index.html", "../../fora.css").is_none());
    }

    #[test]
    fn fecho_nao_copia_arquivo_grande() {
        let dir = temp_dir("grande");
        write(&dir, "index.html", "<img src=grande.png>");
        let big = vec![0u8; (MAX_FILE_BYTES + 1) as usize];
        fs::write(dir.join("grande.png"), big).unwrap();
        let state = sync_for(&dir, Some("index.html"));
        assert!(!state.files.contains(&"grande.png".to_string()));
        assert!(state.error.unwrap().contains("grande.png"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn touch_registra_arquivo_criado_pelo_agente() {
        let dir = temp_dir("touch");
        write(&dir, "src/main.ts", "console.log(1)");
        let workspace = PreviewWorkspace::headless();
        let runtime = runtime();
        runtime.block_on(async {
            let empty = workspace.state("proj", "chat-a", "ws-a", &dir).await;
            assert_eq!(empty.status, PreviewStatus::Empty);

            write(&dir, "pagina.html", "<p>nova</p>");
            workspace
                .touch("proj", "chat-a", "ws-a", &dir, &dir.join("pagina.html"))
                .await;
            let ready = workspace.state("proj", "chat-a", "ws-a", &dir).await;
            assert_eq!(ready.status, PreviewStatus::Ready);
            assert_eq!(ready.entry.as_deref(), Some("pagina.html"));

            workspace
                .touch("proj", "chat-a", "ws-a", &dir, &dir.join("src/main.ts"))
                .await;
            assert_eq!(
                workspace.state("proj", "chat-a", "ws-a", &dir).await.revision,
                ready.revision
            );
        });
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn tipo_de_conteudo_por_extensao() {
        assert_eq!(content_type(Path::new("a.html")), "text/html; charset=utf-8");
        assert_eq!(content_type(Path::new("a.css")), "text/css; charset=utf-8");
        assert_eq!(content_type(Path::new("a.svg")), "image/svg+xml");
        assert_eq!(
            content_type(Path::new("a.bin")),
            "application/octet-stream"
        );
    }
}
