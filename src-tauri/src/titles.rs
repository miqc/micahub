//! Títulos gerados para as conversas.
//!
//! O OMP só gera título automático nos modos interativos (`hasUI`); em `rpc` —
//! que é como o MicaHub conversa — o arquivo da sessão fica com `title` vazio.
//! Aqui a geração é feita pelo próprio `omp.exe` em modo `-p` (uma chamada
//! curta, sem sessão), e o resultado é guardado ao lado dos projetos.
//!
//! O arquivo da sessão do OMP nunca é reescrito: o título vive em
//! `titles.json`, aplicado por cima do nome derivado na hora de listar.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

/// Quantos títulos são mantidos (as conversas mais antigas perdem o registro).
const MAX_TITLES: usize = 400;
/// Limite de caracteres do título final.
const TITLE_LIMIT: usize = 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedTitle {
    pub title: String,
    /// Mensagem que originou o título, para saber quando ele ficou obsoleto.
    pub seed: String,
    pub generated_at: u64,
    /// Nome escolhido pelo usuário: não é substituído nem podado.
    #[serde(default)]
    pub manual: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Store {
    #[serde(default)]
    titles: HashMap<String, GeneratedTitle>,
}

/// Chave estável: caminho normalizado do arquivo de sessão.
fn key(path: &str) -> String {
    crate::projects::normalize(path)
}

pub struct TitlesStore {
    file: PathBuf,
    inner: std::sync::Mutex<Store>,
}

impl TitlesStore {
    pub fn load(file: PathBuf) -> Self {
        let store = fs::read_to_string(&file)
            .ok()
            .and_then(|raw| serde_json::from_str::<Store>(&raw).ok())
            .unwrap_or_default();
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
            .map_err(|error| format!("Falha ao serializar os títulos: {error}"))?;
        let temp = self.file.with_extension("json.tmp");
        fs::write(&temp, json).map_err(|error| format!("Falha ao gravar os títulos: {error}"))?;
        fs::rename(&temp, &self.file)
            .map_err(|error| format!("Falha ao concluir a gravação dos títulos: {error}"))
    }

    pub fn get(&self, session_path: &str) -> Option<String> {
        let store = self.inner.lock().ok()?;
        store.titles.get(&key(session_path)).map(|entry| entry.title.clone())
    }

    pub fn save(
        &self,
        session_path: &str,
        title: &str,
        seed: &str,
    ) -> Result<(), String> {
        self.put(session_path, title, seed, false)
    }

    /// Nome escolhido pelo usuário. Substitui o gerado e passa a ser o único
    /// que a lista mostra: geração automática não sobrescreve mais.
    pub fn rename(&self, session_path: &str, title: &str) -> Result<(), String> {
        self.put(session_path, title, "", true)
    }

    /// Esquece a conversa (arquivo excluído).
    pub fn remove(&self, session_path: &str) -> Result<(), String> {
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado de títulos indisponível.".to_string())?;
        if store.titles.remove(&key(session_path)).is_some() {
            self.persist(&store)?;
        }
        Ok(())
    }

    fn put(
        &self,
        session_path: &str,
        title: &str,
        seed: &str,
        manual: bool,
    ) -> Result<(), String> {
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado de títulos indisponível.".to_string())?;

        // Poda: mantém os mais recentes quando passa do teto. Títulos
        // escolhidos pelo usuário nunca são descartados.
        if store.titles.len() >= MAX_TITLES {
            let mut entries: Vec<(String, u64)> = store
                .titles
                .iter()
                .filter(|(_, entry)| !entry.manual)
                .map(|(path, entry)| (path.clone(), entry.generated_at))
                .collect();
            entries.sort_by_key(|(_, at)| *at);
            let excess = store.titles.len() - MAX_TITLES + 1;
            for (path, _) in entries.into_iter().take(excess) {
                store.titles.remove(&path);
            }
        }

        store.titles.insert(
            key(session_path),
            GeneratedTitle {
                title: title.to_string(),
                seed: seed.to_string(),
                generated_at: now_ms(),
                manual,
            },
        );
        self.persist(&store)
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

/// Instrução dada ao modelo: curta, em português, sem pontuação decorativa.
pub fn title_prompt(seed: &str) -> String {
    format!(
        "Dê um título curto em português do Brasil para a conversa abaixo.\n\
         Regras: no máximo 6 palavras, sem pontuação final, sem aspas, sem markdown, \
         sem emojis, sem prefixo como \"Título:\". Responda somente o título.\n\n\
         Conversa:\n{seed}"
    )
}

/// Normaliza a resposta do modelo para um título utilizável.
///
/// Modelos às vezes devolvem aspas, prefixo, markdown ou várias linhas: aqui
/// tudo isso é removido. Se sobrar vazio, não há título.
pub fn sanitize(raw: &str) -> String {
    let mut text = raw.trim();

    // Primeira linha não vazia.
    text = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");

    // Prefixos comuns.
    for prefix in ["título:", "titulo:", "title:", "título -", "titulo -"] {
        if let Some(rest) = text.to_lowercase().strip_prefix(prefix) {
            let offset = text.len() - rest.len();
            text = text[offset..].trim();
        }
    }

    // Marcação some em qualquer posição (o modelo às vezes devolve `código`),
    // não só nas pontas.
    let stripped: String = text
        .chars()
        .filter(|c| !matches!(c, '`' | '*' | '_' | '#'))
        .collect();
    let trimmed = stripped
        .trim()
        .trim_matches(|c: char| {
            matches!(c, '"' | '\'' | '“' | '”' | '‘' | '’' | '«' | '»')
        })
        .trim()
        .trim_end_matches(['.', ',', ';', ':', '!', '?'])
        .trim();

    let collapsed = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= TITLE_LIMIT {
        return collapsed;
    }

    // Corte em fim de palavra, como no título derivado.
    let head: String = collapsed.chars().take(TITLE_LIMIT).collect();
    match head.rfind(' ').filter(|index| *index > TITLE_LIMIT / 2) {
        Some(index) => head[..index].trim_end().to_string(),
        None => head,
    }
}

/// Pede um título ao próprio OMP, num processo curto e sem sessão.
///
/// Uma chamada por conversa, com modelo padrão do usuário; `--no-tools` evita
/// qualquer execução de ferramenta nessa chamada.
pub fn generate(executable: &str, cwd: &Path, seed: &str) -> Result<String, String> {
    let mut command = Command::new(executable);
    command
        .arg("-p")
        .arg(title_prompt(seed))
        .arg("--no-session")
        .arg("--no-tools")
        .arg("--no-title")
        .arg("--no-lsp")
        .arg("--no-extensions")
        .arg("--no-skills")
        .arg("--cwd")
        .arg(cwd)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let output = command
        .output()
        .map_err(|error| format!("Não foi possível gerar o título: {error}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "O OMP recusou a geração do título: {}",
            stderr.trim().chars().take(300).collect::<String>()
        ));
    }

    let title = sanitize(&String::from_utf8_lossy(&output.stdout));
    if title.is_empty() {
        return Err("O modelo não devolveu um título utilizável.".into());
    }
    Ok(title)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tira_aspas_prefixo_e_pontuacao() {
        assert_eq!(sanitize("\"Refatorar parser do protocolo\""), "Refatorar parser do protocolo");
        assert_eq!(sanitize("Título: Ajustar composer."), "Ajustar composer");
        assert_eq!(sanitize("**Build do Tauri**"), "Build do Tauri");
        assert_eq!(sanitize("  `markdown` no chat!  "), "markdown no chat");
    }

    #[test]
    fn usa_apenas_a_primeira_linha() {
        assert_eq!(
            sanitize("Título curto\nExplicação que o modelo acrescentou"),
            "Título curto"
        );
    }

    #[test]
    fn corta_em_fim_de_palavra() {
        let long = "Implementação completa do sistema de gerenciamento de projetos com persistência";
        let title = sanitize(long);
        assert!(title.chars().count() <= TITLE_LIMIT);
        assert!(!title.ends_with(' '));
        assert!(long.starts_with(&title));
    }

    #[test]
    fn resposta_vazia_nao_vira_titulo() {
        assert_eq!(sanitize("   \n\n  "), "");
        assert_eq!(sanitize("\"\""), "");
    }

    #[test]
    fn store_guarda_e_devolve_por_caminho_normalizado() {
        let dir = std::env::temp_dir().join(format!(
            "micahub-titles-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("titles.json");

        let store = TitlesStore::load(file.clone());
        assert_eq!(store.get("C:\\a\\sessao.jsonl"), None);
        store
            .save("C:\\a\\sessao.jsonl", "Parser do protocolo", "oi")
            .unwrap();
        // Mesmo arquivo, outra caixa/barra: o título é o mesmo.
        assert_eq!(
            store.get("c:/a/sessao.jsonl").as_deref(),
            Some("Parser do protocolo")
        );

        // Persistiu.
        let reloaded = TitlesStore::load(file);
        assert_eq!(
            reloaded.get("C:/A/SESSAO.jsonl").as_deref(),
            Some("Parser do protocolo")
        );

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn prompt_instrui_portugues_e_limite() {
        let prompt = title_prompt("corrija o build");
        assert!(prompt.contains("português do Brasil"));
        assert!(prompt.contains("6 palavras"));
        assert!(prompt.contains("corrija o build"));
    }
}
