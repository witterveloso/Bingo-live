# Cartela Cheia: Chama a Boa!

Jogo de cartelas ao vivo, de caráter recreativo, sem apostas e sem prêmios em dinheiro. Um apresentador cria a sala, mostra o QR Code no telão e cada convidado recebe uma cartela digital no celular, sem instalar aplicativo.

## Como o jogo funciona

- 75 bolas, cartela 5x5 com o centro livre.
- Cada rodada tem três etapas fixas: quatro cantos, depois linha, coluna ou diagonal, depois cartela cheia.
- O jogador marca os números na própria cartela. Quem decide se o bingo vale é o servidor, e o apresentador confirma.
- Bingo falso é permitido por diversão, com espera de 8 segundos antes de chamar de novo.
- Cada jogador recebe uma cartela diferente, também entre rodadas da mesma sala. Até 200 jogadores por sala.
- Dá para entrar enquanto a rodada não sortear a primeira bola. Depois disso, a entrada fica para a próxima rodada.
- Narração dos números em português do Brasil, telão e alerta sonoro de bingo.

## Estrutura

Tudo roda no Cloudflare:

- `index.html`: a página inteira (início, painel do apresentador, telão e cartela do jogador).
- `cloudflare/engine.js`: as regras do jogo, sem depender do Cloudflare. É o único lugar das regras.
- `cloudflare/worker.js`: o Worker com as rotas `/api/*`, uma sala por Durable Object (SQLite) e WebSocket para atualizar os celulares ao vivo. Se o WebSocket cair, a página consulta o estado a cada 3 segundos.
- `cloudflare/engine.test.js`: testes automáticos das regras.

O GitHub Pages serve só arquivos estáticos e não roda o jogo. A página de vendas pode ficar no Pages; as salas precisam do Worker.

## Proteções

- **Salas paradas são apagadas:** uma sala sem nenhuma ação por 48 horas é apagada sozinha, com os nomes e cartelas dos jogadores.
- **Limite de criação:** cada acesso (IP) cria no máximo 20 salas por hora. O IP não é guardado em texto, só um hash dele.
- **Painel em outro aparelho:** no painel do apresentador, "Abrir o painel em outro aparelho" copia um link com a chave da sala. Quem abre o link controla a sala, então ele não deve ir para os jogadores.
- Os dados de cada jogador (nome e cartela) só aparecem para ele e para o apresentador.

## Testar e publicar

Requisitos: Node.js 20 ou mais novo e uma conta no Cloudflare.

```sh
npm install
npm test            # testes das regras
npx wrangler dev    # roda localmente em http://localhost:8787
npx wrangler login  # uma vez, para ligar a sua conta
npm run deploy      # publica no Cloudflare
```

O nome do Worker continua `bingo-live` no `wrangler.jsonc` para não mudar o endereço já publicado. A migração `v2` cria o limitador de salas na próxima publicação.

## Limites conhecidos

- Os testes automáticos cobrem as regras. O Worker em si ainda não tem teste automático, e falta um teste com celulares reais e uma sala com 200 jogadores.
- Não há contas, planos nem pagamento (fase 2 do plano de venda).
- O uso com prêmios em dinheiro, arrecadação ou apostas não faz parte deste produto e exige análise jurídica específica.
