import { DurableObject } from "cloudflare:workers";
import QRCode from "qrcode";
import {GameError,initial,mutate,snapshot,roomCode} from "./engine.js";
const headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY"};
const json=(x,status=200)=>Response.json(x,{status,headers});
const fail=(msg,status=400)=>json({error:msg},status);
const roomRE=/^[A-Z2-9]{6}$/;
const bearer=req=>(req.headers.get("Authorization")||"").replace(/^Bearer /,"");
async function body(req){const t=await req.text();if(t.length>12000)throw new GameError("Requisição extensa",413);let b;try{b=JSON.parse(t)}catch{throw new GameError("Dados inválidos.")}if(!b||typeof b!=="object"||Array.isArray(b))throw new GameError("Dados inválidos.");return b}
export class BingoRoom extends DurableObject{
 constructor(ctx,env){super(ctx,env);this.ctx=ctx;this.sql=ctx.storage.sql;this.sql.exec("CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");this.sql.exec("CREATE TABLE IF NOT EXISTS issued (signature TEXT PRIMARY KEY)");const row=[...this.sql.exec("SELECT data FROM room WHERE id=1")][0];this.r=row?JSON.parse(row.data):null}
 reserve(s){if([...this.sql.exec("SELECT signature FROM issued WHERE signature=?",s)].length)return false;this.sql.exec("INSERT INTO issued(signature) VALUES (?)",s);return true}
 save(r){this.sql.exec("INSERT INTO room(id,data) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",JSON.stringify(r))}
 broadcast(only=null){for(const ws of this.ctx.getWebSockets()){try{const a=ws.deserializeAttachment();if(!a?.ready)continue;if(only&&a.key!==only)continue;ws.send(JSON.stringify(snapshot(this.r,a.key)))}catch{try{ws.close(1011,"Reconnect")}catch{}}}}
 async fetch(req){const a=new URL(req.url).pathname.split("/").pop(),key=bearer(req);
  try{
   if(a==="ws"){if(req.headers.get("Upgrade")?.toLowerCase()!=="websocket")return fail("WebSocket obrigatório.",426);if(!this.r)return fail("Sala não encontrada.",404);const pair=new WebSocketPair();this.ctx.acceptWebSocket(pair[1]);pair[1].serializeAttachment({ready:false});return new Response(null,{status:101,webSocket:pair[0]})}
   if(a==="state"&&req.method==="GET")return this.r?json(snapshot(this.r,key)):fail("Sala não encontrada.",404);
   if(req.method!=="POST")return fail("Método inválido.",405);
   const b=await body(req);
   if(a==="create"){if(this.r)return fail("Sala já existente.",409);const r=initial(b.room,b.name);this.ctx.storage.transactionSync(()=>this.save(r));this.r=r;return json({key:r.host,state:snapshot(r,r.host)})}
   if(!this.r)return fail("Sala não encontrada.",404);
   const r=JSON.parse(JSON.stringify(this.r));
   const out=this.ctx.storage.transactionSync(()=>{const o=mutate(r,a,b,s=>this.reserve(s));if(o.changed)this.save(r);return o});
   if(out.changed){this.r=r;this.broadcast(out.only)}return json(out.body)
  }catch(e){if(e instanceof GameError)return fail(e.message,e.status);console.error("Bingo room operation failed",String(e));return fail("Operação indisponível; tente novamente.",503)}
 }
 webSocketMessage(ws,msg){try{if(typeof msg!=="string"||msg.length>512)return ws.close(1008,"Invalid message");const a=JSON.parse(msg);if(a.type!=="subscribe"||typeof a.key!=="string"||a.key.length>128||!this.r)return ws.close(1008,"Invalid subscription");ws.serializeAttachment({ready:true,key:a.key});ws.send(JSON.stringify(snapshot(this.r,a.key)))}catch{ws.close(1008,"Invalid message")}}
 webSocketClose(ws,code,reason){try{ws.close(code===1006?1000:code,reason)}catch{}}
 webSocketError(ws){try{ws.close(1011,"Reconnect")}catch{}}
}
export default {async fetch(req,env){const u=new URL(req.url),p=u.pathname;
 try{
 if(p==="/api/info")return json({transport:"websocket"});
 if(p==="/healthz")return json({status:"ok",transport:"websocket"});
 if(p==="/api/qr"){const value=u.searchParams.get("url")||"";if(value.length>500||!/^https?:\/\//.test(value))return fail("URL inválida.");const svg=await QRCode.toString(value,{type:"svg",margin:1,errorCorrectionLevel:"M"});return new Response(svg,{headers:{...headers,"Content-Type":"image/svg+xml"}})}
 if(p==="/api/create"&&req.method==="POST"){const b=await body(req);for(let i=0;i<8;i++){const c=roomCode(),stub=env.ROOMS.get(env.ROOMS.idFromName(c));const res=await stub.fetch("https://room/create",{method:"POST",body:JSON.stringify({room:c,name:b.name})});if(res.status!==409)return res}return fail("Não foi possível criar sala.",503)}
 if(p==="/api/state"||p==="/api/ws"){const c=(u.searchParams.get("room")||"").toUpperCase();if(!roomRE.test(c))return fail("Sala inválida.");const stub=env.ROOMS.get(env.ROOMS.idFromName(c));return stub.fetch(req)}
 if(/^\/api\/(join|mark|claim|start|draw|confirm|resume|reset|mode|finish)$/.test(p)&&req.method==="POST"){const b=await body(req),c=String(b.room||"").toUpperCase();if(!roomRE.test(c))return fail("Sala inválida.");const stub=env.ROOMS.get(env.ROOMS.idFromName(c));return stub.fetch(new Request(req.url,{method:"POST",body:JSON.stringify(b),headers:{"Content-Type":"application/json"}}))}
 if(p.startsWith("/api/"))return fail("Não encontrado.",404);
 return env.ASSETS.fetch(req);
 }catch(e){if(e instanceof GameError)return fail(e.message,e.status);console.error("Bingo worker request failed",String(e));return fail("Serviço indisponível.",503)}
}};
