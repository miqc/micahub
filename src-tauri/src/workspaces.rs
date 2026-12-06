//! Workspaces por conversa.
//!
//! Cada conversa do MicaHub vive em um diretório de trabalho próprio:
//!
//! ```text
//! <projeto>/.micahub/workspaces/<chatId>/workspace/
//! <projeto>/.micahub/workspaces/<chatId>/workspace.json
//! <projeto>/.micahub/workspaces/index.json
//! ```
//!
//! O OMP recebe esse diretório como `cwd`. Duas conversas nunca compartilham o
//! mesmo diretório: o que uma escreve não aparece na outra. Na criação do chat,
//! os arquivos originais do projeto são copiados para o workspace (snapshot),
//! com limites e exclusões para não duplicar dependências/build. A cópia é
//! explícita e independente; o projeto original nunca é alterado pelo agente.
//!
//! O índice é a fonte persistente da associação projeto → chat → workspace.
//! Ele é gravado de forma atômica e reconstruído a partir dos `workspace.json`
//! se o arquivo de índice sumir. Conversas antigas (sessões do OMP que rodavam
//! na raiz do projeto) são adotadas uma única vez: o workspace é criado e o
//! cabeçalho da sessão passa a apontar para ele, sem inventar associações
//! ambíguas.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex;

use crate::omp::sessions;

/// Versão do índice de workspaces.
const INDEX_VERSION: u32 = 1;
/// Diretório dos workspaces, relativo à raiz do projeto.
const WORKSPACES: &str = ".micahub/workspaces";
const INDEX: &str = "index.json";
const WORKSPACE_FILE: &str = "workspace.json";
/// Espelho antigo do preview (formato anterior à arquitetura por chat).
const LEGACY_PREVIEW: &str = ".micahub/preview";

/// Limites do snapshot inicial. Projetos maiores não são duplicados por
/// inteiro: o que passar do teto fica de fora e o chat é marcado como truncado.
const MAX_SNAPSHOT_FILES: usize = 20_000;
const MAX_SNAPSHOT_BYTES: u64 = 256 * 1024 * 1024;
const MAX_SNAPSHOT_FILE_BYTES: u64 = 32 * 1024 * 1024;

/// Diretórios que nunca entram no snapshot: dependências, build, VCS e caches.
const SKIP_DIRS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    ".micahub",
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    "vendor",
    "coverage",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".turbo",
    ".cache",
];

/// Extensões de material privado: chaves e certificados nunca entram no
/// snapshot nem no diff de um turno.
const SKIP_FILE_SUFFIXES: &[&str] = &[
    ".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".ppk",
];

/// Nomes de arquivos de credencial.
const SKIP_FILE_NAMES: &[&str] = &[
    ".netrc",
    ".pgpass",
    ".npmrc",
    ".git-credentials",
    "id_rsa",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
    "credentials",
    "credentials.json",
];

/// Segredo do projeto: `.env` e variantes, chaves privadas e credenciais.
///
/// O workspace fica dentro do projeto (`.micahub/workspaces/...`), então copiar
/// um `.env` para lá o exporia a um `git add` do projeto. O agente trabalha sem
/// eles; quando o projeto precisa de uma variável, ela é declarada no código.
fn is_secret_file(name: &str) -> bool {
    let name = name.to_lowercase();
    if name.starts_with(".env") {
        return true;
    }
    SKIP_FILE_NAMES.contains(&name.as_str())
        || SKIP_FILE_SUFFIXES
            .iter()
            .any(|suffix| name.ends_with(suffix))
}

/// Registro persistente de uma conversa.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRecord {
    pub chat_id: String,
    pub workspace_id: String,
    /// Nome do diretório dentro de `.micahub/workspaces` (nunca um caminho).
    pub dir: String,
    #[serde(default)]
    pub session_file: Option<String>,
    /// Documento de entrada do Preview, relativo ao workspace.
    #[serde(default)]
    pub entry: Option<String>,
    #[serde(default)]
    pub preview_dismissed: bool,
    pub created_at: u64,
    pub updated_at: u64,
    /// Caminho da sessão antiga que originou este workspace (migração).
    #[serde(default)]
    pub migrated_from: Option<String>,
    /// O snapshot inicial não copiou tudo (limite de tamanho/arquivos).
    #[serde(default)]
    pub truncated: bool,
}

/// Visão da conversa para a interface, com os caminhos já resolvidos.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatView {
    pub project_id: String,
    pub chat_id: String,
    pub workspace_id: String,
    pub project_path: String,
    pub workspace_path: String,
    pub session_file: Option<String>,
    pub entry: Option<String>,
    pub preview_dismissed: bool,
    pub created_at: u64,
    pub updated_at: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatLaunch {
    pub chat: Option<ChatView>,
    pub launch: crate::omp::process::Launch,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Index {
    version: u32,
    active_chat: Option<String>,
    legacy_migrated: bool,
    chats: Vec<ChatRecord>,
}

impl Index {
    fn sanitize(mut self) -> Self {
        self.version = INDEX_VERSION;
        let mut seen = Vec::new();
        self.chats.retain(|chat| {
            if chat.chat_id.is_empty() || seen.contains(&chat.chat_id) {
                return false;
            }
            if !safe_dir(&chat.dir) {
                return false;
            }
            seen.push(chat.chat_id.clone());
            true
        });
        if let Some(active) = &self.active_chat {
            if !self.chats.iter().any(|chat| &chat.chat_id == active) {
                self.active_chat = None;
            }
        }
        self
    }

    fn find(&self, chat_id: &str) -> Option<&ChatRecord> {
        self.chats.iter().find(|chat| chat.chat_id == chat_id)
    }

    fn find_mut(&mut self, chat_id: &str) -> Option<&mut ChatRecord> {
        self.chats.iter_mut().find(|chat| chat.chat_id == chat_id)
    }

    fn find_session(&self, session: &str) -> Option<&ChatRecord> {
        let key = crate::projects::normalize(session);
        self.chats.iter().find(|chat| {
            chat.session_file
                .as_deref()
                .map(crate::projects::normalize)
                .as_deref()
                == Some(key.as_str())
        })
    }
}

struct ProjectState {
    root: PathBuf,
    key: String,
    index: Index,
}

impl ProjectState {
    fn load(root: PathBuf) -> Result<Self, String> {
        // `.micahub` é o contêiner dos workspaces; ele não pode ser um link
        // para fora do projeto.
        let micahub = root.join(".micahub");
        fs::create_dir_all(&micahub)
            .map_err(|error| format!("Falha ao criar .micahub: {error}"))?;
        let project_root = fs::canonicalize(&root)
            .map_err(|error| format!("Falha ao abrir o projeto: {error}"))?;
        let micahub_root = fs::canonicalize(&micahub)
            .map_err(|error| format!("Falha ao abrir .micahub: {error}"))?;
        if !micahub_root.starts_with(&project_root) {
            return Err("A pasta .micahub aponta para fora do projeto.".into());
        }
        let key = crate::projects::normalize(&root.display().to_string());
        let path = root.join(WORKSPACES).join(INDEX);
        let index = fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<Index>(&raw).ok())
            .unwrap_or_default()
            .sanitize();

        let mut state = Self { root, key, index };
        state.recover();
        state.migrate_legacy();
        // Projeto somente leitura ainda pode ter o histórico listado; a falha
        // ao gravar o índice não pode derrubar a abertura do projeto.
        let _ = state.persist();
        Ok(state)
    }

    fn workspaces_root(&self) -> PathBuf {
        self.root.join(WORKSPACES)
    }

    /// Reconstrói o índice a partir dos `workspace.json` quando o índice sumiu
    /// ou está atrasado. Nada é apagado.
    fn recover(&mut self) {
        let dir = self.workspaces_root();
        let Ok(entries) = fs::read_dir(&dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if !safe_dir(name) {
                continue;
            }
            let meta = path.join(WORKSPACE_FILE);
            let Ok(raw) = fs::read_to_string(&meta) else {
                continue;
            };
            let Ok(record) = serde_json::from_str::<ChatRecord>(&raw) else {
                continue;
            };
            if record.chat_id.is_empty()
                || record.dir != name
                || self.index.find(&record.chat_id).is_some()
            {
                continue;
            }
            self.index.chats.push(record);
        }
    }

    /// Migra o formato anterior (`.micahub/preview/manifest.json`), que
    /// associava sessões a entradas sem workspace próprio.
    fn migrate_legacy(&mut self) {
        if self.index.legacy_migrated {
            return;
        }
        let legacy_dir = self.root.join(LEGACY_PREVIEW);
        let manifest_path = legacy_dir.join("manifest.json");
        if !manifest_path.is_file() {
            self.index.legacy_migrated = true;
            return;
        }
        let manifest: Value = fs::read_to_string(&manifest_path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or(Value::Null);
        let sessions_map = manifest.get("sessions").and_then(Value::as_object);
        let mut ok = true;
        if let Some(map) = sessions_map {
            for (session, entry) in map {
                let entry = entry.as_str().map(str::to_owned);
                match self.adopt(session, entry.as_deref()) {
                    Ok(_) => {}
                    Err(error) => {
                        eprintln!("[micahub] migração do preview: {error}");
                        ok = false;
                    }
                }
            }
        }
        if ok {
            // O espelho antigo é gerado; depois de migrado não é mais lido.
            let _ = fs::remove_dir_all(&legacy_dir);
            self.index.legacy_migrated = true;
        }
    }

    /// Cria o workspace de uma conversa nova. `chat_id` determinístico é usado
    /// pela migração; conversas novas recebem um id aleatório estável.
    fn create_chat(
        &mut self,
        chat_id: Option<String>,
        session_file: Option<&str>,
        entry: Option<&str>,
        migrated_from: Option<&str>,
        patch_session: bool,
    ) -> Result<ChatRecord, String> {
        let chat_id = match chat_id {
            Some(id) if !id.is_empty() => id,
            _ => new_chat_id(),
        };
        let chat_id = self.unique_chat_id(chat_id);
        let dir = chat_id.clone();
        let base = self.workspaces_root().join(&dir);
        // Diretório órfão de uma criação interrompida: o snapshot é gerado e
        // pode ser refeito. Um workspace já registrado nunca cai aqui (o id
        // seria único ou a sessão já estaria associada).
        if base.exists() && !base.join(WORKSPACE_FILE).exists() {
            let _ = fs::remove_dir_all(&base);
        }
        let workspace = base.join("workspace");
        fs::create_dir_all(&workspace)
            .map_err(|error| format!("Falha ao criar o workspace do chat: {error}"))?;
        // O diretório precisa continuar sob `.micahub` mesmo se algo no disco
        // tiver sido trocado por um link simbólico.
        let workspace = ensure_within(&self.root, &workspace)?;
        let workspace_path = sessions::plain_path(&workspace);
        if patch_session {
            let session = session_file
                .ok_or_else(|| "Sessão ausente para migração.".to_string())?;
            if let Err(error) = patch_session_cwd(Path::new(session), &workspace_path) {
                let _ = fs::remove_dir_all(&base);
                return Err(error);
            }
        }

        let snapshot = snapshot_project(&self.root, &workspace);
        let entry = entry.and_then(|rel| valid_entry(&workspace, rel));
        let now = now_ms();
        let record = ChatRecord {
            workspace_id: format!("ws-{chat_id}"),
            chat_id,
            dir,
            session_file: session_file.map(str::to_owned),
            entry,
            preview_dismissed: false,
            created_at: now,
            updated_at: now,
            migrated_from: migrated_from.map(str::to_owned),
            truncated: snapshot.truncated,
        };
        write_workspace(&base, &record)?;
        self.index.chats.push(record.clone());
        self.index.active_chat = Some(record.chat_id.clone());
        self.persist()?;
        Ok(record)
    }

    fn unique_chat_id(&self, base: String) -> String {
        if self.index.find(&base).is_none() {
            return base;
        }
        let mut n = 2u64;
        loop {
            let candidate = format!("{base}-{n}");
            if self.index.find(&candidate).is_none() {
                return candidate;
            }
            n += 1;
        }
    }

    /// Adota uma sessão existente, criando o workspace dela uma única vez.
    fn adopt(&mut self, session: &str, entry: Option<&str>) -> Result<ChatRecord, String> {
        recover_session_backup(Path::new(session));
        let allowed = sessions::ensure_allowed(Path::new(session))?;
        let plain = sessions::plain_path(&allowed);
        if let Some(record) = self.index.find_session(&plain) {
            self.ensure_session_cwd(&record.clone())?;
            return Ok(record.clone());
        }
        // Continuação do OMP: o arquivo mudou, mas o `cwd` já é o workspace de
        // uma conversa existente. Vincular em vez de criar outra conversa.
        if let Some(header) = session_cwd(&allowed) {
            let key = crate::projects::normalize(&header);
            if let Some(mut record) = self
                .index
                .chats
                .iter()
                .find(|chat| {
                    self.workspace_path(chat)
                        .map(|path| {
                            crate::projects::normalize(&path.display().to_string()) == key
                        })
                        .unwrap_or(false)
                })
                .cloned()
            {
                record.session_file = Some(plain);
                record.updated_at = now_ms();
                self.index.active_chat = Some(record.chat_id.clone());
                self.save_record(&record)?;
                return Ok(record);
            }
        }
        let chat_id = stable_chat_id(&plain);
        let record = self.create_chat(
            Some(chat_id),
            Some(&plain),
            entry,
            Some(&plain),
            true,
        )?;
        Ok(record)
    }

    fn ensure_session_cwd(&self, record: &ChatRecord) -> Result<(), String> {
        let Some(session) = &record.session_file else {
            return Ok(());
        };
        let session = sessions::ensure_allowed(Path::new(session))?;
        let workspace = self.workspace_path(record)?;
        patch_session_cwd(&session, &sessions::plain_path(&workspace))
    }

    fn workspace_path(&self, record: &ChatRecord) -> Result<PathBuf, String> {
        if !safe_dir(&record.dir) {
            return Err("Workspace inválido.".into());
        }
        let root = self.workspaces_root();
        let path = root.join(&record.dir).join("workspace");
        if !path.is_dir() {
            return Err("O workspace desta conversa não existe mais.".into());
        }
        ensure_within(&self.root, &path)
    }

    fn view(&self, record: &ChatRecord) -> Result<ChatView, String> {
        Ok(ChatView {
            project_id: self.key.clone(),
            chat_id: record.chat_id.clone(),
            workspace_id: record.workspace_id.clone(),
            project_path: sessions::plain_path(&self.root),
            workspace_path: sessions::plain_path(&self.workspace_path(record)?),
            session_file: record.session_file.clone(),
            entry: record.entry.clone(),
            preview_dismissed: record.preview_dismissed,
            created_at: record.created_at,
            updated_at: record.updated_at,
            truncated: record.truncated,
        })
    }

    fn persist(&self) -> Result<(), String> {
        let path = self.workspaces_root().join(INDEX);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Falha ao criar a pasta de workspaces: {error}"))?;
        }
        let json = serde_json::to_string_pretty(&self.index)
            .map_err(|error| format!("Falha ao serializar os workspaces: {error}"))?;
        let temp = path.with_extension("json.tmp");
        fs::write(&temp, json)
            .map_err(|error| format!("Falha ao gravar os workspaces: {error}"))?;
        fs::rename(&temp, &path)
            .map_err(|error| format!("Falha ao concluir a gravação dos workspaces: {error}"))
    }

    fn save_record(&mut self, record: &ChatRecord) -> Result<(), String> {
        if let Some(slot) = self.index.find_mut(&record.chat_id) {
            *slot = record.clone();
        }
        write_workspace(&self.workspaces_root().join(&record.dir), record)?;
        self.persist()
    }
}

/// Gerencia os workspaces de todos os projetos abertos nesta execução.
pub struct WorkspaceManager {
    projects: std::sync::Mutex<HashMap<String, Arc<Mutex<ProjectState>>>>,
}

impl Default for WorkspaceManager {
    fn default() -> Self {
        Self::new()
    }
}

impl WorkspaceManager {
    pub fn new() -> Self {
        Self {
            projects: std::sync::Mutex::new(HashMap::new()),
        }
    }

    async fn project(&self, project_root: &Path) -> Result<Arc<Mutex<ProjectState>>, String> {
        let root = fs::canonicalize(project_root)
            .map_err(|_| "Diretório do projeto indisponível.".to_string())?;
        if !root.is_dir() {
            return Err("O projeto não é um diretório.".into());
        }
        let key = crate::projects::normalize(&root.display().to_string());
        // A carga/migração é serializada pelo mapa: duas chamadas simultâneas
        // (histórico + conversa ativa) não podem migrar o mesmo projeto em
        // paralelo e disputar os mesmos diretórios.
        let mut projects = self
            .projects
            .lock()
            .map_err(|_| "Workspaces indisponíveis.".to_string())?;
        if let Some(state) = projects.get(&key) {
            return Ok(Arc::clone(state));
        }
        let state = Arc::new(Mutex::new(ProjectState::load(root)?));
        projects.insert(key, Arc::clone(&state));
        Ok(state)
    }

    /// Cria uma conversa e o workspace dela (snapshot dos arquivos originais).
    pub async fn create_chat(&self, project_root: &Path) -> Result<ChatView, String> {
        let state = self.project(project_root).await?;
        let mut guard = state.lock().await;
        let record = guard.create_chat(None, None, None, None, false)?;
        guard.view(&record)
    }

    /// Conversa ativa persistida do projeto (a que foi aberta por último).
    pub async fn active_chat(&self, project_root: &Path) -> Result<Option<ChatView>, String> {
        let state = self.project(project_root).await?;
        let guard = state.lock().await;
        let Some(id) = guard.index.active_chat.clone() else {
            return Ok(None);
        };
        let Some(record) = guard.index.find(&id).cloned() else {
            return Ok(None);
        };
        Ok(Some(guard.view(&record)?))
    }

    pub async fn chat(&self, project_root: &Path, chat_id: &str) -> Result<ChatView, String> {
        let state = self.project(project_root).await?;
        let guard = state.lock().await;
        let record = guard
            .index
            .find(chat_id)
            .cloned()
            .ok_or_else(|| "Conversa não encontrada neste projeto.".to_string())?;
        guard.view(&record)
    }

    /// Associa uma sessão a uma conversa existente e move o `cwd` da sessão
    /// para o workspace dela (sessão legada aberta com `chatId` conhecido).
    pub async fn bind_session(
        &self,
        project_root: &Path,
        chat_id: &str,
        session: &Path,
    ) -> Result<ChatView, String> {
        let state = self.project(project_root).await?;
        let mut guard = state.lock().await;
        let mut record = guard
            .index
            .find(chat_id)
            .cloned()
            .ok_or_else(|| "Conversa não encontrada neste projeto.".to_string())?;
        let session = sessions::ensure_allowed(session)?;
        let workspace = guard.workspace_path(&record)?;
        patch_session_cwd(&session, &sessions::plain_path(&workspace))?;
        record.session_file = Some(sessions::plain_path(&session));
        record.updated_at = now_ms();
        guard.index.active_chat = Some(chat_id.to_string());
        guard.save_record(&record)?;
        guard.view(&record)
    }

    /// Marca a conversa como a ativa do projeto.
    pub async fn activate_chat(
        &self,
        project_root: &Path,
        chat_id: &str,
    ) -> Result<ChatView, String> {
        let state = self.project(project_root).await?;
        let mut guard = state.lock().await;
        let record = guard
            .index
            .find(chat_id)
            .cloned()
            .ok_or_else(|| "Conversa não encontrada neste projeto.".to_string())?;
        guard.index.active_chat = Some(chat_id.to_string());
        guard.persist()?;
        guard.view(&record)
    }

    /// Associa o arquivo de sessão do OMP à conversa e a torna a ativa.
    pub async fn set_session(
        &self,
        project_root: &Path,
        chat_id: &str,
        session: &str,
    ) -> Result<ChatView, String> {
        let state = self.project(project_root).await?;
        let mut guard = state.lock().await;
        let mut record = guard
            .index
            .find(chat_id)
            .cloned()
            .ok_or_else(|| "Conversa não encontrada neste projeto.".to_string())?;
        let session = sessions::ensure_allowed(Path::new(session))?;
        record.session_file = Some(sessions::plain_path(&session));
        record.updated_at = now_ms();
        guard.index.active_chat = Some(chat_id.to_string());
        guard.save_record(&record)?;
        guard.view(&record)
    }

    pub async fn set_entry(
        &self,
        project_root: &Path,
        chat_id: &str,
        entry: Option<&str>,
    ) -> Result<ChatView, String> {
        let state = self.project(project_root).await?;
        let mut guard = state.lock().await;
        let mut record = guard
            .index
            .find(chat_id)
            .cloned()
            .ok_or_else(|| "Conversa não encontrada neste projeto.".to_string())?;
        let workspace = guard.workspace_path(&record)?;
        record.entry = match entry {
            Some(rel) => Some(
                valid_entry(&workspace, rel)
                    .ok_or_else(|| "O arquivo escolhido não existe no workspace.".to_string())?,
            ),
            None => None,
        };
        record.updated_at = now_ms();
        guard.save_record(&record)?;
        guard.view(&record)
    }

    pub async fn set_preview_dismissed(
        &self,
        project_root: &Path,
        chat_id: &str,
        dismissed: bool,
    ) -> Result<ChatView, String> {
        let state = self.project(project_root).await?;
        let mut guard = state.lock().await;
        let mut record = guard
            .index
            .find(chat_id)
            .cloned()
            .ok_or_else(|| "Conversa não encontrada neste projeto.".to_string())?;
        record.preview_dismissed = dismissed;
        record.updated_at = now_ms();
        guard.save_record(&record)?;
        guard.view(&record)
    }

    /// Adota uma sessão antiga que ainda apontava para a raiz do projeto.
    pub async fn adopt_session(
        &self,
        project_root: &Path,
        session: &Path,
    ) -> Result<ChatView, String> {
        let state = self.project(project_root).await?;
        let mut guard = state.lock().await;
        let plain = sessions::plain_path(&session.to_path_buf());
        let record = guard.adopt(&plain, None)?;
        guard.view(&record)
    }

    /// Raízes de sessão do projeto: a raiz original (legado) e cada workspace.
    pub async fn session_roots(&self, project_root: &Path) -> Result<Vec<String>, String> {
        let state = self.project(project_root).await?;
        let guard = state.lock().await;
        let mut roots = vec![sessions::plain_path(&guard.root)];
        for record in &guard.index.chats {
            if let Ok(path) = guard.workspace_path(record) {
                roots.push(sessions::plain_path(&path));
            }
        }
        Ok(roots)
    }

    /// Mapa caminho de sessão → (chatId, workspaceId, projectId).
    pub async fn chat_index(
        &self,
        project_root: &Path,
    ) -> Result<HashMap<String, (String, String, String)>, String> {
        let state = self.project(project_root).await?;
        let guard = state.lock().await;
        let mut map = HashMap::new();
        for record in &guard.index.chats {
            if let Some(session) = &record.session_file {
                map.insert(
                    crate::projects::normalize(session),
                    (
                        record.chat_id.clone(),
                        record.workspace_id.clone(),
                        guard.key.clone(),
                    ),
                );
            }
        }
        Ok(map)
    }

    /// Guarda os arquivos que uma mensagem gerou.
    ///
    /// `session` é o arquivo da sessão do OMP; `message` é o id da mensagem do
    /// assistente (o mesmo que o histórico devolve), então o cartão reencontra
    /// a resposta ao reabrir a conversa.
    pub async fn record_turn_files(
        &self,
        project_root: &Path,
        chat_id: &str,
        session: &str,
        message: &str,
        files: &[TurnFile],
    ) -> Result<(), String> {
        if files.is_empty() || message.is_empty() {
            return Ok(());
        }
        let state = self.project(project_root).await?;
        let guard = state.lock().await;
        let record = guard
            .index
            .find(chat_id)
            .cloned()
            .ok_or_else(|| "Conversa não encontrada neste projeto.".to_string())?;
        let dir = guard.workspaces_root().join(&record.dir);
        let path = dir.join(TURNS_FILE);
        let mut turns = read_turns(&path);
        let key = crate::projects::normalize(session);
        let entry = turns.turns.entry(key).or_default();
        entry.insert(message.to_string(), files.to_vec());
        // Poda: o arquivo acompanha a conversa sem crescer indefinidamente.
        let excess = entry.len().saturating_sub(MAX_TURN_RECORDS);
        for old in entry.keys().take(excess).cloned().collect::<Vec<_>>() {
            entry.remove(&old);
        }
        write_turns(&path, &turns)
    }

    /// Arquivos por mensagem de uma sessão (para o histórico).
    pub async fn turn_files(
        &self,
        project_root: &Path,
        chat_id: &str,
        session: &str,
    ) -> Result<BTreeMap<String, Vec<TurnFile>>, String> {
        let state = self.project(project_root).await?;
        let guard = state.lock().await;
        let record = guard
            .index
            .find(chat_id)
            .cloned()
            .ok_or_else(|| "Conversa não encontrada neste projeto.".to_string())?;
        let path = guard.workspaces_root().join(&record.dir).join(TURNS_FILE);
        let turns = read_turns(&path);
        Ok(turns
            .turns
            .get(&crate::projects::normalize(session))
            .cloned()
            .unwrap_or_default())
    }

    /// Esquece a associação de uma sessão excluída (o workspace é preservado).
    pub async fn forget_session(
        &self,
        project_root: &Path,
        session: &str,
    ) -> Result<(), String> {
        let state = self.project(project_root).await?;
        let mut guard = state.lock().await;
        let key = crate::projects::normalize(session);
        let root = guard.workspaces_root();
        let mut changed = false;
        for record in &mut guard.index.chats {
            let same = record
                .session_file
                .as_deref()
                .map(crate::projects::normalize)
                .as_deref()
                == Some(key.as_str());
            if same {
                record.session_file = None;
                let base = root.join(&record.dir);
                write_workspace(&base, record)?;
                changed = true;
            }
        }
        if changed {
            guard.persist()?;
        }
        Ok(())
    }
}

/// Canonicaliza um caminho e confirma que ele está sob `.micahub` do projeto.
fn ensure_within(project: &Path, path: &Path) -> Result<PathBuf, String> {
    let project = fs::canonicalize(project)
        .map_err(|error| format!("Falha ao abrir o projeto: {error}"))?;
    let root = fs::canonicalize(project.join(".micahub"))
        .map_err(|error| format!("Falha ao abrir .micahub: {error}"))?;
    let canonical = fs::canonicalize(path)
        .map_err(|error| format!("Falha ao abrir o workspace: {error}"))?;
    if !root.starts_with(&project) || !canonical.starts_with(&root) {
        return Err("O workspace aponta para fora do projeto.".into());
    }
    Ok(canonical)
}

// ---------------------------------------------------------------------------
// Arquivos do workspace por turno
// ---------------------------------------------------------------------------

/// Catálogo de arquivos do workspace: caminho relativo → (tamanho, mtime ms).
pub type FileSnapshot = BTreeMap<String, (u64, u128)>;

/// Quantos arquivos são catalogados por turno (projeto grande não custa caro).
const MAX_FILE_SCAN: usize = 20_000;

/// Arquivo que um turno criou ou alterou.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnFile {
    /// Caminho absoluto, como o OMP reporta nas mudanças de ferramenta.
    pub path: String,
    /// Caminho relativo ao workspace: é o que o Preview entende.
    pub rel: String,
    /// `create` ou `update`.
    pub op: String,
    pub size: u64,
}

/// Arquivos presentes no workspace, sem o espelho do preview, dependências,
/// build e VCS. Links simbólicos não são seguidos.
pub fn file_snapshot(root: &Path) -> FileSnapshot {
    let mut files = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    let mut visited = 0usize;

    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited > MAX_FILE_SCAN * 2 {
                return files;
            }
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if SKIP_DIRS.contains(&name.as_str()) {
                    continue;
                }
                stack.push(path);
                continue;
            }
            if !meta.is_file() || files.len() >= MAX_FILE_SCAN {
                continue;
            }
            if is_secret_file(&entry.file_name().to_string_lossy()) {
                continue;
            }
            let Ok(rel) = path.strip_prefix(root) else {
                continue;
            };
            let rel = rel.to_string_lossy().replace('\\', "/");
            if rel.is_empty() || rel.starts_with(".micahub/") {
                continue;
            }
            let modified = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|elapsed| elapsed.as_millis())
                .unwrap_or(0);
            files.insert(rel, (meta.len(), modified));
        }
    }
    files
}

/// Arquivos que o turno produziu, comparando dois snapshots do workspace.
///
/// Criados vêm primeiro (é o que o usuário pediu para ver), depois alterados;
/// dentro de cada grupo a ordem é a do caminho, para a lista não depender da
/// ordem de varredura do disco.
pub fn produced_files(
    before: &FileSnapshot,
    after: &FileSnapshot,
    limit: usize,
) -> Vec<TurnFile> {
    let mut created: Vec<TurnFile> = Vec::new();
    let mut updated: Vec<TurnFile> = Vec::new();
    for (rel, (size, mtime)) in after {
        if rel.starts_with(".micahub/") {
            continue;
        }
        match before.get(rel) {
            None => created.push(TurnFile {
                path: String::new(),
                rel: rel.clone(),
                op: "create".into(),
                size: *size,
            }),
            Some((old_size, old_mtime)) if old_size != size || old_mtime != mtime => {
                updated.push(TurnFile {
                    path: String::new(),
                    rel: rel.clone(),
                    op: "update".into(),
                    size: *size,
                })
            }
            Some(_) => {}
        }
    }
    created.truncate(limit);
    let remaining = limit.saturating_sub(created.len());
    updated.truncate(remaining);
    created.extend(updated);
    created
}

/// Preenche o caminho absoluto dos arquivos produzidos.
pub fn absolute_files(root: &Path, mut files: Vec<TurnFile>) -> Vec<TurnFile> {
    for file in &mut files {
        file.path = sessions::plain_path(&root.join(&file.rel));
    }
    files
}

// ---------------------------------------------------------------------------
// Arquivos por mensagem (persistência dos cartões)
// ---------------------------------------------------------------------------

/// Quantas mensagens guardam os arquivos produzidos (as mais antigas saem).
const MAX_TURN_RECORDS: usize = 200;
const TURNS_FILE: &str = "turns.json";

/// Arquivos que cada mensagem gerou, por sessão. É o que faz os cartões
/// voltarem ao reabrir a conversa, já que o JSONL do OMP não registra isso.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct TurnsFile {
    version: u32,
    /// Caminho normalizado da sessão → id da mensagem → arquivos.
    turns: BTreeMap<String, BTreeMap<String, Vec<TurnFile>>>,
}

fn read_turns(path: &Path) -> TurnsFile {
    let mut turns = fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<TurnsFile>(&raw).ok())
        .unwrap_or_default();
    turns.version = 1;
    turns
}

fn write_turns(path: &Path, turns: &TurnsFile) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Falha ao criar a pasta do chat: {error}"))?;
    }
    let text = serde_json::to_string_pretty(turns)
        .map_err(|error| format!("Falha ao serializar os arquivos do turno: {error}"))?;
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, text)
        .map_err(|error| format!("Falha ao gravar os arquivos do turno: {error}"))?;
    fs::rename(&temp, path)
        .map_err(|error| format!("Falha ao concluir a gravação dos arquivos: {error}"))
}

/// Cria um id estável e único para uma conversa nova.
fn new_chat_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos() as u64)
        .unwrap_or(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("chat-{now:x}-{n:x}")
}

/// Id determinístico para a migração de uma sessão existente.
fn stable_chat_id(session: &str) -> String {
    let key = crate::projects::normalize(session);
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("chat-{hash:016x}")
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

/// Nome de diretório seguro: um único segmento, sem separadores nem `:`.
fn safe_dir(name: &str) -> bool {
    !name.is_empty()
        && !name.contains(['/', '\\', ':'])
        && name != "."
        && name != ".."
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

fn valid_entry(root: &Path, entry: &str) -> Option<String> {
    let rel = normalize_rel(entry)?;
    let path = root.join(&rel);
    if path.is_file() {
        Some(rel)
    } else {
        None
    }
}

fn write_workspace(base: &Path, record: &ChatRecord) -> Result<(), String> {
    fs::create_dir_all(base)
        .map_err(|error| format!("Falha ao criar a pasta do chat: {error}"))?;
    let text = serde_json::to_string_pretty(record)
        .map_err(|error| format!("Falha ao serializar o workspace: {error}"))?;
    let path = base.join(WORKSPACE_FILE);
    let same = fs::read_to_string(&path)
        .map(|old| old == text)
        .unwrap_or(false);
    if same {
        return Ok(());
    }
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, text)
        .map_err(|error| format!("Falha ao gravar o workspace: {error}"))?;
    fs::rename(&temp, &path)
        .map_err(|error| format!("Falha ao concluir a gravação do workspace: {error}"))
}

struct SnapshotReport {
    truncated: bool,
}

/// Copia os arquivos originais do projeto para o workspace, sem seguir links e
/// sem tocar em dependências/build/VCS. Idempotente: sobrescreve o destino.
fn snapshot_project(project: &Path, workspace: &Path) -> SnapshotReport {
    let mut files = 0usize;
    let mut bytes = 0u64;
    let mut truncated = false;
    let mut stack = vec![project.to_path_buf()];

    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if SKIP_DIRS.contains(&name.as_str()) {
                    continue;
                }
                stack.push(path);
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            if is_secret_file(&entry.file_name().to_string_lossy()) {
                continue;
            }
            if meta.len() > MAX_SNAPSHOT_FILE_BYTES {
                truncated = true;
                continue;
            }
            if files >= MAX_SNAPSHOT_FILES || bytes + meta.len() > MAX_SNAPSHOT_BYTES {
                truncated = true;
                break;
            }
            let Ok(rel) = path.strip_prefix(project) else {
                continue;
            };
            let dest = workspace.join(rel);
            if let Some(parent) = dest.parent() {
                if fs::create_dir_all(parent).is_err() {
                    continue;
                }
            }
            match fs::copy(&path, &dest) {
                Ok(_) => {
                    files += 1;
                    bytes += meta.len();
                }
                Err(_) => truncated = true,
            }
        }
        if truncated {
            break;
        }
    }

    SnapshotReport { truncated }
}

/// Restaura o backup quando uma migração anterior caiu entre o rename da
/// sessão e o rename do temporário. O backup não tem extensão `.jsonl`, então
/// o OMP nunca o lista como conversa.
pub(crate) fn recover_session_backup(session: &Path) {
    let backup = session.with_extension("jsonl.micahub-bak");
    if !session.exists() && backup.is_file() {
        let _ = fs::rename(&backup, session);
    }
}

/// Lê o `cwd` gravado no cabeçalho de uma sessão do OMP.
///
/// O arquivo pode começar com o registro `title` (o OMP grava o título antes
/// do cabeçalho); por isso a busca percorre as primeiras linhas em vez de
/// assumir que `session` é a primeira.
pub(crate) fn session_cwd(session: &Path) -> Option<String> {
    let file = fs::File::open(session).ok()?;
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    for _ in 0..64 {
        line.clear();
        let read = reader.read_line(&mut line).ok()?;
        if read == 0 {
            return None;
        }
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        if value.get("type").and_then(Value::as_str) == Some("session") {
            return value
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::to_owned);
        }
    }
    None
}

/// Reescreve apenas o cabeçalho `session` da sessão, apontando o `cwd` para o
/// workspace. O restante do arquivo é copiado byte a byte.
///
/// A gravação usa um temporário e um backup: uma falha no meio não deixa a
/// sessão truncada; o backup é restaurado.
fn patch_session_cwd(session: &Path, new_cwd: &str) -> Result<(), String> {
    recover_session_backup(session);
    let Some(current) = session_cwd(session) else {
        return Err(format!(
            "A sessão não tem cabeçalho utilizável: {}",
            session.display()
        ));
    };
    if crate::projects::normalize(&current) == crate::projects::normalize(new_cwd) {
        return Ok(());
    }

    let source = fs::File::open(session)
        .map_err(|error| format!("Falha ao abrir a sessão: {error}"))?;
    let mut reader = BufReader::new(source);
    let temp = session.with_extension("jsonl.micahub-tmp");
    let backup = session.with_extension("jsonl.micahub-bak");
    {
        let out = fs::File::create(&temp)
            .map_err(|error| format!("Falha ao criar o temporário da sessão: {error}"))?;
        let mut writer = BufWriter::new(out);
        let mut line = String::new();
        let mut found = false;
        loop {
            line.clear();
            let read = reader
                .read_line(&mut line)
                .map_err(|error| format!("Falha ao ler a sessão: {error}"))?;
            if read == 0 {
                break;
            }
            if !found {
                if let Ok(mut value) = serde_json::from_str::<Value>(line.trim()) {
                    if value.get("type").and_then(Value::as_str) == Some("session") {
                        value["cwd"] = json!(new_cwd);
                        let mut header = serde_json::to_string(&value).map_err(|error| {
                            format!("Falha ao serializar a sessão: {error}")
                        })?;
                        header.push('\n');
                        writer.write_all(header.as_bytes()).map_err(|error| {
                            format!("Falha ao reescrever a sessão: {error}")
                        })?;
                        found = true;
                        continue;
                    }
                }
            }
            writer
                .write_all(line.as_bytes())
                .map_err(|error| format!("Falha ao reescrever a sessão: {error}"))?;
        }
        writer
            .flush()
            .map_err(|error| format!("Falha ao reescrever a sessão: {error}"))?;
        if !found {
            let _ = fs::remove_file(&temp);
            return Err("A sessão não tem cabeçalho `session`.".into());
        }
    }

    let _ = fs::remove_file(&backup);
    fs::rename(session, &backup)
        .map_err(|error| format!("Falha ao proteger a sessão antiga: {error}"))?;
    if let Err(error) = fs::rename(&temp, session) {
        let _ = fs::rename(&backup, session);
        return Err(format!("Falha ao aplicar a migração da sessão: {error}"));
    }
    let _ = fs::remove_file(&backup);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_project(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "micahub-workspaces-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("criar projeto");
        dir
    }

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
    }

    fn write(root: &Path, rel: &str, body: &str) {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, body).unwrap();
    }

    #[test]
    fn segredos_do_projeto_nao_entram_no_workspace() {
        let project = temp_project("secrets");
        write(&project, "index.html", "<p>x</p>");
        write(&project, ".env", "TOKEN=segredo");
        write(&project, ".env.local", "TOKEN=segredo");
        write(&project, "certs/server.pem", "chave");
        write(&project, "certs/server.key", "chave");
        write(&project, "keys/id_ed25519", "chave");
        write(&project, ".npmrc", "//registry:_authToken=segredo");
        write(&project, "app/config.json", "{}");

        let manager = WorkspaceManager::new();
        let rt = runtime();
        let chat = rt.block_on(async { manager.create_chat(&project).await.unwrap() });
        let workspace = Path::new(&chat.workspace_path);

        // O que é do projeto continua lá; credencial não.
        assert!(workspace.join("index.html").is_file());
        assert!(workspace.join("app/config.json").is_file());
        assert!(!workspace.join(".env").exists());
        assert!(!workspace.join(".env.local").exists());
        assert!(!workspace.join("certs/server.pem").exists());
        assert!(!workspace.join("certs/server.key").exists());
        assert!(!workspace.join("keys/id_ed25519").exists());
        assert!(!workspace.join(".npmrc").exists());

        // O original fica intacto.
        assert_eq!(fs::read_to_string(project.join(".env")).unwrap(), "TOKEN=segredo");

        // E o segredo também não aparece como arquivo produzido pelo turno.
        let snapshot = file_snapshot(workspace);
        assert!(!snapshot.keys().any(|rel| rel.contains(".env")));

        fs::remove_dir_all(&project).ok();
    }

    #[test]
    fn duas_conversas_tem_workspaces_independentes() {
        let project = temp_project("isolate");
        write(&project, "index.html", "<p>original</p>");
        write(&project, "src/app.js", "console.log(1)");
        write(&project, "node_modules/dep/index.js", "não copiar");
        let manager = WorkspaceManager::new();
        let rt = runtime();
        let (a, b) = rt.block_on(async {
            let a = manager.create_chat(&project).await.unwrap();
            let b = manager.create_chat(&project).await.unwrap();
            (a, b)
        });

        assert_ne!(a.chat_id, b.chat_id);
        assert_ne!(a.workspace_path, b.workspace_path);
        assert!(Path::new(&a.workspace_path).join("index.html").is_file());
        assert!(!Path::new(&a.workspace_path)
            .join("node_modules")
            .exists());

        // Alterar A não toca no original nem em B.
        fs::write(Path::new(&a.workspace_path).join("index.html"), "<p>a</p>").unwrap();
        assert_eq!(fs::read_to_string(project.join("index.html")).unwrap(), "<p>original</p>");
        assert_eq!(
            fs::read_to_string(Path::new(&b.workspace_path).join("index.html")).unwrap(),
            "<p>original</p>"
        );

        // O índice sobrevive a uma nova instância.
        let reloaded = WorkspaceManager::new();
        let chats = rt.block_on(async { reloaded.chat(&project, &a.chat_id).await.unwrap() });
        assert_eq!(chats.chat_id, a.chat_id);
        assert_eq!(chats.workspace_path, a.workspace_path);
        fs::remove_dir_all(&project).ok();
    }

    #[test]
    fn entrada_e_dispensa_sao_persistidas_por_conversa() {
        let project = temp_project("entry");
        write(&project, "index.html", "<p>x</p>");
        let manager = WorkspaceManager::new();
        let rt = runtime();
        let chat = rt.block_on(async {
            let chat = manager.create_chat(&project).await.unwrap();
            let chat = manager
                .set_entry(&project, &chat.chat_id, Some("index.html"))
                .await
                .unwrap();
            let chat = manager
                .set_preview_dismissed(&project, &chat.chat_id, true)
                .await
                .unwrap();
            assert!(manager
                .set_entry(&project, &chat.chat_id, Some("../fora.html"))
                .await
                .is_err());
            manager.chat(&project, &chat.chat_id).await.unwrap()
        });
        assert_eq!(chat.entry.as_deref(), Some("index.html"));
        assert!(chat.preview_dismissed);

        let reloaded = WorkspaceManager::new();
        let again = rt.block_on(async { reloaded.chat(&project, &chat.chat_id).await.unwrap() });
        assert_eq!(again.entry.as_deref(), Some("index.html"));
        assert!(again.preview_dismissed);
        fs::remove_dir_all(&project).ok();
    }

    #[test]
    fn migra_preview_antigo_e_reescreve_o_cwd_da_sessao() {
        let project = temp_project("legacy");
        write(&project, "index.html", "<p>legado</p>");
        // Sessão falsa no formato do OMP, na raiz do projeto.
        let sessions_root = project.join("sessions");
        fs::create_dir_all(&sessions_root).unwrap();
        let session = sessions_root.join("antiga.jsonl");
        let header = json!({
            "type": "session",
            "id": "antiga",
            "timestamp": "2026-01-01T00:00:00.000Z",
            "cwd": project.display().to_string(),
            "title": "Antiga"
        });
        let mut body = serde_json::to_string(&json!({
            "type": "title",
            "title": "Antiga"
        }))
        .unwrap();
        body.push('\n');
        body.push_str(&serde_json::to_string(&header).unwrap());
        body.push('\n');
        body.push_str("{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"oi\"}]}}\n");
        fs::write(&session, body).unwrap();

        // O formato antigo guardava a entrada por sessão no manifesto.
        let legacy = project.join(LEGACY_PREVIEW);
        fs::create_dir_all(&legacy).unwrap();
        let manifest = json!({
            "version": 1,
            "sessions": { session.display().to_string(): "index.html" }
        });
        fs::write(legacy.join("manifest.json"), manifest.to_string()).unwrap();

        // A sessão precisa estar no diretório de sessões do OMP para ser aceita.
        // Em teste, o diretório raiz é sobrescrito para a pasta do projeto.
        // O cadeado serializa com os testes de sessões, que usam a mesma env.
        let _lock = sessions::ENV_LOCK.lock().unwrap();
        unsafe { std::env::set_var("MICAHUB_OMP_SESSIONS", &sessions_root) };
        let manager = WorkspaceManager::new();
        let rt = runtime();
        let chats = rt.block_on(async { manager.active_chat(&project).await.unwrap() });
        let chat = chats.expect("conversa migrada");
        assert_eq!(chat.entry.as_deref(), Some("index.html"));
        let cwd = session_cwd(&session).unwrap();
        assert_eq!(
            crate::projects::normalize(&cwd),
            crate::projects::normalize(&chat.workspace_path)
        );
        assert!(!legacy.exists());
        unsafe { std::env::remove_var("MICAHUB_OMP_SESSIONS") };
        fs::remove_dir_all(&project).ok();
    }

    #[test]
    fn dois_chats_mantem_previews_e_arquivos_independentes() {
        use crate::preview::PreviewWorkspace;

        let project = temp_project("e2e");
        write(&project, "index.html", "<p>original</p>");
        let manager = WorkspaceManager::new();
        let preview = PreviewWorkspace::headless();
        let rt = runtime();
        let (a, b, state_a, state_b) = rt.block_on(async {
            let a = manager.create_chat(&project).await.unwrap();
            write(Path::new(&a.workspace_path), "index.html", "<p>landing</p>");
            let state_a = preview
                .claim(
                    &a.project_id,
                    &a.chat_id,
                    &a.workspace_id,
                    Path::new(&a.workspace_path),
                    "index.html",
                )
                .await
                .unwrap();

            let b = manager.create_chat(&project).await.unwrap();
            write(Path::new(&b.workspace_path), "contato.html", "<p>contato</p>");
            let state_b = preview
                .claim(
                    &b.project_id,
                    &b.chat_id,
                    &b.workspace_id,
                    Path::new(&b.workspace_path),
                    "contato.html",
                )
                .await
                .unwrap();
            (a, b, state_a, state_b)
        });

        assert_eq!(state_a.entry.as_deref(), Some("index.html"));
        assert_eq!(state_b.entry.as_deref(), Some("contato.html"));
        assert_ne!(state_a.url, state_b.url);
        assert_eq!(
            fs::read_to_string(Path::new(&a.workspace_path).join("index.html")).unwrap(),
            "<p>landing</p>"
        );
        assert_eq!(
            fs::read_to_string(Path::new(&b.workspace_path).join("contato.html")).unwrap(),
            "<p>contato</p>"
        );
        // O projeto original e o outro workspace não foram tocados.
        assert_eq!(
            fs::read_to_string(project.join("index.html")).unwrap(),
            "<p>original</p>"
        );
        assert!(!Path::new(&b.workspace_path).join("index.html").is_file()
            || fs::read_to_string(Path::new(&b.workspace_path).join("index.html")).unwrap()
                == "<p>original</p>");

        // Alterar A não move a revisão de B.
        let before_b = state_b.revision;
        let after_a = rt.block_on(async {
            write(Path::new(&a.workspace_path), "index.html", "<p>landing v2</p>");
            preview
                .claim(
                    &a.project_id,
                    &a.chat_id,
                    &a.workspace_id,
                    Path::new(&a.workspace_path),
                    "index.html",
                )
                .await
                .unwrap()
        });
        assert!(after_a.revision > state_a.revision);
        assert_eq!(before_b, state_b.revision);

        fs::remove_dir_all(&project).ok();
    }

    #[test]
    fn arquivos_do_turno_incluem_criados_por_comando() {
        let project = temp_project("turn-files");
        write(&project, "index.html", "<p>original</p>");
        write(&project, "README.md", "versão um");
        let before = file_snapshot(&project);

        // Um comando de shell cria o PDF; a ferramenta de edição altera o MD.
        write(&project, "atestado.pdf", "%PDF-1.4");
        write(&project, "README.md", "versão dois, com mais texto");
        let after = file_snapshot(&project);

        let files = produced_files(&before, &after, 40);
        assert_eq!(files.len(), 2);
        // Criados primeiro, depois alterados.
        assert_eq!(files[0].rel, "atestado.pdf");
        assert_eq!(files[0].op, "create");
        assert_eq!(files[1].rel, "README.md");
        assert_eq!(files[1].op, "update");

        // O caminho absoluto é preenchido para o cartão.
        let absolute = absolute_files(&project, files);
        assert!(absolute[0].path.ends_with("atestado.pdf"));

        // Sem mudança, nada é reportado.
        assert!(produced_files(&after, &file_snapshot(&project), 40).is_empty());

        // O espelho do preview e dependências nunca viram cartão.
        write(&project, ".micahub/preview/index.html", "<p>x</p>");
        write(&project, "node_modules/dep/index.js", "x");
        let after = file_snapshot(&project);
        assert!(produced_files(&before, &after, 40)
            .iter()
            .all(|file| !file.rel.starts_with(".micahub/") && !file.rel.starts_with("node_modules/")));

        fs::remove_dir_all(&project).ok();
    }

    #[test]
    fn arquivos_do_turno_sobrevivem_a_reabertura() {
        let project = temp_project("turns");
        let manager = WorkspaceManager::new();
        let rt = runtime();
        let chat = rt.block_on(async { manager.create_chat(&project).await.unwrap() });
        let session = r"C:\ws\sessao.jsonl";
        let files = vec![TurnFile {
            path: "C:/ws/atestado.pdf".into(),
            rel: "atestado.pdf".into(),
            op: "create".into(),
            size: 10,
        }];

        rt.block_on(async {
            manager
                .record_turn_files(&project, &chat.chat_id, session, "msg-1", &files)
                .await
                .unwrap();
        });

        // Nova instância (processo novo) lê o registro do disco.
        let reloaded = WorkspaceManager::new();
        let turns = rt.block_on(async {
            reloaded
                .turn_files(&project, &chat.chat_id, session)
                .await
                .unwrap()
        });
        assert_eq!(turns.get("msg-1").map(Vec::len), Some(1));
        assert_eq!(turns["msg-1"][0].rel, "atestado.pdf");
        // Outra conversa não vê os arquivos desta.
        assert!(turns.get("msg-2").is_none());

        fs::remove_dir_all(&project).ok();
    }

    #[test]
    fn caminho_de_workspace_nao_escapa_do_projeto() {
        assert!(safe_dir("chat-a"));
        assert!(!safe_dir("../fora"));
        assert!(!safe_dir("a/b"));
        assert!(!safe_dir("C:"));
        assert_eq!(normalize_rel("a/../b"), None);
        assert_eq!(normalize_rel("./a/b.html").as_deref(), Some("a/b.html"));
    }
}
