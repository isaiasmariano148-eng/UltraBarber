#!/usr/bin/env python3
"""Publica pelo computador do dono, sem IA e sem chave guardada.

O GitHub testa tudo. Este programa so olha: ha versao nova? O teste do GitHub desse mesmo codigo passou?
Os itens sensiveis sao os autorizados? Entao publica com a conta certa da Vercel, confere o site e volta atras se falhar.
  publica_pc.py            faz a ronda
  publica_pc.py olhar      so diz o que faria
"""
import contextlib, json, os, pathlib, subprocess, sys, time, urllib.parse

AQUI = pathlib.Path(__file__).resolve().parent
PONTE = pathlib.Path(os.environ.get('NEXUS_PONTE') or r'D:\Nexus\storage\vercel_ponte')
sys.path[:0] = [str(AQUI), str(PONTE)]
import ponte
import publica as p

p.BANCO = AQUI / 'historico.sqlite'
CONTA = (PONTE / 'conta.txt').read_text('utf-8').strip()  # qual conta da Vercel usar
ALVO = {}
os.environ.update(NODE_COMPILE_CACHE=str(PONTE / 'cache_node'), VERCEL_TELEMETRY_DISABLED='1', NO_UPDATE_NOTIFIER='1')  # computador lento: o comando abre mais rapido
OCULTA = getattr(subprocess, 'CREATE_NO_WINDOW', 0)


def git(pasta, *a):
    r = subprocess.run(['git', *a], cwd=pasta, capture_output=True, text=True, encoding='utf-8', errors='replace',
                       stdin=subprocess.DEVNULL, creationflags=OCULTA, timeout=300)
    if r.returncode:
        raise p.Parar(1, 'git ' + a[0] + ' falhou: ' + r.stderr.strip()[:300])
    return r.stdout.strip()


def vercel(metodo, caminho, corpo=None, **busca):
    if metodo == 'GET' and caminho.startswith('/v13/') and ALVO:
        time.sleep(p.ESPERA * 3)
        if p.versao_no_ar(ALVO['c']) == ALVO['versao']:
            return {'readyState': 'READY'}  # o site ja responde com a versao nova
    a = ['api', caminho + '?' + urllib.parse.urlencode(busca), '-X', metodo, '--raw', '--non-interactive']
    if corpo is not None:
        f = PONTE / 'corpo.json'
        f.write_text(json.dumps(corpo), 'utf-8')
        a += ['--input', str(f)]
    for vez in range(3 if metodo == 'GET' else 1):  # so repete o que nao muda nada
        cod, saida, erro = ponte.vc(CONTA, *a, limite=300)
        if not cod:
            break
    if cod:
        raise p.Parar(1, f'A Vercel recusou {metodo} {caminho}: {erro.strip()[-200:]}')
    i = saida.find('{')
    return json.loads(saida[i:]) if i >= 0 else {}


def teste_do_github(c, codigo):
    g = c['github']
    s, t = p.pega(f"https://api.github.com/repos/{g['dono']}/{g['repo']}/actions/runs?head_sha={codigo}&event=push&per_page=20")
    if s != 200:
        raise p.Parar(1, f'O GitHub nao informou o teste ({s}).')
    r = [x for x in json.loads(t)['workflow_runs'] if x['path'].endswith('/publicar.yml') and x['head_sha'] == codigo]
    if not r or r[0]['status'] != 'completed':
        return 'esperando'
    return 'passou' if r[0]['conclusion'] == 'success' else 'reprovou'


def conferido(c):
    versao, codigo = p.versao_local(c), git(c['raiz'], 'rev-parse', 'HEAD')
    if teste_do_github(c, codigo) != 'passou':
        raise p.Parar(1, 'O teste do GitHub nao passou.')
    mudou = p.sensiveis(c)
    if mudou:
        raise p.Parar(2, 'Mudou item que precisa do sim do dono: ' + ', '.join(mudou))
    return versao, codigo


def diz(t):
    f = AQUI / 'publicador_pc.log'
    linha = time.strftime('%d/%m %H:%M ') + t
    if sys.stdout:
        print(linha, flush=True)
    velho = f.read_text('utf-8').splitlines()[-300:] if f.exists() else []
    if not velho or velho[-1][12:] != t:
        f.write_text('\n'.join(velho + [linha]) + '\n', 'utf-8')


def ronda(so_olhar):
    c = p.carrega('ultrabarber')
    c['github'].pop('ramo_producao', None)
    c.pop('teste_no_ar', None)  # as telas ja foram testadas no GitHub
    ramo, c['raiz'] = c['github']['ramo'], PONTE / 'codigo'
    if not (c['raiz'] / '.git').exists():
        git(PONTE, 'clone', '-q', '--depth', '1', '--branch', ramo,
            f"https://github.com/{c['github']['dono']}/{c['github']['repo']}.git", 'codigo')
    git(c['raiz'], 'fetch', '-q', '--depth', '1', 'origin', ramo)
    git(c['raiz'], 'checkout', '-q', '-f', '--detach', 'FETCH_HEAD')
    versao, no_ar, codigo = p.versao_local(c), p.versao_no_ar(c), git(c['raiz'], 'rev-parse', 'HEAD')
    if not no_ar:
        return diz('O site nao informou a versao; tento na proxima.')
    if p.numero(versao) <= p.numero(no_ar):
        return diz(f'No ar {no_ar}; nada novo.')
    t = teste_do_github(c, codigo)
    if t != 'passou':
        return diz(f'{versao}: teste do GitHub {t}; nao publico.')
    if so_olhar:
        conferido(c)
        return diz(f'{versao}: aprovada; seria publicada.')
    ALVO.update(c=c, versao=versao)
    p.publicar(c)
    diz(f'PUBLICADO {versao} (antes {no_ar}).')


def main():
    p.git, p.vercel, p.verificar = git, vercel, conferido
    try:
        ronda(sys.argv[1:] == ['olhar'])
        return 0
    except p.Parar as e:
        diz({2: 'PRECISA DO DONO: '}.get(e.codigo, 'PAROU: ') + str(e))
        with contextlib.suppress(Exception):
            p.anota('ultrabarber', '', '', 'precisa do dono' if e.codigo == 2 else 'parou', str(e))
        return e.codigo
    except Exception as e:
        diz('PAROU: ' + repr(e)[:300])
        return 1


if __name__ == '__main__':
    sys.exit(main())
