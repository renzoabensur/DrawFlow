# DrawFlow

Editor visual de fluxos e arquiteturas. Descreva o problema para gerar um fluxo por IA, ajuste blocos e conexões no canvas e peça uma revisão que use a versão editada. A aba **Projetos** reúne os diagramas salvos.

## Executar localmente

Requer Python 3.11 ou superior.

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m drawflow
```

Abra [DrawFlow local](http://127.0.0.1:8766/). O editor e o SQLite funcionam sem credenciais de IA. Para gerar diagramas, configure `OPENAI_API_KEY` ou use um Codex CLI autenticado no computador que executa o serviço. `DRAWFLOW_OPENAI_MODEL` permite escolher o modelo da API.

## Hospedar com Docker

```sh
docker build -t drawflow .
docker run --rm --name drawflow \
  -p 127.0.0.1:8766:8766 \
  -v drawflow-data:/data \
  --env-file .env drawflow
```

Configure `DRAWFLOW_PUBLIC_ORIGIN` com a origem HTTPS do proxy reverso. Defina `DRAWFLOW_WEB_PASSWORD` para proteger o editor com autenticação HTTP Basic. O usuário é `drawflow`. Use uma única instância do aplicativo por banco SQLite. Para restringir o acesso por rede, mantenha o serviço em loopback e exponha apenas o proxy autenticado ou uma rede privada.

As variáveis `DRAWFLOW_WEB_PASSWORD_FILE` e `DRAWFLOW_MCP_TOKEN_FILE` permitem carregar segredos de arquivos montados. `DRAWFLOW_DATA_DIR` muda o diretório de dados. Faça backup de `projects.sqlite3` usando a API de backup do SQLite. Credenciais e projetos ficam fora do repositório.

## Integração MCP

O endpoint Streamable HTTP é `/mcp/`. Um cliente na mesma máquina pode usar `http://127.0.0.1:8766/mcp/`. Para permitir um cliente remoto, configure `DRAWFLOW_MCP_TOKEN` e envie `Authorization: Bearer <token>` por HTTPS. Sem token, o endpoint aceita somente o host loopback. A autenticação do MCP é independente da senha do editor.

| Ferramenta | Operação |
| --- | --- |
| `list_projects` | Lista projetos salvos. |
| `get_project` | Lê o grafo atual por ID. |
| `save_project` | Cria um projeto ou salva um grafo com controle de revisão. |
| `generate_diagram` | Agenda geração ou revisão por IA. Consulte `get_project` para acompanhar. |

O cliente do Jaimes aceita `JAIMES_DRAWFLOW_MCP_URL`, `JAIMES_DRAWFLOW_WEB_URL` e `DRAWFLOW_MCP_TOKEN` ou `DRAWFLOW_MCP_TOKEN_FILE`.
