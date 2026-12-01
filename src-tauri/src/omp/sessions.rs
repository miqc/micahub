//! Histórico de sessões do OMP.
//!
//! O OMP guarda cada conversa em `%USERPROFILE%\.omp\agent\sessions\<cwd>\<data>_<id>.jsonl`.
//! É o mesmo diretório que alimenta o `/resume` da interface de terminal, então
//! o MicaHub lista e reabre exatamente as mesmas conversas.
//!
//! Formato observado (OMP 19.2.1):
//! - `{"type":"title","title":"…"}` (título gerado, pode vir vazio);
//! - `{"type":"session","id":"…","timestamp":"…","cwd":"…","title":"…"}`;
//! - `{"type":"model_change","model":"provider/modelo"}`;
//! - `{"type":"message","message":{"role":"user|assistant|toolResult","content":[…]}}`,
//!   com `content` em blocos `text`, `thinking`, `toolCall` e `toolResult`.
//!
//! Campos desconhecidos são ignorados: o formato evolui entre versões e a
//! interface não deve quebrar por causa de uma entrada nova.

use std::env;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use serde_json::Value;

/// Quantas conversas a lista do histórico devolve.
const MAX_SESSIONS: usize = 80;
/// Quantas mensagens de uma conversa são carregadas ao reabri-la.
const MAX_HISTORY_MESSAGES: usize = 400;
/// Quanto de cada arquivo é lido só para montar a lista (título + 1ª mensagem).
const HEAD_BYTES: u64 = 512 * 1024;
/// Limite do título derivado da primeira mensagem do usuário.
const TITLE_LIMIT: usize = 90;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub path: String,
    pub title: String,
    pub cwd: Option<String>,
    /// Última gravação do arquivo, em milissegundos desde a época.
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryMessage {
    pub id: String,
    pub role: String,
    pub text: String,
    pub thinking: String,
    pub provider: Option<String>,
    pub model: Option<String>,
    /// Instante da entrada (ISO 8601), como está no arquivo da sessão.
    pub at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionHistory {
    pub id: String,
    pub path: String,
    pub title: Option<String>,
    pub cwd: Option<String>,
    pub messages: Vec<HistoryMessage>,
}

fn home_dir() -> Option<PathBuf> {
    env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(PathBuf::from))
}

/// Diretório raiz das sessões do OMP (sobrescrito possível para desenvolvimento).
pub fn root() -> Option<PathBuf> {
    if let Some(dir) = env::var_os("MICAHUB_OMP_SESSIONS") {
        return Some(PathBuf::from(dir));
    }
    home_dir().map(|home| home.join(".omp").join("agent").join("sessions"))
}

/// Aceita apenas arquivos `.jsonl` dentro do diretório de sessões do OMP:
/// o caminho vem da interface e não pode virar leitura arbitrária do disco.
pub fn ensure_allowed(path: &Path) -> Result<PathBuf, String> {
    let root = root().ok_or_else(|| "Diretório de sessões do OMP não encontrado.".to_string())?;
    let canonical_root = fs::canonicalize(&root)
        .map_err(|_| format!("Diretório de sessões indisponível: {}", root.display()))?;
    let canonical = fs::canonicalize(path)
        .map_err(|_| format!("Sessão não encontrada: {}", path.display()))?;
    if !canonical.starts_with(&canonical_root) {
        return Err("A sessão escolhida está fora do diretório do OMP.".into());
    }
    let is_jsonl = canonical
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("jsonl"))
        .unwrap_or(false);
    if !is_jsonl {
        return Err("Arquivo de sessão inválido.".into());
    }
    Ok(canonical)
}

/// Lista as conversas de um diretório de trabalho — o mesmo recorte que o
/// `/resume` do OMP faz. `None` mantém o comportamento antigo (todos).
///
/// O filtro acontece antes do limite: um projeto movimentado não pode ser
/// escondido pelo volume de sessões de outros diretórios.
pub fn list_in(cwd: Option<&str>) -> Result<Vec<SessionSummary>, String> {
    let root = root().ok_or_else(|| "Diretório de sessões do OMP não encontrado.".to_string())?;
    if !root.is_dir() {
        return Ok(Vec::new());
    }

    let wanted = cwd.map(crate::projects::normalize).filter(|dir| !dir.is_empty());

    let mut files: Vec<(u64, PathBuf)> = Vec::new();
    collect(&root, 0, &mut files);
    files.sort_by(|a, b| b.0.cmp(&a.0));
    if wanted.is_none() {
        files.truncate(MAX_SESSIONS);
    }

    let mut sessions = Vec::new();
    for (updated_at, path) in files {
        let Some(summary) = summarize(&path, updated_at) else {
            continue;
        };
        if let Some(dir) = &wanted {
            // Sessão sem `cwd` no cabeçalho não pertence a um projeto conhecido.
            let belongs = summary
                .cwd
                .as_deref()
                .map(crate::projects::normalize)
                .is_some_and(|session_dir| &session_dir == dir);
            if !belongs {
                continue;
            }
        }
        sessions.push(summary);
        if sessions.len() >= MAX_SESSIONS {
            break;
        }
    }
    Ok(sessions)
}

fn collect(dir: &Path, depth: usize, out: &mut Vec<(u64, PathBuf)>) {
    // Sessões ficam em `<sessions>/<diretório codificado>/<arquivo>.jsonl`.
    if depth > 2 {
        return;
    }
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect(&path, depth + 1, out);
            continue;
        }
        let is_jsonl = path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("jsonl"))
            .unwrap_or(false);
        if !is_jsonl {
            continue;
        }
        let updated = entry
            .metadata()
            .ok()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0);
        out.push((updated, path));
    }
}

/// Lê só o começo do arquivo: cabeçalho, título e primeira mensagem.
fn summarize(path: &Path, updated_at: u64) -> Option<SessionSummary> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file.take(HEAD_BYTES));

    let mut id = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or_default()
        .to_string();
    let mut title = String::new();
    let mut cwd: Option<String> = None;
    let mut first_message = String::new();
    let mut has_session = false;

    for line in reader.lines() {
        let Ok(line) = line else { break };
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        match kind(&value) {
            "title" => {
                if let Some(text) = value.get("title").and_then(Value::as_str) {
                    title = text.trim().to_string();
                }
            }
            "title_change" => {
                if let Some(text) = value.get("title").and_then(Value::as_str) {
                    let text = text.trim();
                    if !text.is_empty() {
                        title = text.to_string();
                    }
                }
            }
            "session" => {
                has_session = true;
                if let Some(session_id) = string_field(&value, "id") {
                    id = session_id;
                }
                if let Some(dir) = string_field(&value, "cwd") {
                    cwd = Some(dir);
                }
                if title.is_empty() {
                    if let Some(session_title) = string_field(&value, "title") {
                        title = session_title.trim().to_string();
                    }
                }
            }
            "message" => {
                if first_message.is_empty() && is_user(&value) {
                    first_message = message_text(&value);
                }
            }
            _ => {}
        }
        if has_session && !title.is_empty() && !first_message.is_empty() {
            break;
        }
    }

    if !has_session {
        return None;
    }

    let title = if title.is_empty() {
        let derived = first_line(&first_message);
        if derived.is_empty() {
            // Sessão aberta e nunca usada: fica fora do histórico.
            return None;
        }
        derived
    } else {
        title
    };

    Some(SessionSummary {
        id,
        path: path.display().to_string(),
        title,
        cwd,
        updated_at,
    })
}

/// Lê a conversa completa de um arquivo de sessão.
pub fn load(path: &Path) -> Result<SessionHistory, String> {
    let path = ensure_allowed(path)?;
    let file =
        File::open(&path).map_err(|error| format!("Não foi possível abrir a sessão: {error}"))?;
    let reader = BufReader::new(file);

    let mut id = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or_default()
        .to_string();
    let mut title: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut messages: Vec<HistoryMessage> = Vec::new();

    for line in reader.lines() {
        let Ok(line) = line else { continue };
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        match kind(&value) {
            "title" => {
                let text = string_field(&value, "title").unwrap_or_default();
                let text = text.trim();
                if !text.is_empty() {
                    title = Some(text.to_string());
                }
            }
            "title_change" => {
                let text = string_field(&value, "title").unwrap_or_default();
                let text = text.trim();
                if !text.is_empty() {
                    title = Some(text.to_string());
                }
            }
            "session" => {
                if let Some(session_id) = string_field(&value, "id") {
                    id = session_id;
                }
                cwd = string_field(&value, "cwd");
                if title.is_none() {
                    title = string_field(&value, "title").filter(|text| !text.trim().is_empty());
                }
            }
            "message" => {
                if let Some(message) = history_message(&value) {
                    messages.push(message);
                }
            }
            _ => {}
        }
    }

    if messages.len() > MAX_HISTORY_MESSAGES {
        messages.drain(..messages.len() - MAX_HISTORY_MESSAGES);
    }

    Ok(SessionHistory {
        id,
        path: plain_path(&path),
        title,
        cwd,
        messages,
    })
}

/// `canonicalize` no Windows devolve o caminho com o prefixo `\\?\`. O OMP e
/// a interface trabalham com o caminho normal, então ele é removido aqui.
pub fn plain_path(path: &Path) -> String {
    let text = path.display().to_string();
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
}

fn kind(value: &Value) -> &str {
    value.get("type").and_then(Value::as_str).unwrap_or("")
}

fn string_field(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn role(value: &Value) -> &str {
    value
        .get("message")
        .and_then(|message| message.get("role"))
        .and_then(Value::as_str)
        .unwrap_or("")
}

fn is_user(value: &Value) -> bool {
    role(value) == "user"
}

/// Converte uma entrada `message` em uma bolha do MicaHub, se ela for legível.
fn history_message(value: &Value) -> Option<HistoryMessage> {
    let message = value.get("message")?;
    let role = role(value);
    if role != "user" && role != "assistant" {
        return None;
    }

    let mut text = String::new();
    let mut thinking = String::new();
    if let Some(items) = message.get("content").and_then(Value::as_array) {
        for item in items {
            match item.get("type").and_then(Value::as_str).unwrap_or("") {
                "text" => {
                    if let Some(chunk) = item.get("text").and_then(Value::as_str) {
                        text.push_str(chunk);
                    }
                }
                "thinking" => {
                    if let Some(chunk) = item.get("thinking").and_then(Value::as_str) {
                        thinking.push_str(chunk);
                    }
                }
                _ => {}
            }
        }
    }

    if role == "assistant" && text.trim().is_empty() && thinking.trim().is_empty() {
        // Turno só com ferramentas: não há o que mostrar como resposta.
        return None;
    }
    if role == "user" && text.trim().is_empty() {
        return None;
    }

    let at = string_field(value, "timestamp");
    let id = string_field(value, "id")
        .or_else(|| at.as_ref().map(|stamp| format!("entry-{stamp}")))
        .unwrap_or_else(|| "entry".to_string());

    Some(HistoryMessage {
        id,
        role: role.to_string(),
        text,
        thinking,
        provider: string_field(message, "provider"),
        model: string_field(message, "model"),
        at,
    })
}

/// Texto da primeira mensagem do usuário, usado como título.
fn message_text(value: &Value) -> String {
    let Some(items) = value
        .get("message")
        .and_then(|message| message.get("content"))
        .and_then(Value::as_array)
    else {
        return String::new();
    };
    for item in items {
        if item.get("type").and_then(Value::as_str) == Some("text") {
            if let Some(text) = item.get("text").and_then(Value::as_str) {
                return text.to_string();
            }
        }
    }
    String::new()
}

fn first_line(text: &str) -> String {
    let line = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    let compact = line.split_whitespace().collect::<Vec<_>>().join(" ");
    if compact.chars().count() <= TITLE_LIMIT {
        return compact;
    }
    let head: String = compact.chars().take(TITLE_LIMIT).collect();
    format!("{head}…")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "micahub-sessions-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("criar raiz de sessões");
        dir
    }

    fn write_session(root: &Path, folder: &str, name: &str, cwd: &str, title: &str) {
        let dir = root.join(folder);
        fs::create_dir_all(&dir).unwrap();
        let body = format!(
            "{{\"type\":\"session\",\"id\":\"{name}\",\"cwd\":{cwd_json},\"title\":\"{title}\"}}\n\
             {{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":[{{\"type\":\"text\",\"text\":\"primeira mensagem\"}}]}}}}\n",
            cwd_json = serde_json::to_string(cwd).unwrap(),
        );
        fs::write(dir.join(format!("{name}.jsonl")), body).unwrap();
    }

    /// O recorte por diretório é o que dá a cada projeto o seu histórico.
    #[test]
    fn historico_e_recortado_por_diretorio() {
        let root = temp_root("scope");
        write_session(&root, "a", "s1", r"C:\proj\alpha", "Alpha um");
        write_session(&root, "a", "s2", r"C:\proj\alpha", "Alpha dois");
        write_session(&root, "b", "s3", r"C:/proj/beta", "Beta um");

        // A variável é global no processo: os testes deste módulo rodam em
        // série para não disputar a raiz.
        std::env::set_var("MICAHUB_OMP_SESSIONS", &root);

        let alpha = list_in(Some(r"C:\proj\ALPHA")).unwrap();
        assert_eq!(alpha.len(), 2);
        assert!(alpha.iter().all(|item| item.title.starts_with("Alpha")));

        let beta = list_in(Some("C:/proj/beta/")).unwrap();
        assert_eq!(beta.len(), 1);
        assert_eq!(beta[0].title, "Beta um");

        // Diretório sem sessões não herda conversas de outros.
        assert!(list_in(Some("C:/proj/gamma")).unwrap().is_empty());

        // Sem recorte explícito continua listando tudo (compatibilidade).
        assert_eq!(list_in(None).unwrap().len(), 3);

        std::env::remove_var("MICAHUB_OMP_SESSIONS");
        fs::remove_dir_all(&root).ok();
    }
}
