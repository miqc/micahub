//! Tradução do protocolo JSONL do OMP (v19) para eventos tipados do MicaHub.
//!
//! Formas verificadas contra o binário real (`omp --mode rpc`, v19.2.1):
//! `ready`, `response`, `agent_start`/`turn_start`, `message_start`/`message_end`
//! (com `messageId`), `message_update.assistantMessageEvent` com `text_delta` /
//! `thinking_delta`, `tool_execution_start|update|end`, `notice`, `prompt_result`.
//!
//! Campos desconhecidos são ignorados de propósito: o OMP evolui por versão e a
//! interface não deve quebrar quando um evento novo aparecer.

use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input: u64,
    pub output: u64,
    pub total: u64,
    pub cost: f64,
}

impl Usage {
    fn from_value(value: &Value) -> Option<Self> {
        let usage = value.as_object()?;
        Some(Self {
            input: usage.get("input").and_then(Value::as_u64).unwrap_or(0),
            output: usage.get("output").and_then(Value::as_u64).unwrap_or(0),
            total: usage.get("totalTokens").and_then(Value::as_u64).unwrap_or(0),
            cost: usage
                .get("cost")
                .and_then(|cost| cost.get("total"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallInfo {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantMessage {
    pub message_id: String,
    pub text: String,
    pub thinking: String,
    pub tool_calls: Vec<ToolCallInfo>,
    pub stop_reason: Option<String>,
    pub usage: Option<Usage>,
}

/// Resultado de uma ferramenta que criou, alterou ou removeu um arquivo.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    /// `create`, `update` ou `delete`.
    pub op: String,
    pub added: usize,
    pub removed: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCost {
    pub input: f64,
    pub output: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub context_window: Option<u64>,
    pub reasoning: bool,
    pub cost: Option<ModelCost>,
}

impl ModelInfo {
    fn from_value(value: &Value) -> Option<Self> {
        let id = string_field(value, "id")?;
        Some(Self {
            name: string_field(value, "name").unwrap_or_else(|| id.clone()),
            provider: string_field(value, "provider").unwrap_or_default(),
            context_window: value.get("contextWindow").and_then(Value::as_u64),
            reasoning: value
                .get("reasoning")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            cost: value.get("cost").map(|cost| ModelCost {
                input: cost.get("input").and_then(Value::as_f64).unwrap_or(0.0),
                output: cost.get("output").and_then(Value::as_f64).unwrap_or(0.0),
            }),
            id,
        })
    }
}

/// Papel que um modelo desempenha no OMP (`default`, `smol`, `slow`, `plan`,
/// `vision`, …). A atribuição é do próprio OMP; o MicaHub só a exibe.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRole {
    pub role: String,
    pub label: String,
    /// Papel preenchido automaticamente pelo OMP.
    pub auto: bool,
}

/// Linha do seletor de modelos do OMP: papéis e níveis de raciocínio por modelo.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub id: String,
    pub provider: String,
    pub name: String,
    pub roles: Vec<ModelRole>,
    /// Níveis aceitos por este modelo (varia: alguns vão até `xhigh`, outros `max`).
    pub thinking: Vec<String>,
    /// Nível gravado para este modelo.
    pub thinking_level: Option<String>,
    pub current: bool,
}

impl ModelEntry {
    fn from_value(value: &Value) -> Option<Self> {
        let id = string_field(value, "id")?;
        Some(Self {
            name: string_field(value, "name").unwrap_or_else(|| id.clone()),
            provider: string_field(value, "provider").unwrap_or_default(),
            roles: value
                .get("roles")
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .filter_map(|item| {
                            let role = string_field(item, "role")?;
                            Some(ModelRole {
                                label: string_field(item, "label").unwrap_or_else(|| role.clone()),
                                auto: item.get("auto").and_then(Value::as_bool).unwrap_or(false),
                                role,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default(),
            thinking: value
                .get("thinking")
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default(),
            thinking_level: string_field(value, "thinkingLevel"),
            current: value
                .get("current")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            id,
        })
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DeltaKind {
    Text,
    Thinking,
}

/// Fase do processo, como o frontend recebe em `status`.
///
/// Só entram as fases que o backend realmente publica. Erro de execução chega
/// por `error` (frame) e `exited` (processo), e o frontend marca a fase de erro
/// a partir deles — não existe `status: "error"` no protocolo.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RunStatus {
    Starting,
    Ready,
    Streaming,
    Idle,
    Stopped,
}

/// Tarefa do plano do agente (`todo` tool).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoTask {
    pub content: String,
    /// `pending`, `in_progress` ou `completed`.
    pub status: String,
}

/// Fase do plano: agrupa tarefas relacionadas.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoPhase {
    pub name: String,
    pub tasks: Vec<TodoTask>,
}

impl TodoPhase {
    fn from_value(value: &Value) -> Option<Self> {
        let name = string_field(value, "name").unwrap_or_default();
        let tasks = value
            .get("tasks")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .filter_map(|task| {
                        Some(TodoTask {
                            content: string_field(task, "content")?,
                            status: string_field(task, "status").unwrap_or_else(|| "pending".into()),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        Some(Self { name, tasks })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub session_id: Option<String>,
    pub session_file: Option<String>,
    pub model: Option<String>,
    pub provider: Option<String>,
    pub context_window: Option<u64>,
    pub context_tokens: Option<u64>,
    pub context_percent: Option<f64>,
    pub message_count: Option<u64>,
    /// Nível de raciocínio efetivo do modelo atual (pode ter sido limitado).
    pub thinking_level: Option<String>,
    /// Níveis que o modelo atual aceita.
    pub thinking_levels: Vec<String>,
    /// Plano de tarefas do agente, quando existe.
    pub todos: Vec<TodoPhase>,
}

impl SessionInfo {
    pub fn from_state(state: &Value) -> Self {
        let model = state.get("model");
        let context = state.get("contextUsage");
        Self {
            session_id: string_field(state, "sessionId"),
            session_file: string_field(state, "sessionFile"),
            model: model.and_then(|m| string_field(m, "id")),
            provider: model.and_then(|m| string_field(m, "provider")),
            context_window: context.and_then(|c| c.get("contextWindow")).and_then(Value::as_u64),
            context_tokens: context.and_then(|c| c.get("tokens")).and_then(Value::as_u64),
            context_percent: context.and_then(|c| c.get("percent")).and_then(Value::as_f64),
            message_count: state.get("messageCount").and_then(Value::as_u64),
            thinking_level: string_field(state, "thinkingLevel"),
            thinking_levels: state
                .get("thinkingLevels")
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default(),
            todos: state
                .get("todoPhases")
                .and_then(Value::as_array)
                .map(|list| list.iter().filter_map(TodoPhase::from_value).collect())
                .unwrap_or_default(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum OmpEvent {
    Ready {
        protocol_version: u32,
    },
    Status {
        status: RunStatus,
    },
    SessionInfo {
        session: SessionInfo,
    },
    Delta {
        message_id: String,
        kind: DeltaKind,
        delta: String,
    },
    Message {
        message: AssistantMessage,
    },
    Models {
        models: Vec<ModelInfo>,
    },
    /// Papéis e níveis de raciocínio por modelo (`get_model_picker`).
    ModelCatalog {
        models: Vec<ModelEntry>,
    },
    ToolStart {
        id: String,
        name: String,
        /// Rótulo legível vindo do registro de ferramentas.
        label: String,
        category: super::tools::ToolCategory,
        /// Resumo dos argumentos, pronto para exibir.
        detail: String,
        args: Value,
    },
    ToolUpdate {
        id: String,
        /// Saída parcial acumulada (o OMP reenvia o texto inteiro).
        output: String,
    },
    ToolEnd {
        id: String,
        name: String,
        is_error: bool,
        /// Saída final completa (até o teto de `MAX_TOOL_OUTPUT`).
        output: String,
        /// Duração medida pelo OMP (`details.wallTimeMs`), quando informada.
        duration_ms: Option<f64>,
        /// Diff textual devolvido por `edit`/`write`, quando houver.
        diff: Option<String>,
    },
    FileChange {
        /// Chamada de ferramenta que produziu a mudança (`toolCallId`).
        id: String,
        change: FileChange,
    },
    Activity {
        level: String,
        source: String,
        message: String,
    },
    PromptResult {
        status: String,
        session_settled: bool,
        /// Arquivos que o turno criou ou alterou no workspace. O Bridge
        /// preenche comparando os snapshots antes e depois do turno.
        files: Vec<crate::workspaces::TurnFile>,
    },
    Exited {
        code: Option<i32>,
    },
    Error {
        message: String,
    },
}

/// Teto da saída de uma ferramenta enviada à interface.
///
/// É bem acima do que o OMP costuma produzir num comando (o próprio OMP corta
/// a saída de shell): o limite existe para uma ferramenta fora do padrão não
/// arrastar dezenas de megabytes para o WebView, não para esconder resultado.
const MAX_TOOL_OUTPUT: usize = 256 * 1024;

fn string_field(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// Texto plano de um `content` do OMP, limitado para não estourar a interface.
pub fn content_text(value: &Value) -> String {
    let items = value
        .get("content")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut out = String::new();
    for item in items {
        if let Some(text) = item.get("text").and_then(Value::as_str) {
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str(text);
        }
    }
    out
}

pub fn truncate(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let head: String = text.chars().take(max).collect();
    format!("{head}\n… (saída truncada)")
}

pub fn parse_assistant_message(message_id: &str, message: &Value) -> AssistantMessage {
    let mut text = String::new();
    let mut thinking = String::new();
    let mut tool_calls = Vec::new();

    if let Some(items) = message.get("content").and_then(Value::as_array) {
        for item in items {
            let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
            match kind {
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
                "toolCall" => tool_calls.push(ToolCallInfo {
                    id: string_field(item, "id").unwrap_or_default(),
                    name: string_field(item, "name").unwrap_or_default(),
                    arguments: item.get("arguments").cloned().unwrap_or(Value::Null),
                }),
                _ => {}
            }
        }
    }

    AssistantMessage {
        message_id: message_id.to_string(),
        text,
        thinking,
        tool_calls,
        stop_reason: string_field(message, "stopReason"),
        usage: message.get("usage").and_then(Usage::from_value),
    }
}

/// Interpreta uma linha JSON vinda do stdout do OMP.
pub fn translate(frame: &Value) -> Vec<OmpEvent> {
    let frame_type = frame.get("type").and_then(Value::as_str).unwrap_or("");
    let mut events = Vec::new();

    match frame_type {
        "ready" => {
            events.push(OmpEvent::Ready {
                protocol_version: frame
                    .get("protocolVersion")
                    .and_then(Value::as_u64)
                    .unwrap_or(1) as u32,
            });
            events.push(OmpEvent::Status {
                status: RunStatus::Ready,
            });
        }
        "response" => {
            let command = frame.get("command").and_then(Value::as_str).unwrap_or("");
            let success = frame.get("success").and_then(Value::as_bool).unwrap_or(false);
            if !success {
                let error = frame
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("comando recusado pelo OMP");
                events.push(OmpEvent::Activity {
                    level: "error".into(),
                    source: command.into(),
                    message: error.into(),
                });
            } else if command == "get_state" {
                if let Some(data) = frame.get("data") {
                    events.push(OmpEvent::SessionInfo {
                        session: SessionInfo::from_state(data),
                    });
                }
            } else if command == "get_available_models" {
                let models = frame
                    .get("data")
                    .and_then(|data| data.get("models"))
                    .and_then(Value::as_array)
                    .map(|list| list.iter().filter_map(ModelInfo::from_value).collect())
                    .unwrap_or_default();
                events.push(OmpEvent::Models { models });
            } else if command == "get_model_picker" {
                let models = frame
                    .get("data")
                    .and_then(|data| data.get("rows"))
                    .and_then(Value::as_array)
                    .map(|list| list.iter().filter_map(ModelEntry::from_value).collect())
                    .unwrap_or_default();
                events.push(OmpEvent::ModelCatalog { models });
            } else if command == "new_session" {
                // Sessão nova: pedimos o estado atualizado logo em seguida.
            }
        }
        "message_update" => {
            if let Some(update) = frame.get("assistantMessageEvent") {
                let kind = update.get("type").and_then(Value::as_str).unwrap_or("");
                let delta_kind = match kind {
                    "text_delta" => Some(DeltaKind::Text),
                    "thinking_delta" => Some(DeltaKind::Thinking),
                    _ => None,
                };
                if let Some(delta_kind) = delta_kind {
                    if let Some(delta) = update.get("delta").and_then(Value::as_str) {
                        events.push(OmpEvent::Delta {
                            message_id: string_field(update, "messageId")
                                .or_else(|| string_field(frame, "messageId"))
                                .unwrap_or_default(),
                            kind: delta_kind,
                            delta: delta.to_string(),
                        });
                    }
                }
            }
        }
        "message_end" => {
            let message = frame.get("message").cloned().unwrap_or(Value::Null);
            let role = message.get("role").and_then(Value::as_str).unwrap_or("");
            if role == "assistant" {
                let message_id =
                    string_field(frame, "messageId").unwrap_or_else(|| "assistant".into());
                events.push(OmpEvent::Message {
                    message: parse_assistant_message(&message_id, &message),
                });
            }
        }
        "tool_execution_start" => {
            let name = string_field(frame, "toolName").unwrap_or_else(|| "tool".into());
            let descriptor = super::tools::describe(&name);
            let args = frame.get("args").cloned().unwrap_or(Value::Null);
            events.push(OmpEvent::ToolStart {
                id: string_field(frame, "toolCallId").unwrap_or_default(),
                label: descriptor.label,
                category: descriptor.category,
                detail: super::tools::summarize_args(&args),
                name,
                args,
            });
        }
        "tool_execution_update" => {
            let partial = frame
                .get("partialResult")
                .map(content_text)
                .unwrap_or_default();
            if !partial.trim().is_empty() {
                events.push(OmpEvent::ToolUpdate {
                    id: string_field(frame, "toolCallId").unwrap_or_default(),
                    output: truncate(&partial, MAX_TOOL_OUTPUT),
                });
            }
        }
        "tool_execution_end" => {
            let result = frame.get("result").cloned().unwrap_or(Value::Null);
            let is_error = frame
                .get("isError")
                .and_then(Value::as_bool)
                .unwrap_or_else(|| {
                    result
                        .get("isError")
                        .and_then(Value::as_bool)
                        .unwrap_or(false)
                });
            // O OMP mede o tempo do comando (`details.wallTimeMs`) e devolve o
            // diff de uma edição (`details.diff`); nada disso é recalculado
            // aqui — só repassado quando existe.
            let details = result.get("details");
            let duration_ms = details
                .and_then(|details| details.get("wallTimeMs"))
                .and_then(Value::as_f64);
            let diff = details
                .and_then(|details| details.get("diff"))
                .and_then(Value::as_str)
                .map(str::to_owned);
            let output = content_text(&result);
            events.push(OmpEvent::ToolEnd {
                id: string_field(frame, "toolCallId").unwrap_or_default(),
                name: string_field(frame, "toolName").unwrap_or_else(|| "tool".into()),
                is_error,
                output: truncate(&output, MAX_TOOL_OUTPUT),
                duration_ms,
                diff,
            });
        }
        "agent_start" => events.push(OmpEvent::Status {
            status: RunStatus::Streaming,
        }),
        "agent_end" => events.push(OmpEvent::Status {
            status: RunStatus::Idle,
        }),
        "prompt_result" => {
            events.push(OmpEvent::PromptResult {
                status: frame
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("completed")
                    .to_string(),
                session_settled: frame
                    .get("sessionSettled")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
                files: Vec::new(),
            });
            events.push(OmpEvent::Status {
                status: RunStatus::Idle,
            });
        }
        "notice" => {
            events.push(OmpEvent::Activity {
                level: frame
                    .get("level")
                    .and_then(Value::as_str)
                    .unwrap_or("info")
                    .to_string(),
                source: "omp".into(),
                message: frame
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
            });
        }
        "rpc_frame_error" | "extension_error" => {
            events.push(OmpEvent::Error {
                message: frame
                    .get("error")
                    .map(|error| {
                        error
                            .as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| error.to_string())
                    })
                    .unwrap_or_else(|| "Erro de protocolo do OMP".into()),
            });
        }
        _ => {}
    }

    events
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn only(events: &[OmpEvent], predicate: impl Fn(&OmpEvent) -> bool) -> &OmpEvent {
        events
            .iter()
            .find(|event| predicate(event))
            .expect("evento esperado")
    }

    #[test]
    fn inicio_de_ferramenta_chega_com_rotulo_e_resumo() {
        let events = translate(&json!({
            "type": "tool_execution_start",
            "toolCallId": "call-1",
            "toolName": "bash",
            "args": { "command": "npm  run   build" }
        }));
        match only(&events, |event| matches!(event, OmpEvent::ToolStart { .. })) {
            OmpEvent::ToolStart {
                id,
                label,
                category,
                detail,
                name,
                ..
            } => {
                assert_eq!(id, "call-1");
                assert_eq!(name, "bash");
                assert_eq!(label, "Executar comando");
                assert_eq!(*category, crate::omp::tools::ToolCategory::Shell);
                assert_eq!(detail, "npm run build");
            }
            _ => unreachable!(),
        }
    }

    #[test]
    fn fim_de_ferramenta_leva_saida_duracao_e_diff() {
        let events = translate(&json!({
            "type": "tool_execution_end",
            "toolCallId": "c1",
            "toolName": "bash",
            "isError": false,
            "result": {
                "content": [{ "type": "text", "text": "total 16\nbase.txt" }],
                "details": { "wallTimeMs": 146.9 }
            }
        }));
        match only(&events, |event| matches!(event, OmpEvent::ToolEnd { .. })) {
            OmpEvent::ToolEnd { output, duration_ms, is_error, diff, .. } => {
                assert_eq!(output, "total 16\nbase.txt");
                assert!((duration_ms.unwrap() - 146.9).abs() < 0.01);
                assert!(!is_error);
                assert!(diff.is_none());
            }
            _ => unreachable!(),
        }

        // Edição: o diff vem pronto do OMP, sem reconstrução.
        let events = translate(&json!({
            "type": "tool_execution_end",
            "toolCallId": "c2",
            "toolName": "edit",
            "result": {
                "content": [{ "type": "text", "text": "ok" }],
                "details": { "diff": "+novo\n-antigo" }
            }
        }));
        match only(&events, |event| matches!(event, OmpEvent::ToolEnd { .. })) {
            OmpEvent::ToolEnd { diff, duration_ms, .. } => {
                assert_eq!(diff.as_deref(), Some("+novo\n-antigo"));
                assert!(duration_ms.is_none());
            }
            _ => unreachable!(),
        }
    }

    #[test]
    fn saida_parcial_chega_sem_corte_curto() {
        // O OMP reenvia o texto inteiro em `partialResult`; o evento carrega a
        // saída acumulada, não um pedaço.
        let long = "x".repeat(5_000);
        let events = translate(&json!({
            "type": "tool_execution_update",
            "toolCallId": "c1",
            "partialResult": { "content": [{ "type": "text", "text": long }] }
        }));
        match only(&events, |event| matches!(event, OmpEvent::ToolUpdate { .. })) {
            OmpEvent::ToolUpdate { output, .. } => assert_eq!(output.len(), 5_000),
            _ => unreachable!(),
        }
    }

    #[test]
    fn fim_de_ferramenta_marca_erro() {
        let events = translate(&json!({
            "type": "tool_execution_end",
            "toolCallId": "call-1",
            "toolName": "bash",
            "result": { "isError": true }
        }));
        match only(&events, |event| matches!(event, OmpEvent::ToolEnd { .. })) {
            OmpEvent::ToolEnd { is_error, .. } => assert!(is_error),
            _ => unreachable!(),
        }
    }

    #[test]
    fn deltas_de_texto_e_raciocinio_sao_traduzidos() {
        let events = translate(&json!({
            "type": "message_update",
            "messageId": "m1",
            "assistantMessageEvent": { "type": "thinking_delta", "delta": "pensando" }
        }));
        match only(&events, |event| matches!(event, OmpEvent::Delta { .. })) {
            OmpEvent::Delta { message_id, kind, delta } => {
                assert_eq!(message_id, "m1");
                assert_eq!(*kind, DeltaKind::Thinking);
                assert_eq!(delta, "pensando");
            }
            _ => unreachable!(),
        }
    }

    #[test]
    fn fim_de_turno_encerra_streaming_e_status() {
        let events = translate(&json!({
            "type": "prompt_result",
            "status": "aborted",
            "sessionSettled": true
        }));
        match only(&events, |event| matches!(event, OmpEvent::PromptResult { .. })) {
            OmpEvent::PromptResult {
                status,
                session_settled,
                files,
            } => {
                assert_eq!(status, "aborted");
                assert!(*session_settled);
                assert!(files.is_empty());
            }
            _ => unreachable!(),
        }
        assert!(events
            .iter()
            .any(|event| matches!(event, OmpEvent::Status { status } if *status == RunStatus::Idle)));
    }

    #[test]
    fn evento_desconhecido_nao_quebra_a_traducao() {
        assert!(translate(&json!({ "type": "evento_novo_do_futuro", "x": 1 })).is_empty());
    }

    #[test]
    fn mensagem_do_assistente_separa_texto_raciocinio_e_ferramentas() {
        let message = parse_assistant_message(
            "m1",
            &json!({
                "role": "assistant",
                "stopReason": "toolUse",
                "content": [
                    { "type": "thinking", "thinking": "hmm" },
                    { "type": "text", "text": "vou ler" },
                    { "type": "toolCall", "id": "c1", "name": "read", "arguments": { "path": "a.ts" } }
                ]
            }),
        );
        assert_eq!(message.thinking, "hmm");
        assert_eq!(message.text, "vou ler");
        assert_eq!(message.tool_calls.len(), 1);
        assert_eq!(message.tool_calls[0].name, "read");
        assert_eq!(message.stop_reason.as_deref(), Some("toolUse"));
    }

    /// Payload confirmado por sonda RPC direta no `omp.exe` (`get_state`),
    /// sem chamada de modelo.
    #[test]
    fn plano_de_tarefas_do_estado_vira_fases() {
        let state = json!({
            "sessionId": "s1",
            "todoPhases": [
                { "name": "Preparação", "tasks": [
                    { "content": "Ler o projeto", "status": "completed" },
                    { "content": "Escrever o teste", "status": "in_progress" },
                    { "content": "Rodar o build", "status": "pending" }
                ]}
            ]
        });
        let info = SessionInfo::from_state(&state);
        assert_eq!(info.todos.len(), 1);
        assert_eq!(info.todos[0].name, "Preparação");
        assert_eq!(info.todos[0].tasks.len(), 3);
        assert_eq!(info.todos[0].tasks[0].status, "completed");
        assert_eq!(info.todos[0].tasks[1].content, "Escrever o teste");
    }

    #[test]
    fn sessao_sem_plano_nao_cria_tarefas() {
        assert!(SessionInfo::from_state(&json!({ "sessionId": "s2" })).todos.is_empty());
        let info = SessionInfo::from_state(&json!({
            "todoPhases": [{ "name": "F", "tasks": [{ "content": "x" }] }]
        }));
        // Tarefa sem status declarado conta como pendente.
        assert_eq!(info.todos[0].tasks[0].status, "pending");
    }

    #[test]
    fn ferramenta_desconhecida_passa_com_o_proprio_nome() {
        let events = translate(&json!({
            "type": "tool_execution_start",
            "toolCallId": "c9",
            "toolName": "ferramenta_futura",
            "args": {}
        }));
        match only(&events, |event| matches!(event, OmpEvent::ToolStart { .. })) {
            OmpEvent::ToolStart { label, detail, .. } => {
                assert_eq!(label, "ferramenta_futura");
                assert_eq!(detail, "");
            }
            _ => unreachable!(),
        }
    }
}
