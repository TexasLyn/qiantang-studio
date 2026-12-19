const {chromium}=require('playwright'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const {spawn}=require('node:child_process')
const {randomBytes}=require('node:crypto')
const root=path.resolve(__dirname,'../..')
process.chdir(root)
fs.mkdirSync('output/playwright',{recursive:true})
const html=process.env.QTH_SAMPLE||'',folder=html.replace(/\.html?$/i,'_files'),qthPdf=process.env.QTH_PDF||''
const pass=randomBytes(24).toString('hex')
async function run(fn,unthemed=false,provider={},keep=false){
 const temp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'studio-check-'))
 const pdf=qthPdf?path.resolve(qthPdf):path.join(temp,'synthetic.pdf')
 if(!qthPdf)require('./sample.cjs').generatePdf(pdf)
 const server=spawn(process.execPath,['官网/server.js'],{
   env:{...provider,PORT:'0',QTH_DATA:temp,ADMIN_PASSWORD:pass},stdio:['ignore','pipe','inherit']
 })
 try{
 const addr=await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('启动超时')),8000)
   server.stdout.on('data',buf=>{
     const match=String(buf).match(/http:\/\/127\.0\.0\.1:\d+/)
     if(match){clearTimeout(timer);resolve(match[0])}
   })
 })
 const b=await chromium.launch({channel:'chrome'})
 const ctx=await b.newContext({viewport:{width:1440,height:920},permissions:['clipboard-read','clipboard-write']})
 const p=await ctx.newPage()
 const errors=[]
 p.setDefaultTimeout(13000)
 p.on('pageerror',e=>{console.log(e.message,e.stack?.slice(0,240)); errors.push(e.message)})
 p.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,140))})
 await ctx.route('**/*',route=>route.request().url().startsWith(addr)||route.request().url().startsWith('blob:')?route.continue():route.abort())
 if(unthemed)for(const f of ['app.js','style.css'])await p.route('**/admin/'+f,r=>r.fulfill({body:'',contentType:f.endsWith('js')?'text/javascript':'text/css'}))
 const shot=async name=>p.screenshot({path:'output/playwright/'+name+'.png'})
 try{
 await p.goto(addr+'/admin')
 assert.equal(p.url(),addr+'/login')
 await p.fill('[type=password]',pass)
 await p.click('button')
 await p.waitForURL('**/admin')
 await p.waitForLoadState('networkidle')
 await fn({p,ctx,temp,html,folder,pdf,assert,fs,addr,shot,errors})
 assert.deepEqual(errors,[])
 }catch(e){await shot('err');console.log((await p.locator('body').innerText()).slice(-520));throw e}
 finally{await b.close()}
 }finally{
   if(server.exitCode===null)await new Promise(done=>{server.once('exit',done);server.kill()})
   if(keep)console.log('Isolated test data',temp)
   else fs.rmSync(temp,{recursive:true,force:true})
 }
}
module.exports=run
