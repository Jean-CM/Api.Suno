import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Studio, MAX_BYTES } from './core.mjs';
const key=process.env.STUDIO_KEY;if(!key||key.length<24)throw Error('STUDIO_KEY de pruebas: mínimo 24 caracteres');
const studio=new Studio(process.env.STUDIO_DATA||'./data');
const html=readFileSync(new URL('./index.html',import.meta.url));
const body=async(req,max)=>{let size=0;const chunks=[];for await(const b of req){size+=b.length;if(size>max)throw Error('Límite de tamaño');chunks.push(b)}return Buffer.concat(chunks)};
const equal=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)};
const server=http.createServer(async(req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
 const json=(status,r)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(r))};
 try{
 const u=new URL(req.url,'http://localhost');const p=u.pathname;
 if(req.method==='GET'&&p==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(html)}
 if(!equal(req.headers.authorization, 'Bearer '+key))return json(401,{error:'Clave de pruebas requerida'});
 if(req.method==='GET'&&p==='/api/catalog')return json(200,{tracks:studio.list().map(({master,...t})=>t),playlists:studio.playlists(),mode:'isolated_no_generation'});
 if(req.method==='GET'&&p==='/api/health')return json(200,{ok:true,mode:'isolated_no_generation'});
 if(req.method==='POST'&&p==='/api/import'){const b=JSON.parse(await body(req,512000));return json(200,{ids:studio.importCatalog(b.text,{autoMaster:b.autoMaster!==false,playlist:b.playlist!==false})})}
 const m=p.match(/^\/api\/tracks\/(\d+)\/(queue|upload|seal|master)$/);
 if(req.method==='POST'&&m){const id=Number(m[1]);const action=m[2];
 if(action==='queue')return json(200,studio.queue(id));
 if(action==='upload'){if(req.headers['x-provider-complete']!=='true')throw Error('Confirma que el proveedor terminó la versión');const v=studio.ingest(id,String(req.headers['x-version-id']||''),await body(req,MAX_BYTES));return json(200,{id:v.id,seconds:v.seconds,bytes:v.bytes})}
 if(action==='seal')return json(200,studio.seal(id));studio.master(id);return json(200,{ok:true})}
 if(req.method==='POST'&&p==='/api/worker')return json(200,{track:await studio.workOnce()});
 if(req.method==='POST'&&p==='/api/release'){const b=JSON.parse(await body(req,10000));return json(200,studio.release(Number(b.project)))}
 if(req.method==='GET'&&p==='/api/export'){const zip=studio.export({artist:u.searchParams.get('artist'),project:u.searchParams.get('project'),type:u.searchParams.get('type')});res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="JATune-mastered.zip"'});return res.end(zip)}
 return json(404,{error:'Ruta no encontrada'});
 }catch(e){return json(400,{error:e.message?.slice(0,300)||'Error'})}
});
server.listen(Number(process.env.PORT||8787),process.env.STUDIO_HOST||'127.0.0.1',()=>console.log('JATune staging; external generation disabled'));
