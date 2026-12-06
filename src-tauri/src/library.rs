//! Categorias personalizadas do histórico de conversas.
//!
//! O OMP não conhece categorias: o agrupamento é do MicaHub e vive em
//! `library.json`, ao lado de `projects.json` e `titles.json`. Cada conversa é
//! identificada pelo caminho normalizado do arquivo de sessão, então o
//! agrupamento sobrevive a reaberturas e a renomeações.
//!
//! Regras:
//! - o nome é aparado, sem espaços repetidos, e não pode repetir outro (sem
//!   diferenciar maiúsculas);
//! - excluir uma categoria devolve as conversas dela ao agrupamento por data;
//! - um registro órfão (conversa apagada ou categoria removida) é descartado
//!   na leitura, sem quebrar o arquivo.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Versão do formato do arquivo.
const STORE_VERSION: u32 = 1;
/// Quantas categorias o arquivo aceita.
const MAX_CATEGORIES: usize = 60;
/// Limite de caracteres do nome.
const NAME_LIMIT: usize = 40;
/// Quantas conversas podem ficar fixadas.
const MAX_PINNED: usize = 100;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChatCategory {
    pub id: String,
    pub name: String,
    pub created_at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Store {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    categories: Vec<ChatCategory>,
    /// Caminho normalizado da sessão → id da categoria.
    #[serde(default)]
    assignments: HashMap<String, String>,
    /// Conversas fixadas, na ordem em que foram fixadas.
    #[serde(default)]
    pinned: Vec<String>,
}

/// Chave estável: caminho normalizado do arquivo de sessão.
fn key(path: &str) -> String {
    crate::projects::normalize(path)
}

fn clean_name(raw: &str) -> Result<String, String> {
    let name = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err("Dê um nome à categoria.".into());
    }
    if name.chars().count() > NAME_LIMIT {
        return Err(format!(
            "O nome da categoria deve ter até {NAME_LIMIT} caracteres."
        ));
    }
    Ok(name)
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
        let mut seen_ids: Vec<String> = Vec::new();
        let mut seen_names: Vec<String> = Vec::new();
        self.categories.retain(|category| {
            let name = category.name.trim().to_string();
            let lowered = name.to_lowercase();
            if category.id.is_empty()
                || name.is_empty()
                || seen_ids.contains(&category.id)
                || seen_names.contains(&lowered)
            {
                return false;
            }
            seen_ids.push(category.id.clone());
            seen_names.push(lowered);
            true
        });
        self.categories.truncate(MAX_CATEGORIES);
        // Atribuição para categoria inexistente não tem para onde apontar.
        let ids: Vec<&str> = self.categories.iter().map(|item| item.id.as_str()).collect();
        self.assignments
            .retain(|_, category| ids.contains(&category.as_str()));
        // A mesma conversa não pode aparecer duas vezes na área fixada.
        let mut seen_paths: Vec<String> = Vec::new();
        self.pinned.retain(|path| {
            if path.is_empty() || seen_paths.contains(path) {
                return false;
            }
            seen_paths.push(path.clone());
            true
        });
        self.pinned.truncate(MAX_PINNED);
        self
    }

    fn new_id(&self) -> String {
        let base = now_ms();
        let mut id = format!("cat-{base}");
        let mut bump = 1;
        while self.categories.iter().any(|item| item.id == id) {
            id = format!("cat-{base}-{bump}");
            bump += 1;
        }
        id
    }

    fn has_name(&self, name: &str, ignore: Option<&str>) -> bool {
        let lowered = name.to_lowercase();
        self.categories
            .iter()
            .any(|item| Some(item.id.as_str()) != ignore && item.name.to_lowercase() == lowered)
    }
}

pub struct LibraryStore {
    file: PathBuf,
    inner: std::sync::Mutex<Store>,
}

impl LibraryStore {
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
            .map_err(|error| format!("Falha ao serializar as categorias: {error}"))?;
        let temp = self.file.with_extension("json.tmp");
        fs::write(&temp, json)
            .map_err(|error| format!("Falha ao gravar as categorias: {error}"))?;
        fs::rename(&temp, &self.file)
            .map_err(|error| format!("Falha ao concluir a gravação das categorias: {error}"))
    }

    pub fn categories(&self) -> Vec<ChatCategory> {
        self.inner
            .lock()
            .map(|store| store.categories.clone())
            .unwrap_or_default()
    }

    pub fn create(&self, name: &str) -> Result<Vec<ChatCategory>, String> {
        let name = clean_name(name)?;
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado de categorias indisponível.".to_string())?;
        if store.has_name(&name, None) {
            return Err("Já existe uma categoria com esse nome.".into());
        }
        if store.categories.len() >= MAX_CATEGORIES {
            return Err(format!("Limite de {MAX_CATEGORIES} categorias atingido."));
        }
        let id = store.new_id();
        store.categories.push(ChatCategory {
            id,
            name,
            created_at: now_ms(),
        });
        self.persist(&store)?;
        Ok(store.categories.clone())
    }

    pub fn rename(&self, id: &str, name: &str) -> Result<Vec<ChatCategory>, String> {
        let name = clean_name(name)?;
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado de categorias indisponível.".to_string())?;
        if !store.categories.iter().any(|item| item.id == id) {
            return Err("Categoria não encontrada.".into());
        }
        if store.has_name(&name, Some(id)) {
            return Err("Já existe uma categoria com esse nome.".into());
        }
        if let Some(category) = store.categories.iter_mut().find(|item| item.id == id) {
            category.name = name;
        }
        self.persist(&store)?;
        Ok(store.categories.clone())
    }

    /// Remove a categoria e devolve as conversas dela ao agrupamento por data.
    pub fn remove(&self, id: &str) -> Result<Vec<ChatCategory>, String> {
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado de categorias indisponível.".to_string())?;
        let before = store.categories.len();
        store.categories.retain(|item| item.id != id);
        if store.categories.len() == before {
            return Err("Categoria não encontrada.".into());
        }
        store.assignments.retain(|_, category| category != id);
        self.persist(&store)?;
        Ok(store.categories.clone())
    }

    /// Move a conversa para uma categoria (`None` remove o agrupamento).
    pub fn assign(&self, path: &str, category: Option<&str>) -> Result<(), String> {
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado de categorias indisponível.".to_string())?;
        let path = key(path);
        match category {
            Some(id) => {
                if !store.categories.iter().any(|item| item.id == id) {
                    return Err("Categoria não encontrada.".into());
                }
                store.assignments.insert(path, id.to_string());
            }
            None => {
                store.assignments.remove(&path);
            }
        }
        self.persist(&store)
    }

    pub fn is_pinned(&self, path: &str) -> bool {
        self.inner
            .lock()
            .map(|store| store.pinned.contains(&key(path)))
            .unwrap_or(false)
    }

    /// Fixa ou solta a conversa. Fixar de novo mantém a posição original.
    pub fn set_pinned(&self, path: &str, pinned: bool) -> Result<(), String> {
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado de categorias indisponível.".to_string())?;
        let path = key(path);
        let current = store.pinned.iter().position(|item| item == &path);
        match (pinned, current) {
            (true, None) => {
                if store.pinned.len() >= MAX_PINNED {
                    return Err(format!("Limite de {MAX_PINNED} conversas fixadas atingido."));
                }
                store.pinned.push(path);
            }
            (false, Some(index)) => {
                store.pinned.remove(index);
            }
            _ => return Ok(()),
        }
        self.persist(&store)
    }

    pub fn category_of(&self, path: &str) -> Option<String> {
        let store = self.inner.lock().ok()?;
        store.assignments.get(&key(path)).cloned()
    }

    /// Esquece a conversa (arquivo excluído): sem atribuição órfã no arquivo.
    pub fn forget(&self, path: &str) -> Result<(), String> {
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado de categorias indisponível.".to_string())?;
        let path = key(path);
        let unpinned = store.pinned.iter().position(|item| item == &path);
        if let Some(index) = unpinned {
            store.pinned.remove(index);
        }
        let reassigned = store.assignments.remove(&path).is_some();
        if unpinned.is_some() || reassigned {
            self.persist(&store)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store(tag: &str) -> (PathBuf, LibraryStore) {
        let dir = std::env::temp_dir().join(format!(
            "micahub-library-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("library.json");
        (file.clone(), LibraryStore::load(file))
    }

    #[test]
    fn cria_move_e_persiste() {
        let (file, store) = temp_store("move");
        let categories = store.create("Trabalho").unwrap();
        assert_eq!(categories.len(), 1);
        let id = categories[0].id.clone();

        store
            .assign(r"C:\a\sessao.jsonl", Some(&id))
            .unwrap();
        // Mesmo arquivo com outra caixa/barra: continua na categoria.
        assert_eq!(
            store.category_of("c:/a/SESSAO.jsonl").as_deref(),
            Some(id.as_str())
        );

        // Persistiu no disco.
        let reloaded = LibraryStore::load(file);
        assert_eq!(reloaded.categories().len(), 1);
        assert_eq!(
            reloaded.category_of(r"C:\A\sessao.jsonl").as_deref(),
            Some(id.as_str())
        );

        store.assign(r"C:\a\sessao.jsonl", None).unwrap();
        assert_eq!(store.category_of(r"C:\a\sessao.jsonl"), None);
    }

    #[test]
    fn nomes_repetidos_sao_recusados() {
        let (_file, store) = temp_store("nomes");
        store.create("Estudos").unwrap();
        assert!(store.create("estudos").is_err());
        let id = store.categories()[0].id.clone();
        // Renomear para a própria grafia não colide consigo mesma.
        assert!(store.rename(&id, "  ESTUDOS ").is_ok());
        assert!(store.rename(&id, "  Estudos de   Rust ").is_ok());
        assert_eq!(store.categories()[0].name, "Estudos de Rust");
        // Já outra categoria não pode assumir um nome existente.
        let other = store.create("Projetos").unwrap()[1].id.clone();
        assert!(store.rename(&other, "estudos de rust").is_err());
    }

    #[test]
    fn remover_categoria_solta_as_conversas() {
        let (_file, store) = temp_store("remove");
        let id = store.create("Projetos").unwrap()[0].id.clone();
        store.assign("C:/s/um.jsonl", Some(&id)).unwrap();
        store.assign("C:/s/dois.jsonl", Some(&id)).unwrap();

        let left = store.remove(&id).unwrap();
        assert!(left.is_empty());
        assert_eq!(store.category_of("C:/s/um.jsonl"), None);
        assert_eq!(store.category_of("C:/s/dois.jsonl"), None);
        assert!(store.remove(&id).is_err());
    }

    #[test]
    fn fixar_persiste_e_nao_duplica() {
        let (file, store) = temp_store("pin");
        assert!(!store.is_pinned("C:/s/um.jsonl"));
        store.set_pinned("C:/s/um.jsonl", true).unwrap();
        // Fixar de novo o mesmo arquivo (outra caixa/barra) não duplica: uma
        // única remoção já solta a conversa.
        store.set_pinned(r"C:\S\UM.jsonl", true).unwrap();
        assert!(store.is_pinned("c:/s/UM.jsonl"));
        store.set_pinned("C:/s/um.jsonl", false).unwrap();
        assert!(!store.is_pinned("C:/s/um.jsonl"));
        store.set_pinned("C:/s/um.jsonl", true).unwrap();

        let reloaded = LibraryStore::load(file.clone());
        assert!(reloaded.is_pinned("C:/s/um.jsonl"));

        store.set_pinned("C:/s/um.jsonl", false).unwrap();
        assert!(!store.is_pinned("C:/s/um.jsonl"));
        // Soltar o que não está fixado não é erro nem grava nada.
        store.set_pinned("C:/s/dois.jsonl", false).unwrap();

        // Excluir a conversa também tira a fixação.
        store.set_pinned("C:/s/dois.jsonl", true).unwrap();
        store.forget("C:/s/dois.jsonl").unwrap();
        assert!(!store.is_pinned("C:/s/dois.jsonl"));
        assert!(!LibraryStore::load(file).is_pinned("C:/s/dois.jsonl"));
    }

    #[test]
    fn atribuicao_para_categoria_inexistente_falha() {
        let (_file, store) = temp_store("orfa");
        assert!(store.assign("C:/s/um.jsonl", Some("cat-sumiu")).is_err());
        assert_eq!(store.category_of("C:/s/um.jsonl"), None);
    }
}
