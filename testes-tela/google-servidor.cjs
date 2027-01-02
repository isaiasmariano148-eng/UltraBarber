const fs=require('fs'),os=require('os'),path=require('path');process.chdir(path.join(__dirname,'..'));
process.env.UB_DB_PATH=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'ub-gn-')),'x.sqlite');
Object.assign(process.env,{UB_SMTP_USER:'a@exemplo.test',UB_SMTP_PASS:'x',UB_SMTP_HOST:'127.0.0.1',UB_SMTP_PORT:'9',UB_VAULT_SECRET:'',RESEND_API_KEY:'',VERCEL:'',GOOGLE_CLIENT_ID:'id',GOOGLE_CLIENT_SECRET:'sec',UB_CLOUD_URL:'http://127.0.0.1:9'});
globalThis.fetch=async()=>new Response(JSON.stringify({access_token:'t',email:'novo.google@exemplo.test',email_verified:true,name:'Ana Google',sub:'7'}),{status:200,headers:{'content-type':'application/json'}});
const {server}=require('../server.cjs');server.listen(0,'127.0.0.1',()=>console.log('PORT '+server.address().port));
