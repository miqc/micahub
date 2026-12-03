//! Cliente da API de gestão do InferHub.
//!
//! O painel de uso oficial é servido por uma sessão de navegador, mas a conta
//! expõe uma API autenticada pela mesma chave que o OMP usa para inferência:
//!
//! - `GET https://inferhub.dev/api/me` → conta, e-mail e saldos;
//! - `GET https://inferhub.dev/api/usage/breakdown?range=30d&tz=-180`
//!   → consumo agregado por modelo, provedor×modelo e provedor.
//!
//! A chave vem do `ProvidersStore` (Configurações → Provedores). Sem chave não
//! há consulta: a interface mostra que falta configurar.

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

const API: &str = "https://inferhub.dev/api";
const TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub email: Option<String>,
    pub display_name: Option<String>,
    pub status: Option<String>,
    /// Saldo em USDC, como string decimal (o valor vem assim da API).
    pub balance: String,
    pub fiat_pending: String,
    pub publisher_earnings: String,
    pub roles: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageRow {
    /// Rótulo humano (`GLM 5.3 Flash`), quando a API informa.
    pub label: String,
    /// Identificador (`glm-5.3-flash`, `cb/deepseek-v4.1-flash-sg`).
    pub key: String,
    pub requests: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cost: f64,
    /// Quanto teria custado no preço oficial, menos o cobrado.
    pub saved: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageTotals {
    pub requests: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cost: f64,
    pub saved: f64,
}

/// Custo do dia para um modelo específico — o que o chat mostra.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDaily {
    /// Identificador como o OMP reporta (`cb/deepseek-v4.1-flash-sg`).
    pub model: String,
    pub label: String,
    pub requests: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cost: f64,
    pub saved: f64,
    /// Custo de todos os modelos hoje, para dar contexto ao número.
    pub day_cost: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageReport {
    pub range: String,
    pub from: Option<String>,
    pub to: Option<String>,
    /// Por alias de modelo, do maior consumo para o menor.
    pub models: Vec<UsageRow>,
    /// Por provedor (`cb`, `zai`, …).
    pub providers: Vec<UsageRow>,
    pub total: UsageTotals,
    pub account: Account,
}

#[derive(Default)]
pub struct Client {
    http: reqwest::Client,
}

impl Client {
    pub fn new() -> Self {
        Self {
            http: reqwest::Client::builder()
                .timeout(TIMEOUT)
                .user_agent("MicaHub")
                .build()
                .unwrap_or_default(),
        }
    }

    async fn get(&self, path: &str, key: &str) -> Result<Value, String> {
        let response = self
            .http
            .get(format!("{API}{path}"))
            .bearer_auth(key)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|error| {
                if error.is_timeout() {
                    "O InferHub não respondeu a tempo.".to_string()
                } else {
                    format!("Não foi possível falar com o InferHub: {error}")
                }
            })?;

        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        if status.is_success() {
            return serde_json::from_str::<Value>(&body)
                .map_err(|error| format!("Resposta inesperada do InferHub: {error}"));
        }
        Err(match status.as_u16() {
            401 | 403 => {
                "Chave recusada pelo InferHub. Use uma chave de API da sua conta (sk-airo-…)."
                    .to_string()
            }
            429 => "Limite de consultas do InferHub atingido. Tente em instantes.".to_string(),
            _ => serde_json::from_str::<Value>(&body)
                .ok()
                .and_then(|value| {
                    value
                        .get("error")
                        .and_then(|error| error.get("message").or(Some(error)))
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .unwrap_or_else(|| format!("O InferHub respondeu HTTP {}", status.as_u16())),
        })
    }

    /// Conta + saldos: também é como a chave é validada.
    pub async fn account(&self, key: &str) -> Result<Account, String> {
        let value = self.get("/me", key).await?;
        account_of(&value)
    }

    /// Custo de hoje do modelo em uso.
    ///
    /// O OMP reporta `provedor/modelo` (`cb/deepseek-v4.1-flash-sg`); a API
    /// agrega por `provider × model`, então o casamento é pelo campo `model`
    /// primeiro e, se preciso, pelo `modelId` sem o prefixo do provedor.
    pub async fn model_today(
        &self,
        key: &str,
        model: &str,
        tz: i32,
    ) -> Result<Option<ModelDaily>, String> {
        let model = model.trim();
        if model.is_empty() {
            return Ok(None);
        }
        let value = self
            .get(&format!("/usage/breakdown?range=today&tz={tz}"), key)
            .await?;

        let matched = find_entry(&value, model);
        let short = model.rsplit('/').next().unwrap_or(model);

        let day_cost = value
            .get("byModel")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .map(|item| amount(item, "costUsdc").parse::<f64>().unwrap_or(0.0))
                    .sum()
            })
            .unwrap_or(0.0);

        let Some(entry) = matched else {
            // Sem consumo hoje: o modelo aparece com zero, não com erro.
            return Ok(Some(ModelDaily {
                model: model.to_string(),
                label: short.to_string(),
                requests: 0,
                input_tokens: 0,
                output_tokens: 0,
                cost: 0.0,
                saved: 0.0,
                day_cost,
            }));
        };

        let row = row_of(entry, &["model", "modelId"], &["modelId"]);
        // Rótulo humano vem de `byModel` (mesmo modelo sem o prefixo).
        let label = value
            .get("byModel")
            .and_then(Value::as_array)
            .and_then(|list| {
                list.iter()
                    .find(|item| {
                        let key = text(item, "key").unwrap_or_default();
                        key == short || key == model
                    })
                    .and_then(|item| text(item, "label"))
            })
            .unwrap_or(row.label);
        Ok(Some(ModelDaily {
            model: text(entry, "model").unwrap_or_else(|| model.to_string()),
            label,
            requests: row.requests,
            input_tokens: row.input_tokens,
            output_tokens: row.output_tokens,
            cost: row.cost,
            saved: row.saved,
            day_cost,
        }))
    }

    /// Consumo do período, com a conta anexada.
    ///
    /// `range` segue a API: `today`, `yesterday`, `24h`, `3d`, `7d`, `30d`,
    /// `90d`, `all`. `tz` é o fuso em minutos a leste de UTC.
    pub async fn usage(&self, key: &str, range: &str, tz: i32) -> Result<UsageReport, String> {
        let range = normalize_range(range);
        let breakdown = self
            .get(&format!("/usage/breakdown?range={range}&tz={tz}"), key)
            .await?;
        let account = self.account(key).await?;
        Ok(report_of(&breakdown, account))
    }
}

/// Linha de `byProviderModel` que corresponde ao modelo do OMP.
///
/// Aceita o identificador completo (`cb/modelo`), o `modelId` e o nome curto,
/// porque o OMP e a API nomeiam o mesmo modelo de formas diferentes.
fn find_entry<'a>(value: &'a Value, model: &str) -> Option<&'a Value> {
    let short = model.rsplit('/').next().unwrap_or(model);
    value
        .get("byProviderModel")
        .and_then(Value::as_array)
        .and_then(|entries| {
            entries.iter().find(|entry| {
                let full = text(entry, "model").unwrap_or_default();
                let id = text(entry, "modelId").unwrap_or_default();
                full == model || id == model || id == short || full == short
            })
        })
}

fn normalize_range(range: &str) -> &str {
    match range {
        "today" | "yesterday" | "24h" | "3d" | "7d" | "30d" | "90d" | "all" => range,
        _ => "30d",
    }
}

fn text(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

fn amount(value: &Value, key: &str) -> String {
    match value.get(key) {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        _ => "0".into(),
    }
}

fn account_of(value: &Value) -> Result<Account, String> {
    let email = text(value, "email");
    if email.is_none() && value.get("id").is_none() {
        return Err("A resposta do InferHub não trouxe uma conta.".into());
    }
    let balances = value.get("balances").cloned().unwrap_or(Value::Null);
    Ok(Account {
        email,
        display_name: text(value, "displayName"),
        status: text(value, "status"),
        balance: amount(&balances, "consumer_balance"),
        fiat_pending: amount(&balances, "fiat_pendings"),
        publisher_earnings: amount(&balances, "publisher_earnings"),
        roles: value
            .get("roles")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .filter_map(|role| role.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
    })
}

fn row_of(value: &Value, label_keys: &[&str], key_keys: &[&str]) -> UsageRow {
    let label = label_keys
        .iter()
        .find_map(|key| text(value, key))
        .unwrap_or_default();
    let key = key_keys
        .iter()
        .find_map(|key| text(value, key))
        .unwrap_or_else(|| label.clone());
    UsageRow {
        label: if label.is_empty() { key.clone() } else { label },
        key,
        requests: value.get("reqs").and_then(Value::as_u64).unwrap_or(0),
        input_tokens: value.get("inputTokens").and_then(Value::as_u64).unwrap_or(0),
        output_tokens: value.get("outputTokens").and_then(Value::as_u64).unwrap_or(0),
        cost: amount(value, "costUsdc").parse::<f64>().unwrap_or(0.0),
        saved: amount(value, "savedUsdc").parse::<f64>().unwrap_or(0.0),
    }
}

fn report_of(value: &Value, account: Account) -> UsageReport {
    let models = value
        .get("byModel")
        .and_then(Value::as_array)
        .map(|list| {
            let mut rows: Vec<UsageRow> = list
                .iter()
                .map(|item| row_of(item, &["label", "key"], &["key", "label"]))
                .collect();
            rows.sort_by(|a, b| {
                b.cost
                    .total_cmp(&a.cost)
                    .then(b.input_tokens.cmp(&a.input_tokens))
            });
            rows
        })
        .unwrap_or_default();

    let providers = value
        .get("byProvider")
        .and_then(Value::as_array)
        .map(|list| {
            let mut rows: Vec<UsageRow> = list
                .iter()
                .map(|item| row_of(item, &["providerLabel", "prefix"], &["prefix"]))
                .collect();
            rows.sort_by(|a, b| b.cost.total_cmp(&a.cost));
            rows
        })
        .unwrap_or_default();

    let mut total = UsageTotals {
        requests: 0,
        input_tokens: 0,
        output_tokens: 0,
        cost: 0.0,
        saved: 0.0,
    };
    for row in &models {
        total.requests += row.requests;
        total.input_tokens += row.input_tokens;
        total.output_tokens += row.output_tokens;
        total.cost += row.cost;
        total.saved += row.saved;
    }

    UsageReport {
        range: text(value, "range").unwrap_or_else(|| "30d".into()),
        from: text(value, "from"),
        to: text(value, "to"),
        models,
        providers,
        total,
        account,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conta_e_saldos_saem_do_me() {
        let value = serde_json::json!({
            "id": "u1",
            "email": "a@b.c",
            "displayName": "Ana",
            "status": "active",
            "roles": ["consumer"],
            "balances": {
                "consumer_balance": "0.116877",
                "fiat_pendings": "0.017836",
                "publisher_earnings": "0.332144"
            }
        });
        let account = account_of(&value).unwrap();
        assert_eq!(account.email.as_deref(), Some("a@b.c"));
        assert_eq!(account.balance, "0.116877");
        assert_eq!(account.publisher_earnings, "0.332144");
        assert_eq!(account.roles, vec!["consumer".to_string()]);
    }

    #[test]
    fn resposta_sem_conta_e_recusada() {
        assert!(account_of(&serde_json::json!({ "ok": true })).is_err());
    }

    #[test]
    fn breakdown_vira_tabela_ordenada_com_totais() {
        // Payload real de `/usage/breakdown` (recortado).
        let value = serde_json::json!({
            "range": "30d",
            "from": "2026-11-03T14:47:39.573Z",
            "to": null,
            "byModel": [
                { "key": "glm-5.3-flash", "label": "GLM 5.3 Flash", "isAlias": true,
                  "reqs": 2527, "inputTokens": 365807591, "outputTokens": 665788,
                  "costUsdc": "0.790235", "savedUsdc": "7.856184" },
                { "key": "deepseek-v4.1-flash", "label": "DeepSeek V4.1 Flash", "isAlias": true,
                  "reqs": 2754, "inputTokens": 500534635, "outputTokens": 1942192,
                  "costUsdc": "0.669035", "savedUsdc": "12.017472" }
            ],
            "byProvider": [
                { "providerLabel": "CodeBuddy", "prefix": "cb", "reqs": 1334,
                  "inputTokens": 328101920, "outputTokens": 679952,
                  "costUsdc": "0.146860", "savedUsdc": "6.970505" }
            ],
            "byProviderModel": []
        });
        let account = Account {
            email: Some("a@b.c".into()),
            display_name: None,
            status: None,
            balance: "1".into(),
            fiat_pending: "0".into(),
            publisher_earnings: "0".into(),
            roles: vec![],
        };
        let report = report_of(&value, account);

        assert_eq!(report.range, "30d");
        assert_eq!(report.models.len(), 2);
        // Maior custo primeiro.
        assert_eq!(report.models[0].key, "glm-5.3-flash");
        assert_eq!(report.models[0].requests, 2527);
        assert_eq!(report.models[1].output_tokens, 1_942_192);
        assert_eq!(report.providers[0].label, "CodeBuddy");

        assert_eq!(report.total.requests, 5281);
        assert_eq!(report.total.input_tokens, 866_342_226);
        assert!((report.total.cost - 1.45927).abs() < 1e-9);
        assert!((report.total.saved - 19.873656).abs() < 1e-9);
    }

    #[test]
    fn custo_do_dia_encontra_o_modelo_do_omp() {
        // Payload de `/usage/breakdown?range=today`: a chave do OMP é
        // `cb/deepseek-v4.1-flash-sg`, que aparece em `byProviderModel.model`.
        let value = serde_json::json!({
            "byModel": [
                { "key": "deepseek-v4.1-flash-sg", "label": "DeepSeek V4.1 Flash SG",
                  "reqs": 12, "inputTokens": 1000, "outputTokens": 100,
                  "costUsdc": "0.0100", "savedUsdc": "0.05" },
                { "key": "glm-5.3-flash", "label": "GLM 5.3 Flash",
                  "reqs": 3, "inputTokens": 300, "outputTokens": 30,
                  "costUsdc": "0.0020", "savedUsdc": "0.01" }
            ],
            "byProviderModel": [
                { "providerLabel": "CodeBuddy", "prefix": "cb",
                  "modelId": "deepseek-v4.1-flash-sg",
                  "model": "cb/deepseek-v4.1-flash-sg",
                  "reqs": 12, "inputTokens": 1000, "outputTokens": 100,
                  "costUsdc": "0.0100", "savedUsdc": "0.05" }
            ]
        });
        let entry = find_entry(&value, "cb/deepseek-v4.1-flash-sg").expect("casou pelo model");
        assert_eq!(entry.get("reqs").and_then(Value::as_u64), Some(12));
        // Nome curto (sem prefixo) também casa.
        assert!(find_entry(&value, "deepseek-v4.1-flash-sg").is_some());
        // Modelo sem consumo hoje não casa.
        assert!(find_entry(&value, "glm-5.3-flash").is_none());
    }

    #[test]
    fn recorte_desconhecido_cai_no_padrao() {
        assert_eq!(normalize_range("30d"), "30d");
        assert_eq!(normalize_range("all"), "all");
        assert_eq!(normalize_range("42d"), "30d");
        assert_eq!(normalize_range(""), "30d");
    }
}
