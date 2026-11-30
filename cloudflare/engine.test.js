import test from "node:test";
import assert from "node:assert/strict";
import {initial,mutate,snapshot,valid} from "./engine.js";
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
