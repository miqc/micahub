mod omp;
mod projects;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{Manager, State};

use omp::{sessions, Bridge, Environment, Launch, SessionHistory, SessionSummary};
use projects::{ProjectsState, ProjectsStore};

type Projects<'a> = State<'a, Arc<ProjectsStore>>;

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
fn get_environment(bridge: State<'_, Arc<Bridge>>) -> Result<Environment, String> {
    bridge.environment()
}

/// Inicia o OMP no diretório do projeto ativo.
///
/// O caminho vem do cadastro de projetos, nunca da interface: assim uma sessão
/// só roda dentro de um workspace que o usuário registrou explicitamente.
#[tauri::command]
async fn omp_start(
    bridge: State<'_, Arc<Bridge>>,
    store: Projects<'_>,
    auto_approve: bool,
) -> Result<Launch, String> {
    let cwd = store.active_path()?;
    Arc::clone(bridge.inner())
        .start(auto_approve, cwd.as_deref().map(Path::new))
        .await
}

#[tauri::command]
async fn omp_send(bridge: State<'_, Arc<Bridge>>, message: String) -> Result<String, String> {
    if message.trim().is_empty() {
        return Err("Mensagem vazia.".into());
    }
    bridge.prompt(&message).await
}

#[tauri::command]
async fn omp_abort(bridge: State<'_, Arc<Bridge>>) -> Result<(), String> {
    bridge.abort().await
}

#[tauri::command]
async fn omp_new_session(bridge: State<'_, Arc<Bridge>>) -> Result<(), String> {
    bridge.new_session().await
}

#[tauri::command]
async fn omp_refresh_state(bridge: State<'_, Arc<Bridge>>) -> Result<(), String> {
    bridge.refresh_state().await
}

#[tauri::command]
async fn omp_models(bridge: State<'_, Arc<Bridge>>) -> Result<(), String> {
    bridge.request_models().await
}

/// Papéis do OMP (default, smol, slow, plan, vision, …) e seus modelos.
#[tauri::command]
fn omp_model_roles(bridge: State<'_, Arc<Bridge>>) -> Result<serde_json::Value, String> {
    let environment = bridge.environment()?;
    let roles = omp::config::model_roles(&environment.executable)?;
    Ok(serde_json::Value::Object(roles))
}

#[tauri::command]
fn omp_set_model_role(
    bridge: State<'_, Arc<Bridge>>,
    role: String,
    model: String,
) -> Result<(), String> {
    let environment = bridge.environment()?;
    omp::config::set_model_role(&environment.executable, &role, &model)
}

#[tauri::command]
async fn omp_model_catalog(bridge: State<'_, Arc<Bridge>>) -> Result<(), String> {
    bridge.request_model_catalog().await
}

#[tauri::command]
async fn omp_set_thinking_level(
    bridge: State<'_, Arc<Bridge>>,
    level: String,
    provider: Option<String>,
    model_id: Option<String>,
) -> Result<(), String> {
    if level.trim().is_empty() {
        return Err("Nível de raciocínio vazio.".into());
    }
    bridge
        .set_thinking_level(&level, provider.as_deref(), model_id.as_deref())
        .await
}

#[tauri::command]
async fn omp_set_model(
    bridge: State<'_, Arc<Bridge>>,
    provider: String,
    model_id: String,
    thinking_level: Option<String>,
    role: Option<String>,
) -> Result<(), String> {
    bridge
        .set_model(
            &provider,
            &model_id,
            thinking_level.as_deref(),
            role.as_deref(),
        )
        .await
}

#[tauri::command]
async fn omp_stop(bridge: State<'_, Arc<Bridge>>) -> Result<(), String> {
    bridge.stop().await
}

#[tauri::command]
async fn omp_is_running(bridge: State<'_, Arc<Bridge>>) -> Result<bool, String> {
    Ok(bridge.is_running().await)
}

/// Conversas salvas pelo OMP no diretório de trabalho informado (o mesmo
/// recorte que o `/resume` faz). Sem diretório, devolve todas.
#[tauri::command]
fn omp_sessions(cwd: Option<String>) -> Result<Vec<SessionSummary>, String> {
    sessions::list_in(cwd.as_deref())
}

#[tauri::command]
fn omp_session_history(path: String) -> Result<SessionHistory, String> {
    sessions::load(Path::new(&path))
}

/// Reabre uma conversa do histórico no OMP.
#[tauri::command]
async fn omp_resume(
    bridge: State<'_, Arc<Bridge>>,
    path: String,
    cwd: Option<String>,
    auto_approve: bool,
) -> Result<Launch, String> {
    let session = sessions::ensure_allowed(Path::new(&path))?;
    let session_path = sessions::plain_path(&session);
    let cwd = cwd.map(PathBuf::from);
    Arc::clone(bridge.inner())
        .resume(Path::new(&session_path), cwd.as_deref(), auto_approve)
        .await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let bridge = Bridge::new(app.handle().clone());
            let starter = Arc::clone(&bridge);
            app.manage(bridge);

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
                window.app_handle().state::<Arc<Bridge>>().shutdown();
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
            omp_resume
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
