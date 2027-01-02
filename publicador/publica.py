#!/usr/bin/env python3
"""Publicador Nexus: testa, confere, publica, confere no ar e volta atras sozinho. Sem IA, so Python.

  publica.py verificar <app>      roda as conferencias e os testes, sem publicar
  publica.py publicar  <app>      verifica e publica se tudo passar
  publica.py ronda                publica cada aplicativo ativo que tenha versao nova
  publica.py aceitar   <app> "quem autorizou e o que"   registra mudanca sensivel autorizada
  publica.py licao "sintoma" "causa" "correcao" "teste" [app]
  publica.py buscar <palavras>    procura erros ja resolvidos
  publica.py historico

Saida: 0 certo ou nada a fazer; 1 reprovado; 2 precisa do dono; 3 falta a chave de publicacao.
Com "ramo_producao" nao existe chave: a Vercel segue esse ramo do GitHub, e so entra nele o que passou em tudo.
Sem ele, usa a variavel VERCEL_TOKEN, que nunca e mostrada nem gravada.
"""
import base64, concurrent.futures, contextlib, hashlib, json, os, pathlib, re, shutil, sqlite3, subprocess, sys, time
import urllib.error, urllib.parse, urllib.request

AQUI = pathlib.Path(__file__).resolve().parent
CONF = pathlib.Path(os.environ.get('NEXUS_CONF') or AQUI / 'aplicativos.json')
BANCO = pathlib.Path(os.environ.get('NEXUS_BANCO') or AQUI / 'historico.sqlite')
API = 'https://api.vercel.com'
if re.fullmatch(r'http://127\.0\.0\.1:\d+', os.environ.get('NEXUS_API_TESTE', '')):
    API = os.environ['NEXUS_API_TESTE']
ESPERA = float(os.environ.get('NEXUS_ESPERA', '5'))
SEGREDO = re.compile(r'(sk_live_|rk_live_|whsec_|sb_secret_)[A-Za-z0-9]{12}|gh[pousr]_[A-Za-z0-9]{30}|'
                     r'-----BEGIN [A-Z ]*PRIVATE KEY|xox[bp]-\d{6}|AKIA[0-9A-Z]{16}')
APAGA = re.compile(r'\b(DROP\s+(TABLE|COLUMN|SCHEMA)|TRUNCATE\s+TABLE)\b', re.I)


class Parar(Exception):
    def __init__(self, codigo, texto):
        super().__init__(texto)
        self.codigo = codigo


def banco():
    d = sqlite3.connect(BANCO, timeout=20)
    d.executescript('''
      CREATE TABLE IF NOT EXISTS publicacoes(id INTEGER PRIMARY KEY, quando TEXT, app TEXT, versao TEXT,
        codigo TEXT, resultado TEXT, detalhe TEXT);
      CREATE TABLE IF NOT EXISTS licoes(id INTEGER PRIMARY KEY, quando TEXT, app TEXT, sintoma TEXT,
        causa TEXT, correcao TEXT, teste TEXT, UNIQUE(app, sintoma));''')
    n = AQUI / 'licoes.json'
    if n.exists():
        for x in json.loads(n.read_text('utf-8')):
            d.execute('INSERT OR IGNORE INTO licoes(quando,app,sintoma,causa,correcao,teste) VALUES(?,?,?,?,?,?)',
                      (x['quando'], x['app'], x['sintoma'], x['causa'], x['correcao'], x['teste']))
    d.commit()
    return d


def agora():
    return time.strftime('%Y-%m-%d %H:%M:%S')


def anota(app, versao, codigo, resultado, detalhe=''):
    with contextlib.closing(banco()) as d, d:
        d.execute('INSERT INTO publicacoes(quando,app,versao,codigo,resultado,detalhe) VALUES(?,?,?,?,?,?)',
                  (agora(), app, versao, codigo, resultado, detalhe[:2000]))


def git(pasta, *a):
    r = subprocess.run(['git', *a], cwd=pasta, capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode:
        raise Parar(1, 'git ' + a[0] + ' falhou: ' + r.stderr.strip()[:300])
    return r.stdout.strip()


def pega(url, tempo=25):
    q = urllib.request.Request(url, headers={'User-Agent': 'publicador', 'Cache-Control': 'no-cache'})
    try:
        with urllib.request.urlopen(q, timeout=tempo) as r:
            return r.status, r.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, ''
    except OSError as e:
        return 0, str(e)


def vercel(metodo, caminho, corpo=None, **busca):
    chave = os.environ.get('VERCEL_TOKEN', '').strip()
    if not chave:
        raise Parar(3, 'Tudo conferido, mas falta a chave de publicacao (VERCEL_TOKEN).')
    q = urllib.request.Request(API + caminho + '?' + urllib.parse.urlencode(busca), method=metodo,
                               data=None if corpo is None else json.dumps(corpo).encode(),
                               headers={'Authorization': 'Bearer ' + chave, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(q, timeout=60) as r:
            return json.loads(r.read() or b'{}')
    except urllib.error.HTTPError as e:
        raise Parar(1, f'A Vercel recusou {metodo} {caminho}: {e.code}')
    except OSError as e:
        raise Parar(1, f'Sem contato com a Vercel: {e}')


def carrega(nome):
    apps = json.loads(CONF.read_text('utf-8'))
    if nome not in apps:
        raise Parar(1, 'Aplicativo desconhecido: ' + nome)
    c = apps[nome]
    c['nome'] = nome
    c['raiz'] = (CONF.parent / c['pasta']).resolve()
    return c


def versao_local(c):
    m = re.search(c['versao_regra'], (c['raiz'] / c['versao_arquivo']).read_text('utf-8'))
    if not m:
        raise Parar(1, 'Nao achei o numero da versao.')
    return m.group(1)


def versao_no_ar(c):
    m = re.search(c['versao_no_ar_regra'], pega(c['site'] + c['versao_no_ar'])[1])
    return m.group(1) if m else ''


def numero(v):
    return tuple(int(x) for x in re.findall(r'\d+', v))


def resumo(f):
    return hashlib.sha256(f.read_bytes().replace(b'\r\n', b'\n')).hexdigest() if f.exists() else 'ausente'


def sensiveis(c):
    guardado = json.loads((CONF.parent / 'sensiveis.json').read_text('utf-8')).get(c['nome'], {}).get('arquivos', {})
    return [f for f in c['sensiveis'] if guardado.get(f) != resumo(c['raiz'] / f)]


def roda(t, pasta):
    ini = time.time()
    cmd = [shutil.which(t['comando'][0]) or t['comando'][0], *t['comando'][1:]]
    amb = {k: v for k, v in os.environ.items() if k not in ('VERCEL_TOKEN', 'GITHUB_TOKEN')}
    amb['UB_CLOUD_URL'] = 'http://127.0.0.1:9'  # teste nunca usa o servico de verdade (e-mail, cofre)
    try:
        r = subprocess.run(cmd, cwd=pasta, capture_output=True, text=True, encoding='utf-8', errors='replace',
                           timeout=t.get('limite', 180), env=amb)
        saida, mal = r.stdout + r.stderr, r.returncode != 0
    except subprocess.TimeoutExpired:
        saida, mal = 'passou do tempo', True
    except OSError as e:
        saida, mal = str(e), True
    if mal:
        return f"Teste falhou: {t['nome']}\n" + saida[-1500:]
    print(f"ok   {t['nome']} ({time.time() - ini:.0f}s)", flush=True)


def verificar(c):
    p = c['raiz']
    versao, codigo = versao_local(c), git(p, 'rev-parse', 'HEAD')
    if git(p, 'status', '--porcelain', '--untracked-files=no'):
        raise Parar(1, 'Ha mudancas nao gravadas no codigo.')
    print(f"{c['nome']} {versao} ({codigo[:7]})", flush=True)
    for f in git(p, 'ls-files').splitlines():
        if re.search(r'(^|/)\.env($|\.)|\.(jks|keystore|sqlite|pem|p12)$', f):
            raise Parar(1, 'Arquivo que nao pode ir junto: ' + f)
        a = p / f
        if a.is_file() and a.stat().st_size < 3_000_000:
            t = a.read_text('utf-8', 'ignore')
            if SEGREDO.search(t):
                raise Parar(1, 'Parece haver uma chave secreta em ' + f)
            if f.endswith('.sql') and APAGA.search(t):
                raise Parar(2, 'Apaga dados do banco: ' + f)
    print('ok   sem segredos', flush=True)
    mudou = sensiveis(c)
    if mudou:
        raise Parar(2, 'Mudou item que precisa do sim do dono: ' + ', '.join(mudou))
    print('ok   itens sensiveis iguais aos autorizados', flush=True)
    with concurrent.futures.ThreadPoolExecutor(min(4, os.cpu_count() or 2)) as fila:
        ruins = [r for r in fila.map(lambda t: roda(t, p), c['testes']) if r]
    if ruins:
        raise Parar(1, '\n'.join(ruins))
    if git(p, 'rev-parse', 'HEAD') != codigo or git(p, 'status', '--porcelain', '--untracked-files=no'):
        raise Parar(1, 'O codigo mudou durante os testes.')
    return versao, codigo


def confere_no_ar(c, versao):
    problemas = []
    for _ in range(c.get('esperas', 40)):
        if versao_no_ar(c) == versao:
            break
        time.sleep(ESPERA)
    else:
        problemas.append('versao no ar diferente de ' + versao)
    for caminho, trecho in c['paginas'].items():
        s, t = pega(c['site'] + caminho)
        if s != 200 or trecho not in t:
            problemas.append(f'{caminho} respondeu {s} ou sem o conteudo esperado')
    for caminho in c.get('proibidas', []):
        if pega(c['site'] + caminho)[0] == 200:
            problemas.append(caminho + ' deveria ser fechado')
    if c.get('teste_no_ar') and not problemas:
        r = roda(c['teste_no_ar'], c['raiz'])
        if r:
            problemas.append(r)
    return problemas


def empurra(c, commit):
    ramo = c['github']['ramo_producao']
    amb = dict(os.environ)
    chave = amb.pop('GITHUB_TOKEN', '')
    if chave:
        cab = 'AUTHORIZATION: basic ' + base64.b64encode(('x-access-token:' + chave).encode()).decode()
        amb.update(GIT_CONFIG_COUNT='1', GIT_CONFIG_KEY_0='http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0=cab)
    r = subprocess.run(['git', 'push', '-q', 'origin', f'{commit}:refs/heads/{ramo}'], cwd=c['raiz'], env=amb,
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode:
        raise Parar(1, 'O GitHub recusou o envio para ' + ramo + ': ' + r.stderr.strip()[-300:])


def por_ramo(c, versao, codigo, no_ar):
    p, ramo = c['raiz'], c['github']['ramo_producao']
    git(p, 'fetch', '-q', 'origin', f'+refs/heads/{ramo}:refs/remotes/origin/{ramo}')
    velho = git(p, 'rev-parse', f'refs/remotes/origin/{ramo}')
    if f'Volta automatica da {versao}:' in git(p, 'log', '-n', '200', '--format=%s', velho):
        raise Parar(1, 'Esta versao ja falhou no ar. Corrija e suba o numero.')
    junta = ['-c', 'user.name=publicador', '-c', 'user.email=publicador@users.noreply.github.com', '-c', 'commit.gpgsign=false',
             'commit-tree']
    novo = git(p, *junta, codigo + '^{tree}', '-p', velho, '-p', codigo, '-m', f'Publica {versao}')
    empurra(c, novo)
    try:
        problemas = confere_no_ar(c, versao)
    except Exception as e:
        problemas = ['conferencia interrompida: ' + str(e)[:200]]
    if not problemas:
        anota(c['nome'], versao, codigo, 'publicado', 'antes ' + no_ar)
        print(f"PUBLICADO {c['nome']} {versao} (antes {no_ar})")
        return 0
    volta = git(p, *junta, velho + '^{tree}', '-p', novo, '-m', f'Volta automatica da {versao}: ' + problemas[0].split('\n')[0][:120])
    empurra(c, volta)
    voltou = False
    for _ in range(c.get('esperas', 40)):
        voltou = versao_no_ar(c) == no_ar
        if voltou:
            break
        time.sleep(ESPERA)
    anota(c['nome'], versao, codigo, 'voltou', '; '.join(problemas))
    raise Parar(1, ('Voltei para ' + no_ar if voltou else 'PEDI A VOLTA, MAS NAO CONFIRMOU; olhe agora') + ': ' + '; '.join(problemas))


def publicar(c):
    versao, no_ar = versao_local(c), versao_no_ar(c)
    if not no_ar:
        raise Parar(1, 'O site nao informou a versao; nada foi mexido.')
    if numero(versao) <= numero(no_ar):
        print(f"{c['nome']}: no ar {no_ar}, codigo {versao}. Nada a publicar.")
        return 0
    codigo = git(c['raiz'], 'rev-parse', 'HEAD')
    with contextlib.closing(banco()) as d:
        u = d.execute('SELECT resultado FROM publicacoes WHERE app=? AND codigo=? ORDER BY id DESC', (c['nome'], codigo)).fetchone()
    if u and u[0] == 'voltou':
        raise Parar(1, 'Este mesmo codigo ja falhou no ar. Corrija e suba a versao.')
    trava = BANCO.with_suffix('.trava')
    if trava.exists() and time.time() - trava.stat().st_mtime > 3600:
        trava.unlink()
    try:
        os.close(os.open(trava, os.O_CREAT | os.O_EXCL))
    except FileExistsError:
        raise Parar(1, 'Outra publicacao esta em andamento.')
    try:
        versao, codigo = verificar(c)
        if c['github'].get('ramo_producao'):
            return por_ramo(c, versao, codigo, no_ar)
        g, eq = c['github'], {'teamId': c['equipe']}
        remoto = git(c['raiz'], 'ls-remote', 'origin', 'refs/heads/' + g['ramo']).split()
        if not remoto or remoto[0] != codigo:
            raise Parar(1, 'O codigo testado nao e o que esta no GitHub.')
        antes = vercel('GET', '/v6/deployments', projectId=c['projeto'], target='production', state='READY', limit=20, **eq)
        atual = vercel('GET', '/v9/projects/' + c['projeto'], **eq).get('targets', {}).get('production', {}).get('id')
        volta = atual or next((x['uid'] for x in antes.get('deployments', [])), None)
        if not volta:
            raise Parar(1, 'Sem versao anterior para voltar; nao publiquei.')
        novo = vercel('POST', '/v13/deployments', {
            'name': c['projeto_nome'], 'project': c['projeto'], 'target': 'production',
            'gitSource': {'type': 'github', 'org': g['dono'], 'repo': g['repo'], 'ref': g['ramo'], 'sha': codigo}},
            skipAutoDetectionConfirmation=1, **eq)['id']
        estado, problemas = '', []
        try:
            for _ in range(100):
                estado = vercel('GET', '/v13/deployments/' + novo, **eq).get('readyState', '')
                if estado in ('READY', 'ERROR', 'CANCELED'):
                    break
                time.sleep(ESPERA)
            problemas = confere_no_ar(c, versao) if estado == 'READY' else ['montagem terminou em ' + (estado or 'silencio')]
        except Exception as e:
            problemas = ['conferencia interrompida: ' + str(e)[:200]]
        if problemas:
            vercel('POST', f"/v9/projects/{c['projeto']}/rollback/{volta}", {}, **eq)
            voltou = False
            for _ in range(12):
                voltou = versao_no_ar(c) == no_ar
                if voltou:
                    break
                time.sleep(ESPERA)
            anota(c['nome'], versao, codigo, 'voltou', '; '.join(problemas))
            raise Parar(1, ('Voltei para ' + no_ar if voltou else 'PEDI A VOLTA, MAS NAO CONFIRMOU; olhe agora') + ': ' + '; '.join(problemas))
        anota(c['nome'], versao, codigo, 'publicado', 'antes ' + no_ar)
        print(f"PUBLICADO {c['nome']} {versao} (antes {no_ar})")
        return 0
    finally:
        trava.unlink(missing_ok=True)


def executa(nome, fazer):
    try:
        c = carrega(nome)
        if fazer == 'verificar':
            v, h = verificar(c)
            anota(nome, v, h, 'verificado')
            print('TUDO CERTO')
            return 0
        return publicar(c)
    except Parar as e:
        print({2: 'PRECISA DO DONO', 3: 'PRONTO'}.get(e.codigo, 'PAROU') + ': ' + str(e))
        anota(nome, '', '', {2: 'precisa do dono', 3: 'sem chave'}.get(e.codigo, 'parou'), str(e))
        return e.codigo


def main(a):
    if not a:
        print(__doc__)
        return 1
    if a[0] in ('verificar', 'publicar') and len(a) == 2:
        return executa(a[1], a[0])
    if a[0] == 'ronda':
        ativos = [n for n, c in json.loads(CONF.read_text('utf-8')).items() if c.get('ativo')]
        return max([executa(n, 'publicar') for n in ativos] or [0])
    if a[0] == 'aceitar' and len(a) == 3 and len(a[2]) >= 10:
        c, f = carrega(a[1]), CONF.parent / 'sensiveis.json'
        s = json.loads(f.read_text('utf-8')) if f.exists() else {}
        s[a[1]] = {'autorizado': a[2], 'quando': agora(), 'arquivos': {x: resumo(c['raiz'] / x) for x in c['sensiveis']}}
        f.write_text(json.dumps(s, indent=1, ensure_ascii=False) + '\n', 'utf-8')
        print('Registrado.')
        return 0
    with contextlib.closing(banco()) as d, d:
        if a[0] == 'licao' and len(a) in (5, 6):
            d.execute('INSERT OR REPLACE INTO licoes(quando,app,sintoma,causa,correcao,teste) VALUES(?,?,?,?,?,?)',
                      (agora()[:10], a[5] if len(a) == 6 else 'geral', *a[1:5]))
            print('Guardado.')
            return 0
        if a[0] == 'buscar' and len(a) > 1:
            achou = [x for x in d.execute('SELECT app,sintoma,causa,correcao,teste FROM licoes')
                     if all(p.lower() in ' '.join(x).lower() for p in a[1:])]
            for x in achou:
                print('\n[{}] {}\n  causa: {}\n  correcao: {}\n  teste: {}'.format(*x))
            print(f'\n{len(achou)} encontrado(s)')
            return 0
        if a[0] == 'historico':
            for x in d.execute('SELECT quando,app,versao,resultado,detalhe FROM publicacoes ORDER BY id DESC LIMIT 20'):
                print(' | '.join(x)[:200])
            return 0
    print(__doc__)
    return 1


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.exit(main(sys.argv[1:]))
