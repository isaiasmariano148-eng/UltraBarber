"""Prova o publicador com uma Vercel e um site de mentira: publica, volta atras, recusa."""
import http.server, json, os, pathlib, sqlite3, subprocess, sys, tempfile, threading
T = pathlib.Path(tempfile.mkdtemp()); AQUI = pathlib.Path(__file__).resolve().parent
E = {}
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def manda(self, t, s=200):
        self.send_response(s); self.end_headers(); self.wfile.write(t.encode())
    def do_GET(self):
        if E.get('rep'): segue()
        p = self.path.split('?')[0]
        if p == '/health': return self.manda(json.dumps({'version': E['ar']}, separators=(',', ':')))
        if p == '/': return self.manda('quebrado' if E['ar'] == E.get('ruim') else 'bem-vindo')
        if p == '/v6/deployments': return self.manda('{"deployments":[{"uid":"velho"}]}')
        if p.startswith('/v9/'): return self.manda('{"targets":{"production":{"id":"velho"}}}')
        if p.startswith('/v13/'): return self.manda(json.dumps({'readyState': E.get('estado', 'READY')}))
        self.manda('', 404)
    def do_POST(self):
        c = json.loads(self.rfile.read(int(self.headers['Content-Length'])) or b'{}'); E['pedidos'].append(self.path.split('?')[0])
        if '/rollback/velho' in self.path: E['ar'] = E['antes']
        elif E.get('estado', 'READY') == 'READY': E['ar'] = E['nova']; E['sha'] = c['gitSource']['sha']
        self.manda('{"id":"novo"}')
def segue():
    # a 'Vercel' de mentira serve a versao que estiver no ramo de producao
    r = subprocess.run(['git', '--git-dir', E['rep'], 'show', 'producao:v.txt'], capture_output=True, text=True)
    if r.returncode == 0 and E.get('estado', 'READY') == 'READY': E['ar'] = r.stdout[2:]
s = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H); threading.Thread(target=s.serve_forever, daemon=True).start()
U = f'http://127.0.0.1:{s.server_port}'; falhas = 0
def sh(*a, d): subprocess.run(a, cwd=d, check=True, capture_output=True)
def caso(nome, espera, versao='1.1.0', chave='x', teste='import sys', extra=None, estado='READY', ruim=None, sens='a', empurra=True, pedidos=0, ar='1.0.0', repete=False, ramo=False):
    global falhas
    d = T / nome.replace(' ', '_').replace(':', ''); p = d / 'app'; p.mkdir(parents=True)
    E.clear(); E.update(ar='1.0.0', antes='1.0.0', nova=versao, pedidos=[], estado=estado, ruim=ruim)
    (p / 'v.txt').write_text('v=' + versao); (p / 'preco').write_text('a'); (p / 't.py').write_text(teste)
    for f, t in (extra or {}).items(): (p / f).write_text(t)
    sh('git', 'init', '-q', '--bare', str(d / 'r.git'), d=d); sh('git', 'init', '-qb', 'm', d=p)
    sh('git', 'remote', 'add', 'origin', str(d / 'r.git'), d=p)
    (d / 'aplicativos.json').write_text(json.dumps({'x': {'ativo': True, 'pasta': 'app', 'versao_arquivo': 'v.txt', 'versao_regra': 'v=([\\d.]+)', 'site': U, 'versao_no_ar': '/health', 'versao_no_ar_regra': '"version":"([\\d.]+)"', 'equipe': 'e', 'projeto': 'p', 'projeto_nome': 'n', 'github': {'dono': 'd', 'repo': 'r', 'ramo': 'm'}, 'sensiveis': ['preco'], 'paginas': {'/': 'bem-vindo'}, 'proibidas': ['/v.txt'], 'testes': [{'nome': 't', 'comando': [sys.executable, 't.py']}]}}))
    amb = {**os.environ, 'NEXUS_CONF': str(d / 'aplicativos.json'), 'NEXUS_BANCO': str(d / 'h.sqlite'), 'NEXUS_API_TESTE': U, 'NEXUS_ESPERA': '0.01', 'VERCEL_TOKEN': chave}
    if ramo:
        conf = json.loads((d / 'aplicativos.json').read_text()); conf['x']['github']['ramo_producao'] = 'producao'; conf['x']['esperas'] = 4
        (d / 'aplicativos.json').write_text(json.dumps(conf)); amb['VERCEL_TOKEN'] = ''
        (p / 'v.txt').write_text('v=1.0.0'); sh('git', 'add', 'v.txt', d=p)
        sh('git', '-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'a', d=p)
        sh('git', 'push', '-q', 'origin', 'HEAD:refs/heads/producao', d=p); (p / 'v.txt').write_text('v=' + versao); E['rep'] = str(d / 'r.git')
    def r(*a): return subprocess.run([sys.executable, str(AQUI / 'publica.py'), *a], env=amb, capture_output=True, text=True, encoding='utf-8')
    r('aceitar', 'x', 'dono autorizou no teste'); (p / 'preco').write_text(sens)
    sh('git', 'add', '-A', d=p); sh('git', '-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x', d=p)
    if empurra: sh('git', 'push', '-q', 'origin', 'm', d=p)
    o = r('ronda')
    if repete: o = r('ronda')
    bom = o.returncode == espera and len(E['pedidos']) == pedidos and E['ar'] == ar and (chave == '' or chave == 'x' or chave not in o.stdout + o.stderr) and not (d / 'h.trava').exists()
    falhas += not bom; print('ok  ' if bom else 'ERRO', nome, '' if bom else (o.returncode, E, o.stdout[-500:], o.stderr[-800:]))
caso('publica quando tudo passa', 0, pedidos=1, ar='1.1.0')
caso('nao publica versao igual', 0, versao='1.0.0')
caso('nao publica versao antiga', 0, versao='0.9.0')
caso('teste que falha impede', 1, teste='import sys; sys.exit(1)')
caso('preco mudado espera o dono', 2, sens='b')
caso('chave secreta no codigo impede', 1, extra={'c.js': 'sk_' + 'live_' + 'A' * 24})
caso('apagar tabela espera o dono', 2, extra={'m.sql': 'drop table clientes;'})
caso('sem chave fica pronto', 3, chave='')
caso('codigo fora do github impede', 1, empurra=False)
caso('teste nao enxerga a chave', 0, chave='chavesecreta', teste='import os,sys; sys.exit("VERCEL_TOKEN" in os.environ)', pedidos=1, ar='1.1.0')
caso('pagina quebrada volta atras', 1, ruim='1.1.0', pedidos=2)
caso('montagem com erro volta atras', 1, estado='ERROR', pedidos=2)
caso('mesmo codigo ruim nao tenta de novo', 1, ruim='1.1.0', pedidos=2, repete=True)
caso('ramo: publica sem chave', 0, ramo=True, ar='1.1.0')
caso('ramo: pagina quebrada volta atras', 1, ramo=True, ruim='1.1.0')
caso('ramo: versao ruim nao tenta de novo', 1, ramo=True, ruim='1.1.0', repete=True)
caso('ramo: montagem que nao sai volta atras', 1, ramo=True, estado='ERROR')
caso('ramo: teste que falha impede', 1, ramo=True, teste='import sys; sys.exit(1)')
print('falhas', falhas); sys.exit(1 if falhas else 0)
