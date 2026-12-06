//! Projetos do MicaHub: pastas de trabalho registradas pelo usuário.
//!
//! O diretório do agente é sempre o de um projeto registrado — nunca um caminho
//! arbitrário vindo da interface. A lista vive em `projects.json` no diretório
//! de configuração do aplicativo e a gravação é atômica (arquivo temporário +
//! rename), para uma queda no meio não deixar o arquivo pela metade.
//!
//! Regras:
//! - um projeto é identificado pelo caminho normalizado; cadastrar de novo o
//!   mesmo diretório apenas o reativa (sem duplicar);
//! - a pasta precisa existir e ser legível no momento do cadastro;
//! - remover o projeto ativo limpa a seleção, em vez de escolher outro por
//!   conta própria.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Versão do formato do arquivo de projetos.
const STORE_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    /// Chave estável derivada do caminho normalizado.
    pub id: String,
    pub name: String,
    pub path: String,
    /// Última vez que o projeto foi aberto, em milissegundos desde a época.
    pub last_opened_at: u64,
}

/// Projeto como a interface precisa vê-lo: com o estado atual do diretório.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectView {
    pub id: String,
    pub name: String,
    pub path: String,
    pub exists: bool,
    /// Motivo legível quando o diretório não pode ser usado.
    pub problem: Option<String>,
    pub last_opened_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectsState {
    pub active_id: Option<String>,
    pub items: Vec<ProjectView>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Store {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    active_id: Option<String>,
    #[serde(default)]
    items: Vec<Project>,
}

/// Normaliza o caminho para comparar e identificar: separador `/`, sem o
/// prefixo verbatim do Windows, sem barra final e em minúsculas.
pub fn normalize(path: &str) -> String {
    let mut value = path.trim().replace('\\', "/");
    if let Some(stripped) = value.strip_prefix("//?/") {
        value = stripped.to_string();
    }
    while value.len() > 3 && value.ends_with('/') {
        value.pop();
    }
    if value.len() >= 2 && value.as_bytes()[1] == b':' {
        value = value.to_lowercase();
    }
    value
}

fn project_name(path: &str) -> String {
    let trimmed = path.trim_end_matches(['/', '\\']);
    let name = trimmed
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(trimmed)
        .to_string();
    if name.is_empty() {
        trimmed.to_string()
    } else {
        name
    }
}

/// Verifica se o diretório existe e pode ser lido.
pub fn check_directory(path: &str) -> Result<(), String> {
    let dir = Path::new(path);
    match fs::metadata(dir) {
        Err(_) => Err("Diretório não encontrado.".into()),
        Ok(meta) if !meta.is_dir() => Err("O caminho não é uma pasta.".into()),
        Ok(_) => match fs::read_dir(dir) {
            Ok(_) => Ok(()),
            Err(error) => Err(format!("Sem permissão para ler a pasta: {error}")),
        },
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

impl Store {
    fn sanitize(mut self) -> Self {
        self.version = STORE_VERSION;
        // Duplicatas de uma versão antiga do arquivo não sobrevivem à leitura.
        let mut seen = Vec::new();
        self.items.retain(|item| {
            let key = normalize(&item.path);
            if key.is_empty() || seen.contains(&key) {
                return false;
            }
            seen.push(key);
            true
        });
        if let Some(active) = &self.active_id {
            if !self.items.iter().any(|item| &item.id == active) {
                self.active_id = None;
            }
        }
        self
    }

    fn active(&self) -> Option<&Project> {
        let id = self.active_id.as_ref()?;
        self.items.iter().find(|item| &item.id == id)
    }

    fn view(&self) -> ProjectsState {
        ProjectsState {
            active_id: self.active_id.clone(),
            items: self
                .items
                .iter()
                .map(|item| {
                    let problem = check_directory(&item.path).err();
                    ProjectView {
                        id: item.id.clone(),
                        name: item.name.clone(),
                        path: item.path.clone(),
                        exists: problem.is_none(),
                        problem,
                        last_opened_at: item.last_opened_at,
                    }
                })
                .collect(),
        }
    }
}

/// Store em arquivo único, com a lista em memória para leitura barata.
pub struct ProjectsStore {
    file: PathBuf,
    inner: std::sync::Mutex<Store>,
}

impl ProjectsStore {
    pub fn load(file: PathBuf) -> Self {
        let store = fs::read_to_string(&file)
            .ok()
            .and_then(|raw| serde_json::from_str::<Store>(&raw).ok())
            .unwrap_or_default()
            .sanitize();
        Self {
            file,
            inner: std::sync::Mutex::new(store),
        }
    }

    fn persist(&self, store: &Store) -> Result<(), String> {
        if let Some(parent) = self.file.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Falha ao criar a pasta de configuração: {error}"))?;
        }
        let json = serde_json::to_string_pretty(store)
            .map_err(|error| format!("Falha ao serializar os projetos: {error}"))?;
        let temp = self.file.with_extension("json.tmp");
        fs::write(&temp, json)
            .map_err(|error| format!("Falha ao gravar os projetos: {error}"))?;
        fs::rename(&temp, &self.file)
            .map_err(|error| format!("Falha ao concluir a gravação dos projetos: {error}"))
    }

    /// Caminho do projeto ativo, se ele ainda for utilizável.
    pub fn active_path(&self) -> Result<Option<String>, String> {
        let store = self
            .inner
            .lock()
            .map_err(|_| "Estado de projetos indisponível.".to_string())?;
        let Some(project) = store.active() else {
            return Ok(None);
        };
        check_directory(&project.path).map_err(|problem| {
            format!(
                "O projeto \"{}\" não pode ser usado: {problem} Selecione outra pasta.",
                project.name
            )
        })?;
        Ok(Some(project.path.clone()))
    }

    /// Caminho de um projeto cadastrado, validado no disco.
    pub fn path_of(&self, id: &str) -> Result<String, String> {
        let store = self
            .inner
            .lock()
            .map_err(|_| "Estado de projetos indisponível.".to_string())?;
        let project = store
            .items
            .iter()
            .find(|item| item.id == id)
            .ok_or_else(|| "Projeto não encontrado.".to_string())?;
        check_directory(&project.path).map_err(|problem| {
            format!(
                "O projeto \"{}\" não pode ser usado: {problem}",
                project.name
            )
        })?;
        Ok(project.path.clone())
    }

    /// Nome exibido de um projeto cadastrado.
    pub fn name_of(&self, id: &str) -> Option<String> {
        let store = self.inner.lock().ok()?;
        store
            .items
            .iter()
            .find(|item| item.id == id)
            .map(|item| item.name.clone())
    }

    /// Id do projeto ativo, se houver.
    pub fn active_id(&self) -> Option<String> {
        self.inner.lock().ok()?.active_id.clone()
    }

    pub fn state(&self) -> Result<ProjectsState, String> {
        let store = self
            .inner
            .lock()
            .map_err(|_| "Estado de projetos indisponível.".to_string())?;
        Ok(store.view())
    }

    /// Cadastra (ou reativa) um diretório e o torna o projeto ativo.
    pub fn add(&self, path: &str) -> Result<ProjectsState, String> {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err("Nenhuma pasta informada.".into());
        }
        let absolute = Path::new(trimmed);
        if !absolute.is_absolute() {
            return Err("Selecione o caminho completo da pasta.".into());
        }
        check_directory(trimmed)?;

        let id = normalize(trimmed);
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado de projetos indisponível.".to_string())?;

        if let Some(existing) = store.items.iter_mut().find(|item| item.id == id) {
            // A mesma pasta pode ter sido movida/renomeada na origem: o caminho
            // exibido é atualizado, sem criar um segundo projeto.
            existing.path = trimmed.to_string();
            existing.last_opened_at = now_ms();
        } else {
            store.items.push(Project {
                id: id.clone(),
                name: project_name(trimmed),
                path: trimmed.to_string(),
                last_opened_at: now_ms(),
            });
        }
        store.active_id = Some(id);
        let view = store.view();
        self.persist(&store)?;
        Ok(view)
    }

    pub fn activate(&self, id: &str) -> Result<ProjectsState, String> {
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado de projetos indisponível.".to_string())?;
        let Some(project) = store.items.iter_mut().find(|item| item.id == id) else {
            return Err("Projeto não encontrado.".into());
        };
        check_directory(&project.path).map_err(|problem| {
            format!(
                "O projeto \"{}\" não pode ser usado: {problem}",
                project.name
            )
        })?;
        project.last_opened_at = now_ms();
        store.active_id = Some(id.to_string());
        let view = store.view();
        self.persist(&store)?;
        Ok(view)
    }

    /// Volta ao diretório padrão do OMP sem esquecer os projetos cadastrados.
    pub fn deactivate(&self) -> Result<ProjectsState, String> {
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado de projetos indisponível.".to_string())?;
        store.active_id = None;
        let view = store.view();
        self.persist(&store)?;
        Ok(view)
    }

    pub fn remove(&self, id: &str) -> Result<ProjectsState, String> {
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado de projetos indisponível.".to_string())?;
        store.items.retain(|item| item.id != id);
        if store.active_id.as_deref() == Some(id) {
            // Nada de escolher outro projeto por conta própria.
            store.active_id = None;
        }
        let view = store.view();
        self.persist(&store)?;
        Ok(view)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "micahub-projects-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        fs::create_dir_all(&dir).expect("criar diretório temporário");
        dir.join("projects.json")
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "micahub-project-dir-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        fs::create_dir_all(&dir).expect("criar pasta de projeto");
        dir
    }

    #[test]
    fn normaliza_caminhos_para_comparar() {
        assert_eq!(normalize(r"C:\Work\App\"), "c:/work/app");
        assert_eq!(normalize("C:/Work/App"), "c:/work/app");
        assert_eq!(normalize(r"\\?\C:\Work\App"), "c:/work/app");
        assert_eq!(normalize("/home/user/app/"), "/home/user/app");
        assert_eq!(normalize("  "), "");
    }

    #[test]
    fn nome_do_projeto_e_ultimo_segmento() {
        assert_eq!(project_name(r"D:\work\micahub"), "micahub");
        assert_eq!(project_name("/home/user/app/"), "app");
        // Raiz de unidade: não há segmento depois da barra, então o nome é a
        // própria unidade (exibida como "D:").
        assert_eq!(project_name(r"D:\"), "D:");
    }

    #[test]
    fn cadastro_deduplica_e_ativa() {
        let file = temp_file("dedupe");
        let a = temp_dir("a");
        let store = ProjectsStore::load(file.clone());

        let first = store.add(&a.display().to_string()).expect("cadastrar");
        assert_eq!(first.items.len(), 1);
        assert!(first.active_id.is_some());

        // Mesma pasta com barra final e outra caixa não duplica.
        let again = store
            .add(&format!("{}/", a.display().to_string().replace('\\', "/")))
            .expect("recadastrar");
        assert_eq!(again.items.len(), 1);
        assert_eq!(again.active_id, first.active_id);

        // Persistiu: uma nova instância lê o mesmo estado.
        let reloaded = ProjectsStore::load(file.clone());
        let state = reloaded.state().unwrap();
        assert_eq!(state.items.len(), 1);
        assert_eq!(state.active_id, first.active_id);

        fs::remove_dir_all(a).ok();
        fs::remove_dir_all(file.parent().unwrap()).ok();
    }

    #[test]
    fn pasta_inexistente_nao_e_cadastrada() {
        let file = temp_file("missing");
        let store = ProjectsStore::load(file.clone());
        let missing = temp_dir("gone").join("nao-existe");
        let error = store.add(&missing.display().to_string()).unwrap_err();
        assert!(error.contains("não encontrado"));
        assert!(store.state().unwrap().items.is_empty());
        fs::remove_dir_all(file.parent().unwrap()).ok();
    }

    #[test]
    fn caminho_relativo_e_recusado() {
        let file = temp_file("relative");
        let store = ProjectsStore::load(file.clone());
        assert!(store.add("pasta/relativa").is_err());
        assert!(store.add("   ").is_err());
        fs::remove_dir_all(file.parent().unwrap()).ok();
    }

    #[test]
    fn remover_ativo_limpa_selecao_sem_escolher_outro() {
        let file = temp_file("remove");
        let a = temp_dir("ra");
        let b = temp_dir("rb");
        let store = ProjectsStore::load(file.clone());
        store.add(&a.display().to_string()).unwrap();
        let state = store.add(&b.display().to_string()).unwrap();
        let active = state.active_id.clone().unwrap();

        let after = store.remove(&active).unwrap();
        assert_eq!(after.items.len(), 1);
        assert_eq!(after.active_id, None);

        // Sem projeto ativo, não há caminho para o agente.
        assert_eq!(store.active_path().unwrap(), None);

        fs::remove_dir_all(a).ok();
        fs::remove_dir_all(b).ok();
        fs::remove_dir_all(file.parent().unwrap()).ok();
    }

    #[test]
    fn projeto_que_sumiu_do_disco_vira_problema_visivel() {
        let file = temp_file("vanish");
        let dir = temp_dir("vanish-dir");
        let store = ProjectsStore::load(file.clone());
        let state = store.add(&dir.display().to_string()).unwrap();
        assert!(state.items[0].exists);

        fs::remove_dir_all(&dir).unwrap();

        let state = store.state().unwrap();
        assert!(!state.items[0].exists);
        assert!(state.items[0].problem.is_some());
        // E o agente não pode ser iniciado nesse diretório.
        assert!(store.active_path().is_err());

        fs::remove_dir_all(file.parent().unwrap()).ok();
    }

    #[test]
    fn desativar_mantem_os_projetos_cadastrados() {
        let file = temp_file("deactivate");
        let a = temp_dir("da");
        let store = ProjectsStore::load(file.clone());
        store.add(&a.display().to_string()).unwrap();

        let state = store.deactivate().unwrap();
        assert_eq!(state.items.len(), 1);
        assert_eq!(state.active_id, None);
        assert_eq!(store.active_path().unwrap(), None);

        // Persistiu: reabrir o app não volta para o projeto antigo.
        let reloaded = ProjectsStore::load(file.clone());
        assert_eq!(reloaded.state().unwrap().active_id, None);

        fs::remove_dir_all(a).ok();
        fs::remove_dir_all(file.parent().unwrap()).ok();
    }

    #[test]
    fn arquivo_corrompido_nao_derruba_o_aplicativo() {
        let file = temp_file("corrupt");
        fs::write(&file, "{ nao é json").unwrap();
        let store = ProjectsStore::load(file.clone());
        assert!(store.state().unwrap().items.is_empty());
        fs::remove_dir_all(file.parent().unwrap()).ok();
    }
}
