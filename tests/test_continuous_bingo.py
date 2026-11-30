import json
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from urllib.request import Request, urlopen
from urllib.error import HTTPError
import server

class MemoryStore:
    def save(self, code, state):
        pass

class ContinuousBingoTest(unittest.TestCase):
    def setUp(self):
        server.ROOMS.clear()
        server.STORE = MemoryStore()
        self.http = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.base = 'http://127.0.0.1:%s/api/' % self.http.server_port
    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.thread.join()
        server.ROOMS.clear()
    def post(self, action, expected=200, **body):
        req = Request(self.base+action, json.dumps(body).encode(), {'Content-Type':'application/json'})
        try:
            response = urlopen(req, timeout=5)
        except HTTPError as e:
            response = e
        with response:
            self.assertEqual(response.code, expected)
            return json.load(response)
    def test_three_stages_same_card_and_draws(self):
        h = self.post('create', name='Teste', mode='cheia')
        room, host = h['state']['code'], h['key']
        self.assertEqual(h['state']['mode'], 'cantos')
        p = self.post('join', room=room, name='Jogador')
        key, card = p['key'], p['state']['player']['card']
        self.post('start', room=room, key=host, mode='cheia')
        self.post('reset', expected=400, room=room, key=host)
        self.post('mode', expected=400, room=room, key=host, mode='cheia')
        self.post('finish', expected=400, room=room, key=host)
        false_claim=self.post('claim', room=room, key=key, round=1, mode='cantos')
        self.assertEqual(false_claim['status'],'checking')
        self.assertIsNotNone(false_claim['bingo_alert'])
        rejected=self.post('confirm',room=room,key=host)
        self.assertEqual(rejected['status'],'playing')
        self.assertEqual(rejected['mode'],'cantos')
        self.assertEqual(rejected['round'],1)
        self.assertEqual(rejected['drawn'],[])
        self.assertEqual(rejected['claim_result']['rejected'],['Jogador'])
        self.assertEqual(rejected['stage_results'],[])
        drawn = set()
        marks = set()
        for stage, next_stage in [('cantos','linha'),('linha','cheia'),('cheia','cheia')]:
            while not server.valid(card, drawn, marks, stage):
                state = self.post('draw', room=room, key=host)
                n = state['drawn'][-1]
                self.assertNotIn(n, drawn)
                drawn.add(n)
                if n in card:
                    marks.add(n)
                    self.post('mark', room=room, key=key, round=1, number=n)
            self.post('claim', room=room, key=key, round=1, mode=stage)
            result = self.post('confirm', room=room, key=host)
            self.assertEqual(result['mode'], next_stage)
            self.assertEqual(result['round'], 1)
            self.assertEqual(set(result['drawn']), drawn)
            self.assertEqual(result['stage_results'][-1]['mode'], stage)
            internal = server.ROOMS[room]['players'][key]
            self.assertEqual(internal['card'], card)
            self.assertEqual(set(internal['marks']), marks)
            self.assertEqual(result['status'], 'finished' if stage=='cheia' else 'playing')
            if stage!='cheia':
                self.post('reset', expected=400, room=room, key=host)
                self.post('claim', expected=400, room=room, key=key, round=1, mode=stage)
        self.assertEqual(len(result['stage_results']),3)
        result=self.post('reset',room=room,key=host)
        self.assertEqual(result['round'],2)
        self.assertEqual(result['mode'],'cantos')
        self.assertEqual(result['drawn'],[])
        self.assertEqual(result['stage_results'],[])
        self.assertEqual(server.ROOMS[room]['players'][key]['marks'],[])

    def test_unique_cards_shared_link_concurrent(self):
        h = self.post('create', name='Grupo')
        room, host = h['state']['code'], h['key']
        def join(i):
            return self.post('join', room=room, name='Participante %d' % i, join_id=('%048x' % (i+1)))
        with ThreadPoolExecutor(max_workers=8) as pool:
            players=list(pool.map(join,range(200)))
        cards=[tuple(p['state']['player']['card']) for p in players]
        self.assertEqual(len(set(cards)),200)
        self.assertEqual(len({p['key'] for p in players}),200)
        self.assertEqual(len({p['state']['player']['id'] for p in players}),200)
        for card in cards:
            self.assertEqual(card[12],0)
            self.assertEqual(len(set(card)),25)
            for i,n in enumerate(card):
                if i!=12:self.assertTrue(1+15*(i%5)<=n<=15*(i%5+1))
        # Same browser retry, even at room capacity, recovers the original card.
        repeat=join(0)
        self.assertEqual(repeat['key'],players[0]['key'])
        self.assertEqual(tuple(repeat['state']['player']['card']),cards[0])
        self.post('join', expected=400, room=room,name='Extra')
        # Simulate completed final stage, independently of gameplay tests.
        r=server.ROOMS[room];r.update(status='finished',mode='cheia',winner=[{'id':'test','name':'test'}])
        self.post('reset',room=room,key=host)
        new_cards=[tuple(p['card']) for p in r['players'].values()]
        self.assertEqual(len(set(new_cards)),200)
        self.assertTrue(set(cards).isdisjoint(new_cards))

    def test_collision_retries_and_fails_closed(self):
        old=server.newcard()
        fresh=server.newcard()
        while fresh==old:fresh=server.newcard()
        with patch.object(server,'newcard',side_effect=[old,fresh]):
            self.assertEqual(server.unique_card({tuple(old)}),fresh)
        with patch.object(server,'newcard',return_value=old):
            with self.assertRaises(RuntimeError):
                server.unique_card({tuple(old)})

if __name__=='__main__':
    unittest.main()
