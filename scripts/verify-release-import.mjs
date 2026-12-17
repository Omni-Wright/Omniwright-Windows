import {readFileSync,writeFileSync,mkdtempSync} from "node:fs";
import {join,basename} from "node:path";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {unpack} from "./fetch-modules.mjs";
import {catalogCheck,products,releaseRecord} from "./publish-modules.mjs";

const dir="artifacts/release-audit";
const pins=JSON.parse(readFileSync("repositories.lock.json","utf8"));
const inventory=JSON.parse(readFileSync("artifacts/bucket-audit.json","utf8").replace(/^\uFEFF/,""));
const digest=b=>createHash("sha256").update(b).digest("hex");
const root=mkdtempSync(join(dir,"unpacked-"));
for(const id of ["image","uiux","code","video"]){
 const load=name=>readFileSync(join(dir,id+"-"+basename(name)));
 const m=JSON.parse(load("build.json"));
 assert.equal(m.schema,1);
 assert.equal(m.sha,pins[id]);
 assert.equal(m.repository,"Omni-Wright/"+products[id]);
 assert.equal(m.module,id);
 assert.equal(m.target,"portable");
 assert.match(m.runId,/^[1-9]\d*$/);
 assert.match(m.runAttempt,/^[1-9]\d*$/);
 const c=JSON.parse(load("catalog.json"));
 assert.equal(catalogCheck(c,id,m.ref,m.target),m.version);
 assert.equal(c.build,m.harness);
 assert.deepEqual(m.files.map(f=>f.path),["catalog.json","packs/"+c.modules[0].archive]);
 const prefix=["builds","portable",products[id],m.version,m.sha,m.runId+"-"+m.runAttempt,""].join("/");
 const checks=[];
 for(const name of [...m.files.map(f=>f.path),"build.json","SHA256SUMS.txt"]){
  const bytes=load(name),hash=digest(bytes);
  const obj=inventory.find(row=>row.key===prefix+name);
  assert.equal(obj.custom_metadata.sha256,hash);
  assert.equal(obj.size,bytes.length);
  if(name==="SHA256SUMS.txt")assert.equal(bytes.toString(),checks.join("\n")+"\n");
  else checks.push(hash+"  "+name);
  const file=m.files.find(f=>f.path===name);
  if(file){assert.equal(file.bytes,bytes.length);assert.equal(file.sha256,hash)}
 }
 unpack(c.modules[0],load(c.modules[0].archive),root);
 const record=releaseRecord(m);
 assert.equal(record.sha256,c.modules[0].sha256);
 writeFileSync(join(dir,id+"-release.json"),JSON.stringify(record)+"\n");
 console.log(id,record.version,record.sha256,record.bytes);
}
