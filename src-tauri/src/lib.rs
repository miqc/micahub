mod inferhub;
mod omp;
mod projects;
mod providers;
mod titles;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{Manager, State};

use omp::{sessions, Bridge, Environment, Launch, SessionHistory, SessionSummary};
use projects::{ProjectsState, ProjectsStore};
use titles::TitlesStore;
use inferhub::{Client as InferHubClient, ModelDaily, UsageReport};
use providers::ProvidersStore;

type Projects<'a> = State<'a, Arc<ProjectsStore>>;
type Titles<'a> = State<'a, Arc<TitlesStore>>;
/// Título da conversa: o gerado (se houver) vence o derivado da mensagem.
fn with_generated_title(
    titles: &TitlesStore,
    mut summary: SessionSummary,
) -> SessionSummary {
    if let Some(title) = titles.get(&summary.path) {
        summary.title = title;
    }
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

/// Inicia o OMP no diretório do projeto ativo.
///
/// O caminho vem do cadastro de projetos, nunca da interface: assim uma sessão
/// só roda dentro de um workspace que o usuário registrou explicitamente.
#[tauri::command]
async fn omp_start(
    bridges: State<'_, Arc<Bridges>>,
    store: Projects<'_>,
    auto_approve: bool,
    slot: Option<u8>,
) -> Result<Launch, String> {
    let bridge = bridge_of(&bridges, slot);
    let cwd = store.active_path()?;
    bridge
        .start(auto_approve, cwd.as_deref().map(Path::new))
        .await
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
async fn omp_new_session(
    bridges: State<'_, Arc<Bridges>>,
    slot: Option<u8>,
) -> Result<(), String> {
    bridge_of(&bridges, slot).new_session().await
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

/// Conversas salvas pelo OMP no diretório de trabalho informado (o mesmo
/// recorte que o `/resume` faz). Sem diretório, devolve todas.
#[tauri::command]
fn omp_sessions(
    store: Titles<'_>,
    cwd: Option<String>,
) -> Result<Vec<SessionSummary>, String> {
    Ok(sessions::list_in(cwd.as_deref())?
        .into_iter()
        .map(|summary| with_generated_title(&store, summary))
        .collect())
}

#[tauri::command]
fn omp_session_history(path: String) -> Result<SessionHistory, String> {
    sessions::load(Path::new(&path))
}

/// Resumo de uma sessão (título incluído), para atualizar só ela na lista.
#[tauri::command]
fn omp_session_summary(
    store: Titles<'_>,
    path: String,
) -> Result<Option<SessionSummary>, String> {
    Ok(sessions::summary(Path::new(&path))?
        .map(|summary| with_generated_title(&store, summary)))
}

/// Reabre uma conversa do histórico no OMP.
#[tauri::command]
async fn omp_resume(
    bridges: State<'_, Arc<Bridges>>,
    path: String,
    cwd: Option<String>,
    auto_approve: bool,
    slot: Option<u8>,
) -> Result<Launch, String> {
    let bridge = bridge_of(&bridges, slot);
    let session = sessions::ensure_allowed(Path::new(&path))?;
    let session_path = sessions::plain_path(&session);
    let cwd = cwd.map(PathBuf::from);
    bridge
        .resume(Path::new(&session_path), cwd.as_deref(), auto_approve)
        .await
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
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let bridge = Bridge::new(app.handle().clone(), CHANNEL_PRIMARY);
            let starter = Arc::clone(&bridge);
            // Painel ao lado: processo próprio, sobe só quando o usuário abre
            // uma segunda conversa.
            let secondary = Bridge::new(app.handle().clone(), CHANNEL_SECONDARY);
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
            // O OMP sobe junto com a aplicação, já no projeto ativo persistido.
            // Um projeto inválido não bloqueia o aplicativo: a seleção é mantida
            // e o problema aparece na interface.
            let startup_cwd = store.active_path().ok().flatten();
            app.manage(store);
            app.manage(Arc::new(TitlesStore::load(
                config_dir.join("titles.json"),
            )));
            app.manage(Arc::new(ProvidersStore::load(
                config_dir.join("providers.json"),
            )));
            app.manage(Arc::new(InferHubClient::new()));

            tauri::async_runtime::spawn(async move {
                if let Err(error) = starter
                    .start(true, startup_cwd.as_deref().map(Path::new))
                    .await
                {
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
            omp_generate_title,
            provider_status,
            provider_connect,
            provider_disconnect,
            inferhub_usage,
            inferhub_model_today,
            omp_resume
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
