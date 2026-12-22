import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync, readFileSync, statSync, renameSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { masterAudioBuffer } from './engine/JatuneMastering.ts';
import { buildZip, safeFileName } from './engine/JatuneZip.ts';
export const MIN=121, MAX=155, MAX_BYTES=25*1024*1024;
const clean=(s)=>{if(typeof s!=='string'||!s.trim()||s.length>250)throw Error('Texto inválido');return s.trim()};
const safe=(s)=>{const x=safeFileName(s).replace(/^\.+|\.+$/g,'').trim();return x||'audio'};
export class Studio {
 constructor(dir){
  this.dir=resolve(dir);mkdirSync(this.dir,{recursive:true,mode:0o700});this.db=new DatabaseSync(join(this.dir,'studio.sqlite'));
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS artists(id INTEGER PRIMARY KEY,name TEXT NOT NULL UNIQUE COLLATE NOCASE);
 CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY,artist INTEGER REFERENCES artists(id),name TEXT NOT NULL,type TEXT CHECK(type IN ('Álbum','EP','Sencillo')),auto_master INTEGER NOT NULL,UNIQUE(artist,name,type));
 CREATE TABLE IF NOT EXISTS tracks(id INTEGER PRIMARY KEY,project INTEGER REFERENCES projects(id),title TEXT NOT NULL,prompt TEXT NOT NULL,status TEXT DEFAULT 'draft',expected INTEGER DEFAULT 2,selected INTEGER,master TEXT,error TEXT,UNIQUE(project,title));
 CREATE TABLE IF NOT EXISTS versions(id INTEGER PRIMARY KEY,track INTEGER REFERENCES tracks(id),external TEXT NOT NULL,status TEXT NOT NULL,path TEXT,seconds REAL,bytes INTEGER,UNIQUE(track,external));
 CREATE TABLE IF NOT EXISTS playlists(id INTEGER PRIMARY KEY,project INTEGER UNIQUE REFERENCES projects(id),name TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS playlist_tracks(playlist INTEGER REFERENCES playlists(id),track INTEGER REFERENCES tracks(id),position INTEGER,PRIMARY KEY(playlist,track));
 CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY,track INTEGER UNIQUE REFERENCES tracks(id),state TEXT NOT NULL,updated INTEGER NOT NULL,attempt INTEGER DEFAULT 0,error TEXT);
 CREATE TABLE IF NOT EXISTS releases(id INTEGER PRIMARY KEY,project INTEGER UNIQUE REFERENCES projects(id),state TEXT NOT NULL DEFAULT 'draft');`);
 }
 tx(fn){this.db.exec('BEGIN IMMEDIATE');try{const r=fn();this.db.exec('COMMIT');return r}catch(e){this.db.exec('ROLLBACK');throw e}}
 importCatalog(lines,{autoMaster=true,playlist=true}={}){
  const records=lines.trim().split(/\r?\n/).filter(x=>x.trim()).map(l=>{const a=l.split('|').map(x=>x.trim());if(a.length!==5||!['Álbum','EP','Sencillo'].includes(a[2])||!a[4]||a[4].length>5000)throw Error('Formato: Artista | Proyecto | Tipo | Canción | Prompt');return [...a.slice(0,4).map(clean),a[4]]});
  if(!records.length||records.length>100)throw Error('Importación de 1 a 100 canciones');
  return this.tx(()=>records.map(([artist,project,type,title,prompt])=>{
   this.db.prepare('INSERT OR IGNORE INTO artists(name) VALUES(?)').run(artist);
   const a=this.db.prepare('SELECT id FROM artists WHERE name=? COLLATE NOCASE').get(artist).id;
   this.db.prepare('INSERT OR IGNORE INTO projects(artist,name,type,auto_master) VALUES(?,?,?,?)').run(a,project,type,+!!autoMaster);
   const p=this.db.prepare('SELECT id FROM projects WHERE artist=? AND name=? AND type=?').get(a,project,type).id;
   this.db.prepare('INSERT OR IGNORE INTO tracks(project,title,prompt) VALUES(?,?,?)').run(p,title,prompt);
   const t=this.db.prepare('SELECT id FROM tracks WHERE project=? AND title=?').get(p,title).id;
   if(playlist){this.db.prepare('INSERT OR IGNORE INTO playlists(project,name) VALUES(?,?)').run(p,project);const pl=this.db.prepare('SELECT id FROM playlists WHERE project=?').get(p).id;this.db.prepare('INSERT OR IGNORE INTO playlist_tracks SELECT ?,?,COALESCE(MAX(position),0)+1 FROM playlist_tracks WHERE playlist=?').run(pl,t,pl)}
   return t;
  }));
 }
 list(){return this.db.prepare('SELECT t.*,p.name project_name,p.type,a.name artist,v.seconds,v.bytes FROM tracks t JOIN projects p ON p.id=t.project JOIN artists a ON a.id=p.artist LEFT JOIN versions v ON v.id=t.selected ORDER BY t.id').all()}
 playlists(){return this.db.prepare('SELECT p.name,pt.position,t.id,t.title,t.status FROM playlists p JOIN playlist_tracks pt ON pt.playlist=p.id JOIN tracks t ON t.id=pt.track ORDER BY p.id,pt.position').all()}
 queue(id){return this.tx(()=>{const t=this.db.prepare('SELECT status FROM tracks WHERE id=?').get(id);if(!t||t.status!=='draft')throw Error('Solo borradores');this.db.prepare("UPDATE tracks SET status='awaiting_authorized_provider' WHERE id=?").run(id);this.db.prepare("INSERT INTO jobs(track,state,updated) VALUES(?,'awaiting_authorized_provider',?)").run(id,Date.now());return {id,mode:'manual_authorized_handoff',externalCalls:0}})}
 // Provider handoff: only a previously authorized download may be imported; no Suno calls here.
 ingest(id,external,buffer){
  clean(external);if(!Buffer.isBuffer(buffer)||buffer.length>MAX_BYTES||!buffer.length)throw Error('Audio inválido o demasiado grande');
  const t=this.db.prepare('SELECT status FROM tracks WHERE id=?').get(id);if(!t||!['awaiting_authorized_provider','receiving'].includes(t.status))throw Error('Pista no admite versiones');
  const existing=this.db.prepare('SELECT * FROM versions WHERE track=? AND external=?').get(id,external);if(existing)return existing;
  const prior=this.db.prepare('SELECT * FROM versions WHERE track=?').all(id);const hash=createHash('sha256').update(buffer).digest('hex');if(prior.some(v=>createHash('sha256').update(readFileSync(v.path)).digest('hex')===hash))throw Error('La misma versión de audio ya fue importada');if(prior.length>=2)throw Error('Ya existen dos versiones');
  const file=join(this.dir,randomUUID()+'.source');writeFileSync(file,buffer,{mode:0o600});
  try { const info=JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','a:0','-show_entries','stream=codec_type:format=duration','-of','json',file],{timeout:30000}).toString());
  const seconds=Number(info.format?.duration);if(!info.streams?.length||!Number.isFinite(seconds)||seconds<=0||seconds>600)throw Error('Audio no válido');
  // Decode entire file to reject obvious corruption/truncation (provider completion remains a separate prerequisite).
  execFileSync('ffmpeg',['-nostdin','-v','error','-xerror','-i',file,'-map','0:a:0','-f','null','-'],{timeout:90000});
  return this.tx(()=>{const current=this.db.prepare('SELECT status FROM tracks WHERE id=?').get(id);if(!['awaiting_authorized_provider','receiving'].includes(current.status)||this.db.prepare('SELECT COUNT(*) n FROM versions WHERE track=?').get(id).n>=2)throw Error('Pista cerrada o llena');this.db.prepare("INSERT INTO versions(track,external,status,path,seconds,bytes) VALUES(?,?,'complete',?,?,?)").run(id,external,file,seconds,statSync(file).size);this.db.prepare("UPDATE tracks SET status='receiving' WHERE id=?").run(id);return this.db.prepare('SELECT * FROM versions WHERE track=? AND external=?').get(id,external)}); } catch(e) { rmSync(file,{force:true});throw e }
 }
 seal(id){
  return this.tx(()=>{const t=this.db.prepare('SELECT t.*,p.auto_master FROM tracks t JOIN projects p ON p.id=t.project WHERE t.id=?').get(id);if(!t||t.status!=='receiving')throw Error('No hay versiones pendientes');const all=this.db.prepare("SELECT * FROM versions WHERE track=? AND status='complete'").all(id);if(all.length!==t.expected)throw Error('Se requieren las dos versiones finales');
   const best=all.filter(v=>v.seconds>=MIN&&v.seconds<=MAX).sort((a,b)=>a.seconds-b.seconds||a.bytes-b.bytes||a.id-b.id)[0];
   const state=best?(t.auto_master?'master_pending':'selected'):'review_duration';
   this.db.prepare('UPDATE tracks SET selected=?,status=? WHERE id=?').run(best?.id??null,state,id);this.db.prepare('UPDATE jobs SET state=?,updated=? WHERE track=?').run(state,Date.now(),id);return {state,selected:best?.id??null};
  });
 }
 async workOnce(){
  const job=this.tx(()=>{const j=this.db.prepare("SELECT j.*,v.path FROM jobs j JOIN tracks t ON t.id=j.track JOIN versions v ON v.id=t.selected WHERE j.state='master_pending' ORDER BY j.id LIMIT 1").get();if(!j)return null;this.db.prepare("UPDATE jobs SET state='mastering',attempt=attempt+1,updated=? WHERE id=?").run(Date.now(),j.id);this.db.prepare("UPDATE tracks SET status='mastering' WHERE id=?").run(j.track);return j});
  if(!job)return null;
  try{const {output}=await masterAudioBuffer(readFileSync(job.path),{preset:'streaming_ready'});const file=join(this.dir,'master-'+job.track+'.mp3');writeFileSync(file+'.tmp',output,{mode:0o600});renameSync(file+'.tmp',file);
   this.tx(()=>{this.db.prepare("UPDATE tracks SET master=?,status='mastered',error=NULL WHERE id=?").run(file,job.track);this.db.prepare("UPDATE jobs SET state='mastered',updated=? WHERE id=?").run(Date.now(),job.id)});return job.track;
  }catch(e){this.tx(()=>{this.db.prepare("UPDATE jobs SET state='master_error',error=?,updated=? WHERE id=?").run(String(e.message).slice(0,300),Date.now(),job.id);this.db.prepare("UPDATE tracks SET status='master_error' WHERE id=?").run(job.track)});throw e}
 }
 // Only called with the previous worker stopped; no external generation retries.
 recover(){this.tx(()=>{this.db.exec("UPDATE tracks SET status='master_pending' WHERE status='mastering'; UPDATE jobs SET state='master_pending' WHERE state='mastering'")})}
 master(id){this.tx(()=>{const t=this.db.prepare('SELECT status FROM tracks WHERE id=?').get(id);if(!t||!['selected','master_error'].includes(t.status))throw Error('Audio no listo');this.db.prepare("UPDATE tracks SET status='master_pending' WHERE id=?").run(id);this.db.prepare("UPDATE jobs SET state='master_pending',updated=?,error=NULL WHERE track=?").run(Date.now(),id)})}
 export({artist,project,type}={}){
  const rows=this.list().filter(t=>(!artist||t.artist===artist)&&(!project||t.project===Number(project))&&(!type||t.type===type));
  if(!rows.length||rows.some(t=>t.status!=='mastered'||!t.master||!existsSync(t.master)))throw Error('El filtro contiene pistas sin master final');
  if(rows.length>30||rows.reduce((n,t)=>n+statSync(t.master).size,0)>150*1024*1024)throw Error('Exportar en paquetes más pequeños');
  const used=new Set();return buildZip(rows.map(t=>{let name=safe(t.project_name)+' - '+safe(t.artist)+'/'+safe(t.title)+'.mp3';if(used.has(name.toLowerCase()))name=name.replace(/\.mp3$/,' '+t.id+'.mp3');used.add(name.toLowerCase());return {name,data:readFileSync(t.master)}}));
 }
 release(project){return this.tx(()=>{const rows=this.list().filter(t=>t.project===project);if(!rows.length||rows.some(t=>t.status!=='mastered'))throw Error('Masters incompletos');this.db.prepare("INSERT OR IGNORE INTO releases(project,state) VALUES(?,'needs_metadata_and_approval')").run(project);return {state:'needs_metadata_and_approval',published:false}})}
 backup(file){this.db.prepare('VACUUM INTO ?').run(file)}
 close(){this.db.close()}
}
