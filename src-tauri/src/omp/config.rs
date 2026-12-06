//! Resolução do executável do OMP e configurações básicas do MVP.
//!
//! O caminho configurado por padrão é o launcher `omp.bat` informado pelo usuário.
//! Esse launcher é um script Python que atualiza preços e então executa o
//! `omp.exe` real herdando stdio. Investigando o script (`omp.py`), verificamos
//! que ele usa `argparse` com `parse_known_args()`, e por isso `--mode` é
//! interpretado como abreviação de `--models-path`: a flag `--mode rpc` nunca
//! chega ao binário (o OMP cai em modo print e fica esperando EOF no stdin).
//!
//! Por isso o MicaHub resolve o binário real do OMP espelhando a mesma busca do
//! launcher e fala RPC diretamente com ele. O caminho `.bat` continua sendo o
//! valor configurado e é exibido na interface.

use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{Map, Value};

pub const DEFAULT_OMP_PATH: &str = r"D:\Users\micael.leal\Desktop\Docs\joaq\omp.bat";

/// Caminho do OMP configurado (variável de ambiente opcional para desenvolvimento).
pub fn configured_path() -> PathBuf {
    env::var_os("MICAHUB_OMP_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(DEFAULT_OMP_PATH))
}

/// Diretório de trabalho inicial da sessão.
pub fn working_directory() -> PathBuf {
    if let Some(dir) = env::var_os("MICAHUB_WORKDIR") {
        return PathBuf::from(dir);
    }
    home_dir().unwrap_or_else(|| PathBuf::from("."))
}

fn home_dir() -> Option<PathBuf> {
    env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(PathBuf::from))
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    /// Caminho configurado (o launcher `.bat` por padrão).
    pub configured_path: String,
    /// Binário que o MicaHub realmente executa.
    pub executable: String,
    pub working_directory: String,
    pub exists: bool,
    /// Explica quando o launcher é contornado.
    pub note: Option<String>,
}

/// Resolve o binário do OMP a partir do caminho configurado.
pub fn resolve(path: &Path) -> Result<Environment, String> {
    let configured = path.display().to_string();
    let working_directory = working_directory().display().to_string();

    let is_wrapper = path
        .extension()
        .map(|ext| {
            let ext = ext.to_string_lossy().to_ascii_lowercase();
            ext == "bat" || ext == "cmd"
        })
        .unwrap_or(false);

    if !is_wrapper {
        if !path.is_file() {
            return Err(format!(
                "Executável do OMP não encontrado em {configured}. Ajuste o caminho nas configurações."
            ));
        }
        return Ok(Environment {
            configured_path: configured,
            executable: path.display().to_string(),
            working_directory,
            exists: true,
            note: None,
        });
    }

    let binary = find_omp_binary().ok_or_else(|| {
        format!(
            "O caminho configurado é um launcher ({configured}), mas não encontrei o omp.exe.\n\
             Procurei em %LOCALAPPDATA%\\omp\\omp.exe, %ProgramFiles%\\omp\\omp.exe e no PATH."
        )
    })?;

    Ok(Environment {
        configured_path: configured,
        executable: binary.display().to_string(),
        working_directory,
        exists: true,
        note: Some(
            "O launcher .bat repassa argumentos por argparse e consome --mode antes do OMP. \
             O MicaHub executa o omp.exe diretamente em modo RPC."
                .to_string(),
        ),
    })
}

/// Mesma ordem de busca usada por `omp.py` (`find_omp_binary`).
fn find_omp_binary() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local).join("omp").join("omp.exe"));
    }
    if let Some(program_files) = env::var_os("ProgramFiles") {
        candidates.push(PathBuf::from(program_files).join("omp").join("omp.exe"));
    }
    for candidate in candidates {
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    let path_var = env::var_os("PATH")?;
    env::split_paths(&path_var)
        .map(|dir| dir.join("omp.exe"))
        .find(|candidate| candidate.is_file())
}

/// Papéis do OMP e o modelo atribuído a cada um (`modelRoles` na config).
///
/// O OMP guarda isso na configuração dele, não no protocolo RPC: o valor é
/// `"provider/modelo[:nível]"`. Lemos e escrevemos pelo próprio CLI do OMP,
/// mesclando com o que já existe para não derrubar papéis não editados.
fn config_command(executable: &str, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new(executable);
    command.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = command
        .output()
        .map_err(|error| format!("Não foi possível executar o OMP para ler a configuração: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "O OMP recusou a operação de configuração: {}",
            stderr.trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

/// Diretório de configuração do OMP (`omp config path`), onde vive o `models.yml`.
pub fn agent_dir(executable: &str) -> Result<PathBuf, String> {
    let raw = config_command(executable, &["config", "path"])?;
    let line = raw.lines().last().unwrap_or("").trim();
    if line.is_empty() {
        return Err("O OMP não informou o diretório de configuração.".into());
    }
    Ok(PathBuf::from(line))
}

/// Lê `modelRoles` como mapa papel → `provider/modelo[:nível]`.
pub fn model_roles(executable: &str) -> Result<Map<String, Value>, String> {
    let raw = config_command(executable, &["config", "get", "modelRoles", "--json"])?;
    let parsed: Value = serde_json::from_str(raw.trim())
        .map_err(|error| format!("Resposta inesperada do OMP ao ler os papéis: {error}"))?;
    Ok(parsed
        .get("value")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default())
}

/// Atribui um modelo a um papel, preservando os demais.
pub fn set_model_role(executable: &str, role: &str, model: &str) -> Result<(), String> {
    let role = role.trim();
    let model = model.trim();
    if role.is_empty() || model.is_empty() {
        return Err("Papel e modelo são obrigatórios.".into());
    }
    // Só aceita o formato que o próprio OMP usa: provider/modelo[:nível].
    if !model.contains('/') || model.contains('"') || model.contains('\\') {
        return Err("Modelo inválido para atribuição de papel.".into());
    }

    let mut roles = model_roles(executable)?;
    roles.insert(role.to_string(), Value::String(model.to_string()));
    let payload = serde_json::to_string(&Value::Object(roles))
        .map_err(|error| format!("Falha ao montar a configuração de papéis: {error}"))?;
    config_command(executable, &["config", "set", "modelRoles", &payload])?;
    Ok(())
}
