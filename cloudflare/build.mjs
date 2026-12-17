import {mkdir,copyFile} from "node:fs/promises";
await mkdir("cloudflare-public",{recursive:true});
await copyFile("index.html","cloudflare-public/index.html");
console.log("Cartela Cheia: static assets ready");
