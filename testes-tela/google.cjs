const {chromium,devices}=require('playwright');const {spawn}=require('child_process');const assert=require('assert');const OUT=require('fs').mkdtempSync(require('path').join(require('os').tmpdir(),'ub-telas-'));
(async()=>{const k=spawn('node',[__dirname+'/google-servidor.cjs']);const port=await new Promise(r=>k.stdout.on('data',d=>{const m=String(d).match(/PORT (\d+)/);if(m)r(m[1])}));const B='http://127.0.0.1:'+port;
const b=await chromium.launch();const c=await b.newContext({...devices['Pixel 7'],locale:'pt-BR',serviceWorkers:'block'});const p=await c.newPage();p.setDefaultTimeout(9000);const errs=[];let bad=0;p.on('pageerror',e=>errs.push(e.message));
try{const s=await c.request.get(B+'/api/auth/google/start',{maxRedirects:0});const u=new URL(s.headers().location);const back=new URL(u.searchParams.get('redirect_uri'));
await p.goto(`${B}${back.pathname}?code=abc&state=${u.searchParams.get('state')}`);
await p.waitForSelector('#profNewPwd:visible');assert.match(await p.textContent('#profCodeFreshValue'),/UB-\d{6}/);assert.equal(await p.inputValue('#profName'),'Ana Google');global.UB=(await p.textContent('#profCodeFreshValue')).trim();console.log('ok google abre o passo final com código e senha a criar');
await p.screenshot({path:OUT+'/g1.png',fullPage:false});
await p.fill('#profShopName','Barba Ana');await p.click('#btnProfReviewNext');assert.match(await p.textContent('#profErrorBox'),/senha/);
await p.fill('#profNewPwd','Ana2027!');await p.click('#btnProfReviewNext');assert.match(await p.textContent('#profErrorBox'),/telefone/);
await p.fill('#profPhone','32988887777');await p.screenshot({path:OUT+'/g2.png'});await p.click('#btnProfReviewNext');await p.waitForSelector('#profileModal',{state:'hidden'});console.log('ok finalizou');
await p.reload();await p.waitForSelector('#appView:visible');console.log('ok continua dentro depois de recarregar');
const r=await (await fetch(B+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'novo.google@exemplo.test',password:'Ana2027!',access_code:global.UB,code:global.UB,shop_code:global.UB})})).json();assert.ok(r.ok,JSON.stringify(r));console.log('ok entra com e-mail e senha');

const ub=await p.evaluate(async()=>(await (await fetch('/api/auth/me')).json()).user?.shop_access_code)||global.UB;
const ir=async(x)=>{const s=await x.request.get(B+'/api/auth/google/start',{maxRedirects:0});const u=new URL(s.headers().location);const q=await x.newPage();q.setDefaultTimeout(9000);q.on('pageerror',e=>errs.push(e.message));await q.goto(`${B}/api/auth/google/callback?code=abc&state=${u.searchParams.get('state')}`);return q};
const c2=await b.newContext({...devices['Pixel 7'],serviceWorkers:'block'});let q=await ir(c2);await q.waitForSelector('#googleCodeForm:visible');await q.screenshot({path:OUT+'/g3.png'});await q.fill('#googleCode','UB-000000');await q.click('#btnGoogleCode');await q.waitForSelector('#googleCodeErr:visible');assert.match(await q.textContent('#googleCodeErr'),/incorreto/);assert.ok(!(await q.isVisible('#appView')));
await q.fill('#googleCode',ub.toLowerCase());await q.click('#btnGoogleCode');await q.waitForSelector('#appView:visible');console.log('ok google em aparelho novo pede o codigo');
await c2.clearCookies({name:'ub_session'});q=await ir(c2);await q.waitForSelector('#appView:visible');console.log('ok no mesmo aparelho entra direto');
const c3=await b.newContext({serviceWorkers:'block'});q=await ir(c3);await q.waitForSelector('#googleCodeForm:visible');for(let i=0;i<5;i++){await c3.request.post(B+'/api/auth/google-code',{data:{code:'1'}})}const z=await c3.request.post(B+'/api/auth/google-code',{data:{code:ub}});assert.ok([410,429].includes(z.status()));console.log('ok cinco erros bloqueiam');
q=await c3.newPage();await q.goto(B+'/?twa=1&oauth_err=token');await q.waitForSelector('#loginErrorBox:visible');console.log('ok erro do google explicado');
}catch(e){bad++;console.log('ERRO',e.message);await p.screenshot({path:OUT+'/gerr.png'})}
console.log('erros de tela',errs);await b.close();k.kill();process.exit(bad||errs.length?1:0)})().catch(e=>{console.error(e);process.exit(1)})
