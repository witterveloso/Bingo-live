"""Private room snapshots. Single active application instance only."""
import os, json, sqlite3
from pathlib import Path

class Store:
    def __init__(self):
        self.url=os.environ.get('DATABASE_URL','')
        if self.url:
            import psycopg
            self.pg=psycopg
        else:
            if os.environ.get('REQUIRE_DATABASE')=='1':
                raise RuntimeError('DATABASE_URL is required')
            self.path=os.environ.get('BINGO_SQLITE_PATH', str(Path(__file__).parent/'bingo.sqlite3'))
            with sqlite3.connect(self.path) as c:
                c.execute('CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, state TEXT NOT NULL)')
    def connect(self):
        return self.pg.connect(self.url, connect_timeout=5) if self.url else sqlite3.connect(self.path, timeout=5)
    def load(self):
        with self.connect() as c:
            rows=c.execute('SELECT code, state FROM bingo_private.rooms' if self.url else 'SELECT code, state FROM rooms').fetchall()
        return {k: json.loads(v) if isinstance(v,str) else v for k,v in rows}
    def save(self, code, state):
        with self.connect() as c:
            if self.url:
                from psycopg.types.json import Jsonb
                c.execute('INSERT INTO bingo_private.rooms(code,state) VALUES (%s,%s) ON CONFLICT(code) DO UPDATE SET state=EXCLUDED.state, updated_at=now()', (code,Jsonb(state)))
            else:
                c.execute('INSERT INTO rooms(code,state) VALUES (?,?) ON CONFLICT(code) DO UPDATE SET state=excluded.state', (code,json.dumps(state,ensure_ascii=False)))
    def health(self):
        with self.connect() as c:
            c.execute('SELECT 1 FROM bingo_private.rooms LIMIT 1' if self.url else 'SELECT 1 FROM rooms LIMIT 1').fetchall()
