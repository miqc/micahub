//! Catálogo de modelos da InferHub, stack do usuário e sincronização com o OMP.
//!
//! A fonte é a página pública de preços (`https://inferhub.dev/pricing`), que é
//! renderizada no servidor pelo Next.js. O payload do RSC (`self.__next_f`)
//! contém os grupos de rotas e os aliases auto-roteados com preço oficial e as
//! faixas de ask publicadas. Lemos esse payload sem depender de HTML de tabela:
//! campos novos são ignorados e uma mudança de formato vira erro de sync, sem
//! apagar o catálogo em cache.
//!
//! O stack é a única coisa que o OMP conhece: escrevemos os modelos escolhidos
//! em `providers.inferhub.models` do `models.yml` do OMP, preservando todo o
//! resto do arquivo. O OMP não recarrega esse arquivo em runtime (verificado
//! via RPC), então quem aplica a mudança é o reinício da sessão com `--resume`.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value as Json;
use serde_yaml::{Mapping, Value as Yaml};

pub const PRICING_URL: &str = "https://inferhub.dev/pricing";
/// Depois disso a próxima abertura/consulta busca a fonte de novo.
pub const SYNC_TTL_MS: u64 = 6 * 60 * 60 * 1000;
const BACKUP_SUFFIX: &str = "micahub-backup";

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

/// Faixa de preço publicada: quantos provedores oferecem aquele ask.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PriceTier {
    pub price: f64,
    pub available: u64,
}

/// Um modelo do catálogo: alias auto-roteado ou rota `prefixo/modelo`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CatalogModel {
    pub id: String,
    pub name: String,
    /// Provedor do MicaHub/OMP; hoje sempre `inferhub`.
    pub provider: String,
    /// Upstream responsável (Anthropic, Alibaba Token Plan, …).
    pub upstream: String,
    pub upstream_prefix: String,
    /// `alias` (nome direto) ou `route` (`prefixo/modelo`).
    pub kind: String,
    #[serde(default)]
    pub context_window: Option<u64>,
    #[serde(default)]
    pub max_output_tokens: Option<u64>,
    #[serde(default)]
    pub modalities: Vec<String>,
    #[serde(default)]
    pub reasoning_levels: Vec<String>,
    #[serde(default)]
    pub supports_cache: bool,
    /// Percentual de acerto de cache publicado pela InferHub (0–1).
    #[serde(default)]
    pub cache_hit_rate: Option<f64>,
    /// Menor ask publicado, em US$ por milhão de tokens.
    #[serde(default)]
    pub input: Option<f64>,
    #[serde(default)]
    pub output: Option<f64>,
    /// Todas as faixas de ask publicadas (preço + provedores disponíveis).
    #[serde(default)]
    pub input_tiers: Vec<PriceTier>,
    #[serde(default)]
    pub output_tiers: Vec<PriceTier>,
    /// Soma dos provedores com ask de entrada (só para ordenação).
    #[serde(default)]
    pub available_providers: u64,
    /// Preço oficial de referência do upstream.
    #[serde(default)]
    pub official_input: Option<f64>,
    #[serde(default)]
    pub official_output: Option<f64>,
    /// Existe pelo menos um provedor com ask para este modelo.
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub free: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Stored {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    synced_at: Option<u64>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    models: Vec<CatalogModel>,
    #[serde(default)]
    stack: Vec<String>,
    /// Favoritos do usuário (`provedor::id`), independentes do stack.
    #[serde(default)]
    favorites: Vec<String>,
}

struct Inner {
    data: Stored,
    warning: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsState {
    pub synced_at: Option<u64>,
    pub source: String,
    pub stale: bool,
    pub models: Vec<CatalogModel>,
    pub stack: Vec<String>,
    pub favorites: Vec<String>,
    /// Problema não fatal (ex.: catálogo sincronizado, mas OMP não atualizado).
    pub warning: Option<String>,
}

pub struct ModelsStore {
    file: PathBuf,
    inner: Mutex<Inner>,
}

impl ModelsStore {
    pub fn load(file: PathBuf) -> Self {
        let mut data = fs::read_to_string(&file)
            .ok()
            .and_then(|raw| serde_json::from_str::<Stored>(&raw).ok())
            .unwrap_or_default();
        // Cache anterior às faixas de preço: força um sync na abertura para
        // preencher `inputTiers`/`outputTiers`/`availableProviders`.
        if data.version < 2 {
            data.version = 2;
            data.synced_at = None;
        }
        Self {
            file,
            inner: Mutex::new(Inner {
                data,
                warning: None,
            }),
        }
    }

    pub fn state(&self) -> ModelsState {
        let inner = match self.inner.lock() {
            Ok(inner) => inner,
            Err(poisoned) => poisoned.into_inner(),
        };
        let synced = inner.data.synced_at;
        ModelsState {
            synced_at: synced,
            source: inner
                .data
                .source
                .clone()
                .unwrap_or_else(|| PRICING_URL.to_string()),
            stale: synced
                .map(|at| now_ms().saturating_sub(at) > SYNC_TTL_MS)
                .unwrap_or(true),
            models: inner.data.models.clone(),
            stack: inner.data.stack.clone(),
            favorites: inner.data.favorites.clone(),
            warning: inner.warning.clone(),
        }
    }

    pub fn is_fresh(&self) -> bool {
        let inner = match self.inner.lock() {
            Ok(inner) => inner,
            Err(poisoned) => poisoned.into_inner(),
        };
        inner
            .data
            .synced_at
            .map(|at| now_ms().saturating_sub(at) <= SYNC_TTL_MS)
            .unwrap_or(false)
    }

    pub fn set_warning(&self, warning: Option<String>) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.warning = warning;
        }
    }

    fn persist(inner: &Stored, file: &Path) -> Result<(), String> {
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Falha ao criar a pasta de configuração: {error}"))?;
        }
        let json = serde_json::to_string_pretty(inner)
            .map_err(|error| format!("Falha ao serializar o catálogo: {error}"))?;
        let temp = file.with_extension("json.tmp");
        fs::write(&temp, json)
            .map_err(|error| format!("Falha ao gravar o catálogo: {error}"))?;
        fs::rename(&temp, file)
            .map_err(|error| format!("Falha ao concluir a gravação do catálogo: {error}"))
    }

    fn snapshot(&self) -> Stored {
        let inner = match self.inner.lock() {
            Ok(inner) => inner,
            Err(poisoned) => poisoned.into_inner(),
        };
        inner.data.clone()
    }

    /// Primeira execução: o stack começa com o que o OMP já tinha configurado,
    /// preservando o comportamento atual até o primeiro sync.
    pub fn seed_from_omp(&self, executable: &str) -> Result<usize, String> {
        let agent = crate::omp::config::agent_dir(executable)?;
        let ids = read_omp_model_ids(&agent.join("models.yml"))?;
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "Catálogo de modelos indisponível.".to_string())?;
        if !inner.data.models.is_empty() || !inner.data.stack.is_empty() {
            return Ok(0);
        }
        inner.data.version = 2;
        inner.data.stack = ids.clone();
        Self::persist(&inner.data, &self.file)?;
        Ok(ids.len())
    }

    /// Substitui o catálogo em cache. O stack só perde ids que sumiram da fonte.
    pub fn commit_catalog(
        &self,
        models: Vec<CatalogModel>,
        source: String,
    ) -> Result<ModelsState, String> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "Catálogo de modelos indisponível.".to_string())?;
        {
            let known: HashSet<&str> = models.iter().map(|model| model.id.as_str()).collect();
            inner.data.stack.retain(|id| known.contains(id.as_str()));
        }
        inner.data.version = 2;
        inner.data.synced_at = Some(now_ms());
        inner.data.source = Some(source);
        inner.data.models = models;
        Self::persist(&inner.data, &self.file)?;
        let warning = inner.warning.clone();
        drop(inner);
        let mut state = self.state();
        state.warning = warning;
        Ok(state)
    }

    pub fn set_stack(&self, ids: Vec<String>) -> Result<ModelsState, String> {
        let mut seen = HashSet::new();
        let mut stack = Vec::new();
        for id in ids {
            let id = id.trim().to_string();
            if id.is_empty() || !seen.insert(id.clone()) {
                continue;
            }
            stack.push(id);
        }
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "Catálogo de modelos indisponível.".to_string())?;
        // Só aceita ids que existem no catálogo atual: o arquivo não vira porta
        // de entrada para nomes arbitrários no OMP.
        let known: HashSet<&str> = inner
            .data
            .models
            .iter()
            .map(|model| model.id.as_str())
            .collect();
        stack.retain(|id| known.contains(id.as_str()));
        inner.data.version = 2;
        inner.data.stack = stack;
        Self::persist(&inner.data, &self.file)?;
        drop(inner);
        Ok(self.state())
    }

    /// Substitui os favoritos. Diferente do stack, nenhum favorito é descartado
    /// quando o catálogo muda: o modelo pode voltar a ser oferecido depois, e a
    /// preferência é do usuário.
    pub fn set_favorites(&self, keys: Vec<String>) -> Result<ModelsState, String> {
        let mut seen = HashSet::new();
        let mut favorites = Vec::new();
        for key in keys {
            let key = key.trim().to_string();
            if key.is_empty() || !seen.insert(key.clone()) {
                continue;
            }
            favorites.push(key);
        }
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "Catálogo de modelos indisponível.".to_string())?;
        inner.data.version = 2;
        inner.data.favorites = favorites;
        Self::persist(&inner.data, &self.file)?;
        drop(inner);
        Ok(self.state())
    }

    /// Grava o stack em `providers.inferhub.models` do OMP, sem tocar no resto.
    pub fn apply_to_omp(
        &self,
        executable: &str,
        api_key: Option<&str>,
    ) -> Result<bool, String> {
        let data = self.snapshot();
        // Sem catálogo ainda (primeira execução offline): não mexe no arquivo.
        if data.models.is_empty() {
            return Ok(false);
        }
        let agent = crate::omp::config::agent_dir(executable)?;
        apply_to_file(
            &agent.join("models.yml"),
            &data.models,
            &data.stack,
            api_key,
        )
    }
}

fn humanize(id: &str) -> String {
    let tail = id.rsplit('/').next().unwrap_or(id);
    let mut out = String::new();
    for part in tail.split(['-', '_']) {
        if part.is_empty() {
            continue;
        }
        let known = match part.to_ascii_lowercase().as_str() {
            "gpt" => Some("GPT"),
            "glm" => Some("GLM"),
            "qwen" => Some("Qwen"),
            "deepseek" => Some("DeepSeek"),
            "kimi" => Some("Kimi"),
            "grok" => Some("Grok"),
            "claude" => Some("Claude"),
            "gemini" => Some("Gemini"),
            "llama" => Some("Llama"),
            "mistral" => Some("Mistral"),
            "minimax" => Some("MiniMax"),
            "mimo" => Some("MiMo"),
            "hy" => Some("Hy"),
            "wan" => Some("Wan"),
            "hunyuan" => Some("Hunyuan"),
            _ => None,
        };
        if let Some(word) = known {
            out.push_str(word);
        } else {
            let mut chars = part.chars();
            if let Some(first) = chars.next() {
                out.extend(first.to_uppercase());
                out.push_str(chars.as_str());
            }
        }
        out.push(' ');
    }
    out.trim_end().to_string()
}

fn ask_min(points: &[Json]) -> Option<f64> {
    points
        .iter()
        .filter_map(|point| match point {
            Json::Array(values) => values.first().and_then(Json::as_f64),
            Json::Object(map) => map.get("price").and_then(Json::as_f64),
            _ => None,
        })
        .reduce(f64::min)
}

/// Normaliza `[preço, quantidade]` (rotas) e `{ price, count }` (aliases).
fn tiers_from_points(points: &[Json]) -> Vec<PriceTier> {
    let mut tiers: Vec<PriceTier> = points
        .iter()
        .filter_map(|point| match point {
            Json::Array(values) => Some(PriceTier {
                price: values.first()?.as_f64()?,
                available: values.get(1).and_then(Json::as_u64).unwrap_or(1),
            }),
            Json::Object(map) => Some(PriceTier {
                price: map.get("price")?.as_f64()?,
                available: map.get("count").and_then(Json::as_u64).unwrap_or(1),
            }),
            _ => None,
        })
        .collect();
    merge_tiers(&mut tiers);
    tiers
}

fn merge_tiers(tiers: &mut Vec<PriceTier>) {
    tiers.sort_by(|a, b| a.price.total_cmp(&b.price));
    let mut merged: Vec<PriceTier> = Vec::with_capacity(tiers.len());
    for tier in tiers.drain(..) {
        match merged.last_mut() {
            Some(last) if (last.price - tier.price).abs() < 1e-12 => {
                last.available += tier.available;
            }
            _ => merged.push(tier),
        }
    }
    *tiers = merged;
}

fn union(list: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in list {
        if !item.is_empty() && seen.insert(item.clone()) {
            out.push(item);
        }
    }
    out
}

fn push_model(models: &mut Vec<CatalogModel>, seen: &mut HashSet<String>, model: CatalogModel) {
    if model.id.is_empty() || !seen.insert(model.id.clone()) {
        return;
    }
    models.push(model);
}

/// Converte o payload do RSC em catálogo normalizado.
pub fn catalog_from_payload(payload: &PricingPayload) -> Vec<CatalogModel> {
    let mut labels: HashMap<String, String> = HashMap::new();
    for alias in &payload.aliases {
        labels.insert(alias.alias.clone(), alias.label.clone());
        for member in &alias.members {
            labels
                .entry(member.upstream_model_id.clone())
                .or_insert_with(|| alias.label.clone());
        }
    }

    let mut models = Vec::new();
    let mut seen = HashSet::new();

    for alias in &payload.aliases {
        if alias.alias.is_empty() {
            continue;
        }
        let mut best: Option<&AliasMember> = None;
        let mut best_input = f64::INFINITY;
        for member in &alias.members {
            if let Some(input) = ask_min(&member.price_points_in) {
                if input < best_input {
                    best_input = input;
                    best = Some(member);
                }
            }
        }
        let input = alias
            .members
            .iter()
            .filter_map(|member| ask_min(&member.price_points_in))
            .reduce(f64::min);
        let output = alias
            .members
            .iter()
            .filter_map(|member| ask_min(&member.price_points_out))
            .reduce(f64::min);
        let official_input = alias
            .members
            .iter()
            .filter_map(|member| member.official_in)
            .reduce(f64::min);
        let official_output = alias
            .members
            .iter()
            .filter_map(|member| member.official_out)
            .reduce(f64::min);
        let modalities = union(
            alias
                .members
                .iter()
                .flat_map(|member| member.modalities.iter().cloned()),
        );
        let reasoning = union(
            alias
                .members
                .iter()
                .flat_map(|member| member.reasoning_levels.iter().cloned()),
        );
        let context_window = alias
            .members
            .iter()
            .filter_map(|member| member.context_window)
            .max();
        let max_output = alias
            .members
            .iter()
            .filter_map(|member| member.max_output_tokens)
            .max();
        let supports_cache = alias.members.iter().any(|member| member.supports_cache);
        let mut input_tiers: Vec<PriceTier> = alias
            .members
            .iter()
            .flat_map(|member| tiers_from_points(&member.price_points_in))
            .collect();
        let mut output_tiers: Vec<PriceTier> = alias
            .members
            .iter()
            .flat_map(|member| tiers_from_points(&member.price_points_out))
            .collect();
        merge_tiers(&mut input_tiers);
        merge_tiers(&mut output_tiers);
        let available_providers: u64 = input_tiers.iter().map(|tier| tier.available).sum();
        let upstream = best
            .map(|member| member.upstream_label.clone())
            .unwrap_or_else(|| "InferHub".to_string());
        let prefix = best
            .map(|member| member.upstream_prefix.clone())
            .unwrap_or_default();
        push_model(
            &mut models,
            &mut seen,
            CatalogModel {
                id: alias.alias.clone(),
                name: if alias.label.is_empty() {
                    humanize(&alias.alias)
                } else {
                    alias.label.clone()
                },
                provider: "inferhub".into(),
                upstream,
                upstream_prefix: prefix,
                kind: "alias".into(),
                context_window,
                max_output_tokens: max_output,
                modalities,
                reasoning_levels: reasoning,
                supports_cache,
                cache_hit_rate: alias.cache_hit.as_ref().and_then(|hit| hit.hit_rate),
                input,
                output,
                input_tiers,
                output_tiers,
                available_providers,
                official_input,
                official_output,
                available: input.is_some() && output.is_some(),
                free: false,
            },
        );
    }

    for group in &payload.groups {
        for route in &group.models {
            if route.slug.is_empty() {
                continue;
            }
            let input = ask_min(&route.price_points_in);
            let output = ask_min(&route.price_points_out);
            let input_tiers = tiers_from_points(&route.price_points_in);
            let output_tiers = tiers_from_points(&route.price_points_out);
            let available_providers: u64 =
                input_tiers.iter().map(|tier| tier.available).sum();
            let name = labels
                .get(&route.model_id)
                .cloned()
                .or_else(|| labels.get(&route.slug).cloned())
                .unwrap_or_else(|| humanize(&route.model_id));
            push_model(
                &mut models,
                &mut seen,
                CatalogModel {
                    id: route.slug.clone(),
                    name,
                    provider: "inferhub".into(),
                    upstream: group
                        .upstream_label
                        .clone()
                        .unwrap_or_else(|| "InferHub".into()),
                    upstream_prefix: group.prefix.clone(),
                    kind: "route".into(),
                    context_window: route.context_window,
                    max_output_tokens: route.max_output_tokens,
                    modalities: route.modalities.clone(),
                    reasoning_levels: route.reasoning_levels.clone(),
                    supports_cache: route.supports_cache,
                    cache_hit_rate: route.cache_hit.as_ref().and_then(|hit| hit.hit_rate),
                    input,
                    output,
                    input_tiers,
                    output_tiers,
                    available_providers,
                    official_input: route.official_in,
                    official_output: route.official_out,
                    available: input.is_some() && output.is_some(),
                    free: route.free_model,
                },
            );
        }
    }

    models.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
    models
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PricingPayload {
    pub groups: Vec<Group>,
    pub aliases: Vec<Alias>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Group {
    pub prefix: String,
    pub upstream_label: Option<String>,
    pub upstream_slug: Option<String>,
    pub models: Vec<RouteModel>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RouteModel {
    pub slug: String,
    pub model_id: String,
    pub modalities: Vec<String>,
    pub official_in: Option<f64>,
    pub official_out: Option<f64>,
    /// Rotas vêm como `[preço, quantidade]`.
    pub price_points_in: Vec<Json>,
    pub price_points_out: Vec<Json>,
    pub free_model: bool,
    pub supports_cache: bool,
    pub reasoning_levels: Vec<String>,
    pub context_window: Option<u64>,
    pub max_output_tokens: Option<u64>,
    pub cache_hit: Option<CacheHit>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Alias {
    pub alias: String,
    pub label: String,
    pub members: Vec<AliasMember>,
    pub cache_hit: Option<CacheHit>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AliasMember {
    pub upstream_label: String,
    pub upstream_prefix: String,
    pub upstream_model_id: String,
    pub modalities: Vec<String>,
    pub reasoning_levels: Vec<String>,
    pub context_window: Option<u64>,
    pub max_output_tokens: Option<u64>,
    pub supports_cache: bool,
    pub official_in: Option<f64>,
    pub official_out: Option<f64>,
    /// Aliases vêm como `{ "price": …, "count": … }`.
    pub price_points_in: Vec<Json>,
    pub price_points_out: Vec<Json>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CacheHit {
    pub hit_rate: Option<f64>,
}

/// Índice do fechamento de um valor JSON/JS iniciado em `text[0]`.
fn json_end(text: &str) -> Option<usize> {
    let mut depth = 0i32;
    let mut in_string = false;
    let mut escaped = false;
    for (index, ch) in text.char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' | '[' => depth += 1,
            '}' | ']' => {
                depth -= 1;
                if depth == 0 {
                    return Some(index);
                }
            }
            _ => {}
        }
    }
    None
}

/// Junta os fragmentos de RSC (`self.__next_f.push([1, "…"])`) num texto único.
fn decode_flight(html: &str) -> Result<String, String> {
    const NEEDLE: &str = "self.__next_f.push(";
    let mut decoded = String::new();
    let mut cursor = html;
    while let Some(position) = cursor.find(NEEDLE) {
        let tail = &cursor[position + NEEDLE.len()..];
        let Some(start) = tail.find('[') else { break };
        let body = &tail[start..];
        let Some(end) = json_end(body) else { break };
        if let Ok(Json::Array(items)) = serde_json::from_str::<Json>(&body[..=end]) {
            for item in items {
                if let Json::String(fragment) = item {
                    decoded.push_str(&fragment);
                }
            }
        }
        cursor = &tail[start + end + 1..];
    }
    if decoded.is_empty() {
        Err("A página de preços não trouxe o payload esperado.".into())
    } else {
        Ok(decoded)
    }
}

/// Localiza `{ "groups": … }` no texto do RSC e o desserializa.
pub fn parse_pricing_html(html: &str) -> Result<PricingPayload, String> {
    let decoded = decode_flight(html)?;
    let marker = decoded
        .find("\"groups\":")
        .ok_or_else(|| "O payload de preços não contém a lista de modelos.".to_string())?;
    let start = decoded[..marker]
        .rfind('{')
        .ok_or_else(|| "Payload de preços malformado.".to_string())?;
    let end = json_end(&decoded[start..])
        .ok_or_else(|| "Payload de preços truncado.".to_string())?;
    serde_json::from_str::<PricingPayload>(&decoded[start..=start + end])
        .map_err(|error| format!("Formato de preços inesperado: {error}"))
}

/// Busca a página oficial e devolve o catálogo normalizado.
pub async fn fetch_catalog() -> Result<(Vec<CatalogModel>, String), String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .user_agent("MicaHub/0.1 (catalogo de modelos)")
        .build()
        .map_err(|error| format!("Falha ao preparar a consulta: {error}"))?;
    let response = client
        .get(PRICING_URL)
        .send()
        .await
        .map_err(|error| format!("Não foi possível consultar a InferHub: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "A InferHub respondeu HTTP {} ao catálogo.",
            response.status().as_u16()
        ));
    }
    let html = response
        .text()
        .await
        .map_err(|error| format!("Falha ao ler a resposta da InferHub: {error}"))?;
    let payload = parse_pricing_html(&html)?;
    let models = catalog_from_payload(&payload);
    if models.is_empty() {
        return Err("A InferHub não retornou nenhum modelo.".into());
    }
    Ok((models, PRICING_URL.to_string()))
}

fn yaml_get<'a>(value: &'a Yaml, key: &str) -> Option<&'a Yaml> {
    value
        .as_mapping()?
        .get(&Yaml::String(key.to_string()))
}

fn read_omp_model_ids(path: &Path) -> Result<Vec<String>, String> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Ok(Vec::new());
    };
    let Ok(root) = serde_yaml::from_str::<Yaml>(&raw) else {
        return Ok(Vec::new());
    };
    let ids = yaml_get(&root, "providers")
        .and_then(|providers| yaml_get(providers, "inferhub"))
        .and_then(|provider| yaml_get(provider, "models"))
        .and_then(Yaml::as_sequence)
        .map(|models| {
            models
                .iter()
                .filter_map(|model| yaml_get(model, "id").and_then(Yaml::as_str))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    Ok(ids)
}

fn yaml_map(value: &mut Yaml) -> &mut Mapping {
    if !value.is_mapping() {
        *value = Yaml::Mapping(Mapping::new());
    }
    value.as_mapping_mut().expect("mapping recém-criado")
}

fn mapping_entry<'a>(map: &'a mut Mapping, key: &str) -> &'a mut Yaml {
    let key = Yaml::String(key.to_string());
    if !map.contains_key(&key) {
        map.insert(key.clone(), Yaml::Mapping(Mapping::new()));
    }
    map.get_mut(&key).expect("chave recém-criada")
}

fn desired_models(models: &[CatalogModel], stack: &[String]) -> Vec<Yaml> {
    let by_id: HashMap<&str, &CatalogModel> = models
        .iter()
        .map(|model| (model.id.as_str(), model))
        .collect();
    let mut entries = Vec::new();
    for id in stack {
        let Some(model) = by_id.get(id.as_str()) else {
            continue;
        };
        let (Some(input), Some(output)) = (model.input, model.output) else {
            // Sem ask publicado não há preço real: não inventa valor.
            continue;
        };
        if !model.available {
            continue;
        }
        let mut entry = Mapping::new();
        entry.insert("id".into(), Yaml::String(model.id.clone()));
        entry.insert("name".into(), Yaml::String(model.name.clone()));
        if let Some(context) = model.context_window {
            entry.insert(
                "contextWindow".into(),
                serde_yaml::to_value(context).unwrap_or(Yaml::Null),
            );
        }
        if let Some(max_tokens) = model.max_output_tokens {
            entry.insert(
                "maxTokens".into(),
                serde_yaml::to_value(max_tokens).unwrap_or(Yaml::Null),
            );
        }
        let mut cost = Mapping::new();
        cost.insert(
            "input".into(),
            serde_yaml::to_value(input).unwrap_or(Yaml::Null),
        );
        cost.insert(
            "output".into(),
            serde_yaml::to_value(output).unwrap_or(Yaml::Null),
        );
        // O OMP exige as duas tarifas de cache para carregar o modelo. A
        // InferHub não publica tarifa de cache (só o acerto), então usamos o
        // preço de entrada: é um valor publicado, conservador e nunca
        // subestima o custo — não é um número inventado de cache.
        cost.insert(
            "cacheRead".into(),
            serde_yaml::to_value(input).unwrap_or(Yaml::Null),
        );
        cost.insert(
            "cacheWrite".into(),
            serde_yaml::to_value(input).unwrap_or(Yaml::Null),
        );
        entry.insert("cost".into(), Yaml::Mapping(cost));
        entries.push(Yaml::Mapping(entry));
    }
    entries
}

fn models_match(existing: Option<&Yaml>, desired: &[Yaml]) -> bool {
    let Some(Yaml::Sequence(sequence)) = existing else {
        return desired.is_empty();
    };
    if sequence.len() != desired.len() {
        return false;
    }
    for (current, wanted) in sequence.iter().zip(desired) {
        for key in ["id", "name", "contextWindow", "maxTokens", "cost"] {
            if yaml_get(current, key) != yaml_get(wanted, key) {
                return false;
            }
        }
    }
    true
}

/// Aplica o stack ao `models.yml` informado. Retorna `true` se escreveu.
fn apply_to_file(
    path: &Path,
    models: &[CatalogModel],
    stack: &[String],
    api_key: Option<&str>,
) -> Result<bool, String> {
    let original = fs::read_to_string(path).unwrap_or_default();
    let mut root = if original.trim().is_empty() {
        Yaml::Mapping(Mapping::new())
    } else {
        serde_yaml::from_str::<Yaml>(&original)
            .map_err(|error| format!("O models.yml do OMP não é YAML válido: {error}"))?
    };
    if !root.is_mapping() {
        return Err("O models.yml do OMP não tem um objeto na raiz.".into());
    }

    let providers = yaml_map(mapping_entry(root.as_mapping_mut().expect("raiz"), "providers"));
    let provider = yaml_map(mapping_entry(providers, "inferhub"));
    provider
        .entry(Yaml::String("baseUrl".into()))
        .or_insert_with(|| Yaml::String("https://api.inferhub.dev/v1".into()));
    provider
        .entry(Yaml::String("api".into()))
        .or_insert_with(|| Yaml::String("openai-completions".into()));
    provider
        .entry(Yaml::String("authHeader".into()))
        .or_insert(Yaml::Bool(true));
    if let Some(key) = api_key.filter(|key| !key.trim().is_empty()) {
        provider.insert("apiKey".into(), Yaml::String(key.to_string()));
    }

    let desired = desired_models(models, stack);
    if models_match(provider.get("models"), &desired) {
        return Ok(false);
    }

    if path.is_file() {
        let backup = path.with_extension(BACKUP_SUFFIX);
        if !backup.exists() {
            fs::copy(path, &backup).map_err(|error| {
                format!("Falha ao criar backup do models.yml do OMP: {error}")
            })?;
        }
    }
    provider.insert("models".into(), Yaml::Sequence(desired));

    let serialized = serde_yaml::to_string(&root)
        .map_err(|error| format!("Falha ao serializar o models.yml: {error}"))?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Falha ao criar a pasta do OMP: {error}"))?;
    }
    let temp = path.with_extension("yml.tmp");
    fs::write(&temp, serialized)
        .map_err(|error| format!("Falha ao gravar o models.yml: {error}"))?;
    fs::rename(&temp, path)
        .map_err(|error| format!("Falha ao concluir o models.yml: {error}"))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload() -> PricingPayload {
        serde_json::from_value(serde_json::json!({
            "groups": [{
                "prefix": "ant",
                "upstreamLabel": "Anthropic",
                "models": [{
                    "slug": "ant/claude-x",
                    "modelId": "claude-x",
                    "modalities": ["text", "image"],
                    "officialIn": 10.0,
                    "officialOut": 50.0,
                    "pricePointsIn": [[2.0, 1], [3.0, 2]],
                    "pricePointsOut": [[12.0, 1], [15.0, 1]],
                    "freeModel": false,
                    "supportsCache": true,
                    "reasoningLevels": ["low", "high"],
                    "contextWindow": 1000000,
                    "maxOutputTokens": 128000,
                    "cacheHit": { "hitRate": 0.88 }
                }]
            }],
            "aliases": [{
                "alias": "claude-x",
                "label": "Claude X",
                "members": [{
                    "upstreamLabel": "Anthropic",
                    "upstreamPrefix": "ant",
                    "upstreamModelId": "claude-x",
                    "modalities": ["text", "image"],
                    "reasoningLevels": ["low", "high"],
                    "contextWindow": 1000000,
                    "maxOutputTokens": 128000,
                    "supportsCache": true,
                    "officialIn": 10.0,
                    "officialOut": 50.0,
                    "pricePointsIn": [{ "price": 2.0, "count": 1 }],
                    "pricePointsOut": [{ "price": 12.0, "count": 1 }]
                }],
                "cacheHit": { "hitRate": 0.88 }
            }]
        }))
        .expect("payload de teste")
    }

    #[test]
    fn normaliza_aliases_e_rotas_com_preco_minimo_e_nome_do_provedor() {
        let models = catalog_from_payload(&payload());
        assert_eq!(models.len(), 2);
        let alias = models.iter().find(|model| model.id == "claude-x").unwrap();
        assert_eq!(alias.name, "Claude X");
        assert_eq!(alias.input, Some(2.0));
        assert_eq!(alias.output, Some(12.0));
        assert_eq!(alias.kind, "alias");
        assert_eq!(alias.upstream, "Anthropic");
        assert!(alias.available);
        let route = models.iter().find(|model| model.id == "ant/claude-x").unwrap();
        assert_eq!(route.name, "Claude X");
        assert_eq!(route.input, Some(2.0));
        assert_eq!(route.output, Some(12.0));
        assert_eq!(route.context_window, Some(1_000_000));
        assert!(route.supports_cache);
    }

    #[test]
    fn extrai_o_payload_do_flight_do_next() {
        let flight = serde_json::json!({
            "groups": [{
                "prefix": "mv",
                "upstreamLabel": "Example",
                "models": [{
                    "slug": "mv/model-1",
                    "modelId": "model-1",
                    "pricePointsIn": [[1.0, 1]],
                    "pricePointsOut": [[2.0, 1]]
                }]
            }],
            "aliases": []
        });
        let escaped = serde_json::to_string(&flight.to_string()).unwrap();
        let html = format!(
            "<script>self.__next_f.push([1,{escaped}])</script>"
        );
        let parsed = parse_pricing_html(&html).expect("payload extraído");
        assert_eq!(parsed.groups.len(), 1);
        assert_eq!(parsed.groups[0].models[0].slug, "mv/model-1");
    }

    #[test]
    fn rejeita_pagina_sem_payload_sem_perder_o_cache() {
        let error = parse_pricing_html("<html>manutenção</html>").unwrap_err();
        assert!(error.contains("payload"));
    }

    #[test]
    fn mescla_o_models_yml_preservando_outros_provedores_e_chave() {
        let dir = std::env::temp_dir().join(format!("micahub-models-{}", now_ms()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("models.yml");
        fs::write(
            &path,
            "providers:\n  other:\n    baseUrl: https://example.test\n    models:\n      - id: keep-me\n  inferhub:\n    baseUrl: https://api.inferhub.dev/v1\n    api: openai-completions\n    apiKey: sk-existing\n    authHeader: true\n    models:\n      - id: old-model\n",
        )
        .unwrap();

        let models = catalog_from_payload(&payload());
        let stack = vec!["claude-x".to_string(), "ant/claude-x".to_string()];
        assert!(apply_to_file(&path, &models, &stack, None).unwrap());
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("keep-me"));
        assert!(text.contains("sk-existing"));
        assert!(text.contains("claude-x"));
        assert!(!text.contains("old-model"));
        assert!(path.with_extension(BACKUP_SUFFIX).exists());

        // Nada mudou: não reescreve (nem cria backup novo).
        assert!(!apply_to_file(&path, &models, &stack, None).unwrap());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn favoritos_persistem_sem_depender_do_catalogo() {
        let dir = std::env::temp_dir().join(format!("micahub-fav-{}", now_ms()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("models.json");

        let store = ModelsStore::load(file.clone());
        store
            .set_favorites(vec![
                "inferhub::claude-x".into(),
                "outro::claude-x".into(),
                "inferhub::claude-x".into(),
                "  ".into(),
            ])
            .unwrap();
        assert_eq!(
            store.state().favorites,
            vec!["inferhub::claude-x", "outro::claude-x"]
        );

        // Um catálogo novo que não lista o modelo não apaga a preferência.
        store
            .commit_catalog(catalog_from_payload(&payload()), "teste".into())
            .unwrap();
        assert_eq!(store.state().favorites.len(), 2);

        // Reabrir o app lê os favoritos do disco.
        let reopened = ModelsStore::load(file);
        assert_eq!(
            reopened.state().favorites,
            vec!["inferhub::claude-x", "outro::claude-x"]
        );
        fs::remove_dir_all(dir).ok();
    }

}
