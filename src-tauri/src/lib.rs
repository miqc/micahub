mod inferhub;
mod library;
mod models;
mod omp;
mod preferences;
mod preview;
mod projects;
mod providers;
mod titles;
mod workspaces;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{Manager, State};

use library::{ChatCategory, LibraryStore};
use omp::{sessions, Bridge, Environment, SessionHistory, SessionSummary};
use preferences::PreferencesStore;
use preview::{PreviewState, PreviewWorkspace};
use projects::{ProjectsState, ProjectsStore};
use titles::TitlesStore;
use inferhub::{Client as InferHubClient, ModelDaily, UsageReport};
use models::{ModelsState, ModelsStore};
use providers::ProvidersStore;
use workspaces::{ChatLaunch, ChatView, WorkspaceManager};

type Projects<'a> = State<'a, Arc<ProjectsStore>>;
type Titles<'a> = State<'a, Arc<TitlesStore>>;
type Library<'a> = State<'a, Arc<LibraryStore>>;
type Workspaces<'a> = State<'a, Arc<WorkspaceManager>>;
type Preferences<'a> = State<'a, Arc<PreferencesStore>>;
/// Aplica o que é do MicaHub sobre o resumo lido do arquivo do OMP: o nome
/// escolhido/gerado (que vence o derivado da mensagem) e a categoria.
fn decorate(
    titles: &TitlesStore,
    library: &LibraryStore,
    mut summary: SessionSummary,
) -> SessionSummary {
    if let Some(title) = titles.get(&summary.path) {
        summary.title = title;
    }
    summary.category = library.category_of(&summary.path);
    summary.pinned = library.is_pinned(&summary.path);
    summary
}

/// As duas sessões vivas possíveis: o painel principal e o painel ao lado.
///
/// Cada uma é um processo `omp.exe` independente, com o próprio canal de
/// eventos — é o que permite digitar nas duas conversas ao mesmo tempo.
pub struct Bridges {
    primary: Arc<Bridge>,
    secondary: Arc<Bridge>,
}

/// Canal de eventos de cada painel.
pub const CHANNEL_PRIMARY: &str = omp::process::EVENT_NAME;
pub const CHANNEL_SECONDARY: &str = "omp://event/2";

/// Escolhe o processo do painel. Qualquer slot desconhecido cai no principal:
/// a interface nunca precisa saber de mais de dois.
fn bridge_of(bridges: &Bridges, slot: Option<u8>) -> Arc<Bridge> {
    if slot == Some(1) {
        Arc::clone(&bridges.secondary)
    } else {
        Arc::clone(&bridges.primary)
    }
}

type Providers<'a> = State<'a, Arc<ProvidersStore>>;
type InferHub<'a> = State<'a, Arc<InferHubClient>>;
type Models<'a> = State<'a, Arc<ModelsStore>>;

/// Situação de um provedor configurado: e-mail da conta, saldo e problema.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProviderStatus {
    provider: String,
    configured: bool,
    email: Option<String>,
    balance: Option<String>,
    problem: Option<String>,
}

/// Provedores que o MicaHub sabe configurar hoje.
const KNOWN_PROVIDERS: &[&str] = &["inferhub"];

fn ensure_provider(provider: &str) -> Result<String, String> {
    let id = provider.trim().to_ascii_lowercase();
    if KNOWN_PROVIDERS.contains(&id.as_str()) {
        Ok(id)
    } else {
        Err(format!("Provedor desconhecido: {provider}"))
    }
}

/// Situação da chave configurada, validada contra a API do provedor.
#[tauri::command]
async fn provider_status(
    store: Providers<'_>,
    hub: InferHub<'_>,
    provider: String,
) -> Result<ProviderStatus, String> {
    let id = ensure_provider(&provider)?;
    let Some(key) = store.key_of(&id) else {
        return Ok(ProviderStatus {
            provider: id,
            configured: false,
            email: None,
            balance: None,
            problem: None,
        });
    };
    match hub.account(&key).await {
        Ok(account) => Ok(ProviderStatus {
            provider: id.clone(),
            configured: true,
            email: account.email,
            balance: Some(account.balance),
            problem: None,
        }),
        Err(problem) => Ok(ProviderStatus {
            provider: id.clone(),
            configured: true,
            email: store.email_of(&id),
            balance: None,
            problem: Some(problem),
        }),
    }
}

/// Valida a chave e só então grava.
#[tauri::command]
async fn provider_connect(
    store: Providers<'_>,
    hub: InferHub<'_>,
    provider: String,
    api_key: String,
) -> Result<ProviderStatus, String> {
    let id = ensure_provider(&provider)?;
    let key = api_key.trim();
    if key.is_empty() {
        return Err("Informe a chave de API.".into());
    }
    let account = hub.account(key).await?;
    store.save(&id, key, account.email.clone())?;
    Ok(ProviderStatus {
        provider: id.clone(),
        configured: true,
        email: account.email,
        balance: Some(account.balance),
        problem: None,
    })
}

#[tauri::command]
fn provider_disconnect(store: Providers<'_>, provider: String) -> Result<(), String> {
    store.clear(&ensure_provider(&provider)?)
}

/// O que a configuração inicial ainda precisa.
///
/// A interface decide por aqui se abre o onboarding e em qual etapa começa:
/// chave ausente leva à conexão; chave válida sem stack leva à seleção. Uma vez
/// concluída, a experiência não volta — mesmo que o usuário esvazie o stack
/// depois, a mudança é feita nas configurações normais.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct OnboardingState {
    /// A configuração inicial já foi concluída alguma vez.
    completed: bool,
    /// Existe chave do InferHub gravada (não implica que ainda seja válida).
    key_configured: bool,
    /// Quantos modelos estão no stack.
    stack_len: usize,
}

fn onboarding_of(
    preferences: &PreferencesStore,
    providers: &ProvidersStore,
    models: &ModelsStore,
) -> OnboardingState {
    OnboardingState {
        completed: preferences.onboarding_completed_at().is_some(),
        key_configured: providers.key_of("inferhub").is_some(),
        stack_len: models.state().stack.len(),
    }
}

#[tauri::command]
fn onboarding_state(
    preferences: Preferences<'_>,
    providers: Providers<'_>,
    models: Models<'_>,
) -> OnboardingState {
    onboarding_of(&preferences, &providers, &models)
}

/// Fecha a configuração inicial. A chave e o stack já foram gravados pelos
/// comandos que os receberam; aqui só o marco de conclusão é persistido.
#[tauri::command]
fn onboarding_complete(
    preferences: Preferences<'_>,
    providers: Providers<'_>,
    models: Models<'_>,
) -> Result<OnboardingState, String> {
    preferences.mark_onboarding_complete()?;
    Ok(onboarding_of(&preferences, &providers, &models))
}

/// Custo de hoje do modelo em uso no chat.
///
/// Sem chave configurada devolve `None`: o chat simplesmente não mostra o
/// número, em vez de exibir erro a cada turno.
#[tauri::command]
async fn inferhub_model_today(
    store: Providers<'_>,
    hub: InferHub<'_>,
    model: String,
    tz_offset_min: Option<i32>,
) -> Result<Option<ModelDaily>, String> {
    let Some(key) = store.key_of("inferhub") else {
        return Ok(None);
    };
    hub.model_today(&key, &model, tz_offset_min.unwrap_or(0)).await
}

/// Consumo real da conta, pela API de gestão do InferHub.
#[tauri::command]
async fn inferhub_usage(
    store: Providers<'_>,
    hub: InferHub<'_>,
    range: Option<String>,
    tz_offset_min: Option<i32>,
) -> Result<UsageReport, String> {
    let key = store.key_of("inferhub").ok_or_else(|| {
        "Configure uma chave de API do InferHub em Configurações.".to_string()
    })?;
    hub.usage(
        &key,
        range.as_deref().unwrap_or("30d"),
        tz_offset_min.unwrap_or(0),
    )
    .await
}

/// Catálogo InferHub + stack atual, como está em cache no disco.
#[tauri::command]
fn models_state(store: Models<'_>) -> ModelsState {
    store.state()
}

/// Busca a página oficial de preços e atualiza o catálogo em cache.
///
/// `force=false` respeita o TTL: a interface chama isso na abertura e o cache
/// evita baixar 1,5 MB a cada foco. Falha de rede/formato não altera o cache.
#[tauri::command]
async fn models_sync(
    store: Models<'_>,
    providers: Providers<'_>,
    bridges: State<'_, Arc<Bridges>>,
    force: bool,
) -> Result<ModelsState, String> {
    if !force && store.is_fresh() {
        return Ok(store.state());
    }
    let (catalog, source) = models::fetch_catalog().await?;
    store.commit_catalog(catalog, source)?;
    let environment = bridge_of(&bridges, None).environment()?;
    let key = providers.key_of("inferhub");
    match store.apply_to_omp(&environment.executable, key.as_deref()) {
        Ok(_) => store.set_warning(None),
        Err(error) => store.set_warning(Some(format!(
            "Catálogo atualizado, mas o models.yml do OMP não foi atualizado: {error}"
        ))),
    }
    Ok(store.state())
}

/// Define o stack e reflete os modelos em `providers.inferhub.models` do OMP.
#[tauri::command]
fn models_set_stack(
    store: Models<'_>,
    providers: Providers<'_>,
    bridges: State<'_, Arc<Bridges>>,
    ids: Vec<String>,
) -> Result<ModelsState, String> {
    store.set_stack(ids)?;
    let environment = bridge_of(&bridges, None).environment()?;
    let key = providers.key_of("inferhub");
    store.apply_to_omp(&environment.executable, key.as_deref())?;
    store.set_warning(None);
    Ok(store.state())
}

/// Substitui os favoritos do catálogo (persistidos junto do stack).
#[tauri::command]
fn models_set_favorites(
    store: Models<'_>,
    keys: Vec<String>,
) -> Result<ModelsState, String> {
    store.set_favorites(keys)
}

/// Pede um título ao modelo, em segundo plano, para a conversa informada.
///
/// Roda uma única vez por conversa; se já existe título para a mesma mensagem
/// inicial, devolve o que está gravado sem gastar chamada.
#[tauri::command]
async fn omp_generate_title(
    bridge: State<'_, Arc<Bridge>>,
    store: Titles<'_>,
    path: String,
    seed: String,
) -> Result<Option<String>, String> {
    let seed = seed.trim();
    if seed.is_empty() {
        return Ok(None);
    }
    if let Some(existing) = store.get(&path) {
        return Ok(Some(existing));
    }
    // O OMP já pode ter nomeado esta conversa: nesse caso não gasta chamada.
    if let Some(stored) = sessions::stored_title(Path::new(&path)) {
        store.save(&path, &stored, seed)?;
        return Ok(Some(stored));
    }

    let environment = bridge.environment()?;
    let executable = environment.executable.clone();
    let cwd = PathBuf::from(
        environment
            .working_directory
            .clone(),
    );
    let seed_for_save = seed.to_string();
    let seed = seed.to_string();
    let path = path.clone();

    // Fora do thread de comando: a chamada ao modelo leva segundos.
    let generated = tauri::async_runtime::spawn_blocking(move || {
        titles::generate(&executable, &cwd, &seed)
    })
    .await
    .map_err(|error| format!("Falha ao aguardar o título: {error}"))??;

    store.save(&path, &generated, &seed_for_save)?;
    Ok(Some(generated))
}

#[tauri::command]
fn projects_state(store: Projects<'_>) -> Result<ProjectsState, String> {
    store.state()
}

/// Cadastra uma pasta escolhida no explorador nativo e a torna ativa.
#[tauri::command]
fn project_add(store: Projects<'_>, path: String) -> Result<ProjectsState, String> {
    store.add(&path)
}

#[tauri::command]
fn project_activate(store: Projects<'_>, id: String) -> Result<ProjectsState, String> {
    store.activate(&id)
}

#[tauri::command]
fn project_remove(store: Projects<'_>, id: String) -> Result<ProjectsState, String> {
    store.remove(&id)
}

/// Volta ao diretório padrão do OMP mantendo os projetos cadastrados.
#[tauri::command]
fn project_deactivate(store: Projects<'_>) -> Result<ProjectsState, String> {
    store.deactivate()
}

#[tauri::command]
fn get_environment(
    bridges: State<'_, Arc<Bridges>>,
    slot: Option<u8>,
) -> Result<Environment, String> {
    bridge_of(&bridges, slot).environment()
}

/// Caminho de um projeto cadastrado. A interface envia o id; o backend é quem
/// resolve e valida o diretório.
fn project_root(store: &ProjectsStore, project_id: &str) -> Result<PathBuf, String> {
    store.path_of(project_id).map(PathBuf::from)
}

/// A identidade pública do projeto é o id cadastrado, não o caminho canônico
/// do workspace (que pode diferir em links simbólicos).
fn chat_with_project(mut chat: ChatView, project_id: &str) -> ChatView {
    chat.project_id = project_id.to_string();
    chat
}

/// Conversa ativa persistida do projeto (a última aberta).
#[tauri::command]
async fn chat_active(
    store: Projects<'_>,
    workspaces: Workspaces<'_>,
    project_id: String,
) -> Result<Option<ChatView>, String> {
    let root = project_root(&store, &project_id)?;
    Ok(workspaces
        .active_chat(&root)
        .await?
        .map(|chat| chat_with_project(chat, &project_id)))
}

/// Preferência de abrir/fechar o preview, gravada no workspace da conversa.
#[tauri::command]
async fn chat_set_preview_dismissed(
    store: Projects<'_>,
    workspaces: Workspaces<'_>,
    project_id: String,
    chat_id: String,
    dismissed: bool,
) -> Result<ChatView, String> {
    let root = project_root(&store, &project_id)?;
    Ok(chat_with_project(
        workspaces
            .set_preview_dismissed(&root, &chat_id, dismissed)
            .await?,
        &project_id,
    ))
}

/// Inicia (ou retoma) o OMP no workspace da conversa.
///
/// O caminho vem do índice de workspaces, nunca da interface: a conversa é
/// validada contra o projeto antes de virar `cwd`.
#[tauri::command]
async fn omp_start(
    bridges: State<'_, Arc<Bridges>>,
    store: Projects<'_>,
    workspaces: Workspaces<'_>,
    project_id: Option<String>,
    chat_id: Option<String>,
    auto_approve: bool,
    slot: Option<u8>,
) -> Result<ChatLaunch, String> {
    let bridge = bridge_of(&bridges, slot);
    let project_key = project_id.clone();
    let chat = match (project_id, chat_id) {
        (Some(project_id), Some(chat_id)) => {
            let root = project_root(&store, &project_id)?;
            let chat = workspaces.chat(&root, &chat_id).await?;
            // Uma sessão já existente precisa apontar para o workspace dela
            // antes de o OMP subir (continuações e dados antigos).
            Some(match chat.session_file.as_deref() {
                Some(session) if Path::new(session).is_file() => {
                    workspaces
                        .bind_session(&root, &chat_id, Path::new(session))
                        .await?
                }
                _ => workspaces.activate_chat(&root, &chat_id).await?,
            })
        }
        (None, None) => None,
        _ => return Err("Projeto e conversa precisam ser informados juntos.".into()),
    };
    let chat = match (chat, project_key.as_deref()) {
        (Some(chat), Some(project_id)) => Some(chat_with_project(chat, project_id)),
        (chat, _) => chat,
    };
    bridge.set_chat(chat.clone());
    let launch = match &chat {
        Some(chat) => match chat.session_file.as_deref() {
            Some(session) if Path::new(session).is_file() => {
                bridge
                    .resume(Path::new(session), Some(chat), auto_approve, false, None)
                    .await?
            }
            _ => bridge.start(auto_approve, Some(chat)).await?,
        },
        None => bridge.start(auto_approve, None).await?,
    };
    Ok(ChatLaunch { chat, launch })
}

/// Cria uma conversa nova e já inicia o OMP no workspace dela.
#[tauri::command]
async fn omp_new_session(
    bridges: State<'_, Arc<Bridges>>,
    store: Projects<'_>,
    workspaces: Workspaces<'_>,
    project_id: Option<String>,
    auto_approve: bool,
    slot: Option<u8>,
) -> Result<ChatLaunch, String> {
    let bridge = bridge_of(&bridges, slot);
    let chat = match project_id {
        Some(project_id) => {
            let root = project_root(&store, &project_id)?;
            Some(chat_with_project(
                workspaces.create_chat(&root).await?,
                &project_id,
            ))
        }
        None => None,
    };
    bridge.set_chat(chat.clone());
    let launch = bridge.start(auto_approve, chat.as_ref()).await?;
    Ok(ChatLaunch { chat, launch })
}

#[tauri::command]
async fn omp_send(
    bridges: State<'_, Arc<Bridges>>,
    message: String,
    images: Option<Vec<omp::ImageAttachment>>,
    slot: Option<u8>,
) -> Result<String, String> {
    let bridge = bridge_of(&bridges, slot);
    let images = images.unwrap_or_default();
    if message.trim().is_empty() && images.is_empty() {
        return Err("Mensagem vazia.".into());
    }
    bridge.prompt(&message, &images).await
}

/// Lê uma imagem do disco e devolve base64 + tipo MIME para o prompt.
///
/// Só imagens, com limite de tamanho: anexar um arquivo qualquer ao modelo não
/// é o que o protocolo aceita.
#[tauri::command]
fn read_image(path: String) -> Result<serde_json::Value, String> {
    use std::path::Path;
    const MAX_BYTES: u64 = 8 * 1024 * 1024;

    let file = Path::new(&path);
    let meta = std::fs::metadata(file).map_err(|error| format!("Arquivo inacessível: {error}"))?;
    if !meta.is_file() {
        return Err("O caminho não é um arquivo.".into());
    }
    if meta.len() > MAX_BYTES {
        return Err("Imagem maior que 8 MB.".into());
    }

    let mime = match file
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        _ => return Err("Formato de imagem não suportado (png, jpg, gif, webp).".into()),
    };

    let bytes = std::fs::read(file).map_err(|error| format!("Falha ao ler a imagem: {error}"))?;
    Ok(serde_json::json!({
        "data": base64_encode(&bytes),
        "mimeType": mime,
    }))
}

/// Base64 padrão (RFC 4648) sem dependência externa.
fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(triple >> 18) as usize & 63] as char);
        out.push(TABLE[(triple >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(triple >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[triple as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

#[tauri::command]
async fn omp_abort(
    bridges: State<'_, Arc<Bridges>>,
    slot: Option<u8>,
) -> Result<(), String> {
    bridge_of(&bridges, slot).abort().await
}

#[tauri::command]
async fn omp_refresh_state(
    bridges: State<'_, Arc<Bridges>>,
    slot: Option<u8>,
) -> Result<(), String> {
    bridge_of(&bridges, slot).refresh_state().await
}

#[tauri::command]
async fn omp_models(
    bridges: State<'_, Arc<Bridges>>,
    slot: Option<u8>,
) -> Result<(), String> {
    bridge_of(&bridges, slot).request_models().await
}

/// Papéis do OMP (default, smol, slow, plan, vision, …) e seus modelos.
#[tauri::command]
fn omp_model_roles(
    bridges: State<'_, Arc<Bridges>>,
    slot: Option<u8>,
) -> Result<serde_json::Value, String> {
    let environment = bridge_of(&bridges, slot).environment()?;
    let roles = omp::config::model_roles(&environment.executable)?;
    Ok(serde_json::Value::Object(roles))
}

#[tauri::command]
fn omp_set_model_role(
    bridges: State<'_, Arc<Bridges>>,
    role: String,
    model: String,
    slot: Option<u8>,
) -> Result<(), String> {
    let environment = bridge_of(&bridges, slot).environment()?;
    omp::config::set_model_role(&environment.executable, &role, &model)
}

#[tauri::command]
async fn omp_model_catalog(
    bridges: State<'_, Arc<Bridges>>,
    slot: Option<u8>,
) -> Result<(), String> {
    bridge_of(&bridges, slot).request_model_catalog().await
}

#[tauri::command]
async fn omp_set_thinking_level(
    bridges: State<'_, Arc<Bridges>>,
    level: String,
    provider: Option<String>,
    model_id: Option<String>,
    slot: Option<u8>,
) -> Result<(), String> {
    if level.trim().is_empty() {
        return Err("Nível de raciocínio vazio.".into());
    }
    bridge_of(&bridges, slot)
        .set_thinking_level(&level, provider.as_deref(), model_id.as_deref())
        .await
}

#[tauri::command]
async fn omp_set_model(
    bridges: State<'_, Arc<Bridges>>,
    provider: String,
    model_id: String,
    thinking_level: Option<String>,
    role: Option<String>,
    slot: Option<u8>,
) -> Result<(), String> {
    bridge_of(&bridges, slot)
        .set_model(
            &provider,
            &model_id,
            thinking_level.as_deref(),
            role.as_deref(),
        )
        .await
}

#[tauri::command]
async fn omp_stop(
    bridges: State<'_, Arc<Bridges>>,
    slot: Option<u8>,
) -> Result<(), String> {
    bridge_of(&bridges, slot).stop().await
}

#[tauri::command]
async fn omp_is_running(
    bridges: State<'_, Arc<Bridges>>,
    slot: Option<u8>,
) -> Result<bool, String> {
    Ok(bridge_of(&bridges, slot).is_running().await)
}

/// Conversas do projeto: raiz original (legado) e workspaces de cada chat.
/// Sem projeto, devolve todas — o mesmo recorte do `/resume` do OMP.
#[tauri::command]
async fn omp_sessions(
    store: Projects<'_>,
    workspaces: Workspaces<'_>,
    titles: Titles<'_>,
    library: Library<'_>,
    project_id: Option<String>,
) -> Result<Vec<SessionSummary>, String> {
    let scope_project = project_id.clone();
    let (summaries, index) = match project_id {
        Some(project_id) => {
            let root = project_root(&store, &project_id)?;
            // Sem índice de workspaces (projeto somente leitura, por exemplo)
            // o histórico da raiz original continua acessível.
            let roots = workspaces
                .session_roots(&root)
                .await
                .unwrap_or_else(|_| vec![sessions::plain_path(&root)]);
            let index = workspaces.chat_index(&root).await.unwrap_or_default();
            (sessions::list_in_many(&roots)?, index)
        }
        None => (sessions::list_in(None)?, std::collections::HashMap::new()),
    };
    Ok(summaries
        .into_iter()
        .map(|mut summary| {
            if let Some((chat_id, workspace_id, _project_id)) =
                index.get(&projects::normalize(&summary.path))
            {
                summary.chat_id = Some(chat_id.clone());
                summary.workspace_id = Some(workspace_id.clone());
                summary.project_id = scope_project.clone();
                summary.project_name = scope_project
                    .as_deref()
                    .and_then(|id| store.name_of(id));
            }
            decorate(&titles, &library, summary)
        })
        .collect())
}

/// Conversa completa, com os arquivos que cada mensagem gerou.
///
/// Os cartões de anexo não vivem no JSONL do OMP: o registro é do MicaHub, no
/// workspace da conversa. Sem `chatId` a leitura é só do arquivo.
#[tauri::command]
async fn omp_session_history(
    store: Projects<'_>,
    workspaces: Workspaces<'_>,
    path: String,
    project_id: Option<String>,
    chat_id: Option<String>,
) -> Result<SessionHistory, String> {
    let mut history = sessions::load(Path::new(&path))?;
    if let (Some(project_id), Some(chat_id)) = (project_id, chat_id) {
        if let Ok(root) = project_root(&store, &project_id) {
            if let Ok(turns) = workspaces
                .turn_files(&root, &chat_id, &history.path)
                .await
            {
                for message in &mut history.messages {
                    if let Some(files) = turns.get(&message.id) {
                        message.files = files.clone();
                    }
                }
            }
        }
    }
    Ok(history)
}

/// Resumo de uma sessão (título incluído), para atualizar só ela na lista.
#[tauri::command]
fn omp_session_summary(
    store: Titles<'_>,
    library: Library<'_>,
    path: String,
) -> Result<Option<SessionSummary>, String> {
    Ok(sessions::summary(Path::new(&path))?
        .map(|summary| decorate(&store, &library, summary)))
}

/// Nome escolhido pelo usuário para a conversa. Passa a vencer o título
/// gerado automaticamente e não é sobrescrito por ele.
#[tauri::command]
fn omp_session_rename(store: Titles<'_>, path: String, title: String) -> Result<String, String> {
    let title = titles::sanitize(&title);
    if title.is_empty() {
        return Err("Dê um nome à conversa.".into());
    }
    store.rename(&path, &title)?;
    Ok(title)
}

/// Apaga a conversa do disco e os registros que apontavam para ela.
#[tauri::command]
async fn omp_session_delete(
    store: Projects<'_>,
    workspaces: Workspaces<'_>,
    titles: Titles<'_>,
    library: Library<'_>,
    path: String,
    project_id: Option<String>,
) -> Result<(), String> {
    let session = sessions::ensure_allowed(Path::new(&path))?;
    let plain = sessions::plain_path(&session);
    sessions::delete(&session)?;
    titles.remove(&plain).ok();
    titles.remove(&path).ok();
    library.forget(&plain).ok();
    library.forget(&path).ok();
    if let Some(project_id) = project_id {
        if let Ok(root) = project_root(&store, &project_id) {
            workspaces.forget_session(&root, &plain).await.ok();
        }
    }
    Ok(())
}

/// Categorias personalizadas do histórico, na ordem em que foram criadas.
#[tauri::command]
fn chat_categories(store: Library<'_>) -> Vec<ChatCategory> {
    store.categories()
}

#[tauri::command]
fn chat_category_create(store: Library<'_>, name: String) -> Result<Vec<ChatCategory>, String> {
    store.create(&name)
}

#[tauri::command]
fn chat_category_rename(
    store: Library<'_>,
    id: String,
    name: String,
) -> Result<Vec<ChatCategory>, String> {
    store.rename(&id, &name)
}

/// Exclui a categoria; as conversas dela voltam ao agrupamento por data.
#[tauri::command]
fn chat_category_delete(store: Library<'_>, id: String) -> Result<Vec<ChatCategory>, String> {
    store.remove(&id)
}

/// Move a conversa para uma categoria (`null` remove o agrupamento).
#[tauri::command]
fn chat_session_category(
    store: Library<'_>,
    path: String,
    category: Option<String>,
) -> Result<(), String> {
    store.assign(&path, category.as_deref())
}

/// Fixa ou solta a conversa no topo do histórico.
#[tauri::command]
fn chat_session_pin(store: Library<'_>, path: String, pinned: bool) -> Result<(), String> {
    store.set_pinned(&path, pinned)
}

type Preview<'a> = State<'a, Arc<PreviewWorkspace>>;

/// Sincroniza o preview do workspace da conversa e publica o resultado.
#[tauri::command]
async fn preview_open(
    preview: Preview<'_>,
    store: Projects<'_>,
    workspaces: Workspaces<'_>,
    project_id: String,
    chat_id: String,
) -> Result<PreviewState, String> {
    let root = project_root(&store, &project_id)?;
    let chat = workspaces.chat(&root, &chat_id).await?;
    Ok(preview
        .open_with_entry(
            &project_id,
            &chat.chat_id,
            &chat.workspace_id,
            Path::new(&chat.workspace_path),
            chat.entry.as_deref(),
        )
        .await)
}

/// Arquivo de entrada escolhido no painel (página principal entre várias).
#[tauri::command]
async fn preview_set_entry(
    preview: Preview<'_>,
    store: Projects<'_>,
    workspaces: Workspaces<'_>,
    project_id: String,
    chat_id: String,
    entry: String,
) -> Result<PreviewState, String> {
    let root = project_root(&store, &project_id)?;
    let chat = workspaces.chat(&root, &chat_id).await?;
    let state = preview
        .set_entry(
            &project_id,
            &chat.chat_id,
            &chat.workspace_id,
            Path::new(&chat.workspace_path),
            &entry,
        )
        .await?;
    workspaces
        .set_entry(&root, &chat_id, state.entry.as_deref())
        .await?;
    Ok(state)
}

/// Abre o arquivo sincronizado no aplicativo padrão do sistema.
#[tauri::command]
async fn preview_reveal(
    preview: Preview<'_>,
    store: Projects<'_>,
    workspaces: Workspaces<'_>,
    project_id: String,
    chat_id: String,
) -> Result<(), String> {
    let root = project_root(&store, &project_id)?;
    let chat = workspaces.chat(&root, &chat_id).await?;
    preview
        .open_with_entry(
            &project_id,
            &chat.chat_id,
            &chat.workspace_id,
            Path::new(&chat.workspace_path),
            chat.entry.as_deref(),
        )
        .await;
    preview.reveal(Path::new(&chat.workspace_path)).await
}

/// Reabre uma conversa do histórico no workspace dela.
///
/// Sessão antiga (sem `chatId`) é adotada: o workspace é criado e o cabeçalho
/// da sessão passa a apontar para ele antes do `--resume`.
#[tauri::command]
async fn omp_resume(
    bridges: State<'_, Arc<Bridges>>,
    store: Projects<'_>,
    workspaces: Workspaces<'_>,
    path: String,
    project_id: Option<String>,
    chat_id: Option<String>,
    auto_approve: bool,
    slot: Option<u8>,
    restart: Option<bool>,
    model: Option<String>,
) -> Result<ChatLaunch, String> {
    let bridge = bridge_of(&bridges, slot);
    workspaces::recover_session_backup(Path::new(&path));
    let session = sessions::ensure_allowed(Path::new(&path))?;
    let session_path = sessions::plain_path(&session);
    let project_key = project_id.clone();
    let chat = match project_id {
        Some(project_id) => {
            let root = project_root(&store, &project_id)?;
            match chat_id {
                Some(chat_id) => {
                    let mut chat = workspaces.chat(&root, &chat_id).await?;
                    let same = chat
                        .session_file
                        .as_deref()
                        .map(projects::normalize)
                        .as_deref()
                        == Some(projects::normalize(&session_path).as_str());
                    if !same {
                        // O OMP pode criar um arquivo de continuação para a
                        // mesma conversa. Se o cabeçalho já aponta para o
                        // workspace dela, é a mesma conversa; só o arquivo mudou.
                        let header = workspaces::session_cwd(Path::new(&session_path))
                            .map(|dir| projects::normalize(&dir));
                        let workspace_key = projects::normalize(&chat.workspace_path);
                        let continuation =
                            header.as_deref() == Some(workspace_key.as_str());
                        if continuation {
                            chat = workspaces
                                .set_session(&root, &chat_id, &session_path)
                                .await?;
                        } else if chat.session_file.is_some() {
                            return Err(
                                "A sessão escolhida não pertence a esta conversa.".into()
                            );
                        } else {
                            chat = workspaces
                                .bind_session(&root, &chat_id, Path::new(&session_path))
                                .await?;
                        }
                    } else {
                        // Mesmo arquivo: garante que o cabeçalho aponta para
                        // o workspace antes do `--resume`.
                        chat = workspaces
                            .bind_session(&root, &chat_id, Path::new(&session_path))
                            .await?;
                    }
                    Some(chat)
                }
                None => Some(
                    workspaces
                        .adopt_session(&root, Path::new(&session_path))
                        .await?,
                ),
            }
        }
        None => None,
    };
    let chat = match (chat, project_key.as_deref()) {
        (Some(chat), Some(project_id)) => Some(chat_with_project(chat, project_id)),
        (chat, _) => chat,
    };
    bridge.set_chat(chat.clone());
    // `restart` só é usado quando o reinício é o objetivo (recarregar a
    // configuração de modelos). Abrir a conversa já aberta é no-op.
    let launch = bridge
        .resume(
            Path::new(&session_path),
            chat.as_ref(),
            auto_approve,
            restart.unwrap_or(false),
            model.as_deref(),
        )
        .await?;
    Ok(ChatLaunch { chat, launch })
}

#[cfg(test)]
mod tests {
    #[test]
    fn canais_dos_paineis_sao_distintos() {
        // Dois processos publicando no mesmo canal misturariam as conversas.
        assert_ne!(super::CHANNEL_PRIMARY, super::CHANNEL_SECONDARY);
        assert_eq!(super::CHANNEL_PRIMARY, "omp://event");
        assert_eq!(super::CHANNEL_SECONDARY, "omp://event/2");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // O Instant Preview é servido daqui: o iframe carrega o espelho do
        // projeto por este esquema, sem servidor de desenvolvimento.
        .register_uri_scheme_protocol(preview::SCHEME, |ctx, request| {
            preview::serve(ctx.app_handle(), &request)
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // Atualizações pelo mecanismo oficial do Tauri: o pacote é verificado
        // com a chave pública de `plugins.updater` antes de ser instalado.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // O OMP vai dentro do instalador (`resource_dir/omp/omp.exe`).
            // O caminho é resolvido aqui porque depende de onde o aplicativo
            // foi instalado; nenhum caminho de máquina fica na configuração.
            if let Ok(resources) = app.path().resource_dir() {
                let bundled = resources.join("omp").join("omp.exe");
                if bundled.is_file() {
                    omp::config::set_bundled_path(bundled);
                }
            }
            // Workspace do Instant Preview: espelho de arquivos por projeto,
            // sem processo nenhum. Os dois bridges avisam quando o agente
            // altera um arquivo.
            let preview = PreviewWorkspace::new(app.handle().clone());
            app.manage(Arc::clone(&preview));

            let workspaces = Arc::new(WorkspaceManager::new());
            app.manage(Arc::clone(&workspaces));

            let bridge = Bridge::new(
                app.handle().clone(),
                CHANNEL_PRIMARY,
                Arc::clone(&preview),
                Arc::clone(&workspaces),
            );
            let starter = Arc::clone(&bridge);
            // Painel ao lado: processo próprio, sobe só quando o usuário abre
            // uma segunda conversa.
            let secondary = Bridge::new(
                app.handle().clone(),
                CHANNEL_SECONDARY,
                preview,
                workspaces,
            );
            app.manage(Arc::new(Bridges {
                primary: Arc::clone(&bridge),
                secondary,
            }));

            // Projetos ficam no diretório de configuração do aplicativo.
            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let store = Arc::new(ProjectsStore::load(
                config_dir.join("projects.json"),
            ));
            // O OMP sobe junto com a aplicação, já no workspace da conversa
            // ativa persistida. Um projeto inválido não bloqueia o aplicativo:
            // a seleção é mantida e o problema aparece na interface.
            let startup_cwd = store.active_path().ok().flatten();
            let startup_project = store.active_id();
            let startup_workspaces = Arc::clone(&app.state::<Arc<WorkspaceManager>>());
            app.manage(store);
            // Preferências do aplicativo: marco do onboarding concluído.
            app.manage(Arc::new(PreferencesStore::load(
                config_dir.join("preferences.json"),
            )));
            app.manage(Arc::new(TitlesStore::load(
                config_dir.join("titles.json"),
            )));
            app.manage(Arc::new(LibraryStore::load(
                config_dir.join("library.json"),
            )));
            let providers = Arc::new(ProvidersStore::load(
                config_dir.join("providers.json"),
            ));
            app.manage(Arc::clone(&providers));
            app.manage(Arc::new(InferHubClient::new()));

            // Catálogo e stack são do MicaHub; o `models.yml` do OMP é só o
            // espelho do stack, escrito antes de o processo subir para que a
            // sessão já aceite os modelos escolhidos.
            let models_file = config_dir.join("models.json");
            let first_run = !models_file.exists();
            let models_store = Arc::new(ModelsStore::load(models_file));
            if let Ok(environment) =
                omp::config::resolve(&omp::config::configured_path())
            {
                if first_run {
                    let _ = models_store.seed_from_omp(&environment.executable);
                }
                let key = providers.key_of("inferhub");
                let _ = models_store.apply_to_omp(&environment.executable, key.as_deref());
            }
            app.manage(models_store);

            tauri::async_runtime::spawn(async move {
                let mut chat = None;
                if let (Some(_project), Some(root)) = (&startup_project, &startup_cwd) {
                    if let Ok(Some(active)) =
                        startup_workspaces.active_chat(Path::new(root)).await
                    {
                        chat = Some(active);
                    }
                }
                starter.set_chat(chat.clone());
                // Com projeto ativo, o OMP só sobe no workspace de uma conversa
                // existente: sem conversa, a primeira mensagem cria uma. Sem
                // projeto, mantém o diretório padrão do ambiente.
                let result = match (&chat, &startup_cwd) {
                    (Some(chat), _) => match chat.session_file.as_deref() {
                        Some(session) if Path::new(session).is_file() => {
                            starter
                                .resume(Path::new(session), Some(chat), true, false, None)
                                .await
                        }
                        _ => starter.start(true, Some(chat)).await,
                    },
                    (None, Some(_)) => return,
                    (None, None) => starter.start(true, None).await,
                };
                if let Err(error) = result {
                    starter.fail(error);
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            // Só encerra o OMP quando a janela (e portanto a aplicação) fecha.
            if matches!(event, tauri::WindowEvent::Destroyed) {
                let bridges = window.app_handle().state::<Arc<Bridges>>();
                bridges.primary.shutdown();
                bridges.secondary.shutdown();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_environment,
            projects_state,
            project_add,
            project_activate,
            project_remove,
            project_deactivate,
            chat_active,
            chat_set_preview_dismissed,
            omp_start,
            omp_send,
            read_image,
            omp_abort,
            omp_new_session,
            omp_refresh_state,
            omp_models,
            omp_model_catalog,
            omp_model_roles,
            omp_set_model_role,
            omp_set_thinking_level,
            omp_set_model,
            omp_stop,
            omp_is_running,
            omp_sessions,
            omp_session_history,
            omp_session_summary,
            omp_session_rename,
            omp_session_delete,
            omp_generate_title,
            chat_categories,
            chat_category_create,
            chat_category_rename,
            chat_category_delete,
            chat_session_category,
            chat_session_pin,
            provider_status,
            provider_connect,
            provider_disconnect,
            onboarding_state,
            onboarding_complete,
            inferhub_usage,
            inferhub_model_today,
            models_state,
            models_sync,
            models_set_stack,
            models_set_favorites,
            omp_resume,
            preview_open,
            preview_set_entry,
            preview_reveal
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
