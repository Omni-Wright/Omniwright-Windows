import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
const live=process.argv[2];
const origin=live||'http://localhost:9444';
const browser=await chromium.launch();
try{
 for(const [width,colorScheme] of [[1440,'light'],[375,'dark']]){
 const page=await browser.newPage({viewport:{width,height:900},colorScheme});
 const errors=[];
 page.on('requestfailed',r=>console.error('Failed request',r.url(),r.failure()?.errorText));
 page.on("pageerror",error=>errors.push(error.message));
 if(!live)await page.route('**/*',async route=>{
 const url=new URL(route.request().url());
 if(url.host==='omniwright.in'){
 const id=url.pathname.split('/').at(-1).split('.')[0];
 const path='artifacts/release-audit/'+id+'-release.json';
 const history=existsSync(path)?[{...JSON.parse(readFileSync(path)),url:'/modules/downloads/'+id+'/1.0.0/test.zip',architecture:'any',signing:'unsigned'}]:[];
 return route.fulfill({json:{history,product:id},headers:{'Access-Control-Allow-Origin':'*'}});
 }
 const file=resolve('artifacts/pages','.'+(url.pathname==='/'?'/index.html':url.pathname));
 assert(file.startsWith(resolve('artifacts/pages')+'/'.replace('/',process.platform==='win32'?'\\':'/')));
 return route.fulfill({path:existsSync(file)?file:file+'.html'});
 });
 const pages=new Set(['/']);
 for(const path of pages){
 let resp;
 for(let attempt=1;attempt<=3;attempt++){
   try{resp=await page.goto(origin+path,{waitUntil:'load',timeout:18000});if(resp.status()<500)break}
   catch(error){if(attempt===3)throw error}
 }
 assert.equal(resp.status(),200,path);
 await page.waitForFunction(()=>![...document.querySelectorAll('[data-release]')].some(node=>node.textContent.includes('Checking releases')));
 assert.equal(await page.locator('h1').count(),1);
 const layout=await page.evaluate(()=>({width:document.documentElement.scrollWidth,inner:innerWidth,css:document.styleSheets.length}));
 assert(layout.width<=layout.inner,path+JSON.stringify(layout));
 assert.equal(await page.locator('body').innerText().then(t=>t.includes('Could not check')),false,path);
 if(path==='/'){
 await page.screenshot({path:'artifacts/site-'+width+'.png'});
 await page.getByRole('button',{name:'Code'}).click();
 assert.equal(await page.locator('#preview').getAttribute('src'),'/desktop/code.png');
 await page.locator('#theme').click();
 assert.notEqual(await page.locator('html').getAttribute('data-theme'),colorScheme);
 await page.locator('#theme').click();
 }
 if(path==='/desktop/downloads')assert.equal(await page.locator('a[href*="/downloads/sdk/"]').count(),1);
 for(const href of await page.locator('a[href]').evaluateAll(links=>links.map(a=>a.getAttribute('href')))){
 if(/^\/desktop\/[a-z]+$/.test(href))pages.add(href);
 }
 }
 assert(pages.size>=14);
 assert.deepEqual(errors,[]);
 console.log('PASS',origin,width,colorScheme,pages.size,'pages');
 await page.close();
 }
}finally{await browser.close()}
