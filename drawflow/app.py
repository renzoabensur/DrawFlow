"""DrawFlow web UI and its Streamable HTTP MCP endpoint."""
from base64 import b64decode
from contextlib import asynccontextmanager
import hmac
import json
import os
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from starlette.concurrency import run_in_threadpool

from .projects import DiagramError, DiagramProjects

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / 'web'
BODY_LIMIT = 512 * 1024


def secret(name):
    path = os.getenv(name + '_FILE')
    return Path(path).read_text(encoding='utf-8').strip() if path else os.getenv(name, '')


def create_app():
    port = int(os.getenv('DRAWFLOW_PORT', '8766'))
    public_origin = os.getenv('DRAWFLOW_PUBLIC_ORIGIN', '').rstrip('/')
    local_hosts = {f'localhost:{port}', f'127.0.0.1:{port}'}
    browser_origins = {f'http://{host}' for host in local_hosts}
    if public_origin:
        browser_origins.add(public_origin)
    browser_hosts = {urlsplit(origin).netloc for origin in browser_origins}
    password = secret('DRAWFLOW_WEB_PASSWORD')
    mcp_token = secret('DRAWFLOW_MCP_TOKEN')
    folder = os.getenv('DRAWFLOW_DATA_DIR', str(ROOT / 'data'))
    mcp = FastMCP('DrawFlow', stateless_http=True, json_response=True, streamable_http_path='/',
                  transport_security=TransportSecuritySettings(
                      allowed_hosts=sorted(browser_hosts), allowed_origins=sorted(browser_origins),
                  ))

    @mcp.tool()
    def list_projects() -> dict:
        """List saved DrawFlow projects and their current generation states."""
        return {'projects': app.state.projects.listing()}

    @mcp.tool()
    def get_project(id: str) -> dict:
        """Read a saved graph, including node positions, connections and its revision."""
        return {'project': app.state.projects.load(id)}

    @mcp.tool()
    def save_project(title: str, graph: dict, id: str | None = None, revision: int | None = None) -> dict:
        """Create a project, or save an existing graph using its current revision."""
        return {'project': app.state.projects.save(dict(id=id, revision=revision, title=title, graph=graph))}

    @mcp.tool()
    def generate_diagram(id: str, revision: int, instruction: str) -> dict:
        """Queue an AI revision on a saved graph. Use get_project to check the result."""
        return app.state.projects.generate(dict(id=id, revision=revision, instruction=instruction))

    @asynccontextmanager
    async def lifespan(app):
        app.state.projects = DiagramProjects(folder)
        try:
            async with mcp.session_manager.run():
                yield
        finally:
            app.state.projects.close()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware('http')
    async def authorization(request, call_next):
        host = request.headers.get('host')
        origin = request.headers.get('origin')
        header = request.headers.get('authorization', '')
        mcp_path = request.url.path.rstrip('/') == '/mcp'
        if host not in browser_hosts:
            return JSONResponse({'error': 'Host inválido.'}, 403)
        if mcp_path:
            if mcp_token:
                if not hmac.compare_digest(header.encode(), ('Bearer ' + mcp_token).encode()):
                    return JSONResponse({'error': 'Credencial MCP inválida.'}, 401)
            elif host not in local_hosts:
                return JSONResponse({'error': 'Configure um token para acesso MCP remoto.'}, 403)
        elif password:
            scheme, _, value = header.partition(' ')
            try:
                provided = b64decode(value, validate=True) if scheme.lower() == 'basic' else b''
            except ValueError:
                provided = b''
            if not hmac.compare_digest(provided, ('drawflow:' + password).encode()):
                return JSONResponse({'error': 'Autenticação necessária.'}, 401,
                                    headers={'WWW-Authenticate': 'Basic realm="DrawFlow", charset="UTF-8"'})
        if origin and origin not in browser_origins:
            return JSONResponse({'error': 'Origem inválida.'}, 403)
        if request.method == 'POST' and not mcp_path and not origin:
            return JSONResponse({'error': 'Origem obrigatória.'}, 403)
        response = await call_next(request)
        response.headers['Cache-Control'] = 'no-store'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        return response

    @app.exception_handler(DiagramError)
    async def diagram_error(request, error):
        return JSONResponse({'error': str(error)}, error.status)

    @app.get('/')
    def editor():
        return FileResponse(WEB / 'index.html')

    @app.get('/api/projects')
    def projects(id: str | None = None):
        return get_project(id) if id else list_projects()

    @app.post('/api/projects')
    async def edit(request: Request):
        if request.headers.get('content-type', '').split(';')[0] != 'application/json':
            raise DiagramError('Envie JSON.', 415)
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > BODY_LIMIT:
                raise DiagramError('O diagrama é grande demais.', 413)
        try:
            payload = json.loads(body)
        except (ValueError, UnicodeError):
            raise DiagramError('JSON inválido.') from None
        if not isinstance(payload, dict):
            raise DiagramError('JSON inválido.')
        action = payload.get('action')
        store = app.state.projects
        if action == 'save':
            return {'project': await run_in_threadpool(store.save, payload)}
        if action == 'generate':
            return JSONResponse(await run_in_threadpool(store.generate, payload), 202)
        raise DiagramError('Ação inválida.')

    app.mount('/assets', StaticFiles(directory=WEB / 'assets'), name='assets')
    app.mount('/mcp', mcp.streamable_http_app())
    return app
