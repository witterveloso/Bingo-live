# Bingo Live — beta cloud 0.2

Bingo recreativo de 75 bolas, sem apostas, venda de cartelas ou prêmios de valor econômico. Um apresentador, telão e cartelas digitais individuais. O backend Python é autoritativo; o navegador consulta o estado a cada segundo.

## Teste local

Requisitos: Python 3.12 recomendado. Execute na raiz:

```sh
python -m pip install -r requirements.txt
python server.py
```

Acesse http://localhost:8080. Para outros celulares na mesma rede, use o link LAN mostrado no painel. Em modo local, o estado é persistido em SQLite (`bingo.sqlite3`, ignorado pelo Git). Para executar o teste automatizado: `python -m unittest discover -s tests -v`.

## Publicar no GitHub

Crie um repositório privado chamado `bingo-live` em https://github.com/new. Envie o conteúdo desta pasta, incluindo os arquivos ocultos `.gitignore`, `.env.example` e `.github/workflows/test.yml`, na raiz. Não envie banco local, `.env` ou senhas. Alternativamente, após autenticar `gh` na sua máquina:

```sh
git init -b main
git add .
git commit -m "Bingo Live beta cloud"
gh repo create bingo-live --private --source=. --remote=origin --push
```

## Supabase

1. Crie um projeto em https://supabase.com/dashboard. Selecione uma região próxima da audiência quando disponível.
2. No SQL Editor, execute o conteúdo de `supabase/migrations/202611300001_rooms.sql`.
3. Em Connect, copie a string PostgreSQL do **Session pooler** (porta 5432, compatível com IPv4). Inclua a senha do banco, codificada para URL se necessário, e `sslmode=require` (preferencialmente configure verificação de certificado para produção).
4. Guarde a string como segredo `DATABASE_URL` no Render. Não cole a senha em chats, no GitHub ou no navegador do jogador. O SQL mantém a tabela em schema privado, com RLS sem políticas públicas; o backend usa a conexão proprietária somente no servidor.

## Render

1. Em https://dashboard.render.com, conecte o GitHub e selecione **New → Blueprint**, repositório `bingo-live`.
2. O `render.yaml` configura um Web Service Python em plano gratuito de teste, com `pip install -r requirements.txt`, `python server.py`, health check `/healthz` e `REQUIRE_DATABASE=1`.
3. Preencha `DATABASE_URL` quando solicitado e aplique o Blueprint. O servidor recusará iniciar sem o banco configurado; não há fallback silencioso em nuvem.
4. Após o deploy, acesse a URL atribuída pelo Render. Verifique `/healthz`, crie uma sala, entre por dois celulares, sorteie, confira bingo e teste recuperação após reinício.

## Arquitetura e limites

- Uma instância de aplicação, sem autoscaling nem múltiplos processos. Estado carregado ao iniciar e gravado antes de confirmar cada alteração. Não faça deploy durante partidas: instâncias sobrepostas podem causar perda de atualização.
- Sala, cartelas, marcações, sorteios e tokens privados persistidos no banco. Chaves de acesso não são enviadas no URL da consulta de estado. Não há autenticação de contas comerciais nem gestão de licenças.
- O esquema usa um snapshot JSON por sala, suficiente para um piloto; evoluir para transações por sala com concorrência multi-instância antes de escalar.
- Limites internos: 100 salas e 200 participantes por sala, sem teste de carga. Não são capacidade garantida. Plano gratuito do Render pode suspender por inatividade. Para eventos comerciais, avaliar plano sempre ativo e testes de carga, segurança, expiração de salas e proteção contra abuso. Definir retenção e exclusão de dados antes de abertura pública ampla.
- Teste local automatizado usa SQLite: cartelas únicas, autorização, sorteio sem repetição, marcação, recuperação após reinício, conferência e reset. PostgreSQL remoto, navegadores físicos e infraestrutura pública ainda não testados.
- O uso com prêmios econômicos, arrecadação ou apostas não faz parte deste produto; exige análise jurídica específica.
