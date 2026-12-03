//! Ciclo de vida do processo do OMP em modo RPC.
//!
//! Responsabilidades:
//! - iniciar o `omp.exe` com stdio em pipes (nunca um shell);
//! - ler stdout linha a linha (JSONL) sem bloquear a interface;
//! - separar stderr como log de atividade;
//! - entregar os eventos ao frontend via `emit`;
//! - enviar comandos (prompt/abort/new_session) pela stdin;
//! - encerrar a árvore de processos (taskkill /T) quando solicitado.

use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio::sync::Mutex;

use super::config::{self, Environment};
use super::protocol::{self, OmpEvent, RunStatus};
use super::tools::ToolTracker;

pub const EVENT_NAME: &str = "omp://event";

/// Instrução anexada ao system prompt do OMP: o raciocínio chega em português
/// e o texto final segue o idioma do usuário. Feito no processo, não na
/// mensagem, para não poluir a conversa nem o histórico da sessão.
const REASONING_LANGUAGE: &str = "OBRIGATÓRIO: escreva TODO o seu raciocínio interno (bloco de thinking) em \
português do Brasil, sem exceção, mesmo quando a pergunta do usuário estiver em inglês ou em outro idioma. \
Nunca use inglês no thinking. A resposta final continua no idioma do usuário.";

/// Imagem anexada a um prompt: base64 puro + tipo MIME.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageAttachment {
    pub data: String,
    pub mime_type: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Launch {
    pub executable: String,
    pub working_directory: String,
    pub note: Option<String>,
    pub pid: u32,
    pub auto_approve: bool,
}

struct Inner {
    pid: Option<u32>,
    stdin: Option<ChildStdin>,
    running: Option<bool>,
    executable: Option<String>,
}

pub struct Bridge {
    app: AppHandle,
    /// Canal de eventos desta instância. Duas sessões vivas ao mesmo tempo
    /// (painéis lado a lado) publicam em canais distintos.
    channel: String,
    inner: Mutex<Inner>,
    seq: AtomicU64,
    /// Identifica a instância atual do processo. Tarefas de leitura de uma
    /// instância encerrada não podem mexer no estado da instância nova.
    generation: AtomicU64,
    /// Estado do ciclo de execução das ferramentas (diretório e arquivos).
    tools: std::sync::Mutex<ToolTracker>,
}

impl Bridge {
    pub fn new(app: AppHandle, channel: &str) -> Arc<Self> {
        Arc::new(Self {
            app,
            channel: channel.to_string(),
            inner: Mutex::new(Inner {
                pid: None,
                stdin: None,
                running: None,
                executable: None,
            }),
            seq: AtomicU64::new(0),
            generation: AtomicU64::new(0),
            tools: std::sync::Mutex::new(ToolTracker::new()),
        })
    }

    fn next_id(&self) -> String {
        format!("micahub-{}", self.seq.fetch_add(1, Ordering::Relaxed) + 1)
    }

    fn emit(&self, event: OmpEvent) {
        if let Err(error) = self.app.emit(&self.channel, &event) {
            eprintln!("[micahub] falha ao emitir evento: {error}");
        }
    }

    pub fn environment(&self) -> Result<Environment, String> {
        config::resolve(&config::configured_path())
    }

    pub async fn is_running(&self) -> bool {
        self.inner.lock().await.running == Some(true)
    }

    /// Reporta uma falha de inicialização para a interface.
    pub fn fail(&self, message: String) {
        self.emit(OmpEvent::Error { message });
    }

    /// Encerra o OMP junto com a aplicação (fechamento da janela).
    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.inner.try_lock() {
            guard.stdin = None;
            if let Some(pid) = guard.pid.take() {
                guard.running = Some(false);
                kill_tree(pid);
            }
        }
    }

    /// Inicia uma sessão nova. `cwd` é o diretório do projeto ativo; sem ele o
    /// OMP usa o diretório padrão do ambiente.
    pub async fn start(
        self: &Arc<Self>,
        auto_approve: bool,
        cwd: Option<&Path>,
    ) -> Result<Launch, String> {
        self.launch(auto_approve, None, cwd).await
    }

    /// Reabre uma conversa do histórico.
    ///
    /// O `switch_session` do protocolo RPC só aceita sessões do mesmo diretório
    /// de trabalho, então a troca reinicia o processo com `--resume <arquivo>`
    /// (o mesmo caminho usado pelo `/resume` do OMP) e o diretório da conversa.
    pub async fn resume(
        self: &Arc<Self>,
        session: &Path,
        cwd: Option<&Path>,
        auto_approve: bool,
    ) -> Result<Launch, String> {
        if !session.is_file() {
            return Err(format!("Sessão não encontrada: {}", session.display()));
        }
        self.launch(auto_approve, Some(session), cwd).await
    }

    async fn launch(
        self: &Arc<Self>,
        auto_approve: bool,
        resume: Option<&Path>,
        cwd: Option<&Path>,
    ) -> Result<Launch, String> {
        // Invalida leitores e o waiter da instância anterior antes de encerrá-la:
        // sem isso, um `Stopped`/`Exited` atrasado derrubava o estado da instância
        // nova que acabou de subir.
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;

        // Trocar de sessão exige um processo novo: encerra o atual antes.
        if self.is_running().await {
            self.stop().await?;
        }

        let mut guard = self.inner.lock().await;
        if guard.running == Some(true) {
            return Err("O OMP já está em execução nesta janela.".into());
        }

        // Sessão nova: nenhum arquivo pendente da instância anterior.
        if let Ok(mut tools) = self.tools.lock() {
            tools.reset();
        }

        let environment = config::resolve(&config::configured_path())?;
        let working_directory = cwd
            .map(|dir| dir.display().to_string())
            .unwrap_or_else(|| environment.working_directory.clone());

        if !std::path::Path::new(&working_directory).is_dir() {
            return Err(format!(
                "Diretório de trabalho inválido: {working_directory}"
            ));
        }

        if let Ok(mut tools) = self.tools.lock() {
            tools.set_cwd(&working_directory);
        }

        self.emit(OmpEvent::Status {
            status: RunStatus::Starting,
        });

        let mut command = std::process::Command::new(&environment.executable);
        // Argumentos são passados como lista: nada do usuário vira comando de shell.
        command
            .arg("--mode")
            .arg("rpc")
            .arg("--cwd")
            .arg(&working_directory)
            .arg("--allow-home")
            .arg("--append-system-prompt")
            .arg(REASONING_LANGUAGE)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if auto_approve {
            command.arg("--auto-approve");
        }

        if let Some(session) = resume {
            command.arg("--resume").arg(session);
        }

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = Command::from(command).spawn().map_err(|error| {
            format!(
                "Não foi possível iniciar o OMP em {}: {error}",
                environment.executable
            )
        })?;

        let pid = child
            .id()
            .ok_or_else(|| "O OMP iniciou sem PID disponível.".to_string())?;
        let stdin = child.stdin.take();
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "stdout do OMP indisponível.".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "stderr do OMP indisponível.".to_string())?;

        guard.pid = Some(pid);
        guard.stdin = stdin;
        guard.running = Some(true);
        guard.executable = Some(environment.executable.clone());
        drop(guard);

        if let Some(note) = &environment.note {
            self.emit(OmpEvent::Activity {
                level: "info".into(),
                source: "micahub".into(),
                message: note.clone(),
            });
        }

        // stdout: protocolo JSONL.
        let reader_bridge = Arc::clone(self);
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            let mut buffer = Vec::new();
            loop {
                buffer.clear();
                match reader.read_until(b'\n', &mut buffer).await {
                    Ok(0) => break,
                    Ok(_) => {
                        let line = String::from_utf8_lossy(&buffer).trim().to_string();
                        if line.is_empty() {
                            continue;
                        }
                        // Instância antiga (trocada por uma sessão do histórico):
                        // descarta o que ainda estava no pipe.
                        if reader_bridge.generation.load(Ordering::SeqCst) != generation {
                            break;
                        }
                        let (is_ready, refresh) =
                            reader_bridge.handle_stdout_line(&line);
                        if is_ready {
                            // `ready`: pede o estado inicial (modelo, sessão, contexto)
                            // e a lista de modelos disponíveis.
                            let _ = reader_bridge.refresh_state().await;
                            let _ = reader_bridge.request_models().await;
                            let _ = reader_bridge.request_model_catalog().await;
                        } else if refresh {
                            let _ = reader_bridge.refresh_state().await;
                        }
                    }
                    Err(error) => {
                        reader_bridge.emit(OmpEvent::Activity {
                            level: "error".into(),
                            source: "micahub".into(),
                            message: format!("Falha ao ler stdout do OMP: {error}"),
                        });
                        break;
                    }
                }
            }
        });

        // stderr: log de atividade, nunca tratado como protocolo.
        let stderr_bridge = Arc::clone(self);
        tokio::spawn(async move {
            let mut reader = BufReader::new(stderr);
            let mut buffer = Vec::new();
            loop {
                buffer.clear();
                match reader.read_until(b'\n', &mut buffer).await {
                    Ok(0) => break,
                    Ok(_) => {
                        let line = String::from_utf8_lossy(&buffer).trim().to_string();
                        if line.is_empty() {
                            continue;
                        }
                        stderr_bridge.emit(OmpEvent::Activity {
                            level: "warning".into(),
                            source: "omp".into(),
                            message: line,
                        });
                    }
                    Err(_) => break,
                }
            }
        });

        // Aguarda o término sem bloquear a interface.
        let waiter_bridge = Arc::clone(self);
        tokio::spawn(async move {
            let status = child.wait().await;
            let code = status.ok().and_then(|status| status.code());
            if waiter_bridge.generation.load(Ordering::SeqCst) != generation {
                return;
            }
            {
                let mut guard = waiter_bridge.inner.lock().await;
                guard.running = Some(false);
                guard.stdin = None;
                guard.pid = None;
            }
            waiter_bridge.emit(OmpEvent::Status {
                status: RunStatus::Stopped,
            });
            waiter_bridge.emit(OmpEvent::Exited { code });
        });

        Ok(Launch {
            executable: environment.executable,
            working_directory,
            note: environment.note,
            pid,
            auto_approve,
        })
    }

    /// Retorna se o frame foi o `ready` e se o estado precisa ser relido.
    fn handle_stdout_line(self: &Arc<Self>, line: &str) -> (bool, bool) {
        match serde_json::from_str::<Value>(line) {
            Ok(frame) => {
                let frame_type = frame.get("type").and_then(Value::as_str).unwrap_or("");
                let is_ready = frame_type == "ready";
                // Resumo de arquivos alterados: medido aqui, antes do evento
                // genérico, para chegar na mesma ordem do turno.
                // A ferramenta `todo` muda o plano e o fim do turno fecha o
                // que sobrou dele (inclusive interrompido): em ambos os casos o
                // estado é relido para o painel receber as fases atuais.
                let mut refresh = false;
                match frame_type {
                    "tool_execution_start" => self.tool_started(&frame),
                    "tool_execution_end" => {
                        self.tool_finished(&frame);
                        refresh =
                            frame.get("toolName").and_then(Value::as_str) == Some("todo");
                    }
                    "prompt_result" => refresh = true,
                    _ => {}
                }
                for event in protocol::translate(&frame) {
                    self.emit(event);
                }
                (is_ready, refresh)
            }
            Err(_) => {
                // Linha fora do protocolo: produção de um launcher/aviso.
                self.emit(OmpEvent::Activity {
                    level: "info".into(),
                    source: "omp".into(),
                    message: protocol::truncate(line, 600),
                });
                (false, false)
            }
        }
    }

    /// Guarda o estado do arquivo antes da ferramenta que o altera.
    fn tool_started(&self, frame: &Value) {
        if let Ok(mut tools) = self.tools.lock() {
            tools.on_start(frame);
        }
    }

    /// Emite o resumo da mudança quando a ferramenta terminou.
    fn tool_finished(&self, frame: &Value) {
        let change = match self.tools.lock() {
            Ok(mut tools) => tools.on_end(frame),
            Err(_) => None,
        };
        let Some(change) = change else { return };
        let id = frame
            .get("toolCallId")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        self.emit(OmpEvent::FileChange { id, change });
    }

    pub async fn send_command(&self, command: Value) -> Result<(), String> {
        let mut guard = self.inner.lock().await;
        let stdin = guard
            .stdin
            .as_mut()
            .ok_or_else(|| "OMP não está em execução.".to_string())?;
        let mut line = command.to_string();
        line.push('\n');
        stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|error| format!("Falha ao enviar comando ao OMP: {error}"))?;
        stdin
            .flush()
            .await
            .map_err(|error| format!("Falha ao liberar stdin do OMP: {error}"))?;
        Ok(())
    }

    /// Envia um prompt, com imagens anexadas quando houver.
    ///
    /// O formato é o do próprio protocolo: `{ type: "image", data, mimeType }`,
    /// com `data` em base64 puro (sem prefixo `data:`).
    pub async fn prompt(&self, message: &str, images: &[ImageAttachment]) -> Result<String, String> {
        let id = self.next_id();
        let mut command = json!({ "id": id, "type": "prompt", "message": message });
        if !images.is_empty() {
            let payload: Vec<serde_json::Value> = images
                .iter()
                .map(|image| {
                    json!({
                        "type": "image",
                        "data": image.data,
                        "mimeType": image.mime_type,
                    })
                })
                .collect();
            command["images"] = serde_json::Value::Array(payload);
        }
        self.send_command(command).await?;
        Ok(id)
    }

    pub async fn abort(&self) -> Result<(), String> {
        let id = self.next_id();
        self.send_command(json!({ "id": id, "type": "abort" })).await
    }

    pub async fn new_session(&self) -> Result<(), String> {
        let id = self.next_id();
        self.send_command(json!({ "id": id, "type": "new_session" }))
            .await?;
        self.refresh_state().await?;
        self.request_model_catalog().await
    }

    pub async fn refresh_state(&self) -> Result<(), String> {
        let id = self.next_id();
        self.send_command(json!({ "id": id, "type": "get_state" }))
            .await
    }

    pub async fn request_models(&self) -> Result<(), String> {
        let id = self.next_id();
        self.send_command(json!({ "id": id, "type": "get_available_models" }))
            .await
    }

    /// Pede ao OMP o seletor de modelos: papéis e níveis por modelo.
    pub async fn request_model_catalog(&self) -> Result<(), String> {
        let id = self.next_id();
        self.send_command(json!({ "id": id, "type": "get_model_picker" }))
            .await
    }

    /// Define o nível de raciocínio.
    ///
    /// Com `provider`/`model_id` o nível fica gravado só para aquele modelo —
    /// cada modelo guarda o seu. Sem eles, vale para o modelo atual.
    pub async fn set_thinking_level(
        &self,
        level: &str,
        provider: Option<&str>,
        model_id: Option<&str>,
    ) -> Result<(), String> {
        let id = self.next_id();
        let mut command = json!({ "id": id, "type": "set_thinking_level", "level": level });
        if let (Some(provider), Some(model_id)) = (provider, model_id) {
            command["provider"] = json!(provider);
            command["modelId"] = json!(model_id);
        }
        self.send_command(command).await
    }

    /// Troca o modelo da sessão.
    ///
    /// `thinking_level` aplica o nível do modelo escolhido; `role` registra qual
    /// papel (`default`, `smol`, `plan`…) motivou a troca, como faz o seletor
    /// de papéis do próprio OMP. Nada disso é persistido no OMP.
    pub async fn set_model(
        &self,
        provider: &str,
        model_id: &str,
        thinking_level: Option<&str>,
        role: Option<&str>,
    ) -> Result<(), String> {
        let id = self.next_id();
        let mut command = json!({
            "id": id,
            "type": "set_model",
            "provider": provider,
            "modelId": model_id,
        });
        if let Some(level) = thinking_level {
            command["thinkingLevel"] = json!(level);
        }
        if let Some(role) = role {
            command["role"] = json!(role);
        }
        self.send_command(command).await?;
        // O catálogo carrega o nível de raciocínio por modelo e o `current`.
        self.request_model_catalog().await
    }

    /// Encerra a árvore de processos do OMP.
    pub async fn stop(&self) -> Result<(), String> {
        let pid = {
            let mut guard = self.inner.lock().await;
            guard.stdin = None; // fecha stdin: o OMP encerra sozinho quando possível
            let pid = guard.pid;
            guard.pid = None;
            guard.running = Some(false);
            pid
        };

        if let Some(pid) = pid {
            kill_tree(pid);
        }
        Ok(())
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        if let Some(pid) = self.inner.try_lock().ok().and_then(|guard| guard.pid) {
            kill_tree(pid);
        }
    }
}

/// Finaliza o processo e seus filhos (o OMP cria subagentes e PTYs).
fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .output();
    }
}
