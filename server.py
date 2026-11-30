from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs
from pathlib import Path
import json, secrets, threading, socket, os, re, io, copy, logging, time
from storage import Store
STORE=None
from random import SystemRandom
RNG=SystemRandom(); LOCK=threading.RLock(); ROOMS={}; ROOT=Path(__file__).parent
STAGES=('cantos','linha','cheia')

def token(): return secrets.token_urlsafe(24)
def newcard():
    cols=[sorted(RNG.sample(range(1+15*i,16+15*i),4 if i==2 else 5)) for i in range(5)]
    cols[2].insert(2,0)
    return [cols[c][r] for r in range(5) for c in range(5)]

def unique_card(used):
    # Fail closed: never issue a duplicate, even if random generation fails.
    for _ in range(128):
        card=newcard(); signature=tuple(card)
        if signature not in used:
            used.add(signature)
            return card
    raise RuntimeError('Could not allocate unique bingo card')

def used_cards(r):
    # Retain the room's issued cards across all rounds; include legacy room cards.
    used={tuple(c) for c in r.get('issued_cards',[])}
    used.update(tuple(p['card']) for p in r['players'].values())
    return used

def patterns(mode):
    rows=[list(range(r*5,r*5+5)) for r in range(5)]; cols=[list(range(c,25,5)) for c in range(5)]
    return {'linha':rows+cols+[[0,6,12,18,24],[4,8,12,16,20]],'diagonal':[[0,6,12,18,24],[4,8,12,16,20]],'cantos':[[0,4,20,24]],'cheia':[list(range(25))]}[mode]
def valid(card, drawn, marks, mode):
    return any(all(card[i]==0 or (card[i] in drawn and card[i] in marks) for i in p) for p in patterns(mode))
def snapshot(r,p=None,host=False):
    s={k:r[k] for k in ('code','name','mode','status','drawn','round','winner')};s['bingo_alert']=copy.deepcopy(r.get('bingo_alert'));s['claim_result']=copy.deepcopy(r.get('claim_result'));s['stage_results']=copy.deepcopy(r.get('stage_results',[]));s['stage']=STAGES.index(r['mode'])+1 if r['mode'] in STAGES else 1;s['count']=len(r['players']);s['claims']=[{'name':c['name'],'id':c['id']} for c in r['claims']];
    if p: s['player']={'name':p['name'],'id':p['id'],'card':p['card'],'marks':p['marks']}
    if host:
        s['players']=[{'name':p['name'],'id':p['id']} for p in r['players'].values()]
        for claim in s['claims']:
            claim['valid']=any(p['id']==claim['id'] and valid(p['card'],r['drawn'],p['marks'],r['mode']) for p in r['players'].values())
    return s

def lan_ip():
    try:
        with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as s: s.connect(('192.0.2.1',80)); return s.getsockname()[0]
    except OSError: return '127.0.0.1'

class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        # Do not log URLs, tokens, or request bodies.
        pass
    def reply(self,status,data,ctype='application/json'):
        if getattr(self,'_buffer',False):
            self._response=(status,data,ctype);return
        if isinstance(data,dict): data=json.dumps(data,ensure_ascii=False).encode()
        if isinstance(data,str): data=data.encode()
        self.send_response(status); self.send_header('Content-Type',ctype); self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(data)));self.send_header('X-Content-Type-Options','nosniff');self.send_header('Referrer-Policy','no-referrer');self.send_header('X-Frame-Options','DENY');self.end_headers();self.wfile.write(data)
    def fail(self,msg,status=400): self.reply(status,{'error':msg})
    def do_GET(self):
        u=urlparse(self.path); q=parse_qs(u.query); get=lambda k:q.get(k,[''])[0]
        if u.path=='/healthz':
            try: STORE.health();return self.reply(200,{'status':'ok'})
            except Exception:return self.fail('Banco indisponível',503)
        if u.path=='/': return self.reply(200,(ROOT/'index.html').read_bytes(),'text/html; charset=utf-8')
        if u.path=='/api/info': return self.reply(200,{'lan':lan_ip(),'port':self.server.server_port})
        if u.path=='/api/qr':
            try:
                import qrcode, qrcode.image.svg
                value=get('url')
                if len(value)>500 or not value.startswith(('http://','https://')):return self.fail('URL inválida')
                out=io.BytesIO(); qrcode.make(value,image_factory=qrcode.image.svg.SvgPathImage).save(out);return self.reply(200,out.getvalue(),'image/svg+xml')
            except ImportError:return self.fail('QR opcional: instale qrcode',503)
        if u.path=='/api/state':
            with LOCK:
                r=ROOMS.get(get('room').upper()); key=self.headers.get('Authorization','').removeprefix('Bearer ')
                if not r:return self.fail('Sala não encontrada.',404)
                return self.reply(200,snapshot(r,r['players'].get(key),secrets.compare_digest(key,r['host'])))
        return self.fail('Não encontrado',404)
    def do_POST(self):
        # Persist before acknowledging a mutation. One process owns the in-memory state.
        with LOCK:
            self._buffer=True;self._response=None;self._changed=None;self._before=None
            try:
                self.handle_post()
                status,data,ctype=self._response
                if status<300 and self._changed:
                    STORE.save(self._changed,ROOMS[self._changed])
                elif self._changed:
                    self.rollback()
            except Exception:
                self.rollback()
                logging.error('Request failed; mutation rolled back')
                status,data,ctype=503,{'error':'Operação indisponível; tente novamente.'},'application/json'
            finally:self._buffer=False
        self.reply(status,data,ctype)
    def rollback(self):
        if self._changed:
            if self._before is None:ROOMS.pop(self._changed,None)
            else:ROOMS[self._changed]=self._before
    def handle_post(self):
        try:
            size=int(self.headers.get('Content-Length','0'))
            if size<1 or size>12000:return self.fail('Requisição extensa',413)
            b=json.loads(self.rfile.read(size)); assert isinstance(b,dict)
        except Exception:return self.fail('Dados inválidos')
        with LOCK:
            action=urlparse(self.path).path.removeprefix('/api/'); key=str(b.get('key',''))
            if action=='create':
                if len(ROOMS)>=100:return self.fail('Limite de salas atingido',503)
                name=str(b.get('name','')).strip()[:60] or 'Bingo em família'; mode='cantos'
                while True:
                    code=''.join(RNG.choices('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',k=6))
                    if code not in ROOMS:break
                r={'code':code,'name':name,'mode':mode,'status':'waiting','drawn':[],'round':1,'winner':None,'stage_results':[],'claims':[],'players':{},'issued_cards':[],'host':token()};self._changed=code;ROOMS[code]=r
                return self.reply(200,{'key':r['host'],'state':snapshot(r,host=True)})
            r=ROOMS.get(str(b.get('room','')).upper())
            if not r:return self.fail('Sala não encontrada.',404)
            self._changed=r['code'];self._before=copy.deepcopy(r)
            if action=='join':
                if key in r['players']:return self.reply(200,{'key':key,'state':snapshot(r,r['players'][key])})
                join_id=b.get('join_id','')
                if not isinstance(join_id,str) or (join_id and not re.fullmatch(r'[a-f0-9]{48}',join_id)):return self.fail('Identificador de entrada inválido.')
                if join_id:
                    for existing_key, existing in r['players'].items():
                        if secrets.compare_digest(existing.get('join_id',''),join_id):
                            return self.reply(200,{'key':existing_key,'state':snapshot(r,existing)})
                if r['status']!='waiting' and not (r['status']=='playing' and not r['drawn']):return self.fail('Aguarde a próxima rodada para entrar.')
                if len(r['players'])>=200:return self.fail('Sala cheia.')
                name=str(b.get('name','')).strip()[:40]
                if not name:return self.fail('Informe seu nome.')
                used=used_cards(r);card=unique_card(used)
                key=token()
                while key in r['players'] or key==r['host']:key=token()
                ids={p['id'] for p in r['players'].values()};card_id=secrets.token_hex(8).upper()
                while card_id in ids:card_id=secrets.token_hex(8).upper()
                p={'name':name,'id':card_id,'card':card,'marks':[],'join_id':join_id};r['players'][key]=p
                r['issued_cards']=[list(c) for c in used]
                return self.reply(200,{'key':key,'state':snapshot(r,p)})
            p=r['players'].get(key); host=secrets.compare_digest(key,r['host'])
            if action in ('mark','claim'):
                if not p:return self.fail('Cartela não encontrada',403)
                if r['status'] not in ('playing','checking'):return self.fail('Rodada não está em andamento.')
                if b.get('round')!=r['round']:return self.fail('Rodada mudou; atualize a cartela.')
                if action=='mark':
                    n=b.get('number')
                    if type(n)!=int or n not in p['card'] or n not in r['drawn']:return self.fail('Este número ainda não foi cantado.')
                    if n in p['marks']:p['marks'].remove(n)
                    else:p['marks'].append(n)
                else:
                    if b.get('mode')!=r['mode']:return self.fail('A etapa mudou; confira a modalidade atual.')
                    if not any(c['id']==p['id'] for c in r['claims']):
                        now=int(time.time()*1000)
                        if not valid(p['card'],r['drawn'],p['marks'],r['mode']) and now-p.get('last_false_claim',0)<8000:return self.fail('Espere alguns segundos antes de chamar bingo novamente.')
                        if not valid(p['card'],r['drawn'],p['marks'],r['mode']):p['last_false_claim']=now
                        r['claim_result']=None
                        r['claims'].append({'id':p['id'],'name':p['name']})
                        r['bingo_alert']={'id':secrets.token_hex(12),'at':int(time.time()*1000),'name':p['name'],'round':r['round'],'mode':r['mode']}
                    r['status']='checking'
                return self.reply(200,snapshot(r,p))
            if not host:return self.fail('Somente o apresentador pode executar essa ação.',403)
            if action=='start':
                if r['status']!='waiting':return self.fail('A rodada já foi iniciada ou encerrada.')
                r['mode']='cantos';r['stage_results']=[];r['winner']=None
                r['status']='playing'
            elif action=='mode':
                return self.fail('A ordem das etapas é fixa: quatro cantos, linha/coluna/diagonal e cartela cheia.')
            elif action=='finish':
                return self.fail('A rodada termina somente após a confirmação da cartela cheia.')
            elif action=='draw':
                if r['status']!='playing':return self.fail('Sorteio pausado ou encerrado.')
                if not r['players']:return self.fail('Aguarde pelo menos um participante para sortear.')
                remaining=list(set(range(1,76))-set(r['drawn']))
                if not remaining:return self.fail('Todas as bolas já foram sorteadas.')
                r['claim_result']=None
                r['drawn'].append(RNG.choice(remaining))
            elif action=='confirm':
                if r['status']!='checking':return self.fail('Nenhum bingo para conferir.')
                winners=[c for c in r['claims'] if any(p['id']==c['id'] and valid(p['card'],r['drawn'],p['marks'],r['mode']) for p in r['players'].values())]
                winner_ids={w['id'] for w in winners}
                rejected=[c['name'] for c in r['claims'] if c['id'] not in winner_ids]
                r['claim_result']={'rejected':rejected,'round':r['round'],'mode':r['mode']} if rejected else None
                if not winners:
                    r['claims']=[];r['status']='playing'
                    return self.reply(200,snapshot(r,host=True))
                completed=r['mode']
                if completed not in STAGES:return self.fail('Crie uma sala nova para usar o formato de três etapas.')
                r.setdefault('stage_results',[]).append({'mode':completed,'winners':winners,'draw_count':len(r['drawn'])})
                r['claims']=[]
                if completed=='cheia':
                    r['winner']=winners;r['status']='finished'
                else:
                    r['mode']=STAGES[STAGES.index(completed)+1];r['winner']=None;r['status']='playing'
            elif action=='resume':
                if r['status']!='checking':return self.fail('Não há conferência pendente.')
                rejected=[c['name'] for c in r['claims'] if not any(p['id']==c['id'] and valid(p['card'],r['drawn'],p['marks'],r['mode']) for p in r['players'].values())]
                r['claim_result']={'rejected':rejected,'round':r['round'],'mode':r['mode']} if rejected else None
                r['claims']=[];r['status']='playing'
            elif action=='reset':
                if r['status']!='finished' or r['mode']!='cheia' or not r['winner']:return self.fail('A próxima rodada só pode começar após a cartela cheia confirmada.')
                r.update(mode='cantos',status='waiting',drawn=[],claims=[],winner=None,stage_results=[],claim_result=None,round=r['round']+1)
                used=used_cards(r)
                for p in r['players'].values():
                    card=unique_card(used);p.update(card=card,marks=[])
                r['issued_cards']=[list(c) for c in used]
            else:return self.fail('Ação desconhecida',404)
            return self.reply(200,snapshot(r,host=True))

if __name__=='__main__':
    STORE=Store();ROOMS.update(STORE.load())
    port=int(os.environ.get('PORT','8080')); server=ThreadingHTTPServer(('0.0.0.0',port),Handler)
    print(f'BINGO LIVE | http://localhost:{port} | Celulares: http://{lan_ip()}:{port}',flush=True)
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:server.server_close()
