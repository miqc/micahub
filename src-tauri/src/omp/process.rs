//! Ciclo de vida do processo do OMP em modo RPC.
//!
//! Responsabilidades:
//! - iniciar o `omp.exe` com stdio em pipes (nunca um shell);
//! - ler stdout linha a linha (JSONL) sem bloquear a interface;
//! - separar stderr como log de atividade;
//! - entregar os eventos ao frontend via `emit`;
//! - enviar comandos (prompt/abort/new_session) pela stdin;
//! - encerrar a árvore de processos (taskkill /T) quando solicitado.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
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
use crate::preview::PreviewWorkspace;
use crate::workspaces::{ChatView, FileSnapshot, TurnFile, WorkspaceManager};

pub const EVENT_NAME: &str = "omp://event";

/// Instrução anexada ao system prompt do OMP: o raciocínio chega em português
/// e o texto final segue o idioma do usuário. Feito no processo, não na
/// mensagem, para não poluir a conversa nem o histórico da sessão.
const REASONING_LANGUAGE: &str = "OBRIGATÓRIO: escreva TODO o seu raciocínio interno (bloco de thinking) em \
português do Brasil, sem exceção, mesmo quando a pergunta do usuário estiver em inglês ou em outro idioma. \
Nunca use inglês no thinking. A resposta final continua no idioma do usuário.";

/// Orientação do Instant Preview. É só uma ajuda: a sincronização e a escolha
/// do arquivo de entrada valem mesmo quando o agente ignora isto.
const INSTANT_PREVIEW: &str = "Sobre o Instant Preview do MicaHub: você está no workspace exclusivo desta \
conversa; os arquivos originais do projeto foram copiados para cá e alterações ficam restritas a este \
diretório. Quando o pedido for criar algo visual para ver (página, protótipo, documento HTML, SVG, gráfico, \
imagem), escreva os arquivos reais aqui, com caminhos relativos preservados entre HTML, CSS, JS e imagens. \
O MicaHub copia sozinho esses arquivos para .micahub/preview e mostra o resultado no painel direito — não \
crie servidor, build, instalação de dependências nem processo externo para visualizar, e não edite os \
arquivos gerados em .micahub/preview. Prefira HTML/CSS/JS puro, sem bundler, quando o objetivo for apenas \
visualizar. Se existirem várias páginas HTML e a principal não for óbvia, declare-a em \
.micahub/preview/manifest.json como {\"entry\": \"caminho/relativo.html\"}.";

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
    /// Arquivo de sessão aberto pelo processo atual (`None` = sessão nova,
    /// ainda sem arquivo). É o que torna `resume` idempotente.
    session: Option<PathBuf>,
    /// Dados do processo atual, devolvidos sem reiniciar quando a mesma
    /// conversa é reaberta.
    launch: Option<Launch>,
    /// Avisa quando o processo da instância atual termina de sair.
    exited: Option<tokio::sync::oneshot::Receiver<()>>,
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
    /// Workspace do Instant Preview: avisado a cada arquivo alterado.
    preview: Arc<PreviewWorkspace>,
    /// Gerencia os workspaces por conversa (identidade persistente).
    workspaces: Arc<WorkspaceManager>,
    /// Conversa viva neste processo. O `cwd` do OMP é o workspace dela.
    chat: std::sync::Mutex<Option<ChatView>>,
    /// Arquivo da conversa atual.
    session_key: std::sync::Mutex<Option<String>>,
    /// Arquivos do workspace no fim do último turno, por conversa. É o que
    /// permite listar os arquivos gerados mesmo quando quem os criou foi um
    /// comando de shell (sem evento de ferramenta de escrita).
    files: std::sync::Mutex<HashMap<String, FileSnapshot>>,
    /// Id da última mensagem do assistente (`message_end`). O `prompt_result`
    /// não traz id, e é ele que amarra os arquivos do turno à mensagem no
    /// histórico.
    last_message: std::sync::Mutex<Option<String>>,
}

impl Bridge {
    pub fn new(
        app: AppHandle,
        channel: &str,
        preview: Arc<PreviewWorkspace>,
        workspaces: Arc<WorkspaceManager>,
    ) -> Arc<Self> {
        Arc::new(Self {
            app,
            channel: channel.to_string(),
            inner: Mutex::new(Inner {
                pid: None,
                stdin: None,
                running: None,
                executable: None,
                session: None,
                launch: None,
                exited: None,
            }),
            seq: AtomicU64::new(0),
            generation: AtomicU64::new(0),
            tools: std::sync::Mutex::new(ToolTracker::new()),
            preview,
            workspaces,
            chat: std::sync::Mutex::new(None),
            session_key: std::sync::Mutex::new(None),
            files: std::sync::Mutex::new(HashMap::new()),
            last_message: std::sync::Mutex::new(None),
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

    /// Inicia uma sessão nova no workspace da conversa.
    pub async fn start(
        self: &Arc<Self>,
        auto_approve: bool,
        chat: Option<&ChatView>,
    ) -> Result<Launch, String> {
        self.launch(auto_approve, None, chat, None).await
    }

    /// Reabre uma conversa do histórico.
    ///
    /// O `switch_session` do protocolo RPC só aceita sessões do mesmo diretório
    /// de trabalho, então a troca reinicia o processo com `--resume <arquivo>`
    /// (o mesmo caminho usado pelo `/resume` do OMP) e o diretório da conversa.
    pub async fn resume(
        self: &Arc<Self>,
        session: &Path,
        chat: Option<&ChatView>,
        auto_approve: bool,
        restart: bool,
        model: Option<&str>,
    ) -> Result<Launch, String> {
        if !session.is_file() {
            return Err(format!("Sessão não encontrada: {}", session.display()));
        }
        // Reabrir a conversa que este processo já está rodando não pode
        // reiniciar o OMP: dois processos sobre o mesmo arquivo fazem o OMP
        // tratar a escrita concorrente como conflito e criar uma sessão de
        // continuação — a mesma conversa apareceria duas vezes no histórico.
        // `restart` é a exceção deliberada: o processo precisa subir de novo
        // para reler a configuração (stack de modelos).
        if !restart {
            if let Some(launch) = self.running_launch(session, chat, auto_approve).await {
                return Ok(launch);
            }
        }
        self.launch(auto_approve, Some(session), chat, model).await
    }

    /// Processo atual, quando ele já está nesta mesma conversa.
    async fn running_launch(
        &self,
        session: &Path,
        chat: Option<&ChatView>,
        auto_approve: bool,
    ) -> Option<Launch> {
        let guard = self.inner.lock().await;
        if guard.running != Some(true) {
            return None;
        }
        let current = guard.session.as_deref()?;
        let launch = guard.launch.clone()?;
        let same_chat = match (self.chat().as_ref(), chat) {
            (Some(current), Some(requested)) => current.chat_id == requested.chat_id,
            (None, None) => true,
            _ => false,
        };
        (same_chat
            && resume_reuses_process(current, session, launch.auto_approve, auto_approve))
        .then_some(launch)
    }

    async fn launch(
        self: &Arc<Self>,
        auto_approve: bool,
        resume: Option<&Path>,
        chat: Option<&ChatView>,
        model: Option<&str>,
    ) -> Result<Launch, String> {
        // Invalida leitores e o waiter da instância anterior antes de encerrá-la:
        // sem isso, um `Stopped`/`Exited` atrasado derrubava o estado da instância
        // nova que acabou de subir.
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;

        // Trocar de sessão exige um processo novo: encerra o atual antes — e
        // espera ele sair de fato (`stop` aguarda). Sem isso o OMP antigo
        // ainda segura o arquivo da sessão quando o novo abre o mesmo.
        if self.is_running().await {
            self.stop().await?;
        }

        let mut guard = self.inner.lock().await;
        if guard.running == Some(true) {
            return Err("O OMP já está em execução nesta janela.".into());
        }

        // O processo novo começa nesta conversa; o `sessionFile` que o OMP
        // devolver no `ready` confirma (sessão nova pode ganhar arquivo novo).
        if let Ok(mut key) = self.session_key.lock() {
            *key = resume.map(|path| path.display().to_string());
        }
        if let Ok(mut slot) = self.chat.lock() {
            *slot = chat.cloned();
        }
        if let Ok(mut message) = self.last_message.lock() {
            *message = None;
        }
        // Sessão nova: nenhum arquivo pendente da instância anterior.
        if let Ok(mut tools) = self.tools.lock() {
            tools.reset();
        }

        let environment = config::resolve(&config::configured_path())?;
        let working_directory = chat
            .map(|chat| chat.workspace_path.clone())
            .unwrap_or_else(|| environment.working_directory.clone());

        if !std::path::Path::new(&working_directory).is_dir() {
            return Err(format!(
                "Diretório de trabalho inválido: {working_directory}"
            ));
        }

        // O que já existe no workspace não pertence a nenhum turno desta
        // conversa: o snapshot inicial é a linha de base da comparação.
        self.take_file_snapshot(&working_directory);

        if let Ok(mut tools) = self.tools.lock() {
            tools.set_cwd(&working_directory);
        }

        self.emit(OmpEvent::Status {
            status: RunStatus::Starting,
        });

        // O snapshot inicial pode ter sido limitado (projeto grande): o agente
        // precisa saber que nem todos os arquivos originais estão aqui.
        let preview_prompt = match chat {
            Some(chat) if chat.truncated => format!(
                "{INSTANT_PREVIEW}\n\nATENÇÃO: o snapshot inicial deste workspace foi limitado; \
                 arquivos muito grandes ou acima do teto de cópia não estão presentes. \
                 Trabalhe apenas com o que existe no diretório atual."
            ),
            _ => INSTANT_PREVIEW.to_string(),
        };

        let mut command = std::process::Command::new(&environment.executable);
        // Argumentos são passados como lista: nada do usuário vira comando de shell.
        command
            .arg("--mode")
            .arg("rpc")
            .arg("--cwd")
            .arg(&working_directory)
            .arg("--allow-home")
            .arg("--append-system-prompt")
            .arg(format!("{REASONING_LANGUAGE}\n\n{preview_prompt}"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if auto_approve {
            command.arg("--auto-approve");
        }

        if let Some(session) = resume {
            command.arg("--resume").arg(session);
        }

        // `--model` explícito só é usado quando o modelo gravado na conversa
        // não existe mais: sem ele o OMP aborta ao restaurar a sessão
        // (`SessionModelRestoreError`) e o processo morre no nascimento.
        if let Some(model) = model {
            command.arg("--model").arg(model);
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
        // `stop` espera este sinal para não abrir a próxima instância enquanto
        // o processo atual ainda está vivo.
        let (exit_tx, exit_rx) = tokio::sync::oneshot::channel::<()>();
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
        guard.session = resume.map(Path::to_path_buf);
        guard.exited = Some(exit_rx);
        guard.launch = Some(Launch {
            executable: environment.executable.clone(),
            working_directory: working_directory.clone(),
            note: environment.note.clone(),
            pid,
            auto_approve,
        });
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
            // Avisa quem está esperando o fim desta instância, mesmo que ela
            // já não seja a atual (o `stop` de quem a encerrou ainda espera).
            let _ = exit_tx.send(());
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
                let mut turn_files: Vec<TurnFile> = Vec::new();
                match frame_type {
                    "tool_execution_start" => self.tool_started(&frame),
                    "tool_execution_end" => {
                        self.tool_finished(&frame);
                        let tool = frame.get("toolName").and_then(Value::as_str);
                        refresh = tool == Some("todo");
                        // Comando de shell cria arquivos sem evento de
                        // ferramenta: o preview é sincronizado já aqui, e não
                        // só no fim do turno.
                        if matches!(tool, Some("bash" | "shell" | "exec" | "run")) {
                            self.sync_preview_after_shell();
                        }
                    }
                    "prompt_result" => {
                        refresh = true;
                        // Comandos de shell podem ter criado arquivos sem
                        // passar pelo rastreador. A diferença de arquivos
                        // antes e depois do turno diz o que esta conversa
                        // produziu — e o preview passa a mostrar o documento.
                        let (root, files) = self.finish_files();
                        self.claim_preview(&root, &files);
                        // Os arquivos do turno seguem no próprio
                        // `prompt_result`: a interface fecha o turno com eles,
                        // sem depender da ordem de eventos separados.
                        turn_files = files;
                        if !turn_files.is_empty() {
                            self.persist_turn_files(&turn_files);
                        }
                    }
                    "message_end" => {
                        // Mensagem final do assistente: o id identifica o turno
                        // no histórico, para os arquivos voltarem ao reabrir.
                        let is_assistant = frame
                            .get("message")
                            .and_then(|message| message.get("role"))
                            .and_then(Value::as_str)
                            == Some("assistant");
                        if is_assistant {
                            if let Some(id) =
                                frame.get("messageId").and_then(Value::as_str)
                            {
                                if let Ok(mut slot) = self.last_message.lock() {
                                    *slot = Some(id.to_string());
                                }
                            }
                        }
                    }
                    _ => {}
                }
                for event in protocol::translate(&frame) {
                    // O turno que terminou leva os arquivos que produziu.
                    let event = match event {
                        OmpEvent::PromptResult {
                            status,
                            session_settled,
                            ..
                        } => OmpEvent::PromptResult {
                            status,
                            session_settled,
                            files: turn_files.clone(),
                        },
                        other => other,
                    };
                    // O OMP pode passar a escrever em outro arquivo (continuação)
                    // depois de abrir a sessão. Acompanhar o `sessionFile`
                    // mantém a comparação de "mesma conversa" correta.
                    if let OmpEvent::SessionInfo { session } = &event {
                        if let Some(file) = &session.session_file {
                            if let Ok(mut guard) = self.inner.try_lock() {
                                guard.session = Some(PathBuf::from(file));
                            }
                            let changed = match self.session_key.lock() {
                                Ok(mut key) => {
                                    let changed = key.as_deref() != Some(file.as_str());
                                    *key = Some(file.clone());
                                    changed
                                }
                                Err(_) => false,
                            };
                            // Conversa nova: o catálogo atual é a base dela.
                            if changed {
                                if let Some(cwd) = self.session_cwd() {
                                    self.take_file_snapshot(&cwd);
                                }
                            }
                            // Associa o arquivo de sessão à conversa no índice
                            // persistente (o OMP pode criar continuações).
                            if changed {
                                if let Some(chat) = self.chat() {
                                    let workspaces = Arc::clone(&self.workspaces);
                                    let file = file.clone();
                                    let project = chat.project_path.clone();
                                    let id = chat.chat_id.clone();
                                    tauri::async_runtime::spawn(async move {
                                        if let Err(error) = workspaces
                                            .set_session(Path::new(&project), &id, &file)
                                            .await
                                        {
                                            eprintln!("[micahub] workspace: {error}");
                                        }
                                    });
                                }
                            }
                        }
                    }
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
        // O preview é sincronizado antes do evento chegar à interface: quando
        // o painel reage à mudança, o espelho já está pronto.
        self.sync_preview(Path::new(&change.path));
        self.emit(OmpEvent::FileChange { id, change });
    }

    /// Diretório de trabalho da sessão (workspace exclusivo da conversa).
    fn session_cwd(&self) -> Option<String> {
        self.tools.lock().ok().map(|tools| tools.cwd())
    }

    /// Conversa viva neste processo.
    pub fn chat(&self) -> Option<ChatView> {
        self.chat.lock().ok().and_then(|chat| chat.clone())
    }

    pub fn set_chat(&self, chat: Option<ChatView>) {
        if let Ok(mut slot) = self.chat.lock() {
            *slot = chat;
        }
    }

    /// Arquivo alterado por uma ferramenta: entra no catálogo do preview.
    ///
    /// Não mexe em autoria: quem produz o turno é o `claim_preview`, no fim
    /// dele. Aqui só o espelho é atualizado para o preview acompanhar.
    fn sync_preview(&self, file: &Path) {
        let Some(cwd) = self.session_cwd() else { return };
        let Some(chat) = self.chat() else { return };
        let cwd = PathBuf::from(cwd);
        let file = file.to_path_buf();
        let preview = Arc::clone(&self.preview);
        tauri::async_runtime::spawn(async move {
            preview
                .touch(
                    &chat.project_id,
                    &chat.chat_id,
                    &chat.workspace_id,
                    &cwd,
                    &file,
                )
                .await;
        });
    }

    /// Guarda os arquivos do workspace como linha de base do turno.
    fn take_file_snapshot(&self, cwd: &str) {
        let Some(chat) = self.chat() else { return };
        let snapshot = crate::workspaces::file_snapshot(Path::new(cwd));
        if let Ok(mut map) = self.files.lock() {
            map.insert(chat.chat_id, snapshot);
        }
    }

    /// Arquivos criados/alterados pelo turno que acabou de terminar.
    ///
    /// Sem linha de base não há evidência: nada é atribuído ao turno (o
    /// workspace pode conter os arquivos originais do projeto). A linha de
    /// base passa a ser o estado atual, para o próximo turno.
    fn finish_files(&self) -> (PathBuf, Vec<TurnFile>) {
        let Some(cwd) = self.session_cwd() else {
            return (PathBuf::new(), Vec::new());
        };
        let Some(chat) = self.chat() else {
            return (PathBuf::new(), Vec::new());
        };
        let root = PathBuf::from(&cwd);
        let after = crate::workspaces::file_snapshot(&root);
        let before = {
            let Ok(mut map) = self.files.lock() else {
                return (root, Vec::new());
            };
            map.insert(chat.chat_id, after.clone())
        };
        let Some(before) = before else {
            return (root, Vec::new());
        };
        let files = crate::workspaces::produced_files(&before, &after, 40);
        let files = crate::workspaces::absolute_files(&root, files);
        (root, files)
    }

    /// Arquivos produzidos desde o início do turno, **sem** encerrar a linha
    /// de base.
    ///
    /// Usado ao fim de cada comando de shell: o comando pode criar um
    /// documento sem passar pelo rastreador de ferramentas, e o preview deve
    /// mostrá-lo antes do fim do turno.
    fn turn_produced(&self) -> Option<(PathBuf, Vec<TurnFile>)> {
        let cwd = self.session_cwd()?;
        let chat = self.chat()?;
        let root = PathBuf::from(&cwd);
        let before = self.files.lock().ok()?.get(&chat.chat_id).cloned()?;
        let after = crate::workspaces::file_snapshot(&root);
        let files = crate::workspaces::produced_files(&before, &after, 40);
        let files = crate::workspaces::absolute_files(&root, files);
        Some((root, files))
    }

    /// Depois de um comando: registra no preview o documento que ele criou e
    /// atualiza o espelho (um CSS alterado por shell também precisa refletir).
    ///
    /// A entrada só muda quando a conversa ainda não tem uma: um comando no
    /// meio do turno não rouba a página principal de um turno anterior.
    fn sync_preview_after_shell(&self) {
        let Some((root, files)) = self.turn_produced() else {
            return;
        };
        let Some(chat) = self.chat() else { return };
        let hint = crate::preview::previewable_entry(&files);
        let preview = Arc::clone(&self.preview);
        tauri::async_runtime::spawn(async move {
            preview
                .sync_chat(
                    &chat.project_id,
                    &chat.chat_id,
                    &chat.workspace_id,
                    &root,
                    hint.as_deref(),
                )
                .await;
        });
    }

    /// Guarda os arquivos do turno junto da mensagem que o produziu.
    ///
    /// O JSONL do OMP não registra os arquivos gerados; sem este registro os
    /// cartões sumiriam ao reabrir a conversa. A gravação é assíncrona: ela não
    /// atrasa o fechamento do turno na interface.
    fn persist_turn_files(&self, files: &[TurnFile]) {
        let Some(chat) = self.chat() else { return };
        let Some(session) = self.session_key.lock().ok().and_then(|key| key.clone()) else {
            return;
        };
        let Some(message) = self.last_message.lock().ok().and_then(|id| id.clone()) else {
            return;
        };
        let workspaces = Arc::clone(&self.workspaces);
        let files = files.to_vec();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = workspaces
                .record_turn_files(
                    Path::new(&chat.project_path),
                    &chat.chat_id,
                    &session,
                    &message,
                    &files,
                )
                .await
            {
                eprintln!("[micahub] arquivos do turno: {error}");
            }
        });
    }

    /// Fim de turno: a conversa reivindica o documento que o turno produziu.
    ///
    /// A comparação com a linha de base é a evidência de autoria — arquivos
    /// novos ou com tamanho/mtime diferentes. Vale para HTML, PDF e imagem,
    /// inclusive os criados por comando de shell. Sem documento visualizável,
    /// a entrada anterior permanece (o espelho é atualizado do mesmo jeito).
    fn claim_preview(&self, root: &Path, files: &[TurnFile]) {
        let Some(chat) = self.chat() else { return };
        let root = root.to_path_buf();
        let Some(entry) = crate::preview::previewable_entry(files) else {
            // Só assets mudaram (CSS, fonte): atualiza o conteúdo exibido.
            let preview = Arc::clone(&self.preview);
            tauri::async_runtime::spawn(async move {
                preview
                    .sync_chat(
                        &chat.project_id,
                        &chat.chat_id,
                        &chat.workspace_id,
                        &root,
                        None,
                    )
                    .await;
            });
            return;
        };
        let preview = Arc::clone(&self.preview);
        let workspaces = Arc::clone(&self.workspaces);
        let project_path = chat.project_path.clone();
        let project_id = chat.project_id.clone();
        let chat_id = chat.chat_id.clone();
        let workspace_id = chat.workspace_id.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = preview
                .claim(&project_id, &chat_id, &workspace_id, &root, &entry)
                .await
            {
                eprintln!("[micahub] preview: {error}");
                return;
            }
            // A entrada também é persistida no workspace, para a restauração
            // não depender do manifesto do espelho.
            if let Err(error) = workspaces
                .set_entry(Path::new(&project_path), &chat_id, Some(&entry))
                .await
            {
                eprintln!("[micahub] workspace: {error}");
            }
        });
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
        let (pid, exited) = {
            let mut guard = self.inner.lock().await;
            guard.stdin = None; // fecha stdin: o OMP encerra sozinho quando possível
            let pid = guard.pid;
            guard.pid = None;
            guard.running = Some(false);
            guard.session = None;
            guard.launch = None;
            (pid, guard.exited.take())
        };

        if let Some(pid) = pid {
            kill_tree(pid);
        }

        // Espera o processo terminar antes de liberar o próximo `resume`: dois
        // OMPs sobre o mesmo arquivo de sessão fazem o mais novo criar uma
        // continuação, duplicando a conversa no histórico. O limite evita
        // travar a interface se o processo não responder ao `kill`.
        if let Some(exited) = exited {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(5), exited).await;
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

/// `resume` da mesma conversa reaproveita o processo atual?
///
/// Só quando o arquivo é o mesmo (caminho normalizado, como o resto do app
/// compara) e a configuração de aprovação não mudou — mudar `autoApprove`
/// exige reiniciar o OMP para valer.
fn resume_reuses_process(
    current: &Path,
    requested: &Path,
    current_auto_approve: bool,
    auto_approve: bool,
) -> bool {
    auto_approve == current_auto_approve
        && crate::projects::normalize(&current.display().to_string())
            == crate::projects::normalize(&requested.display().to_string())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mesma_conversa_reaproveita_o_processo() {
        let current = Path::new(r"C:\Users\Pichau\.omp\agent\sessions\--p--\a.jsonl");
        // Mesmo arquivo com outra caixa e outro separador: é a mesma sessão.
        let requested = Path::new("c:/users/pichau/.omp/agent/sessions/--p--/A.jsonl");
        assert!(resume_reuses_process(current, requested, false, false));
        assert!(resume_reuses_process(current, requested, true, true));

        // Outra conversa do mesmo diretório: precisa reiniciar.
        let other = Path::new(r"C:\Users\Pichau\.omp\agent\sessions\--p--\b.jsonl");
        assert!(!resume_reuses_process(current, other, false, false));

        // Mudar a aprovação automática exige um processo novo.
        assert!(!resume_reuses_process(current, requested, false, true));
        assert!(!resume_reuses_process(current, requested, true, false));
    }
}
