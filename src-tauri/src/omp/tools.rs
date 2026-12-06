//! Registro de ferramentas do agente e rastreio do ciclo de execução.
//!
//! A interface não interpreta nomes nem argumentos de ferramenta: o registro
//! resolve rótulo, categoria e resumo dos argumentos aqui, no processo, e o
//! evento chega pronto para exibir. O `ToolTracker` cuida do que é estado de
//! execução (arquivo antes/depois, diretório da sessão), fora do laço de
//! leitura do protocolo.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use super::protocol::FileChange;

/// Tamanho máximo de arquivo considerado para medir a mudança (4 MB).
const MAX_SNAPSHOT_BYTES: u64 = 4 * 1024 * 1024;
/// Limite do resumo dos argumentos exibido na interface.
const SUMMARY_LIMIT: usize = 120;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ToolCategory {
    Read,
    Edit,
    Shell,
    Search,
    Network,
    Agent,
    Other,
}

#[derive(Debug, Clone)]
pub struct ToolDescriptor {
    pub label: String,
    pub category: ToolCategory,
}

/// Registro de nomes conhecidos. Ferramentas novas caem no padrão genérico e
/// continuam funcionando: o nome bruto é o rótulo.
pub fn describe(name: &str) -> ToolDescriptor {
    let (label, category) = match name {
        "read" | "view" | "open" => ("Ler arquivo", ToolCategory::Read),
        "write" | "create" => ("Escrever arquivo", ToolCategory::Edit),
        "edit" | "patch" | "apply_patch" => ("Editar arquivo", ToolCategory::Edit),
        "bash" | "shell" | "exec" | "run" => ("Executar comando", ToolCategory::Shell),
        // `eval` roda código no motor do agente (JS/TS), não um comando de
        // terminal: rótulo próprio para o bloco não aparecer como "eval".
        "eval" => ("Executar código", ToolCategory::Shell),
        "grep" | "search" | "find" | "glob" => ("Buscar no projeto", ToolCategory::Search),
        "web_search" | "fetch" | "http" => ("Consultar a web", ToolCategory::Network),
        "task" | "agent" | "delegate" => ("Acionar subagente", ToolCategory::Agent),
        _ => (name, ToolCategory::Other),
    };
    ToolDescriptor {
        label: label.to_string(),
        category,
    }
}

/// Resumo curto dos argumentos, priorizando o que identifica a chamada.
pub fn summarize_args(args: &Value) -> String {
    let Some(record) = args.as_object() else {
        return String::new();
    };
    let pick = |key: &str| record.get(key).and_then(Value::as_str);

    let primary = pick("command")
        .or_else(|| pick("path"))
        .or_else(|| pick("file_path"))
        .or_else(|| pick("pattern"))
        .or_else(|| pick("query"))
        .or_else(|| pick("description"))
        .or_else(|| pick("url"));

    let text = match primary {
        Some(value) => value.split_whitespace().collect::<Vec<_>>().join(" "),
        None => {
            let json = args.to_string();
            if json == "{}" {
                return String::new();
            }
            json
        }
    };

    if text.chars().count() <= SUMMARY_LIMIT {
        return text;
    }
    let head: String = text.chars().take(SUMMARY_LIMIT).collect();
    format!("{head}…")
}

/// Conteúdo de um arquivo antes de um `edit`/`write`, para medir a mudança.
struct Snapshot {
    path: PathBuf,
    content: Option<String>,
}

/// Estado do ciclo de execução das ferramentas que tocam arquivos.
#[derive(Default)]
pub struct ToolTracker {
    cwd: String,
    snapshots: HashMap<String, Snapshot>,
}

impl ToolTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// Diretório de trabalho da sessão (resolve caminhos relativos).
    pub fn set_cwd(&mut self, cwd: &str) {
        self.cwd = cwd.to_string();
        self.snapshots.clear();
    }

    /// Diretório de trabalho atual da sessão.
    pub fn cwd(&self) -> String {
        self.cwd.clone()
    }

    /// Sessão nova: nada pendente da instância anterior.
    pub fn reset(&mut self) {
        self.snapshots.clear();
    }

    /// Guarda o conteúdo do arquivo antes de `edit`/`write`.
    pub fn on_start(&mut self, frame: &Value) {
        let name = frame.get("toolName").and_then(Value::as_str).unwrap_or("");
        if name != "edit" && name != "write" {
            return;
        }
        let Some(id) = frame.get("toolCallId").and_then(Value::as_str) else {
            return;
        };
        let Some(raw) = frame
            .get("args")
            .and_then(|args| args.get("path"))
            .and_then(Value::as_str)
        else {
            return;
        };
        let path = self.resolve(raw);
        let content = read_text_file(&path);
        self.snapshots
            .insert(id.to_string(), Snapshot { path, content });
    }

    /// Compara o arquivo depois da ferramenta e devolve o resumo da mudança.
    pub fn on_end(&mut self, frame: &Value) -> Option<FileChange> {
        let id = frame
            .get("toolCallId")
            .and_then(Value::as_str)
            .unwrap_or("");
        let snapshot = self.snapshots.remove(id)?;
        if frame.get("isError").and_then(Value::as_bool) == Some(true) {
            return None;
        }

        let details = frame.get("result").and_then(|result| result.get("details"));
        let reported = details
            .and_then(|details| {
                details
                    .get("path")
                    .and_then(Value::as_str)
                    .or_else(|| details.get("resolvedPath").and_then(Value::as_str))
            })
            .map(|path| self.resolve(path))
            .unwrap_or_else(|| snapshot.path.clone());

        let current = read_text_file(&reported);
        let (added, removed) = details
            .and_then(|details| details.get("diff").and_then(Value::as_str))
            .map(count_diff_lines)
            .unwrap_or_else(|| {
                count_changed_lines(
                    snapshot.content.as_deref().unwrap_or(""),
                    current.as_deref().unwrap_or(""),
                )
            });

        let op = if snapshot.content.is_none() {
            "create"
        } else if current.is_none() {
            "delete"
        } else {
            "update"
        };

        if added == 0 && removed == 0 && op == "update" {
            return None;
        }

        Some(FileChange {
            path: reported.display().to_string(),
            op: op.to_string(),
            added,
            removed,
        })
    }

    fn resolve(&self, raw: &str) -> PathBuf {
        let path = PathBuf::from(raw);
        if path.is_absolute() {
            return path;
        }
        Path::new(&self.cwd).join(path)
    }
}

/// Lê um arquivo pequeno o bastante para o resumo.
fn read_text_file(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_SNAPSHOT_BYTES {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

/// Conta linhas `+` e `-` do diff que o próprio OMP devolve.
fn count_diff_lines(diff: &str) -> (usize, usize) {
    let mut added = 0;
    let mut removed = 0;
    for line in diff.lines() {
        if line.starts_with('+') {
            added += 1;
        } else if line.starts_with('-') {
            removed += 1;
        }
    }
    (added, removed)
}

/// Diferença por linha quando não há diff pronto (o `write` regrava o arquivo).
fn count_changed_lines(old: &str, new: &str) -> (usize, usize) {
    let mut pool: HashMap<&str, i64> = HashMap::new();
    for line in old.lines() {
        *pool.entry(line).or_insert(0) += 1;
    }
    let mut added = 0;
    for line in new.lines() {
        match pool.get_mut(line) {
            Some(count) if *count > 0 => *count -= 1,
            _ => added += 1,
        }
    }
    let removed = pool.values().filter(|count| **count > 0).sum::<i64>() as usize;
    (added, removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "micahub-tools-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(&dir).expect("criar diretório temporário");
        dir
    }

    #[test]
    fn registro_conhece_ferramentas_e_preserva_desconhecidas() {
        assert_eq!(describe("read").category, ToolCategory::Read);
        assert_eq!(describe("bash").category, ToolCategory::Shell);
        assert_eq!(describe("edit").category, ToolCategory::Edit);
        let unknown = describe("tool_qualquer");
        assert_eq!(unknown.category, ToolCategory::Other);
        assert_eq!(unknown.label, "tool_qualquer");
    }

    #[test]
    fn resumo_de_argumentos_prioriza_identificador() {
        assert_eq!(
            summarize_args(&json!({ "path": "src/App.tsx", "offset": 3 })),
            "src/App.tsx"
        );
        assert_eq!(
            summarize_args(&json!({ "command": "npm   run\n build" })),
            "npm run build"
        );
        assert_eq!(summarize_args(&json!({})), "");
        assert_eq!(summarize_args(&Value::Null), "");
        let long = summarize_args(&json!({ "query": "a".repeat(400) }));
        assert!(long.ends_with('…'));
        assert_eq!(long.chars().count(), SUMMARY_LIMIT + 1);
    }

    #[test]
    fn diff_conta_linhas_adicionadas_e_removidas() {
        let diff = "@@ -1 +1 @@\n-antigo\n+novo\n+extra\n";
        assert_eq!(count_diff_lines(diff), (2, 1));
        assert_eq!(count_changed_lines("a\nb\nc\n", "a\nc\nd\n"), (1, 1));
    }

    #[test]
    fn rastreio_reporta_criacao_e_edicao() {
        let dir = temp_dir("tracker");
        let mut tracker = ToolTracker::new();
        tracker.set_cwd(&dir.display().to_string());

        // Criação: o arquivo ainda não existe no início.
        let target = dir.join("novo.txt");
        tracker.on_start(&json!({
            "toolCallId": "t1",
            "toolName": "write",
            "args": { "path": "novo.txt" }
        }));
        std::fs::write(&target, "linha 1\nlinha 2\n").unwrap();
        let created = tracker
            .on_end(&json!({ "toolCallId": "t1" }))
            .expect("mudança de criação");
        assert_eq!(created.op, "create");
        assert_eq!(created.added, 2);
        assert_eq!(created.removed, 0);

        // Edição: uma linha trocada.
        tracker.on_start(&json!({
            "toolCallId": "t2",
            "toolName": "edit",
            "args": { "path": "novo.txt" }
        }));
        std::fs::write(&target, "linha 1 alterada\nlinha 2\n").unwrap();
        let updated = tracker
            .on_end(&json!({ "toolCallId": "t2" }))
            .expect("mudança de edição");
        assert_eq!(updated.op, "update");
        assert_eq!((updated.added, updated.removed), (1, 1));

        // Sem mudança real: nada é reportado.
        tracker.on_start(&json!({
            "toolCallId": "t3",
            "toolName": "edit",
            "args": { "path": "novo.txt" }
        }));
        assert!(tracker.on_end(&json!({ "toolCallId": "t3" })).is_none());

        // Erro da ferramenta nunca vira mudança de arquivo.
        tracker.on_start(&json!({
            "toolCallId": "t4",
            "toolName": "edit",
            "args": { "path": "novo.txt" }
        }));
        std::fs::write(&target, "outra coisa\n").unwrap();
        assert!(tracker
            .on_end(&json!({ "toolCallId": "t4", "isError": true }))
            .is_none());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rastreio_usa_diff_reportado_quando_existe() {
        let dir = temp_dir("diff");
        let mut tracker = ToolTracker::new();
        tracker.set_cwd(&dir.display().to_string());
        tracker.on_start(&json!({
            "toolCallId": "t1",
            "toolName": "edit",
            "args": { "path": "arquivo.txt" }
        }));
        std::fs::write(dir.join("arquivo.txt"), "x\n").unwrap();
        let change = tracker
            .on_end(&json!({
                "toolCallId": "t1",
                "result": { "details": { "diff": "+a\n+b\n-c\n" } }
            }))
            .expect("mudança com diff");
        assert_eq!((change.added, change.removed), (2, 1));
        std::fs::remove_dir_all(&dir).ok();
    }
}
