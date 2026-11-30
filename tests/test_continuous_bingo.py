import json
import threading
import unittest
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
        self.post('claim', expected=400, room=room, key=key, round=1, mode='cantos')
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

if __name__=='__main__':
    unittest.main()
