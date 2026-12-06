//! Preferências do aplicativo, válidas para todas as instalações do usuário.
//!
//! Diferente de `projects.json` (que é do diretório de projetos), aqui ficam
//! estados de tela e marcos do próprio MicaHub. Hoje só o onboarding: o
//! instante em que a configuração inicial foi concluída. Um arquivo separado
//! evita que apagar um projeto, ou trocar o catálogo de modelos, reative a
//! experiência de boas-vindas.
//!
//! Regras:
//! - gravação atômica (temporário + rename), então uma queda no meio não deixa
//!   o arquivo pela metade;
//! - arquivo ausente ou ilegível equivale a "nunca concluído" — o usuário vê o
//!   onboarding de novo, em vez de o aplicativo falhar ao abrir;
//! - marcar como concluído é idempotente: chamar duas vezes mantém a data da
//!   primeira conclusão.
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Versão do formato do arquivo.
const STORE_VERSION: u32 = 1;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Store {
    #[serde(default)]
    version: u32,
    /// Quando a configuração inicial terminou. `None` = onboarding pendente.
    #[serde(default)]
    onboarding_completed_at: Option<u64>,
}

pub struct PreferencesStore {
    file: PathBuf,
    inner: Mutex<Store>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

impl PreferencesStore {
    pub fn load(file: PathBuf) -> Self {
        let store = fs::read_to_string(&file)
            .ok()
            .and_then(|raw| serde_json::from_str::<Store>(&raw).ok())
            .unwrap_or_default();
        Self {
            file,
            inner: Mutex::new(store),
        }
    }

    pub fn onboarding_completed_at(&self) -> Option<u64> {
        self.inner
            .lock()
            .map(|store| store.onboarding_completed_at)
            .unwrap_or(None)
    }

    /// Marca a configuração inicial como concluída e devolve o instante
    /// gravado. Idempotente: se já estava concluída, preserva a data original.
    pub fn mark_onboarding_complete(&self) -> Result<u64, String> {
        let mut store = self
            .inner
            .lock()
            .map_err(|_| "Preferências do aplicativo indisponíveis.".to_string())?;
        if let Some(at) = store.onboarding_completed_at {
            return Ok(at);
        }
        let at = now_ms();
        store.version = STORE_VERSION;
        store.onboarding_completed_at = Some(at);
        persist(&store, &self.file)?;
        Ok(at)
    }
}

fn persist(store: &Store, file: &Path) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Falha ao criar a pasta de configuração: {error}"))?;
    }
    let json = serde_json::to_string_pretty(store)
        .map_err(|error| format!("Falha ao serializar as preferências: {error}"))?;
    let temp = file.with_extension("json.tmp");
    fs::write(&temp, json).map_err(|error| format!("Falha ao gravar as preferências: {error}"))?;
    fs::rename(&temp, file)
        .map_err(|error| format!("Falha ao concluir a gravação das preferências: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "micahub-preferences-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn arquivo_ausente_significa_onboarding_pendente() {
        let dir = temp_dir("missing");
        let store = PreferencesStore::load(dir.join("preferences.json"));
        assert_eq!(store.onboarding_completed_at(), None);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn conclusao_sobrevive_a_reabertura() {
        let dir = temp_dir("persist");
        let file = dir.join("preferences.json");
        let store = PreferencesStore::load(file.clone());
        let at = store.mark_onboarding_complete().unwrap();
        assert!(at > 0);

        let reloaded = PreferencesStore::load(file);
        assert_eq!(reloaded.onboarding_completed_at(), Some(at));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn concluir_duas_vezes_preserva_a_data_original() {
        let dir = temp_dir("idempotent");
        let file = dir.join("preferences.json");
        let store = PreferencesStore::load(file.clone());
        let first = store.mark_onboarding_complete().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
        let second = store.mark_onboarding_complete().unwrap();
        assert_eq!(first, second);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn arquivo_corrompido_nao_impede_abrir() {
        let dir = temp_dir("broken");
        let file = dir.join("preferences.json");
        fs::write(&file, "{ isto não é json").unwrap();
        let store = PreferencesStore::load(file);
        assert_eq!(store.onboarding_completed_at(), None);
        // E ainda consegue gravar por cima.
        assert!(store.mark_onboarding_complete().is_ok());
        fs::remove_dir_all(&dir).ok();
    }
}
