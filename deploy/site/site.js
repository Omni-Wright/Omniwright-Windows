const root=document.documentElement;
root.dataset.theme=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';
try{root.dataset.theme=localStorage.getItem('theme')||root.dataset.theme}catch{}
document.querySelector('#theme').onclick=()=>{
 root.dataset.theme=root.dataset.theme==='dark'?'light':'dark';
 try{localStorage.setItem('theme',root.dataset.theme)}catch{}
};
for(const a of document.querySelectorAll('nav a'))if(a.pathname===location.pathname)a.setAttribute('aria-current','page');
const buttons=document.querySelectorAll('[data-preview]');
for(const button of buttons)button.onclick=()=>{
 for(const b of buttons)b.setAttribute('aria-pressed',String(b===button));
 const preview=document.querySelector('#preview');
 preview.src='/desktop/'+button.dataset.preview+'.png';
 preview.alt=button.textContent+' editing workspace';
};
const platform=/Windows/i.test(navigator.userAgent)?'windows':/Linux/i.test(navigator.userAgent)&&!/Android/i.test(navigator.userAgent)?'linux':'';
const selected=platform&&document.getElementById(platform);
if(selected){
 selected.classList.add('recommended');
 document.querySelector('#recommend').textContent='Suggested for this device — '+(platform==='windows'?'Windows':'Ubuntu, if your Linux distribution is compatible')+'. Check your system architecture first.';
}
function add(parent,tag,text){
 const el=document.createElement(tag);el.textContent=text;parent.append(el);return el;
}
async function show(node){
 const id=node.dataset.release;
 try{
 const response=await fetch('https://omniwright.in/modules/registry/'+id+'.json',{credentials:'omit',redirect:'error'});
 if(!response.ok)throw Error();
 const {history,product}=await response.json();
 if(product!==id||!Array.isArray(history))throw Error();
 node.replaceChildren();
 if(!history.length){node.textContent='No verified release is available yet.';return}
 for(const [index,item] of history.entries()){
 if(item.product!==id||!item.url.startsWith('/modules/downloads/'+id+'/')||!/^[/A-Za-z0-9.-]+$/.test(item.url)||!/^[0-9a-f]{64}$/.test(item.sha256))throw Error();
 const box=index?add(node,'details',''):node;
 if(index)add(box,'summary','Previous version '+item.version);
 const a=add(box,'a','Download '+item.url.split('/').at(-1));
 a.href='https://omniwright.in'+item.url;
 add(box,'p',[item.date.slice(0,10),item.architecture==='any'?'Portable':'x64',item.bytes.toLocaleString()+' bytes',item.signing].join(' · '));
 add(box,'code','SHA-256 '+item.sha256);
 if(location.pathname.endsWith('/releases'))add(box,'p',item.notes.split('\n').slice(1).join(' ').replace(/^\s*- /,'').trim()||item.notes);
 }
 }catch{node.textContent='Could not check releases. Refresh to try again.'}
}
document.querySelectorAll('[data-release]').forEach(show);
