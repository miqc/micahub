//! Provedores de IA configurados no MicaHub.
//!
//! Cada provedor guarda a própria chave de API e o e-mail da conta, num único
//! `providers.json` na pasta de configuração do app. Hoje só o InferHub é
//! configurável; o arquivo é um mapa por id justamente para os próximos
//! entrarem sem migração de dados.
//!
//! A chave nunca é devolvida para a interface depois de gravada.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderEntry {
    pub api_key: String,
    pub email: Option<String>,
    pub connected_at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Store {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    providers: HashMap<String, ProviderEntry>,
}

pub struct ProvidersStore {
    file: PathBuf,
    inner: Mutex<Store>,
}

/// Ids normalizados: `inferhub`, nunca `InferHub`.
fn key(provider: &str) -> String {
    provider.trim().to_ascii_lowercase()
}

impl ProvidersStore {
    pub fn load(file: PathBuf) -> Self {
        let store = fs::read_to_string(&file)
            .ok()
            .and_then(|raw| serde_json::from_str::<Store>(&raw).ok())
            .unwrap_or(Store {
                version: 1,
                providers: HashMap::new(),
            });
        Self {
            file,
            inner: Mutex::new(store),
        }
    }

    pub fn key_of(&self, provider: &str) -> Option<String> {
        let store = self.inner.lock().ok()?;
        store
            .providers
            .get(&key(provider))
            .map(|entry| entry.api_key.clone())
            .filter(|api_key| !api_key.trim().is_empty())
    }

    pub fn email_of(&self, provider: &str) -> Option<String> {
        let store = self.inner.lock().ok()?;
        store
            .providers
            .get(&key(provider))
            .and_then(|entry| entry.email.clone())
    }

    pub fn save(&self, provider: &str, api_key: &str, email: Option<String>) -> Result<(), String> {
        let api_key = api_key.trim();
        if api_key.is_empty() {
            return Err("Informe a chave de API.".into());
        }
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado dos provedores indisponível.".to_string())?;
        store.version = 1;
        store.providers.insert(
            key(provider),
            ProviderEntry {
                api_key: api_key.to_string(),
                email,
                connected_at: now_ms(),
            },
        );
        self.persist(&store)
    }

    pub fn clear(&self, provider: &str) -> Result<(), String> {
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Estado dos provedores indisponível.".to_string())?;
        store.providers.remove(&key(provider));
        self.persist(&store)
    }

    fn persist(&self, store: &Store) -> Result<(), String> {
        if let Some(parent) = self.file.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Falha ao criar a pasta de configuração: {error}"))?;
        }
        let json = serde_json::to_string_pretty(store)
            .map_err(|error| format!("Falha ao serializar os provedores: {error}"))?;
        let temp = self.file.with_extension("json.tmp");
        fs::write(&temp, json)
            .map_err(|error| format!("Falha ao gravar os provedores: {error}"))?;
        fs::rename(&temp, &self.file)
            .map_err(|error| format!("Falha ao concluir a gravação: {error}"))
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store(tag: &str) -> (ProvidersStore, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "micahub-providers-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        let file = dir.join("providers.json");
        (ProvidersStore::load(file.clone()), dir)
    }

    #[test]
    fn grava_le_e_persiste_por_provedor() {
        let (store, dir) = temp_store("basico");
        assert_eq!(store.key_of("inferhub"), None);

        store
            .save("inferhub", "  sk-airo-AAA  ", Some("a@b.c".into()))
            .unwrap();
        assert_eq!(store.key_of("InferHub").as_deref(), Some("sk-airo-AAA"));
        assert_eq!(store.email_of("inferhub").as_deref(), Some("a@b.c"));

        // Reabre do disco: a chave sobrevive ao restart.
        let reloaded = ProvidersStore::load(dir.join("providers.json"));
        assert_eq!(reloaded.key_of("inferhub").as_deref(), Some("sk-airo-AAA"));
        assert_eq!(reloaded.email_of("inferhub").as_deref(), Some("a@b.c"));

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn desconectar_remove_so_o_provedor_escolhido() {
        let (store, dir) = temp_store("remover");
        store.save("inferhub", "sk-airo-1", None).unwrap();
        store.save("outro", "sk-outro", None).unwrap();
        store.clear("inferhub").unwrap();
        assert_eq!(store.key_of("inferhub"), None);
        assert_eq!(store.key_of("outro").as_deref(), Some("sk-outro"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn chave_vazia_nao_e_gravada() {
        let (store, dir) = temp_store("vazia");
        assert!(store.save("inferhub", "   ", None).is_err());
        assert_eq!(store.key_of("inferhub"), None);
        fs::remove_dir_all(&dir).ok();
    }
}
