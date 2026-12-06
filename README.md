<p align="center">
  <img src="public/logo-micahub.png" width="120" alt="MicaHub" />
</p>

<h1 align="center">MicaHub</h1>

<p align="center">
  <em>Um estúdio desktop para conversar com um agente de código — e ver, ao vivo, o que ele constrói.</em>
</p>

<p align="center">
  <code>Tauri 2</code> · <code>Rust</code> · <code>React 19</code> · <code>TypeScript</code> · <code>WebView2</code>
</p>

---

## O que é

MicaHub é um aplicativo desktop que coloca uma janela no lugar do terminal: você descreve o que quer, o agente escreve os arquivos e o resultado aparece renderizado ao lado da conversa que o pediu.

Cada conversa roda em um **diretório de trabalho exclusivo** e tem o seu próprio **Instant Preview**. O projeto é o contêiner; as conversas não se misturam.

O motor do agente é acessado por uma camada de integração isolada (`AgentEngine`), hoje ligada ao OMP. O restante do aplicativo não conhece os detalhes desse motor — sessões, eventos e ferramentas chegam traduzidos em contratos próprios.

## Arquitetura

```mermaid
flowchart LR
  P["Projeto<br/>arquivos originais"]
  P --> A["Chat A"]
  P --> B["Chat B"]
  A --> WA["Workspace A<br/>diretório do agente"]
  B --> WB["Workspace B<br/>diretório do agente"]
  WA --> VA["Preview A"]
  WB --> VB["Preview B"]
```

A relação `Projeto → Chat → Workspace → Preview` é explícita, persistida em disco e verificada pelo backend:

- **Workspace** — criado junto com a conversa, a partir de um snapshot dos arquivos do projeto. É o diretório em que o agente trabalha; duas conversas nunca compartilham o mesmo.
- **Preview** — pertence a um workspace, com documento de entrada, revisão e preferência de abertura próprios. Cada evento carrega `projectId`, `chatId`, `workspaceId` e `revision`; o que chega de outra conversa é descartado.
- **Histórico** — as sessões são lidas do disco e reabertas com a mesma identidade, então sobrevivem ao fechamento do aplicativo.

## Recursos

| Recurso | O que faz |
|---|---|
| **Chat em tempo real** | Raciocínio e blocos de ferramenta separados: comando, saída, duração e erro, expansíveis e na ordem em que aconteceram. |
| **Status acima do campo** | Uma linha com a operação atual (`Executando comando`, `Raciocinando`), sem competir com os detalhes da conversa. |
| **Instant Preview** | HTML, CSS e JavaScript renderizados no WebView2 isolado, sem servidor, sem build e sem Node. |
| **Painéis** | Duas conversas vivas lado a lado, histórico com categorias e fixadas, catálogo de modelos com preços, uso por modelo. |
| **Interface** | Markdown com KaTeX e realce de sintaxe, navegação entre mensagens, barra lateral redimensionável. |

### Segurança do Preview

O conteúdo visualizado roda no protocolo interno `micahub-preview`, servido a partir de `<workspace>/.micahub/preview`. Nada fora desse espelho é servido, e a página não alcança a API do aplicativo, credenciais ou arquivos arbitrários do sistema.

## Rodando

Pré-requisitos: **Node.js**, **Rust** (toolchain estável) e o executável do motor do agente instalado localmente.

```bash
npm install
npm run tauri dev     # aplicativo com recarga da interface
```

O caminho do executável é resolvido no backend: uma variável de ambiente, quando presente, ou o padrão definido no módulo de configuração do motor.

```bash
npm test              # testes da interface (node:test)
cd src-tauri && cargo test --lib   # testes do backend
npm run build         # tsc + vite build
```

## Onde ficam os dados

| Caminho | Conteúdo |
|---|---|
| `<projeto>/.micahub/workspaces/<chatId>/workspace/` | Arquivos da conversa — o diretório de trabalho do agente |
| `<projeto>/.micahub/workspaces/<chatId>/workspace.json` | Identidade da conversa e do workspace, entrada do preview |
| `<projeto>/.micahub/workspaces/index.json` | Associação projeto → chat → workspace |
| `<projeto>/.micahub/workspaces/<chatId>/workspace/.micahub/preview/` | Espelho somente leitura servido ao WebView2 |
| `%APPDATA%/com.micahub.desktop/` | `projects.json`, `titles.json`, `library.json`, `providers.json` |

Os arquivos originais do projeto nunca são alterados pelo agente. O diretório `.micahub/` é gerado e fica fora do controle de versão.
