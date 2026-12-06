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
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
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
/// Quanto do fim de cada arquivo é lido para achar a última mensagem.
const TAIL_BYTES: u64 = 96 * 1024;
/// Teto do que se volta no arquivo procurando a última mensagem.
const TAIL_LIMIT: u64 = 8 * 1024 * 1024;
/// Limite do título derivado da primeira mensagem do usuário.
const TITLE_LIMIT: usize = 52;

/// Cadeado dos testes que trocam a raiz de sessões por variável de ambiente.
#[cfg(test)]
pub static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub path: String,
    pub title: String,
    pub cwd: Option<String>,
    /// Instante da última mensagem da conversa, em milissegundos desde a
    /// época. Não é a data do arquivo: abrir uma conversa grava registros de
    /// ativação e isso não pode ser confundido com atividade.
    pub updated_at: u64,
    /// Categoria personalizada (`library.json`); preenchida por quem lista.
    pub category: Option<String>,
    /// Fixada no topo do histórico (`library.json`); preenchida por quem lista.
    pub pinned: bool,
    /// Conversa dona desta sessão, quando o índice de workspaces já a conhece.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    /// Nome do projeto, para o histórico não exibir o diretório do workspace.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryMessage {
    pub id: String,
    pub role: String,
    /// Arquivos que esta mensagem gerou (registrados pelo MicaHub, não pelo
    /// OMP). Vazio na leitura do arquivo; quem lista preenche.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<crate::workspaces::TurnFile>,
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
    /// Modelo com que a conversa estava sendo usada (`provider/modelo`), como
    /// o OMP gravou. Pode não existir mais no catálogo atual.
    pub model: Option<String>,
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
    let wanted = cwd
        .map(crate::projects::normalize)
        .filter(|dir| !dir.is_empty())
        .into_iter()
        .collect::<Vec<_>>();
    list_filtered(if wanted.is_empty() { None } else { Some(wanted) })
}

/// Lista as conversas de vários diretórios de trabalho ao mesmo tempo: a raiz
/// original do projeto (sessões legadas) e o workspace de cada chat.
pub fn list_in_many(cwds: &[String]) -> Result<Vec<SessionSummary>, String> {
    let wanted = cwds
        .iter()
        .map(|dir| crate::projects::normalize(dir))
        .filter(|dir| !dir.is_empty())
        .collect::<Vec<_>>();
    list_filtered(if wanted.is_empty() { None } else { Some(wanted) })
}

fn list_filtered(wanted: Option<Vec<String>>) -> Result<Vec<SessionSummary>, String> {
    let root = root().ok_or_else(|| "Diretório de sessões do OMP não encontrado.".to_string())?;
    if !root.is_dir() {
        return Ok(Vec::new());
    }

    let mut files: Vec<(u64, PathBuf)> = Vec::new();
    collect(&root, 0, &mut files);
    // A data do arquivo é um teto da atividade: toda mensagem grava nele, então
    // as conversas mais ativas estão entre as mais recentes em disco. Isso
    // permite limitar quantos arquivos são lidos sem perder as do topo — a
    // ordem final, porém, é a das mensagens, nunca a do `mtime`.
    files.sort_by(|a, b| b.0.cmp(&a.0));
    files.truncate(MAX_SESSIONS * 4);

    let mut sessions = Vec::new();
    for (modified_at, path) in files {
        let Some(summary) = summarize(&path, modified_at) else {
            continue;
        };
        if let Some(dirs) = &wanted {
            // Sessão sem `cwd` no cabeçalho não pertence a um projeto conhecido.
            let belongs = summary
                .cwd
                .as_deref()
                .map(crate::projects::normalize)
                .is_some_and(|session_dir| dirs.contains(&session_dir));
            if !belongs {
                continue;
            }
        }
        sessions.push(summary);
    }
    // Mais recente por atividade primeiro; arquivo mais novo desempata.
    sessions.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    sessions.truncate(MAX_SESSIONS);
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
///
/// `modified_at` (data do arquivo) só é usado como último recurso: um registro
/// de ativação gravado ao abrir a conversa também muda o `mtime` e não é
/// atividade. A data devolvida é a da última mensagem.
fn summarize(path: &Path, modified_at: u64) -> Option<SessionSummary> {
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
    let mut created_at: Option<u64> = None;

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
                created_at = record_time(&value);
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
        let derived = derive_title(&first_message);
        if derived.is_empty() {
            // Sessão aberta e nunca usada: fica fora do histórico.
            return None;
        }
        derived
    } else {
        title
    };

    // Atividade = última mensagem. Sem nenhuma, vale a criação da sessão; a
    // data do arquivo fica como último recurso para formatos antigos.
    let updated_at = last_message_at(path)
        .or(created_at)
        .unwrap_or(modified_at);

    Some(SessionSummary {
        id,
        path: path.display().to_string(),
        title,
        cwd,
        updated_at,
        category: None,
        pinned: false,
        chat_id: None,
        workspace_id: None,
        project_id: None,
        project_name: None,
    })
}

/// Título que o próprio OMP gravou no arquivo (`title` / `title_change`).
///
/// Diferente do resumo, aqui não há derivação: `None` significa que o arquivo
/// não tem título e que gerar um é decisão de quem chama.
pub fn stored_title(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file.take(HEAD_BYTES));
    let mut title = String::new();
    for line in reader.lines() {
        let Ok(line) = line else { break };
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        match kind(&value) {
            "title" | "title_change" => {
                if let Some(text) = value.get("title").and_then(Value::as_str) {
                    let text = text.trim();
                    if !text.is_empty() {
                        title = text.to_string();
                    }
                }
            }
            "session" => {
                if title.is_empty() {
                    if let Some(text) = value.get("title").and_then(Value::as_str) {
                        let text = text.trim();
                        if !text.is_empty() {
                            title = text.to_string();
                        }
                    }
                }
            }
            _ => {}
        }
    }
    if title.is_empty() {
        None
    } else {
        Some(title)
    }
}

/// Resumo de uma sessão específica, para atualizar só ela na interface.
///
/// O OMP gera o título em segundo plano, depois do primeiro turno: em vez de
/// reler o diretório inteiro, a interface pergunta apenas pelo arquivo ativo.
pub fn summary(path: &Path) -> Result<Option<SessionSummary>, String> {
    let path = ensure_allowed(path)?;
    let modified_at = file_modified_at(&path);
    Ok(summarize(&path, modified_at))
}

/// Data do arquivo, usada só como desempate e último recurso.
fn file_modified_at(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .and_then(|meta| meta.modified().ok())
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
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
    let mut model: Option<String> = None;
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
            "model_change" => {
                if let Some(name) = string_field(&value, "model") {
                    if !name.trim().is_empty() {
                        model = Some(name);
                    }
                }
            }
            "session" => {
                if let Some(session_id) = string_field(&value, "id") {
                    id = session_id;
                }
                cwd = string_field(&value, "cwd");
                if model.is_none() {
                    model = string_field(&value, "model").filter(|name| !name.trim().is_empty());
                }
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
        model,
        messages,
    })
}

/// Apaga o arquivo da conversa. Só arquivos dentro do diretório de sessões do
/// OMP passam por `ensure_allowed` — o caminho vem da interface.
pub fn delete(path: &Path) -> Result<(), String> {
    let path = ensure_allowed(path)?;
    fs::remove_file(&path)
        .map_err(|error| format!("Não foi possível excluir a conversa: {error}"))
}

/// `canonicalize` no Windows devolve o caminho com o prefixo `\\?\`. O OMP e
/// a interface trabalham com o caminho normal, então ele é removido aqui.
pub fn plain_path(path: &Path) -> String {
    let text = path.display().to_string();
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
}

/// Instante da última mensagem da conversa, em milissegundos desde a época.
///
/// Lê o fim do arquivo e anda para trás até achar um registro `message`. A
/// janela cresce quando o trecho final só tem registros de controle (ativação,
/// saída), e para em `TAIL_LIMIT` — uma sessão enorme não pode custar uma
/// leitura inteira a cada listagem.
fn last_message_at(path: &Path) -> Option<u64> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let mut window = TAIL_BYTES;

    loop {
        let start = len.saturating_sub(window);
        if file.seek(SeekFrom::Start(start)).is_err() {
            return None;
        }
        let mut buffer = Vec::new();
        if file.read_to_end(&mut buffer).is_err() {
            return None;
        }
        let text = String::from_utf8_lossy(&buffer);

        let lines: Vec<&str> = text.split('\n').collect();
        for (index, line) in lines.iter().enumerate().rev() {
            // A primeira linha da janela pode ter sido cortada ao meio.
            if index == 0 && start > 0 {
                continue;
            }
            let line = *line;
            if !line.contains("\"type\":\"message\"") {
                continue;
            }
            let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
                continue;
            };
            if kind(&value) != "message" {
                continue;
            }
            if let Some(at) = record_time(&value) {
                return Some(at);
            }
        }

        if start == 0 || window >= TAIL_LIMIT {
            return None;
        }
        window = (window * 4).min(TAIL_LIMIT);
    }
}

/// Instante de um registro, em milissegundos.
///
/// O OMP grava `timestamp` em ISO 8601 no registro e, nas mensagens, também o
/// instante em milissegundos dentro de `message`. Os campos numéricos vêm
/// primeiro porque não exigem conversão.
fn record_time(value: &Value) -> Option<u64> {
    if let Some(message) = value.get("message") {
        for key in ["completedAt", "timestamp"] {
            if let Some(at) = message.get(key).and_then(Value::as_u64) {
                return Some(at);
            }
        }
    }
    match value.get("timestamp") {
        Some(Value::Number(number)) => number.as_u64(),
        Some(Value::String(text)) => parse_iso8601_ms(text),
        _ => None,
    }
}

/// `2026-12-02T00:56:49.524Z` → milissegundos desde a época.
///
/// Conversão direta, sem dependência de data: o formato gravado pelo OMP é
/// fixo e em UTC (`Z`). Qualquer variação que não case devolve `None`, e quem
/// chama cai para a data de criação da sessão.
fn parse_iso8601_ms(text: &str) -> Option<u64> {
    if text.len() < 19 {
        return None;
    }
    let part = |start: usize, end: usize| -> Option<i64> {
        text.get(start..end)?.parse::<i64>().ok()
    };
    let year = part(0, 4)?;
    let month = part(5, 7)?;
    let day = part(8, 10)?;
    let hour = part(11, 13)?;
    let minute = part(14, 16)?;
    let second = part(17, 19)?;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&minute)
        || !(0..=60).contains(&second)
    {
        return None;
    }

    let millis = text
        .get(19..)
        .and_then(|rest| rest.strip_prefix('.'))
        .map(|fraction| {
            // Só os milissegundos: `…524123Z` vira 524, não 524123.
            let digits: String = fraction
                .chars()
                .take_while(char::is_ascii_digit)
                .take(3)
                .collect();
            let mut value = digits.parse::<u64>().unwrap_or(0);
            for _ in digits.len()..3 {
                value *= 10;
            }
            value
        })
        .unwrap_or(0);

    let days = days_from_civil(year, month, day);
    let seconds = days * 86_400 + hour * 3600 + minute * 60 + second;
    u64::try_from(seconds)
        .ok()
        .map(|seconds| seconds * 1000 + millis)
}

/// Dias desde 1970-01-01 (algoritmo de Howard Hinnant, `days_from_civil`).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let shifted_month = (month + 9) % 12;
    let day_of_year = (153 * shifted_month + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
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
        files: Vec::new(),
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

/// Título curto derivado da primeira mensagem, sem chamar modelo.
///
/// O OMP gera títulos com um modelo (`title.generator`) e grava
/// `{"type":"title","title":…}` no arquivo da sessão; quando isso não acontece,
/// a lista precisa de um nome legível. Aqui a mensagem vira um título: marcação
/// do markdown sai, saudações de abertura são descartadas e o corte acontece
/// em fim de palavra — não no meio.
/// Título curto derivado da primeira mensagem, sem chamar modelo.
///
/// O OMP gera títulos com um modelo (`title.generator`) e grava
/// `{"type":"title","title":…}` no arquivo da sessão; quando isso não acontece,
/// a lista precisa de um nome legível. Aqui a mensagem vira um título: marcação
/// do markdown sai, saudações de abertura são descartadas e o corte acontece
/// em fim de palavra — não no meio.
fn derive_title(text: &str) -> String {
    let cleaned: String = text
        .replace("```", " ")
        .replace(['`', '*', '_', '#', '>', '|'], " ")
        .chars()
        .collect();
    let compact = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");

    // "olá", "bom dia", "por favor" no começo não identificam a conversa.
    let mut words: Vec<&str> = compact.split(' ').collect();
    const GREETINGS: &[&str] = &[
        "oi", "ola", "olá", "eai", "eae", "hey", "hi", "hello", "bom", "boa",
        "dia", "tarde", "noite", "por", "favor", "pode", "poderia", "consegue",
    ];
    while words.len() > 1
        && GREETINGS.contains(&words[0].to_lowercase().trim_end_matches(['.', ',', '!', '?']))
    {
        words.remove(0);
    }
    let joined = words.join(" ");
    let compact = if joined.trim().is_empty() { compact } else { joined };

    if compact.chars().count() <= TITLE_LIMIT {
        return compact.trim_end_matches(['.', ',', ';']).to_string();
    }

    // Corta na última palavra inteira antes do limite.
    let head: String = compact.chars().take(TITLE_LIMIT).collect();
    let cut = head.rfind(' ').filter(|index| *index > TITLE_LIMIT / 2);
    let head = match cut {
        Some(index) => head[..index].to_string(),
        None => head,
    };
    format!("{}…", head.trim_end_matches(['.', ',', ';']))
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

    /// Acrescenta linhas ao fim do arquivo, como o OMP faz ao abrir e fechar
    /// uma conversa. Isso atualiza a data do arquivo sem criar mensagem.
    fn append(path: &Path, lines: &str) {
        use std::io::Write;
        let mut file = fs::OpenOptions::new().append(true).open(path).unwrap();
        file.write_all(lines.as_bytes()).unwrap();
    }

    fn session_file(root: &Path, folder: &str, name: &str) -> PathBuf {
        root.join(folder).join(format!("{name}.jsonl"))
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

        let _guard = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        // SAFETY: o cadeado garante que nenhum outro teste deste módulo usa a
        // variável enquanto ela está definida.
        unsafe { std::env::set_var("MICAHUB_OMP_SESSIONS", &root) };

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

        unsafe { std::env::remove_var("MICAHUB_OMP_SESSIONS") };
        fs::remove_dir_all(&root).ok();
    }

    /// O histórico do projeto agrega a raiz original (sessões legadas) e o
    /// workspace de cada conversa, sem trazer conversas de outros projetos.
    #[test]
    fn historico_agrega_raiz_e_workspaces_do_projeto() {
        let root = temp_root("many");
        let project = r"C:\proj\alpha";
        let workspace = r"C:\proj\alpha\.micahub\workspaces\chat-a\workspace";
        write_session(&root, "root", "legacy", project, "Legada");
        write_session(&root, "ws", "nova", workspace, "Nova");
        write_session(&root, "other", "fora", r"C:\proj\beta", "Outro");

        let _guard = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        // SAFETY: o cadeado serializa com os demais testes que usam a env.
        unsafe { std::env::set_var("MICAHUB_OMP_SESSIONS", &root) };

        let found = list_in_many(&[project.to_string(), workspace.to_string()]).unwrap();
        assert_eq!(found.len(), 2);
        assert!(found.iter().any(|item| item.title == "Legada"));
        assert!(found.iter().any(|item| item.title == "Nova"));
        assert!(!found.iter().any(|item| item.title == "Outro"));

        unsafe { std::env::remove_var("MICAHUB_OMP_SESSIONS") };
        fs::remove_dir_all(&root).ok();
    }

    /// Abrir uma conversa grava `session_activation`/`session_exit`. Esses
    /// registros mudam a data do arquivo e não podem virar "atividade".
    #[test]
    fn atividade_e_a_ultima_mensagem_e_nao_a_data_do_arquivo() {
        let root = temp_root("activity");
        write_session(&root, "a", "s1", r"C:\proj\alpha", "Alpha");
        let file = session_file(&root, "a", "s1");
        append(
            &file,
            "{\"type\":\"message\",\"timestamp\":\"2026-03-04T10:00:00.000Z\",\"message\":{\"role\":\"assistant\",\"content\":[]}}\n",
        );
        append(
            &file,
            "{\"type\":\"custom\",\"customType\":\"session_activation\",\"timestamp\":\"2026-09-09T12:00:00.000Z\"}\n\
             {\"type\":\"custom\",\"customType\":\"session_exit\",\"timestamp\":\"2026-09-09T12:01:00.000Z\"}\n",
        );

        let summary = summarize(&file, file_modified_at(&file)).expect("resumo");
        assert_eq!(
            summary.updated_at,
            parse_iso8601_ms("2026-03-04T10:00:00.000Z").unwrap(),
            "a data do arquivo (ativação) não pode virar atividade"
        );

        fs::remove_dir_all(&root).ok();
    }

    /// A lista ordena por mensagem: uma conversa aberta há pouco, mas sem
    /// mensagem nova, fica abaixo de quem conversou depois dela.
    #[test]
    fn abrir_nao_sobe_a_conversa_no_historico() {
        let root = temp_root("order");
        write_session(&root, "a", "antiga", r"C:\proj\alpha", "Conversa antiga");
        write_session(&root, "a", "nova", r"C:\proj\alpha", "Conversa nova");

        let antiga = session_file(&root, "a", "antiga");
        let nova = session_file(&root, "a", "nova");
        append(
            &antiga,
            "{\"type\":\"message\",\"timestamp\":\"2026-01-05T09:00:00.000Z\",\"message\":{\"role\":\"assistant\",\"content\":[]}}\n",
        );
        append(
            &nova,
            "{\"type\":\"message\",\"timestamp\":\"2026-06-05T09:00:00.000Z\",\"message\":{\"role\":\"assistant\",\"content\":[]}}\n",
        );
        // Só a antiga é "aberta" depois: o arquivo dela fica mais novo.
        // O relógio do sistema pode ter resolução grosseira; a pausa garante
        // que as duas datas sejam distinguíveis.
        std::thread::sleep(std::time::Duration::from_millis(30));
        append(
            &antiga,
            "{\"type\":\"custom\",\"customType\":\"session_activation\",\"timestamp\":\"2026-12-01T09:00:00.000Z\"}\n",
        );
        assert!(
            file_modified_at(&antiga) > file_modified_at(&nova),
            "o cenário exige a conversa antiga com arquivo mais recente"
        );

        let _guard = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        // SAFETY: protegido pelo cadeado do módulo.
        unsafe { std::env::set_var("MICAHUB_OMP_SESSIONS", &root) };
        let listed = list_in(Some(r"C:\proj\alpha")).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].title, "Conversa nova");
        assert_eq!(listed[1].title, "Conversa antiga");
        unsafe { std::env::remove_var("MICAHUB_OMP_SESSIONS") };

        // Uma mensagem nova na antiga é o que a traz para o topo.
        append(
            &antiga,
            "{\"type\":\"message\",\"timestamp\":\"2026-12-02T09:00:00.000Z\",\"message\":{\"role\":\"assistant\",\"content\":[]}}\n",
        );
        unsafe { std::env::set_var("MICAHUB_OMP_SESSIONS", &root) };
        let listed = list_in(Some(r"C:\proj\alpha")).unwrap();
        assert_eq!(listed[0].title, "Conversa antiga");
        unsafe { std::env::remove_var("MICAHUB_OMP_SESSIONS") };

        fs::remove_dir_all(&root).ok();
    }

    /// O modelo gravado é o último `model_change` — é ele que o OMP tenta
    /// restaurar ao abrir a conversa, e o que precisa ser conferido contra o
    /// catálogo atual antes do `--resume`.
    #[test]
    fn modelo_gravado_e_o_ultimo_model_change() {
        let root = temp_root("model");
        let dir = root.join("a");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("s1.jsonl");
        fs::write(
            &file,
            "{\"type\":\"session\",\"id\":\"s1\",\"cwd\":\"C:/p\",\"model\":\"inferhub/antigo\"}\n\
             {\"type\":\"model_change\",\"model\":\"inferhub/glm-5.3-flash\"}\n\
             {\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"oi\"}]}}\n\
             {\"type\":\"model_change\",\"model\":\"inferhub/cb/deepseek-v4.1-flash\"}\n",
        )
        .unwrap();

        let _guard = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        // SAFETY: protegido pelo cadeado do módulo.
        unsafe { std::env::set_var("MICAHUB_OMP_SESSIONS", &root) };
        let history = load(&file).unwrap();
        unsafe { std::env::remove_var("MICAHUB_OMP_SESSIONS") };
        assert_eq!(
            history.model.as_deref(),
            Some("inferhub/cb/deepseek-v4.1-flash")
        );
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn instante_iso_e_convertido_em_milissegundos() {
        assert_eq!(
            parse_iso8601_ms("1970-01-01T00:00:00.000Z"),
            Some(0)
        );
        assert_eq!(
            parse_iso8601_ms("2026-12-02T00:56:49.524Z"),
            Some(1_796_173_009_524)
        );
        // Sem fração, com fração de 1 e de 6 dígitos.
        assert_eq!(parse_iso8601_ms("2026-12-02T00:56:49Z"), Some(1_796_173_009_000));
        assert_eq!(parse_iso8601_ms("2026-12-02T00:56:49.5Z"), Some(1_796_173_009_500));
        assert_eq!(
            parse_iso8601_ms("2026-12-02T00:56:49.524123Z"),
            Some(1_796_173_009_524)
        );
        // Formatos inesperados não inventam data.
        assert_eq!(parse_iso8601_ms("ontem"), None);
        assert_eq!(parse_iso8601_ms("2026-13-02T00:00:00Z"), None);
    }
}

#[cfg(test)]
mod title_tests {
    use super::*;

    fn temp_session(body: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "micahub-stored-title-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("sessao.jsonl");
        std::fs::write(&file, body).unwrap();
        file
    }

    #[test]
    fn titulo_gravado_pelo_omp_e_reaproveitado() {
        let file = temp_session(
            "{\"type\":\"title\",\"title\":\"\"}\n\
             {\"type\":\"session\",\"id\":\"s1\",\"cwd\":\"C:/p\"}\n\
             {\"type\":\"title_change\",\"title\":\"Parser do protocolo\"}\n",
        );
        assert_eq!(stored_title(&file).as_deref(), Some("Parser do protocolo"));
        std::fs::remove_dir_all(file.parent().unwrap()).ok();
    }

    #[test]
    fn sessao_sem_titulo_nao_inventa_um() {
        let file = temp_session(
            "{\"type\":\"title\",\"title\":\"\"}\n\
             {\"type\":\"session\",\"id\":\"s2\",\"cwd\":\"C:/p\"}\n",
        );
        assert_eq!(stored_title(&file), None);
        std::fs::remove_dir_all(file.parent().unwrap()).ok();
    }

    #[test]
    fn titulo_curto_vira_nome_legivel() {
        assert_eq!(derive_title("Ajuste o layout do composer"), "Ajuste o layout do composer");
    }

    #[test]
    fn saudacao_inicial_e_descartada() {
        assert_eq!(
            derive_title("olá, pode revisar o parser do protocolo?"),
            "revisar o parser do protocolo?"
        );
        assert_eq!(derive_title("bom dia, gere o instalador"), "gere o instalador");
    }

    #[test]
    fn marcacao_do_markdown_nao_aparece_no_titulo() {
        assert_eq!(
            derive_title("**Corrija** o `build` do projeto"),
            "Corrija o build do projeto"
        );
    }

    #[test]
    fn corte_respeita_limite_de_palavra() {
        let title = derive_title(
            "Preciso que você implemente um sistema completo de gerenciamento de projetos com persistência",
        );
        assert!(title.ends_with('…'), "corte esperado: {title}");
        assert!(title.chars().count() <= TITLE_LIMIT + 1, "tamanho: {title}");
        // Não corta no meio de uma palavra: o trecho antes de "…" é palavra inteira.
        let head = title.trim_end_matches('…');
        assert!(!head.ends_with(' '));
        assert!(title.contains("sistema"), "corte cedo demais: {title}");
    }

    #[test]
    fn mensagem_vazia_ou_so_marcacao_nao_gera_titulo() {
        assert_eq!(derive_title(""), "");
        assert_eq!(derive_title("   "), "");
    }
}


