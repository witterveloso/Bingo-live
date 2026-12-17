// Shared rules for the Cloudflare room engine. No client-side authority.
const STAGES=["cantos","linha","cheia"];
// Uma sala sem nenhuma ação por este tempo é apagada sozinha (dados dos jogadores incluídos).
export const ROOM_TTL_MS=48*60*60*1000;
// Quantas salas um mesmo acesso (IP) pode criar dentro da janela.
export const CREATE_LIMIT={max:20,windowMs:60*60*1000};
// Janela deslizante: devolve se a nova criação cabe e a lista de horários que deve ficar guardada.
export function allowHit(times,now,max=CREATE_LIMIT.max,windowMs=CREATE_LIMIT.windowMs){const recent=(Array.isArray(times)?times:[]).filter(t=>Number.isFinite(t)&&t<=now&&now-t<windowMs).sort((a,b)=>a-b);if(recent.length>=max)return {ok:false,times:recent,retryAfter:Math.max(1,Math.ceil((recent[0]+windowMs-now)/1000))};recent.push(now);return {ok:true,times:recent}}
export class GameError extends Error{constructor(message,status=400){super(message);this.status=status}}
const check=(ok,msg,status)=>{if(!ok)throw new GameError(msg,status)};
export const hex=n=>Array.from(crypto.getRandomValues(new Uint8Array(n)),b=>b.toString(16).padStart(2,"0")).join("");
function rand(n){const a=new Uint32Array(1),lim=2**32-(2**32%n);do{crypto.getRandomValues(a)}while(a[0]>=lim);return a[0]%n}
export const roomCode=()=>Array.from({length:6},()=>"ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[rand(32)]).join("");
export function card(){const cols=Array.from({length:5},(_,c)=>{const a=Array.from({length:15},(_,j)=>c*15+j+1);for(let i=a.length-1;i>0;i--){const j=rand(i+1);[a[i],a[j]]=[a[j],a[i]]}const b=a.slice(0,c===2?4:5).sort((a,b)=>a-b);if(c===2)b.splice(2,0,0);return b});return Array.from({length:25},(_,i)=>cols[i%5][Math.floor(i/5)])}
export function unique(reserve){for(let i=0;i<128;i++){const c=card();if(reserve(c.join(",")))return c}throw Error("Não foi possível gerar cartela exclusiva.")}
const patterns=m=>m==="cantos"?[[0,4,20,24]]:m==="cheia"?[Array.from({length:25},(_,i)=>i)]:[...Array.from({length:5},(_,i)=>Array.from({length:5},(_,j)=>i*5+j)),...Array.from({length:5},(_,i)=>Array.from({length:5},(_,j)=>i+j*5)),[0,6,12,18,24],[4,8,12,16,20]];
export const valid=(r,p)=>patterns(r.mode).some(a=>a.every(i=>!p.card[i]||(r.drawn.includes(p.card[i])&&p.marks.includes(p.card[i]))));
const find=(r,k)=>typeof k==="string"&&Object.hasOwn(r.players,k)?r.players[k]:null;
export function initial(code,name){return {code,name:String(name??"").trim().slice(0,60)||"Bingo em família",mode:"cantos",status:"waiting",drawn:[],round:1,winner:null,stage_results:[],claims:[],players:{},host:hex(24),bingo_alert:null,claim_result:null,revision:1}}
export function snapshot(r,key=""){const {code,name,mode,status,drawn,round,winner,stage_results,claims,bingo_alert,claim_result,revision}=r;const s={code,name,mode,status,drawn,round,winner,stage_results,claims:claims.map(c=>({name:c.name,id:c.id})),bingo_alert,claim_result,revision,stage:STAGES.indexOf(mode)+1,count:Object.keys(r.players).length};const p=find(r,key);if(p)s.player={name:p.name,id:p.id,card:p.card,marks:p.marks};if(key===r.host){s.players=Object.values(r.players).map(p=>({name:p.name,id:p.id}));s.claims.forEach(c=>c.valid=Object.values(r.players).some(p=>p.id===c.id&&valid(r,p)))}return s}
export function mutate(r,a,b,reserve){const key=typeof b.key==="string"?b.key:"",p=find(r,key),host=key===r.host;let replyKey=null,only=null;
 if(a==="join"){
  const jid=b.join_id??"";check(typeof jid==="string"&&(!jid||/^[a-f0-9]{48}$/.test(jid)),"Identificador de entrada inválido.");
  const existing=p?key:jid?Object.keys(r.players).find(k=>r.players[k].join_id===jid):null;
  if(existing)return {body:{key:existing,state:snapshot(r,existing)},changed:false};
  check(r.status==="waiting"||(r.status==="playing"&&!r.drawn.length),"Aguarde a próxima rodada para entrar.");
  check(Object.keys(r.players).length<200,"Sala cheia.");
  const name=String(b.name??"").trim().slice(0,40);check(name,"Informe seu nome.");
  let k=hex(24);while(find(r,k)||k===r.host)k=hex(24);
  const ids=new Set(Object.values(r.players).map(p=>p.id));let id=hex(8).toUpperCase();while(ids.has(id))id=hex(8).toUpperCase();
  r.players[k]={name,id,card:unique(reserve),marks:[],join_id:jid,last_false_claim:0};replyKey=k;
 }else if(a==="mark"||a==="claim"){
  check(p,"Cartela não encontrada.",403);check(["playing","checking"].includes(r.status),"Rodada não está em andamento.");check(b.round===r.round,"Rodada mudou; atualize a cartela.");
  if(a==="mark"){const n=b.number;check(Number.isInteger(n)&&p.card.includes(n)&&r.drawn.includes(n),"Este número ainda não foi cantado.");p.marks=p.marks.includes(n)?p.marks.filter(x=>x!==n):[...p.marks,n];if(r.status==="playing")only=key}
  else{check(b.mode===r.mode,"A etapa mudou; confira a modalidade atual.");if(r.claims.some(c=>c.id===p.id))return {body:snapshot(r,key),changed:false};const now=Date.now();if(!valid(r,p)){check(now-p.last_false_claim>=8000,"Espere alguns segundos antes de chamar bingo novamente.");p.last_false_claim=now}r.claims.push({id:p.id,name:p.name});r.claim_result=null;r.bingo_alert={id:hex(12),at:now,name:p.name,round:r.round,mode:r.mode};r.status="checking"}
 }else{
  check(host,"Somente o apresentador pode executar essa ação.",403);
  if(a==="start"){check(r.status==="waiting","A rodada já foi iniciada ou encerrada.");r.mode="cantos";r.stage_results=[];r.winner=null;r.status="playing"}
  else if(a==="draw"){check(r.status==="playing","Sorteio pausado ou encerrado.");check(Object.keys(r.players).length,"Aguarde pelo menos um participante.");const rem=Array.from({length:75},(_,i)=>i+1).filter(n=>!r.drawn.includes(n));check(rem.length,"Todas as bolas já foram sorteadas.");r.claim_result=null;r.drawn.push(rem[rand(rem.length)])}
  else if(a==="confirm"||a==="resume"){check(r.status==="checking","Não há conferência pendente.");const winners=r.claims.filter(c=>Object.values(r.players).some(p=>p.id===c.id&&valid(r,p)));const ids=new Set(winners.map(c=>c.id));const rejected=r.claims.filter(c=>!ids.has(c.id)).map(c=>c.name);r.claim_result=rejected.length?{rejected,round:r.round,mode:r.mode}:null;r.claims=[];r.status="playing";if(a==="confirm"&&winners.length){r.stage_results.push({mode:r.mode,winners,draw_count:r.drawn.length});if(r.mode==="cheia"){r.winner=winners;r.status="finished"}else{r.mode=STAGES[STAGES.indexOf(r.mode)+1];r.winner=null}}}
  else if(a==="reset"){check(r.status==="finished"&&r.mode==="cheia"&&r.winner,"A próxima rodada só pode começar após a cartela cheia confirmada.");for(const p of Object.values(r.players)){p.card=unique(reserve);p.marks=[];p.last_false_claim=0}Object.assign(r,{mode:"cantos",status:"waiting",drawn:[],claims:[],winner:null,stage_results:[],claim_result:null,bingo_alert:null,round:r.round+1})}
  else if(a==="mode"||a==="finish")throw new GameError("A sequência das três etapas é obrigatória.");
  else throw new GameError("Ação desconhecida.",404);
 }
 r.revision++;
 return {body:replyKey?{key:replyKey,state:snapshot(r,replyKey)}:snapshot(r,key),changed:true,only}
}
