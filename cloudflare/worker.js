import { DurableObject } from "cloudflare:workers";
import QRCode from "qrcode";
import {GameError,initial,mutate,snapshot,roomCode,allowHit,ROOM_TTL_MS,CREATE_LIMIT} from "./engine.js";
const headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY"};
const json=(x,status=200)=>Response.json(x,{status,headers});
const fail=(msg,status=400)=>json({error:msg},status);
const roomRE=/^[A-Z2-9]{6}$/;
const bearer=req=>(req.headers.get("Authorization")||"").replace(/^Bearer /,"");
async function body(req){const t=await req.text();if(t.length>12000)throw new GameError("Requisição extensa",413);let b;try{b=JSON.parse(t)}catch{throw new GameError("Dados inválidos.")}if(!b||typeof b!=="object"||Array.isArray(b))throw new GameError("Dados inválidos.");return b}
export class BingoRoom extends DurableObject{
 constructor(ctx,env){super(ctx,env);this.ctx=ctx;this.sql=ctx.storage.sql;this.init();const row=[...this.sql.exec("SELECT data FROM room WHERE id=1")][0];this.r=row?JSON.parse(row.data):null;
  // Salas criadas antes da expiração existir ganham o prazo na primeira vez que forem abertas.
  ctx.blockConcurrencyWhile(async()=>{if(this.r&&await ctx.storage.getAlarm()===null)await this.touch()})}
 init(){this.sql.exec("CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");this.sql.exec("CREATE TABLE IF NOT EXISTS issued (signature TEXT PRIMARY KEY)")}
 // Cada alteração empurra a data de expiração; sem uso por ROOM_TTL_MS, alarm() apaga a sala.
 touch(){return this.ctx.storage.setAlarm(Date.now()+ROOM_TTL_MS)}
 async alarm(){for(const ws of this.ctx.getWebSockets()){try{ws.close(1000,"Sala encerrada")}catch{}}await this.ctx.storage.deleteAll();this.r=null;this.init()}
 reserve(s){if([...this.sql.exec("SELECT signature FROM issued WHERE signature=?",s)].length)return false;this.sql.exec("INSERT INTO issued(signature) VALUES (?)",s);return true}
 save(r){this.sql.exec("INSERT INTO room(id,data) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",JSON.stringify(r))}
 broadcast(only=null){for(const ws of this.ctx.getWebSockets()){try{const a=ws.deserializeAttachment();if(!a?.ready)continue;if(only&&a.key!==only)continue;ws.send(JSON.stringify(snapshot(this.r,a.key)))}catch{try{ws.close(1011,"Reconnect")}catch{}}}}
 async fetch(req){const a=new URL(req.url).pathname.split("/").pop(),key=bearer(req);
  try{
   if(a==="ws"){if(req.headers.get("Upgrade")?.toLowerCase()!=="websocket")return fail("WebSocket obrigatório.",426);if(!this.r)return fail("Sala não encontrada.",404);const pair=new WebSocketPair();this.ctx.acceptWebSocket(pair[1]);pair[1].serializeAttachment({ready:false});return new Response(null,{status:101,webSocket:pair[0]})}
   if(a==="state"&&req.method==="GET")return this.r?json(snapshot(this.r,key)):fail("Sala não encontrada.",404);
   if(req.method!=="POST")return fail("Método inválido.",405);
   const b=await body(req);
   if(a==="create"){if(this.r)return fail("Sala já existente.",409);const r=initial(b.room,b.name);this.ctx.storage.transactionSync(()=>this.save(r));this.r=r;await this.touch();return json({key:r.host,state:snapshot(r,r.host)})}
   if(!this.r)return fail("Sala não encontrada.",404);
   const r=JSON.parse(JSON.stringify(this.r));
   const out=this.ctx.storage.transactionSync(()=>{const o=mutate(r,a,b,s=>this.reserve(s));if(o.changed)this.save(r);return o});
   if(out.changed){this.r=r;await this.touch();this.broadcast(out.only)}return json(out.body)
  }catch(e){if(e instanceof GameError)return fail(e.message,e.status);console.error("Bingo room operation failed",String(e));return fail("Operação indisponível; tente novamente.",503)}
 }
 webSocketMessage(ws,msg){try{if(typeof msg!=="string"||msg.length>512)return ws.close(1008,"Invalid message");const a=JSON.parse(msg);if(a.type!=="subscribe"||typeof a.key!=="string"||a.key.length>128||!this.r)return ws.close(1008,"Invalid subscription");ws.serializeAttachment({ready:true,key:a.key});ws.send(JSON.stringify(snapshot(this.r,a.key)))}catch{ws.close(1008,"Invalid message")}}
 webSocketClose(ws,code,reason){try{ws.close(code===1006?1000:code,reason)}catch{}}
 webSocketError(ws){try{ws.close(1011,"Reconnect")}catch{}}
}
// Limite de criação de salas por acesso. O nome do objeto é um hash do IP, nunca o IP em texto.
export class CreateLimiter extends DurableObject{
 constructor(ctx,env){super(ctx,env);this.ctx=ctx}
 async fetch(){const now=Date.now(),out=allowHit(await this.ctx.storage.get("times"),now);await this.ctx.storage.put("times",out.times);await this.ctx.storage.setAlarm(now+CREATE_LIMIT.windowMs);return Response.json(out)}
 async alarm(){await this.ctx.storage.deleteAll()}
}
async function ipKey(req){const ip=req.headers.get("CF-Connecting-IP")||"local";const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("cartela-cheia:"+ip));return Array.from(new Uint8Array(d),b=>b.toString(16).padStart(2,"0")).join("")}
async function canCreate(req,env){if(!env.LIMITER)return {ok:true};const stub=env.LIMITER.get(env.LIMITER.idFromName(await ipKey(req)));return (await stub.fetch("https://limiter/hit")).json()}
export default {async fetch(req,env){const u=new URL(req.url),p=u.pathname;
 try{
 if(p==="/api/info")return json({transport:"websocket"});
 if(p==="/healthz")return json({status:"ok",transport:"websocket"});
 if(p==="/api/qr"){const value=u.searchParams.get("url")||"";if(value.length>500||!/^https?:\/\//.test(value))return fail("URL inválida.");const svg=await QRCode.toString(value,{type:"svg",margin:1,errorCorrectionLevel:"M"});return new Response(svg,{headers:{...headers,"Content-Type":"image/svg+xml"}})}
 if(p==="/api/create"&&req.method==="POST"){const b=await body(req);const gate=await canCreate(req,env);if(!gate.ok)return new Response(JSON.stringify({error:"Muitas salas criadas em pouco tempo. Tente de novo mais tarde."}),{status:429,headers:{...headers,"Content-Type":"application/json","Retry-After":String(gate.retryAfter||60)}});for(let i=0;i<8;i++){const c=roomCode(),stub=env.ROOMS.get(env.ROOMS.idFromName(c));const res=await stub.fetch("https://room/create",{method:"POST",body:JSON.stringify({room:c,name:b.name})});if(res.status!==409)return res}return fail("Não foi possível criar sala.",503)}
 if(p==="/api/state"||p==="/api/ws"){const c=(u.searchParams.get("room")||"").toUpperCase();if(!roomRE.test(c))return fail("Sala inválida.");const stub=env.ROOMS.get(env.ROOMS.idFromName(c));return stub.fetch(req)}
 if(/^\/api\/(join|mark|claim|start|draw|confirm|resume|reset|mode|finish)$/.test(p)&&req.method==="POST"){const b=await body(req),c=String(b.room||"").toUpperCase();if(!roomRE.test(c))return fail("Sala inválida.");const stub=env.ROOMS.get(env.ROOMS.idFromName(c));return stub.fetch(new Request(req.url,{method:"POST",body:JSON.stringify(b),headers:{"Content-Type":"application/json"}}))}
 if(p.startsWith("/api/"))return fail("Não encontrado.",404);
 return env.ASSETS.fetch(req);
 }catch(e){if(e instanceof GameError)return fail(e.message,e.status);console.error("Bingo worker request failed",String(e));return fail("Serviço indisponível.",503)}
}};
