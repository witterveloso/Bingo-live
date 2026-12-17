import test from "node:test";
import assert from "node:assert/strict";
import {initial,mutate,snapshot,valid,allowHit,CREATE_LIMIT,ROOM_TTL_MS} from "./engine.js";
test("200 unique cards, rejoin, privacy, false claim, stages and reset",()=>{
 const r=initial("TEST23","Teste"),used=new Set(),reserve=s=>{if(used.has(s))return false;used.add(s);return true};
 const call=(action,b)=>mutate(r,action,b,reserve).body;
 const ps=Array.from({length:200},(_,i)=>call("join",{name:"P"+i,join_id:i.toString(16).padStart(48,"0")}));
 assert.equal(used.size,200);assert.equal(Object.keys(r.players).length,200);
 for(const p of ps){const c=p.state.player.card;assert.equal(c[12],0);assert.equal(new Set(c).size,25);for(let j=0;j<25;j++)if(j!==12)assert.ok(c[j]>=1+15*(j%5)&&c[j]<=15*(j%5+1))}
 const key=ps[0].key,host=r.host,p=r.players[key],old=[...p.card];
 assert.equal(call("join",{name:"Retry",join_id:"0".repeat(48)}).key,key);
 assert.equal(snapshot(r,"").player,undefined);assert.equal(snapshot(r,key).players,undefined);
 assert.throws(()=>call("draw",{key}),/Somente/);
 call("start",{key:host});
 assert.throws(()=>call("reset",{key:host}),/cartela cheia/);
 call("claim",{key,round:1,mode:"cantos"});assert.equal(r.status,"checking");call("confirm",{key:host});assert.equal(r.status,"playing");assert.equal(r.claim_result.rejected[0],"P0");
 const seen=new Set();
 for(const mode of ["cantos","linha","cheia"]){assert.equal(r.mode,mode);while(!valid(r,p)){const s=call("draw",{key:host}),n=s.drawn.at(-1);assert.ok(!seen.has(n));seen.add(n);if(p.card.includes(n))call("mark",{key,round:1,number:n})}call("claim",{key,round:1,mode});call("confirm",{key:host});assert.deepEqual(p.card,old)}
 assert.equal(r.status,"finished");assert.equal(r.stage_results.length,3);call("reset",{key:host});assert.equal(r.round,2);assert.equal(r.mode,"cantos");assert.equal(used.size,400);assert.equal(new Set(Object.values(r.players).map(p=>p.card.join(","))).size,200);
});

const setup=()=>{const r=initial("ROOM22","Teste"),used=new Set(),reserve=s=>{if(used.has(s))return false;used.add(s);return true};const call=(a,b)=>mutate(r,a,b,reserve).body;return {r,call,host:r.host}};
const jid=i=>i.toString(16).padStart(48,"a");

test("entrada: liberada antes da primeira bola, bloqueada depois, sala cheia em 200",()=>{
 const {r,call,host}=setup();
 const a=call("join",{name:"Ana",join_id:jid(1)});
 call("start",{key:host});
 const b=call("join",{name:"Bia",join_id:jid(2)});assert.ok(b.key,"entra com a rodada iniciada e nenhuma bola");
 call("draw",{key:host});
 assert.throws(()=>call("join",{name:"Atrasado",join_id:jid(3)}),/próxima rodada/);
 assert.equal(call("join",{name:"Ana de novo",join_id:jid(1)}).key,a.key,"quem já entrou recupera a mesma cartela");
 const {call:c2}=setup();for(let i=0;i<200;i++)c2("join",{name:"P"+i,join_id:jid(100+i)});
 assert.throws(()=>c2("join",{name:"P200",join_id:jid(999)}),/Sala cheia/);
 assert.throws(()=>call("join",{name:"   ",join_id:jid(4)}),/./);
});

test("marcação e chamada: só número cantado, só a própria cartela, espera após bingo falso",()=>{
 const {r,call,host}=setup();
 const p=call("join",{name:"Ana",join_id:jid(1)}),key=p.key,card=r.players[key].card;
 call("start",{key:host});
 const notDrawn=card.find(n=>n&&!r.drawn.includes(n));
 assert.throws(()=>call("mark",{key,round:1,number:notDrawn}),/ainda não foi cantado/);
 assert.throws(()=>call("mark",{key:"chave-falsa",round:1,number:notDrawn}),/Cartela não encontrada/);
 assert.throws(()=>call("mark",{key,round:2,number:notDrawn}),/Rodada mudou/);
 const real=Date.now;let now=1_000_000;Date.now=()=>now;
 try{
  call("claim",{key,round:1,mode:"cantos"});assert.equal(r.status,"checking");
  assert.equal(r.claims.length,1);call("claim",{key,round:1,mode:"cantos"});assert.equal(r.claims.length,1,"chamada repetida não duplica");
  call("resume",{key:host});assert.equal(r.status,"playing");assert.deepEqual(r.claim_result.rejected,["Ana"]);
  now+=3000;assert.throws(()=>call("claim",{key,round:1,mode:"cantos"}),/Espere/);
  now+=6000;call("claim",{key,round:1,mode:"cantos"});assert.equal(r.status,"checking");
 }finally{Date.now=real}
 assert.throws(()=>call("draw",{key:host}),/pausado/,"não sorteia durante a conferência");
});

test("apresentador: só ele controla e a sequência das etapas é fixa",()=>{
 const {call,host}=setup();
 const p=call("join",{name:"Ana",join_id:jid(1)});
 for(const a of ["start","draw","confirm","reset"])assert.throws(()=>call(a,{key:p.key}),/Somente o apresentador/);
 assert.throws(()=>call("draw",{key:host}),/pausado/);
 call("start",{key:host});
 assert.throws(()=>call("mode",{key:host,mode:"cheia"}),/três etapas/);
 assert.throws(()=>call("finish",{key:host}),/três etapas/);
 assert.throws(()=>call("qualquer",{key:host}),/desconhecida/);
});

test("limite de criação de salas por acesso",()=>{
 let times=[],t0=5_000_000;
 for(let i=0;i<3;i++){const o=allowHit(times,t0+i,3,1000);assert.ok(o.ok);times=o.times}
 const blocked=allowHit(times,t0+10,3,1000);assert.equal(blocked.ok,false);assert.ok(blocked.retryAfter>=1);
 const later=allowHit(times,t0+1001,3,1000);assert.ok(later.ok,"libera quando a janela passa");assert.equal(later.times.length,2,"descarta os horários vencidos");
 assert.ok(allowHit("lixo",t0).ok);assert.ok(allowHit([NaN,"x",t0+99999],t0,1,1000).ok,"ignora valores inválidos ou futuros");
 assert.equal(CREATE_LIMIT.max,20);assert.equal(ROOM_TTL_MS,48*3600*1000);
});
