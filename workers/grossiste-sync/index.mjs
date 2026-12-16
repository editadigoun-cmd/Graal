const PORTAL="https://fournisseur-benin.ubipharm.com";
const PROMO_PORTAL="https://service16co.eurapharma.com/cgiphl/pw_call.pgm?PGMA=VID020";
// Keep authenticated supplier extraction and Provisit preview staging deployed together.
const LIMIT={launch:20000,navigation:45000,diagnostics:15000,close:5000};
function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store",...CORS}})}
function authorized(r,e){return Boolean(e.SYNC_TOKEN&&r.headers.get("authorization")===`Bearer ${e.SYNC_TOKEN}`)}
async function launchBrowserWithRetry(launch,binding,stage){
 let lastError;
 for(let attempt=0;attempt<4;attempt++){
  try{return await timed(launch(binding),LIMIT.launch,stage)}catch(error){
   lastError=error;
   const rateLimited=String(error).includes("429")||String(error).toLowerCase().includes("rate limit");
   if(!rateLimited||attempt===3)throw error;
   await new Promise(resolve=>setTimeout(resolve,[5000,15000,30000][attempt]));
  }
 }
 throw lastError;
}
function timed(p,ms,stage){let t;return Promise.race([p,new Promise((_,reject)=>t=setTimeout(()=>reject(Object.assign(new Error(`Timeout at ${stage} (${ms}ms)`),{code:`${stage}_timeout` })),ms))]).finally(()=>clearTimeout(t))}
async function diagnostics(page){return page.evaluate(()=>{const v=e=>!!(e.offsetWidth||e.offsetHeight||e.getClientRects().length);const path=h=>{try{let u=new URL(h,location.href);return u.origin===location.origin?u.pathname:null}catch{return null}};
const headings=[...document.querySelectorAll("h1,h2,h3,h4")].filter(v).map(e=>(e.innerText||"").trim()).filter(Boolean).slice(0,30);
const links=[...document.querySelectorAll("a")].filter(v).slice(0,100).map(a=>({text:(a.innerText||a.textContent||"").trim().slice(0,100),path:path(a.href),href:a.href})).filter(a=>a.text&&a.path);
const tables=[...document.querySelectorAll("table")].filter(v).map((t,i)=>({index:i+1,headers:[...t.querySelectorAll("thead th,thead td,tr:first-child th,tr:first-child td")].map(e=>(e.innerText||e.textContent||"").trim()).filter(Boolean).slice(0,30),rowCount:Math.max(0,t.querySelectorAll("tbody tr").length||t.querySelectorAll("tr").length-1)})).slice(0,20);
const inputs=[...document.querySelectorAll("input,select,textarea")].filter(v).map(e=>({type:e.type||e.tagName.toLowerCase(),name:e.name||"",id:e.id||"",placeholder:e.placeholder||"",label:e.labels?.[0]?.innerText?.trim()||"",readOnly:!!e.readOnly})).slice(0,30);
const forms=[...document.querySelectorAll("form")].filter(v).map(f=>({actionPath:path(f.action),method:(f.method||"get").toUpperCase(),onsubmit:f.getAttribute("onsubmit")||"",fields:[...f.querySelectorAll("input,select,textarea")].map(e=>({name:e.name||"",id:e.id||"",type:e.type||e.tagName.toLowerCase(),valueLength:(e.value||"").length}))})).slice(0,10);
const buttons=[...document.querySelectorAll("form button,form input[type=button],form input[type=submit]")].filter(v).map((b,i)=>({index:i,type:b.type||"",text:(b.innerText||b.textContent||"").trim().slice(0,100),value:b.value||"",name:b.name||"",id:b.id||"",onclick:b.getAttribute("onclick")||"",disabled:!!b.disabled})).slice(0,15);
const bodyText=(document.body?.innerText||"").trim();const txt=bodyText.toLowerCase();return{title:document.title,url:location.href,headings,links,tables,inputs,forms,buttons,bodyTextExcerpt:bodyText.slice(0,2200),loginVisible:[...document.querySelectorAll('input[type="password"]')].some(v),verificationRequired:/captcha|code de vérification|verification code|otp|authentification à deux facteurs|two.factor/.test(txt),pageTextSignals:["vente","statistique","laboratoire","produit","commande","facture","export","rapport","historique","dashboard"].filter(w=>txt.includes(w))}})}
async function extractPage(page){return page.evaluate(()=>{const visible=e=>!!(e.offsetWidth||e.offsetHeight||e.getClientRects().length);const tables=[...document.querySelectorAll("table")].filter(visible).map((t,index)=>{const rows=[...t.querySelectorAll("tr")].filter(visible).map(tr=>[...tr.querySelectorAll("th,td")].map(td=>(td.innerText||td.textContent||"").trim().replace(/\s+/g," ").slice(0,500))).filter(r=>r.length);return{index:index+1,headers:rows[0]||[],rows:rows.slice(1,501),truncated:rows.length>501}}).filter(t=>t.rows.length);
const text=(document.body?.innerText||"").trim().slice(0,12000);
const links=[...document.querySelectorAll("a")].filter(visible).map(a=>({text:(a.innerText||a.textContent||"").trim().slice(0,120),url:a.href})).filter(a=>a.text&&/^https?:/.test(a.url)).slice(0,100);
const downloads=[...document.querySelectorAll("a[href],button")].filter(visible).map(e=>({label:(e.innerText||e.textContent||"").trim().slice(0,120),url:e.href||"",download:e.getAttribute("download")||"",type:e.getAttribute("type")||""})).filter(x=>/pdf|csv|excel|export|télécharg|download|rapport/i.test(x.label+" "+x.url+" "+x.download)).slice(0,50);
const formFields=[...document.querySelectorAll('input[id^="f5_"],input[id^="f3_"],input[id^="f4_"]')].map(e=>({id:e.id,type:e.type||"",value:String(e.value||"").slice(0,300)}));return{url:location.href,title:document.title,text,tables,links,downloadCandidates:downloads,formFields}})}
async function inspectPromoScripts(){
 const base=new URL(PROMO_PORTAL);
 const paths=["/phl/js/pw_login.js?1695466690","/phl/js/pw_base.js?1695466690","/phl/js/pw_webFX3.js?1695466690","/phl/pw_msgEN.js?1695466663"];
 const assets=[];
 for(const path of paths){
  const url=new URL(path,base);
  const response=await fetch(url,{headers:{"accept":"text/javascript,*/*;q=0.8","user-agent":"Mozilla/5.0 ProvisitDataCollector/1.0"}});
  const body=await response.text();
  assets.push({path,status:response.status,contentType:response.headers.get("content-type"),length:body.length,body:body.slice(0,45000)});
 }
 return{provider:"promo",status:"script_probe",assets};
}
export function getPromoLoginFailure(responses){
 for(const response of responses||[]){
  if(!String(response.path||"").toLowerCase().endsWith("/pw_login.pgm"))continue;
  const body=String(response.body||"");
  const lower=body.toLowerCase();
  if(!lower.includes("val=1")&&!lower.includes("error="))continue;
  const code=(body.match(/CPF[0-9]{4}/i)||[])[0]||null;
  const message=(body.match(/texterror="([^"]*)"/i)||[])[1]||(body.match(/error="([^"]*)"/i)||[])[1]||"PROMO rejected the sign-in.";
  return{code,message:message.slice(0,240)};
 }
 return null;
}
async function inspectPromoHttp(){
 const started=Date.now();
 const response=await fetch(PROMO_PORTAL,{redirect:"manual",headers:{"accept":"text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8","user-agent":"Mozilla/5.0 ProvisitDataCollector/1.0"}});
 const html=await response.text();
 const attr=(tag,name)=>{const re=new RegExp(name+"\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))","i");const m=tag.match(re);return m?.[1]??m?.[2]??m?.[3]??""};
 const forms=[...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].slice(0,12).map(m=>{
  const form=m[0],open=form.match(/<form\b[^>]*>/i)?.[0]||"";
  const inputs=[...form.matchAll(/<(?:input|select|textarea|button)\b[^>]*>/gi)].slice(0,80).map(x=>{const t=x[0];return{tag:(t.match(/^<([a-z]+)/i)||[])[1]?.toLowerCase(),name:attr(t,"name"),id:attr(t,"id"),type:attr(t,"type"),value:attr(t,"value"),onclick:attr(t,"onclick")};});
  return{action:attr(open,"action"),method:(attr(open,"method")||"get").toUpperCase(),inputs};
 });
 const title=(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)||[])[1]?.replace(/<[^>]+>/g," ").trim()||"";
 const scripts=[...html.matchAll(/<script\b[^>]*src\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].slice(0,30).map(m=>m[1]||m[2]);
 const cookieHeaders=response.headers.get("set-cookie")||"";
 return{provider:"promo",status:"http_probe",mode:"read-only",httpStatus:response.status,finalUrl:response.url||PROMO_PORTAL,redirectLocation:response.headers.get("location"),contentType:response.headers.get("content-type"),title,forms,scripts,htmlExcerpt:html.slice(0,10000),setCookieNames:[...cookieHeaders.matchAll(/(?:^|,\s*)([^=;,\s]+)=/g)].map(m=>m[1]),elapsedMs:Date.now()-started};
}
function attachPromoNetworkCapture(page){
 const captured=[]; const pending=[];
 page.on("response",response=>{
  const task=(async()=>{
   try{
    const request=response.request();const resourceType=request.resourceType();
    const responseUrl=new URL(response.url());const pageUrl=new URL(page.url());
    if(responseUrl.origin!==pageUrl.origin||!["xhr","fetch"].includes(resourceType)||captured.length>=30)return;
    const headers=response.headers();const contentType=headers["content-type"]||"";
    if(!/json|text\/plain|javascript/i.test(contentType))return;
    const item={path:responseUrl.pathname,method:request.method(),resourceType,status:response.status(),contentType,body:null,bodyTruncated:false};
    try{
     const body=await response.text();
     if(body.length>120000){item.body=body.slice(0,120000);item.bodyTruncated=true}else item.body=body;
    }catch(error){item.bodyReadError=String(error).slice(0,120)}
    captured.push(item);
   }catch{}
  })();pending.push(task);
 });
 return async()=>{await Promise.allSettled(pending);return captured.slice(0,30)};
}
async function promoLogin(page,env,getNetworkResponses=async()=>[]){
 const inspect=()=>timed(diagnostics(page),LIMIT.diagnostics,"promo_login_diagnostics");
 const submit=async(stage)=>{
  const buttons=page.locator('input[type="button"]:visible,button:visible,input[type="submit"]:visible');
  const count=await timed(buttons.count(),8000,stage+"_buttons");
  for(let i=0;i<count;i++){
   const button=buttons.nth(i);
   const meta=await button.evaluate(e=>({value:e.value||"",text:(e.innerText||e.textContent||"").trim(),onclick:e.getAttribute("onclick")||""}));
   const label=(meta.value+" "+meta.text).toLowerCase();
   if(meta.onclick.toLowerCase().includes("valid(")||/entrée|entree|enter|ok|valider|continuer|submit|connexion/.test(label)){
    await timed(button.click({timeout:10000}),12000,stage+"_click");
    return true;
   }
  }
  return false;
 };
 const findField=field=>{
  if(field.id)return page.locator('[id="'+field.id.replace(/"/g,'\\"')+'"]:visible').first();
  if(field.name)return page.locator('input[name="'+field.name.replace(/"/g,'\\"')+'"]:visible').first();
  return page.locator('input[type="'+field.type+'"]:visible').first();
 };
 if(!env.PROMO_USERNAME||!env.PROMO_PASSWORD||!env.PROMO_SECOND_PASSWORD)
  return{ok:false,reason:"promo_credentials_incomplete",diagnostics:await inspect()};
 const user=page.locator('input[name="name1"]:visible').first();
 const firstPassword=page.locator('input[name="name2"]:visible').first();
 if(!(await timed(user.count(),8000,"promo_user_field"))||!(await timed(firstPassword.count(),8000,"promo_first_password_field")))
  return{ok:false,reason:"promo_first_login_fields_not_found",diagnostics:await inspect()};
 await timed(user.fill(env.PROMO_USERNAME),10000,"promo_username_fill");
 await timed(firstPassword.fill(env.PROMO_PASSWORD),10000,"promo_password_fill");
 if(!(await submit("promo_first_login")))
  return{ok:false,reason:"promo_first_login_button_not_found",diagnostics:await inspect()};
 try{await timed(page.waitForLoadState("domcontentloaded",{timeout:18000}),19000,"promo_first_login_navigation")}catch{}
 await timed(page.waitForTimeout(1500),3000,"promo_first_login_wait");
 const afterFirst=await inspect();
 if(afterFirst.verificationRequired)
  return{ok:false,reason:"verification_required_after_first_login",diagnostics:afterFirst};
 const firstFailure=getPromoLoginFailure(await getNetworkResponses());
 if(firstFailure)
  return{ok:false,reason:"promo_first_login_rejected",portalError:firstFailure,diagnostics:afterFirst};
 const visibleInputs=afterFirst.inputs||[];
 const usernameStillVisible=visibleInputs.some(field=>field.name==="name1"&&field.type==="text");
 const secondGate=visibleInputs.find(field=>{
  const hint=[field.name,field.id,field.placeholder,field.label].join(" ").toLowerCase();
  return field.type==="password"||/code|password|mot de passe|passe/.test(hint);
 });
 const protectedSignals=(d)=>(d.pageTextSignals||[]).length>0||(d.links||[]).length>0||(d.tables||[]).some(table=>table.rowCount>0);
 if(usernameStillVisible)
  return{ok:false,reason:"promo_first_login_not_completed",diagnostics:afterFirst};
 if(secondGate){
  const secondField=findField(secondGate);
  if(!(await timed(secondField.count(),8000,"promo_second_password_count")))
   return{ok:false,reason:"promo_second_password_field_not_found",diagnostics:afterFirst};
  await timed(secondField.fill(env.PROMO_SECOND_PASSWORD),10000,"promo_second_password_fill");
  if(!(await submit("promo_second_login")))
   return{ok:false,reason:"promo_second_login_button_not_found",diagnostics:await inspect()};
  try{await timed(page.waitForLoadState("domcontentloaded",{timeout:18000}),19000,"promo_second_login_navigation")}catch{}
  await timed(page.waitForTimeout(1800),3500,"promo_second_login_wait");
  const finalDiagnostics=await inspect();
  if(finalDiagnostics.verificationRequired)
   return{ok:false,reason:"verification_required_after_second_login",diagnostics:finalDiagnostics};
  const secondFailure=getPromoLoginFailure(await getNetworkResponses());
  if(secondFailure)
   return{ok:false,reason:"promo_second_login_rejected",portalError:secondFailure,diagnostics:finalDiagnostics};
  const finalInputs=finalDiagnostics.inputs||[];
  const gateStillVisible=finalInputs.some(field=>{
   const hint=[field.name,field.id,field.placeholder,field.label].join(" ").toLowerCase();
   return field.type==="password"||/code|password|mot de passe|passe/.test(hint);
  });
  if(gateStillVisible&&!protectedSignals(finalDiagnostics))
   return{ok:false,reason:"promo_second_password_rejected_or_not_submitted",diagnostics:finalDiagnostics};
  if(!protectedSignals(finalDiagnostics)&&gateStillVisible===false&&finalDiagnostics.url===afterFirst.url)
   return{ok:false,reason:"promo_second_login_not_confirmed",diagnostics:finalDiagnostics};
  return{ok:true,diagnostics:finalDiagnostics};
 }
 if(protectedSignals(afterFirst))return{ok:true,diagnostics:afterFirst};
 return{ok:false,reason:"promo_second_password_screen_not_detected",diagnostics:afterFirst};
}
async function login(page,env){const login=page.locator('input[name="Login"], input[placeholder="Login"], input[name="login"], input[type="text"]').first(),pass=page.locator('input[name="Password"], input[type="password"]').first();
if(!(await timed(login.count(),8000,"login_form"))||!(await timed(pass.count(),8000,"login_form")))return{ok:false,reason:"login_form_not_found"};
await timed(login.fill(env.UBIPHARM_USERNAME),10000,"login_fill");await timed(pass.fill(env.UBIPHARM_PASSWORD),10000,"login_fill");
const submit=page.locator('form button[type="submit"], form input[type="submit"], button:has-text("Se connecter"), button:has-text("Login")').first();
if(await timed(submit.count(),8000,"login_submit"))await timed(submit.click({timeout:10000}),12000,"login_submit");else await timed(page.locator("form").first().evaluate(f=>f.requestSubmit()),10000,"login_submit");
try{await timed(page.waitForLoadState("domcontentloaded",{timeout:12000}),13000,"post_login")}catch{}await timed(page.waitForTimeout(2500),4000,"post_login");
const d=await timed(diagnostics(page),LIMIT.diagnostics,"post_login_diagnostics");
if(d.verificationRequired)return{ok:false,reason:"verification_required",diagnostics:d};
if(d.loginVisible)return{ok:false,reason:"login_failed_or_rejected",diagnostics:d};
return{ok:true,diagnostics:d}}
export default{async scheduled(controller,env,ctx){ctx.waitUntil(dailyCollection(env).catch(e=>console.error(JSON.stringify({event:"grossiste_daily_sync_failed",message:String(e)}))))},async fetch(request,env){const url=new URL(request.url);if(request.method==="OPTIONS")return new Response(null,{status:204,headers:CORS});if(request.method==="GET"&&url.pathname==="/health")return json({service:"provisit-grossiste-sync",status:"ok",mode:"read-only-portal-extraction",provider:"ubipharm"});
const route=url.pathname.replace(/\/+$/,"")||"/";if(route==="/inspect/promo/http"){if(request.method!=="GET"||!authorized(request,env))return json({error:"Unauthorized"},401);try{return json(await inspectPromoHttp())}catch(error){return json({provider:"promo",status:"http_probe_failed",error:String(error).slice(0,300)},502)}}if(route==="/inspect/promo/scripts"){if(request.method!=="GET"||!authorized(request,env))return json({error:"Unauthorized"},401);try{return json(await inspectPromoScripts())}catch(error){return json({provider:"promo",status:"script_probe_failed",error:String(error).slice(0,300)},502)}}if(route==="/store/promo/preview"){if(request.method!=="POST"||!authorized(request,env))return json({error:"Unauthorized"},401);return storePromoPreview(request,env)}if(route==="/sync/ubipharm")return manualUbipharmSync(request,env);if(request.method!=="POST"||!["/inspect/ubipharm","/inspect/ubipharm/authenticated","/extract/ubipharm","/inspect/promo","/inspect/promo/authenticated"].includes(route))return json({error:"Not found"},404);
if(!authorized(request,env))return json({error:"Unauthorized"},401);if(route==="/inspect/promo/authenticated"&&env.PROMO_SYNC_ENABLED!=="true")return json({provider:"promo",status:"promo_sync_paused",mode:"read-only",reason:"PROMO profile must be re-enabled by the supplier administrator before sign-in attempts resume."},423);if(route==="/inspect/promo/authenticated"&&(!env.PROMO_USERNAME||!env.PROMO_PASSWORD))return json({provider:"promo",status:"credentials_missing"},503);if(route!=="/inspect/promo"&&route!=="/inspect/promo/authenticated"&&route!=="/inspect/ubipharm"&&(!env.UBIPHARM_USERNAME||!env.UBIPHARM_PASSWORD))return json({status:"credentials_missing"},503);if(!env.BROWSER)return json({status:"browser_binding_missing"},503);
let browser,stage="browser_launch",started=Date.now(),promoCheckpointRunId=null,promoCheckpointCount=0;try{const{launch}=await import("@cloudflare/playwright");browser=await launchBrowserWithRetry(launch,env.BROWSER,stage);stage="new_page";const page=await timed(browser.newPage(),10000,stage);page.setDefaultNavigationTimeout(LIMIT.navigation);const getPromoNetworkResponses=route.includes("/promo")?attachPromoNetworkCapture(page):null;stage="navigation";await timed(page.goto(route.includes("/promo")?PROMO_PORTAL:PORTAL,{waitUntil:"domcontentloaded",timeout:LIMIT.navigation}),LIMIT.navigation+3000,stage);stage="initial_wait";await timed(page.waitForTimeout(1200),3000,stage);
if(route==="/inspect/promo"){const d=await timed(diagnostics(page),LIMIT.diagnostics,"promo_initial_diagnostics");return json({provider:"promo",status:"portal_inspected",mode:"read-only",source:PROMO_PORTAL,diagnostics:d,elapsedMs:Date.now()-started});}
if(route==="/inspect/promo/authenticated"){
 stage="promo_login";
 const auth=await promoLogin(page,env,getPromoNetworkResponses);
 if(!auth.ok)return json({provider:"promo",status:auth.reason,mode:"read-only",source:PROMO_PORTAL,portalError:auth.portalError||null,diagnostics:auth.diagnostics,elapsedMs:Date.now()-started},auth.reason==="verification_required"?409:502);
 if(!env.PROVISIT_DB)return json({provider:"promo",status:"checkpoint_storage_not_configured",error:"D1 binding missing."},503);
 const checkpointRun=await insertRun(env,{grossiste_id:"e3841ec1-ceaa-4745-bd54-339fa3e196be",source:"browser",status:"running",started_at:new Date().toISOString(),rows_found:0,rows_matched:0,rows_unmatched:0,summary:"PROMO : collecte progressive en cours. Chaque écran est sauvegardé."});
 promoCheckpointRunId=checkpointRun.id;
 const captureBuffer=[];
 const checkpoint=async(label,pageData,diagnosticsData,supplierLine=null)=>{
  const record={url:pageData.url||PROMO_PORTAL,title:pageData.title||label,page_kind:"promo_screen_checkpoint",provider:"promo",capture_label:label,supplier_line:supplierLine,screen:{text:pageData.text||"",tables:pageData.tables||[],formFields:pageData.formFields||[],links:pageData.links||[],downloadCandidates:pageData.downloadCandidates||[]},diagnostics:{url:diagnosticsData?.url||null,headings:diagnosticsData?.headings||[],tableCount:diagnosticsData?.tables?.length||0}};
  captureBuffer.push(record);
  await savePreviewPages(env,checkpointRun.id,[record],promoCheckpointCount++);
  return record;
 };
 const waitScreen=async(label)=>{try{await timed(page.waitForLoadState("domcontentloaded",{timeout:10000}),11000,label+"_navigation")}catch{}await timed(page.waitForTimeout(650),1800,label+"_wait")};
 const snapshot=async(label,supplierLine=null)=>{
  const pageData=await timed(extractPage(page),LIMIT.diagnostics,label+"_extract");
  const diagnosticsData=await timed(diagnostics(page),LIMIT.diagnostics,label+"_diagnostics");
  await checkpoint(label,pageData,diagnosticsData,supplierLine);
  return {label,page:pageData,diagnostics:diagnosticsData};
 };
 const button=async(re,label)=>{const d=await timed(diagnostics(page),LIMIT.diagnostics,label+"_find");const b=d.buttons.find(x=>re.test((x.text||"")+" "+(x.value||"")));if(!b?.id)return false;const el=page.locator('[id="'+b.id+'"]').first();if(!(await el.count()))return false;await timed(el.evaluate(e=>e.click()),12000,label+"_click");await waitScreen(label);return true};
 const setField=async(selector,value,label)=>{const el=page.locator(selector+":visible").first();if(!(await timed(el.count(),8000,label+"_count")))return false;await timed(el.evaluate((e,v)=>{e.value=String(v);e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));},String(value)),8000,label+"_fill");return true};
 const pressEnter=async(label)=>await button(/entree|entrée/i,label);
 const ensureSupplierList=async(label)=>{
  const ready=async()=>{const d=await timed(diagnostics(page),LIMIT.diagnostics,label+"_check");return /Choix\s*N°\s*de\s*ligne/i.test(d.bodyTextExcerpt||"")&&d.buttons.some(b=>/entree|entrée/i.test((b.text||"")+" "+(b.value||"")));};
  if(await ready())return true;
  const d=await timed(diagnostics(page),LIMIT.diagnostics,label+"_find_open");
  const open=d.buttons.find(b=>/autre[\s\S]*fournisseur/i.test((b.text||"")+" "+(b.value||"")));
  if(!open?.id)return false;
  await timed(page.locator('[id="'+open.id+'"]').first().evaluate(e=>e.click()),12000,label+"_open_click");
  await timed(page.waitForTimeout(1600),3000,label+"_open_wait");
  return await ready();
 };
 const pages=[await timed(extractPage(page),LIMIT.diagnostics,"promo_home_extract")];
 const supplierOpen=page.locator('[id="4_btn"]').first();if(await timed(supplierOpen.count(),8000,"promo_open_supplier_list_count")){await timed(supplierOpen.evaluate(e=>e.click()),12000,"promo_open_supplier_list_click");await waitScreen("promo_open_supplier_list");}else if(!(await button(/sélection.*autre fournisseur|autre fournisseur/i,"promo_open_supplier_list")))await button(/selection.*autre fournisseur/i,"promo_open_supplier_list_alt");
 const supplierList=await snapshot("promo_supplier_list");
 pages.push(supplierList.page);
 const supplierText=supplierList.page.text||"";
 const supplierRows=parsePromoSupplierRows(supplierText);
 const supplierNumbers=supplierRows.map(row=>row.line);
 const supplierByLine=new Map(supplierRows.map(row=>[row.line,row]));
 const requestUrl=new URL(request.url);
 const requestedSupplier=Number(requestUrl.searchParams.get("supplier")||0);
 const uniqueSupplierLines=[...new Set(supplierNumbers)].sort((a,b)=>a-b).filter(n=>!requestedSupplier||n===requestedSupplier);
 if(requestUrl.searchParams.get("discover")==="1"){
  return json({provider:"promo",status:"supplier_discovery",mode:"read-only",authenticated:true,source:PROMO_PORTAL,pages,supplierResults:[],summary:{supplierLinesDetected:supplierRows,supplierCount:supplierRows.length},reviewRequired:true,imported:false,elapsedMs:Date.now()-started});
 }
 const supplierResults=[];
 for(const line of uniqueSupplierLines){
  stage="promo_supplier_"+line;
  if(!(await ensureSupplierList("promo_supplier_list_before_"+line))){
   const failure=await snapshot("promo_supplier_list_unavailable_"+line);
   supplierResults.push({line,error:"supplier_list_unavailable",diagnostics:failure.diagnostics,screenText:(failure.page.text||"").slice(0,1200)});
   break;
  }
  if(!(await setField("#f3_46_phl",line,"promo_supplier_select_"+line))){
   const failure=await snapshot("promo_supplier_select_failed_"+line);
   supplierResults.push({line,error:"supplier_selector_missing",diagnostics:failure.diagnostics,screenText:(failure.page.text||"").slice(0,1200)});
   break;
  }
  if(!(await pressEnter("promo_supplier_enter_"+line))){
   const failure=await snapshot("promo_supplier_enter_failed_"+line);
   supplierResults.push({line,error:"supplier_enter_button_missing",diagnostics:failure.diagnostics,screenText:(failure.page.text||"").slice(0,1200)});
   break;
  }
  const supplierScreen=await snapshot("promo_supplier_"+line);
  const supplierTextLines=(supplierScreen.page.text||"").replace(/\u00a0/g," ").split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  const supplierCodeIndex=supplierTextLines.findIndex(x=>/^\d{3,5}$/.test(x));
  const supplierRecord=supplierByLine.get(line)||null;
  const supplierName=(supplierRecord?.name||(supplierCodeIndex>=0?supplierTextLines[supplierCodeIndex+1]:supplierTextLines.slice(0,8).join(" "))).slice(0,180);
  const suffixIndex=supplierTextLines.findIndex(x=>/^Suffixe$/i.test(x));
  const supplierSuffix=supplierRecord?.suffix||(suffixIndex>=0?(supplierTextLines[suffixIndex+1]||null):null);
  const direct=supplierScreen.diagnostics.buttons.find(b=>/visualisation/i.test(b.text||""));
  if(!direct?.id){
   supplierResults.push({line,supplierName,supplierSuffix,supplierCode:supplierRecord?.code||null,supplierStatus:supplierRecord?.status||null,supplierPage:supplierScreen.page,error:"direct_product_view_button_missing"});
   await button(/exit/i,"promo_supplier_exit_"+line);
   continue;
  }
  await timed(page.locator('[id="'+direct.id+'"]').first().evaluate(e=>e.click()),12000,"promo_supplier_view_"+line);
  await waitScreen("promo_product_list_"+line);
  const listing=await snapshot("promo_supplier_"+line+"_products_1",line);
  const parsedProducts=[...new Map(parsePromoProductRows(listing.page.text||"").map(p=>[p.code,p])).values()];
  const expectedRaw=listing.page.formFields?.find(field=>field.id==="f5_220")?.value;
  const expectedProductCount=expectedRaw!==undefined&&expectedRaw!==""?Number(expectedRaw):null;
  const listingComplete=Number.isFinite(expectedProductCount)&&expectedProductCount===parsedProducts.length&&parsedProducts.length>0;
  const productDetails=[],detailErrors=[];
  if(listingComplete){
   for(const product of parsedProducts){
    const selected=await setField("#f5_223_phl",product.index,"promo_product_select_"+line+"_"+product.index);
    if(!selected||!(await pressEnter("promo_product_enter_"+line+"_"+product.index))){
     detailErrors.push({gtin:product.code,row:product.index,error:"product_selection_failed"});
     break;
    }
    const detail=await snapshot("promo_supplier_"+line+"_product_"+product.code+"_detail",line);
    const detailText=String(detail.page.text||"").replace(/\u00a0/g," ");
    const normalizedDetail=detailText.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
    const normalizedName=String(product.designation||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/\s+/g," ").trim();
    const identityMatched=detailText.includes(product.code)||(normalizedName.length>=8&&normalizedDetail.includes(normalizedName));
    const isStillListing=parsePromoProductRows(detailText).length>0;
    const detailScreenVerified=identityMatched&&!isStillListing;
    if(detailScreenVerified){
     productDetails.push({gtin:product.code,page:1,row:product.index,detail:detail.page,detail_verified:true,verification:{identityMatched,isStillListing:false}});
    }else{
     detailErrors.push({gtin:product.code,row:product.index,error:"product_detail_screen_not_verified",text_excerpt:detailText.slice(0,500)});
    }
    if(!(await button(/retour/i,"promo_product_detail_back_"+line+"_"+product.index))){
     detailErrors.push({gtin:product.code,row:product.index,error:"return_to_product_list_failed"});
     break;
    }
    const returned=await snapshot("promo_supplier_"+line+"_products_after_"+product.code,line);
    const returnedProducts=parsePromoProductRows(returned.page.text||"");
    if(!returnedProducts.some(p=>p.code===product.code)||returnedProducts.length!==parsedProducts.length){
     detailErrors.push({gtin:product.code,row:product.index,error:"product_list_not_restored"});
     break;
    }
   }
  }
  const detailsComplete=listingComplete&&productDetails.length===parsedProducts.length&&detailErrors.length===0;
  supplierResults.push({
   line,supplierName,supplierSuffix,supplierCode:supplierRecord?.code||null,supplierStatus:supplierRecord?.status||null,supplierPage:supplierScreen.page,
   productPages:[{page:1,content:listing.page,diagnostics:listing.diagnostics,gtins:parsedProducts.map(p=>p.code)}],
   productDetails,productCount:parsedProducts.length,expectedProductCount,
   listingComplete,detailsComplete,detailErrors,
   error:!listingComplete?(parsedProducts.length===0?"empty_product_listing":"product_count_mismatch"):detailsComplete?null:"product_detail_capture_incomplete"
  });
  if(!(await button(/retour/i,"promo_product_list_back_to_supplier_"+line))){
   supplierResults[supplierResults.length-1].navigationError="return_to_supplier_failed";
   break;
  }
  if(!(await button(/exit/i,"promo_supplier_back_to_list_"+line))){
   supplierResults[supplierResults.length-1].navigationError="return_to_supplier_list_failed";
   break;
  }
 }
 const networkResponses=await getPromoNetworkResponses();
 const summary={supplierCount:supplierResults.length,completeSupplierCount:supplierResults.filter(s=>s.listingComplete).length,completeDetailSupplierCount:supplierResults.filter(s=>s.detailsComplete).length,incompleteSupplierLines:supplierResults.filter(s=>!s.listingComplete||!s.detailsComplete).map(s=>({line:s.line,error:s.error||s.navigationError||null,expected:s.expectedProductCount,found:s.productCount||0,details:s.productDetails?.length||0,detailErrors:s.detailErrors||[]})),productListPages:supplierResults.reduce((n,s)=>n+(s.productPages?.length||0),0),productCount:supplierResults.reduce((n,s)=>n+(s.productCount||0),0),productDetails:supplierResults.reduce((n,s)=>n+(s.productDetails?.length||0),0),supplierLinesDetected:supplierRows};
 const listingComplete=summary.supplierCount===uniqueSupplierLines.length&&summary.completeSupplierCount===uniqueSupplierLines.length&&summary.productCount>0;
 const detailsComplete=listingComplete&&summary.completeDetailSupplierCount===uniqueSupplierLines.length&&summary.productDetails===summary.productCount;
 if(!detailsComplete){
  await patchRun(env,checkpointRun.id,{status:"needs_human",finished_at:new Date().toISOString(),rows_found:summary.productCount,rows_matched:0,rows_unmatched:summary.productCount,summary:"PROMO : collecte incomplète conservée en diagnostic. "+summary.completeSupplierCount+"/"+uniqueSupplierLines.length+" listes fournisseurs complètes; "+summary.productDetails+"/"+summary.productCount+" fiches produit vérifiées. Aucun aperçu complet ni import effectué.",metadata:{provider:"promo",imported:false,review_required:true,listing_complete:listingComplete,details_complete:false,supplier_lines_detected:supplierRows,supplier_results:supplierResults.map(x=>({line:x.line,name:x.supplierName,expected:x.expectedProductCount,found:x.productCount,details:x.productDetails?.length||0,error:x.error||x.navigationError||null,detail_errors:x.detailErrors||[]}))}});
 }
 return json({provider:"promo",status:detailsComplete?"authenticated_full_detail_preview":listingComplete?"authenticated_listing_details_incomplete":"authenticated_partial_listing_preview",mode:"read-only",source:PROMO_PORTAL,authenticated:true,listingComplete,detailsComplete,pages,supplierResults,summary,networkResponses,networkResponseCount:networkResponses.length,checkpoint_run_id:checkpointRun.id,checkpoint_count:promoCheckpointCount,captured_screens_in_memory:captureBuffer.length,secondPasswordConfigured:Boolean(env.PROMO_SECOND_PASSWORD),reviewRequired:true,imported:false,elapsedMs:Date.now()-started},detailsComplete?200:409);
 }
if(route!=="/inspect/ubipharm"){stage="login";const auth=await login(page,env);if(!auth.ok)return json({provider:"ubipharm",status:auth.reason,diagnostics:auth.diagnostics||await timed(diagnostics(page),LIMIT.diagnostics,"diagnostics"),elapsedMs:Date.now()-started},auth.reason==="verification_required"?409:502);
if(route==="/inspect/ubipharm/authenticated")return json({provider:"ubipharm",status:"authenticated_page_inspected",diagnostics:auth.diagnostics,elapsedMs:Date.now()-started});
stage="extract_current_page";const current=await timed(extractPage(page),LIMIT.diagnostics,stage);
const pages=[current],visited=new Set([new URL(page.url()).pathname]);
const candidateLinks=auth.diagnostics.links.filter(l=>["/StatsVentes","/StatsVentesPDF","/Achats"].includes(l.path));
for(const link of candidateLinks){if(visited.has(link.path)||pages.length>=4)continue;visited.add(link.path);stage="navigate_"+link.path;try{await timed(page.goto(new URL(link.path,PORTAL).href,{waitUntil:"domcontentloaded",timeout:LIMIT.navigation}),LIMIT.navigation+3000,stage);await timed(page.waitForTimeout(700),2000,"page_wait");pages.push(await timed(extractPage(page),LIMIT.diagnostics,"page_extract"));}catch(e){pages.push({url:new URL(link.path,PORTAL).href,error:String(e).slice(0,200)});}}
return json({provider:"ubipharm",status:"extraction_preview",mode:"read-only",authenticationStatus:"confirmed_by_session_check",authenticated:true,source:PORTAL,extractedAt:new Date().toISOString(),pages,diagnostics:auth.diagnostics,reviewRequired:true,imported:false,elapsedMs:Date.now()-started});
}
stage="diagnostics";const d=await timed(diagnostics(page),LIMIT.diagnostics,stage);return json({provider:"ubipharm",status:"portal_inspected",diagnostics:d,elapsedMs:Date.now()-started})
}catch(error){if(promoCheckpointRunId){try{await patchRun(env,promoCheckpointRunId,{status:"needs_human",finished_at:new Date().toISOString(),summary:"PROMO : capture interrompue après "+promoCheckpointCount+" écrans sauvegardés. Les données intermédiaires sont conservées.",metadata:{provider:"promo",partial_capture:true,checkpoint_count:promoCheckpointCount,stage}})}catch{}}return json({provider:route.includes("promo")?"promo":"ubipharm",status:error?.code||(String(error).includes("429")?"browser_rate_limit":"browser_error"),stage,error:String(error).slice(0,400),checkpoint_run_id:promoCheckpointRunId,checkpoint_count:promoCheckpointCount,elapsedMs:Date.now()-started},502)}finally{if(browser)try{await timed(browser.close(),LIMIT.close,"browser_close")}catch{}}}};

const UBIPHARM_ID="c7af99dc-93fd-4c93-a5d8-504ebcb4cba8";
function beninDateParts(d=new Date()){return new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Porto-Novo",year:"numeric",month:"2-digit",day:"2-digit"}).format(d)}
function monthStart(date){return date.slice(0,7)+"-01"}
export function parseUbipharmRows(payload){
 const out=[];
 for(const pg of payload?.pages||[]){
  for(const table of pg.tables||[]){
   const normalizeHeader=value=>String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
   const h=(table.headers||[]).map(normalizeHeader);
   const productIdx=h.findIndex(x=>x==="produit");
   const saleIdx=h.findIndex(x=>x==="vente mois"||x==="ventes mois");
   const m1Idx=h.findIndex(x=>["m 1","m1","mois 1","m 1 mois"].includes(x));
   if(productIdx<0||saleIdx<0)continue;
   for(const row of table.rows||[]){
    const cell=String(row[productIdx]||"");
    const code=(cell.match(/(?:^|\n)([0-9]{5,14})\s*$/)||cell.match(/([0-9]{5,14})\s*$/))?.[1];
    const name=cell.replace(/\n[0-9]{5,14}\s*$/,"").trim();
    const number=i=>{if(i<0)return null;const raw=String(row[i]??"").replace(/[\s\u00a0]/g,"").replace(",",".");if(!raw)return null;const value=Number(raw);return Number.isFinite(value)&&value>=0?value:null;};
    const qty=number(saleIdx);
    if(code&&name&&qty!==null)out.push({code_externe:code,produit_source:name,cumul_mois:qty,cumul_m1:number(m1Idx),raw_row:row});
   }
  }
 }
 return out;
}
function previousMonthStart(date){
 const value=new Date(date+"T12:00:00Z");
 value.setUTCDate(1);
 value.setUTCMonth(value.getUTCMonth()-1);
 return value.toISOString().slice(0,10);
}
export function buildUbipharmSnapshotRows(rows,capturedDate,month){
 const isFirstDay=capturedDate.slice(-2)==="01";
 const previousMonth=isFirstDay?previousMonthStart(month):null;
 return rows.flatMap(r=>{
  const records=[{grossiste_id:UBIPHARM_ID,code_externe:r.code_externe,produit_source:r.produit_source,mois_reference:month,date_capture:capturedDate,cumul_mois:r.cumul_mois,raw_row:{row:r.raw_row}}];
  if(isFirstDay&&r.cumul_m1!==null&&r.cumul_m1!==undefined&&Number.isFinite(Number(r.cumul_m1))){
   records.push({grossiste_id:UBIPHARM_ID,code_externe:r.code_externe,produit_source:r.produit_source,mois_reference:previousMonth,date_capture:capturedDate,cumul_mois:Number(r.cumul_m1),raw_row:{row:r.raw_row,rollover_column:"M-1",rollover_capture:true}});
  }
  return records;
 });
}
async function persistSnapshots(env,rows,capturedDate,month){if(!env.PROVISIT_DB)throw Error("d1_binding_missing");if(!rows.length)throw Error("no_sales_rows_parsed");const body=buildUbipharmSnapshotRows(rows,capturedDate,month),now=new Date().toISOString(),q=[];for(const r of body){const old=await env.PROVISIT_DB.prepare("SELECT id FROM grossiste_ventes_snapshots WHERE grossiste_id=? AND code_externe=? AND mois_reference=? AND date_capture=? LIMIT 1").bind(r.grossiste_id,r.code_externe,r.mois_reference,r.date_capture).first();if(old)q.push(env.PROVISIT_DB.prepare("UPDATE grossiste_ventes_snapshots SET produit_source=?,cumul_mois=?,raw_row=? WHERE id=?").bind(r.produit_source,r.cumul_mois,JSON.stringify(r.raw_row),old.id));else q.push(env.PROVISIT_DB.prepare("INSERT INTO grossiste_ventes_snapshots (id,grossiste_id,code_externe,produit_source,mois_reference,date_capture,cumul_mois,raw_row,created_at) VALUES (?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),r.grossiste_id,r.code_externe,r.produit_source,r.mois_reference,r.date_capture,r.cumul_mois,JSON.stringify(r.raw_row),now));}if(q.length)await env.PROVISIT_DB.batch(q);return body.length;}
async function dailyPromoCollection(env,capturedDate){
 if(env.PROMO_SYNC_ENABLED!=="true"){
  console.log(JSON.stringify({event:"grossiste_daily_sync_skipped",provider:"promo",reason:"promo_account_reactivation_required"}));
  return{provider:"promo",status:"paused"};
 }
 const base=env.WORKER_URL||"https://provisit-grossiste-sync.ccds22431.workers.dev";
 const headers={authorization:"Bearer "+env.SYNC_TOKEN,"content-type":"application/json"};
 const extraction=await fetch(base+"/inspect/promo/authenticated?daily=1",{method:"POST",headers,body:"{}"});
 if(!extraction.ok)throw new Error("promo_extract_http_"+extraction.status);
 const payload=await extraction.json();
 if(!payload.authenticated||!Array.isArray(payload.supplierResults)||!payload.supplierResults.length)throw new Error("promo_authentication_or_supplier_data_missing");
 const staging=await fetch(base+"/store/promo/preview",{method:"POST",headers,body:JSON.stringify({...payload,captureDate:capturedDate,capturedAt:new Date().toISOString(),automatic_capture:true})});
 if(!staging.ok)throw new Error("promo_staging_http_"+staging.status+"_"+(await staging.text()).slice(0,220));
 const result=await staging.json();
 console.log(JSON.stringify({event:"grossiste_daily_snapshot",provider:"promo",date_capture:capturedDate,suppliers:result.supplier_count,products:result.product_count,run_id:result.run_id,imported:false}));
 return result;
}
async function dailyCollection(env){
 const date=beninDateParts();const month=monthStart(date);
 const base=env.WORKER_URL||"https://provisit-grossiste-sync.ccds22431.workers.dev";
 const outcomes=[];
 try{
  const res=await fetch(base+"/extract/ubipharm",{method:"POST",headers:{authorization:"Bearer "+env.SYNC_TOKEN,"content-type":"application/json"},body:"{}"});
  if(!res.ok)throw new Error("extract_http_"+res.status);
  const payload=await res.json();
  if(!payload.authenticated||payload.authenticationStatus!=="confirmed_by_session_check")throw new Error("authentication_not_confirmed");
  const rows=parseUbipharmRows(payload);
  const count=await persistSnapshots(env,rows,date,month);
  outcomes.push({provider:"ubipharm",rows_saved:count});
  console.log(JSON.stringify({event:"grossiste_daily_snapshot",provider:"ubipharm",date_capture:date,month,rows_saved:count}));
 }catch(error){console.error(JSON.stringify({event:"grossiste_daily_sync_failed",provider:"ubipharm",date_capture:date,message:String(error)}));}
 try{
  const promo=await dailyPromoCollection(env,date);
  outcomes.push({provider:"promo",run_id:promo.run_id,products:promo.product_count});
 }catch(error){console.error(JSON.stringify({event:"grossiste_daily_sync_failed",provider:"promo",date_capture:date,message:String(error)}));}
 if(!outcomes.length)throw new Error("all_grossiste_daily_collections_failed");
}

const MANUAL_GROSSISTE_ID="c7af99dc-93fd-4c93-a5d8-504ebcb4cba8";
const CORS={"access-control-allow-origin":"*","access-control-allow-methods":"POST, OPTIONS","access-control-allow-headers":"authorization, content-type","access-control-max-age":"86400"};
async function sha256(v){const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(v));return [...new Uint8Array(d)].map(x=>x.toString(16).padStart(2,"0")).join("");}
async function authorizeAdmin(req,env){const token=(req.headers.get("authorization")||"").replace(/^Bearer\s+/i,"").trim();if(!token||!env.PROVISIT_DB)return null;const h=await sha256(token),n=new Date().toISOString(),r=await env.PROVISIT_DB.prepare("SELECT u.id,u.email,p.role,p.actif FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id JOIN profiles p ON p.id=u.id WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<=?) LIMIT 1").bind(h,n,n).first();return r?.role==="admin"&&Number(r.actif)===1?{id:r.id,email:r.email}:null;}
async function insertRun(env,v){const r={id:crypto.randomUUID(),...v,metadata:JSON.stringify(v.metadata||{}),created_at:new Date().toISOString()},k=["id","grossiste_id","source","status","started_at","finished_at","report_month","rows_found","rows_matched","rows_unmatched","source_file_name","source_file_hash","summary","error_code","error_message","metadata","created_at"];await env.PROVISIT_DB.prepare("INSERT INTO grossiste_sync_runs ("+k.join(",")+") VALUES ("+k.map(()=>"?").join(",")+")").bind(...k.map(x=>r[x]??null)).run();return {...r,metadata:v.metadata||{}};}
async function patchRun(env,id,v){const allow=["status","finished_at","report_month","rows_found","rows_matched","rows_unmatched","source_file_name","source_file_hash","summary","error_code","error_message","metadata"],e=Object.entries(v).filter(([k])=>allow.includes(k));if(e.length)await env.PROVISIT_DB.prepare("UPDATE grossiste_sync_runs SET "+e.map(([k])=>k+"=?").join(",")+" WHERE id=?").bind(...e.map(([k,x])=>k==="metadata"?JSON.stringify(x??{}):x),id).run();}
async function savePreviewPages(env,id,pages,start=0){if(!pages.length)return;const now=new Date().toISOString(),q=pages.map((p,i)=>env.PROVISIT_DB.prepare("INSERT INTO grossiste_sync_preview_pages (id,sync_run_id,page_order,page_url,page_title,page_kind,extracted_payload,review_status,created_at) VALUES (?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),id,start+i,p.url||PORTAL,p.title||"UBIPHARM",p.page_kind||"portal",JSON.stringify(p),"pending",now));await env.PROVISIT_DB.batch(q);}
async function aiMapPromoDetails(env, details, captureDate){
 if(!env.AI||!details.length)return new Map();
 const monthName=new Date(captureDate+"T12:00:00").toLocaleDateString("fr-FR",{month:"long",timeZone:"Africa/Porto-Novo"});
 const input=details.map(d=>({gtin:String(d.gtin||""),detail_text:String(d.detail?.text||"").slice(0,9000),tables:(d.detail?.tables||[]).slice(0,8).map(t=>({headers:t.headers||[],rows:(t.rows||[]).slice(0,30)}))}));
 const prompt=`Tu extrais les colonnes d'un tableau grossiste pharmaceutique. Date: ${captureDate}; mois courant: ${monthName}.
Pour chaque GTIN, identifie à partir des en-têtes et cellules:
stock_total = colonne Stock/Total Stock;
current_month_sales = colonne du mois courant (${monthName}) ou Vente du mois en cours; exclure stock, mois précédents, total pays, moyenne et total annuel;
open_orders_quantity = somme de la colonne Commandée des lignes de commande en mode M; exclure CO/livré.
Chaque valeur doit être accompagnée du titre exact de colonne et d'une preuve textuelle exacte. Si ambigu, retourne null. Ne devine jamais.
JSON strict: {"products":[{"gtin":"...","stock_total":{"value":0,"confidence":0.0,"header":"...","evidence":"..."},"current_month_sales":{"value":0,"confidence":0.0,"header":"...","evidence":"..."},"open_orders_quantity":{"value":0,"confidence":0.0,"header":"...","evidence":"..."}}]}.
Sources: ${JSON.stringify(input)}`;
 try{
  const result=await env.AI.run("@cf/zai-org/glm-4.7-flash",{messages:[{role:"system",content:"Extracteur de colonnes. N'invente rien. JSON strict."},{role:"user",content:prompt}],max_tokens:1800,chat_template_kwargs:{enable_thinking:false}});
  const raw=String(result?.choices?.[0]?.message?.content||result?.response||"").trim().replace(/^```(?:json)?/i,"").replace(/```$/,"").trim();
  const parsed=JSON.parse(raw),out=new Map();
  for(const p of parsed.products||[]){
   const source=details.find(d=>String(d.gtin||"")===String(p.gtin));if(!source)continue;
   const sourceText=String(source.detail?.text||"");const sourceMaterial=sourceText+" "+JSON.stringify(source.detail?.tables||[]);const normalizeEvidence=s=>String(s||"").replace(/\s+/g," ").trim().toLowerCase();
   const validField=field=>{const x=p[field];if(!x||!Number.isFinite(Number(x.value))||Number(x.confidence)<0.85||!x.header||!x.evidence)return null;const valueDigits=String(Number(x.value)).replace(/\D/g,"");const evidenceDigits=String(x.evidence).replace(/\D/g,"");if(!normalizeEvidence(sourceMaterial).includes(normalizeEvidence(x.evidence))||!evidenceDigits.includes(valueDigits))return null;return {value:Number(x.value),confidence:Number(x.confidence),header:String(x.header).slice(0,100),evidence:String(x.evidence).slice(0,180)};};
   out.set(String(p.gtin),{stock_total:validField("stock_total"),current_month_sales:validField("current_month_sales"),open_orders_quantity:validField("open_orders_quantity")});
  }
  return out;
 }catch(error){console.error("promo_ai_column_mapping_failed",String(error));return new Map();}
}
export function normalizePromoHeader(value){
 return String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
}
export function parsePromoNumber(value){
 const raw=String(value??"").replace(/[\s\u00a0]/g,"").replace(",",".");
 if(!raw)return null;
 const number=Number(raw);
 return Number.isFinite(number)&&number>=0?number:null;
}
export function parsePromoSupplierRows(text){
 const lines=String(text||"").replace(/\u00a0/g," ").split(/\r?\n/).map(value=>value.trim()).filter(Boolean);
 const rows=[];
 for(let i=0;i<lines.length;i++){
  const inline=lines[i].match(/^(\d{1,2})\s+(.+?)\s+[—–-]\s+(\d{3,5})\s+[—–-]\s+(\d{3})\s+[—–-]\s+([A-Z])$/);
  if(inline){const [,lineNumber,rawName,code,suffix,status]=inline;rows.push({line:Number(lineNumber),name:rawName.replace(/\s+P$/i,"").trim(),code,suffix,status,raw:lines[i]});continue;}
  if(!/^\d{1,2}$/.test(lines[i]))continue;
  const lineNumber=Number(lines[i]),rawName=lines[i+1]||"",code=lines[i+2]||"",suffix=lines[i+3]||"",status=lines[i+4]||"";
  if(!rawName||!/^[A-Z0-9]{3,5}$/.test(code)||!/^\d{3}$/.test(suffix)||!/^[A-Z]$/.test(status))continue;
  rows.push({line:lineNumber,name:rawName.replace(/\s+P$/i,"").trim(),code,suffix,status,raw:lines.slice(i,i+5).join(" | ")});
  i+=4;
 }
 return [...new Map(rows.map(row=>[row.line,row])).values()].sort((a,b)=>a.line-b.line);
}
export function parsePromoProductRows(text){
 const lines=String(text||"").split(/\r?\n/).map(x=>x.replace(/\u00a0/g," ").trim());
 const rows=[];
 for(let i=0;i<lines.length-3;i++){
  if(!/^\d{1,3}$/.test(lines[i])||!/^\d{13}$/.test(lines[i+1]))continue;
  const index=Number(lines[i]),code=lines[i+1],designation=lines[i+2];const values=[];let j=i+3;
  while(j<lines.length&&!( /^\d{1,3}$/.test(lines[j])&&/^\d{13}$/.test(lines[j+1]||"") )&&/^\d+$/.test(lines[j])){values.push(lines[j]);j++;}
  if(designation&&values.length)rows.push({index,code,designation,values});
 }
 return rows;
}
export function isPromoSupplierComplete(supplier){
 const listingText=(supplier?.productPages||[]).map(p=>p.content?.text||"").join("\n");
 const products=[...new Map(parsePromoProductRows(listingText).map(p=>[p.code,p])).values()];
 const details=Array.isArray(supplier?.productDetails)?supplier.productDetails:[];
 const detailCodes=new Set(details.filter(d=>d?.detail_verified===true).map(d=>String(d.gtin||"")));
 const expected=Number(supplier?.expectedProductCount);
 return supplier?.listingComplete===true&&supplier?.detailsComplete===true&&Number.isFinite(expected)&&expected>0&&products.length===expected&&Number(supplier?.productCount)===expected&&details.length===expected&&detailCodes.size===expected&&products.every(p=>detailCodes.has(p.code));
}
async function storePromoPreview(request,env){
 if(!env.PROVISIT_DB)return json({status:"storage_not_configured",error:"D1 binding missing."},503);
 let payload;try{payload=await request.json()}catch{return json({status:"invalid_json"},400)}
 const suppliers=Array.isArray(payload?.supplierResults)?payload.supplierResults:[];
 if(!suppliers.length)return json({status:"empty_preview",error:"No supplier results supplied."},400);
 const expectedSupplierCount=Number(payload.summary?.supplierCount||0);
 if(payload.listingComplete!==true||payload.detailsComplete!==true||expectedSupplierCount!==suppliers.length||!suppliers.every(isPromoSupplierComplete)){
  return json({status:"incomplete_preview_not_staged",error:"Import staging requires every supplier listing and one verified detail capture for every product GTIN.",supplier_count:suppliers.length,expected_supplier_count:expectedSupplierCount,incomplete_suppliers:suppliers.filter(s=>!s.listingComplete||!s.detailsComplete||!Array.isArray(s.productDetails)||s.productDetails.length!==Number(s.productCount)).map(s=>({line:s.line,name:s.supplierName,expected:s.expectedProductCount,found:s.productCount,details:s.productDetails?.length||0,error:s.error||s.navigationError||null,detail_errors:s.detailErrors||[]}))},409);
 }
 const pages=[];let productCount=0,detailCount=0;const captureDate=String(payload.captureDate||payload.capturedAt||new Date().toISOString()).slice(0,10);
 for(const supplier of suppliers){
  const listing=supplier.productPages?.map(p=>p.content?.text||"").join("\n")||"";
  const listingTables=supplier.productPages?.flatMap(p=>p.content?.tables||[])||[];
  const products=[...new Map(parsePromoProductRows(listing).map(p=>[p.code,p])).values()].map(p=>{
   let stock=parsePromoNumber(p.values?.[0]),currentSales=null,currentSalesStatus="missing_listing_column",monthly={};
   for(const table of listingTables){
    const headers=(table.headers||[]).map(normalizePromoHeader);
    const stockIndex=headers.findIndex(h=>h==="total stock"||h==="stock total");
    const currentIndex=headers.findIndex(h=>h==="vente du mois en cours"||h==="ventes du mois en cours");
    const row=(table.rows||[]).find(r=>(r||[]).some(cell=>String(cell||"").includes(p.code)));
    if(!row)continue;
    if(stockIndex>=0)stock=parsePromoNumber(row[stockIndex]);
    if(currentIndex>=0){currentSales=parsePromoNumber(row[currentIndex]);currentSalesStatus="mapped_from_live_listing_header";}
    const monthHeaders=["m 7","m 6","m 5","m 4","m 3","m 2","m 1","co","vente du mois en cours","vente moyenne sur 3 mois","12 mois"];
    for(const h of monthHeaders){const i=headers.findIndex(x=>x===h);if(i>=0)monthly[h]=row[i]??null;}
    break;
   }
   return {...p,stock_total:stock,current_month_sales:currentSales,current_month_sales_status:currentSalesStatus,monthly_values:Object.keys(monthly).length?monthly:null};
  });
  const aiColumnMaps=await aiMapPromoDetails(env,supplier.productDetails||[],captureDate);
  const details=(supplier.productDetails||[]).map(d=>{
   const text=String(d.detail?.text||"").replace(/\u00a0/g," ");
   const lines=text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
   const retour=lines.findIndex(x=>/^Retour$/i.test(x));
   const stockNext=retour>=0?lines[retour+1]||null:null;const stockRaw=stockNext&&/^\d[\d ]*$/.test(stockNext)?stockNext:null;
   const orderTables=d.detail?.tables||[];
   const normalizeHeader=value=>String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
   let orderedQuantity=0,orderedQuantityFound=false,orderQuantityRows=0;
   for(const table of orderTables){
    const headers=(table.headers||[]).map(normalizeHeader);
    const quantityIndex=headers.findIndex(h=>h==="commande quantite"||h==="commandee quantite"||h==="quantite commandee"||h==="qte commandee"||h==="commande qte"||h.includes("commande")&&h.includes("quantite"));
    if(quantityIndex<0)continue;
    for(const row of table.rows||[]){const raw=String(row[quantityIndex]??"").replace(/\s/g,"").replace(",",".");const value=Number(raw);if(raw!==""&&Number.isFinite(value)){orderedQuantity+=value;orderQuantityRows++;orderedQuantityFound=true;}}
   }
   if(!orderedQuantityFound){
    const segments=text.split("!").map(x=>x.trim());
    for(let i=0;i<segments.length-2;i++){
     if(!/\bM\s*$/i.test(segments[i]))continue;
     if(!/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(segments[i+1]))continue;
     const raw=segments[i+2].replace(/\s/g,"").replace(/,/g,"");
     if(!/^\d+(?:\.\d{3})*$|^\d+$/.test(raw))continue;
     const value=Number(raw.replace(/\./g,""));
     if(Number.isFinite(value)){orderedQuantity+=value;orderQuantityRows++;orderedQuantityFound=true;}
    }
    const hasOrdersHeader=/Commande\(s\)\s*en cours/i.test(text)||/Commande\(s\) en cours/i.test(text);
    if(!orderedQuantityFound&&hasOrdersHeader){orderedQuantity=0;orderedQuantityFound=true;}
   }
   const aiMap=aiColumnMaps.get(String(d.gtin||""));
   const listingProduct=products.find(p=>String(p.code)===String(d.gtin||""));
   const detailStock=stockRaw!==null?Number(stockRaw.replace(/\s/g,"")):null;
   const trustedStock=aiMap?.stock_total?.value??detailStock??listingProduct?.stock_total??null;
   const trustedMonth=aiMap?.current_month_sales?.value??listingProduct?.current_month_sales??null;
   const trustedOrders=aiMap?.open_orders_quantity?.value??(orderedQuantityFound?orderedQuantity:null);
   return {gtin:d.gtin||null,page:d.page,row:d.row,detail_text:text,detail_tables:d.detail?.tables||[],stock_total:trustedStock,current_month_sales:trustedMonth,current_month_sales_status:aiMap?.current_month_sales?"ai_verified_column_mapping":listingProduct?.current_month_sales_status||"needs_column_verification",m1_previous_month_sales:parsePromoNumber(listingProduct?.monthly_values?.["m 1"]??null),stock_total_status:aiMap?.stock_total?"ai_verified_column_mapping":stockRaw!==null?"detail_stock_line":listingProduct?.stock_total!=null?"listing_first_numeric_column":"needs_column_verification",open_orders_quantity:trustedOrders,open_orders_quantity_status:aiMap?.open_orders_quantity?"ai_verified_column_mapping":orderedQuantityFound?"summed_commanded_quantity":"commanded_quantity_column_not_found",open_order_quantity_rows:orderQuantityRows,ai_column_evidence:aiMap||null};
  });
  productCount+=products.length;detailCount+=details.length;
  pages.push({url:PROMO_PORTAL,title:supplier.supplierName||("PROMO fournisseur "+supplier.line),page_kind:"promo_supplier_products",provider:"promo",raw_text:products.map(p=>[p.index,p.code,p.designation,...p.values].join(" ")).join("\n"),supplier_line:supplier.line,supplier_name:supplier.supplierName||null,supplier_page_text:supplier.supplierPage?.text||"",listing_page_text:supplier.productPages?.map(p=>p.content?.text||"").join("\n--- PAGE ---\n")||"",listing_fields:supplier.productPages?.flatMap(p=>p.content?.formFields||[])||[],supplier_suffix:supplier.supplierSuffix||null,expected_product_count:supplier.expectedProductCount??null,listing_complete:supplier.listingComplete===true,products,product_details:details,product_page_count:(supplier.productPages||[]).length,detail_count:details.length});
 }
 const run=payload.checkpoint_run_id?{id:payload.checkpoint_run_id}:await insertRun(env,{grossiste_id:"e3841ec1-ceaa-4745-bd54-339fa3e196be",source:"browser",status:"needs_human",started_at:new Date().toISOString(),finished_at:new Date().toISOString(),rows_found:productCount,rows_matched:0,rows_unmatched:productCount,summary:"PROMO : "+suppliers.length+" lignes fournisseurs complètes, "+productCount+" produits capturés depuis les listes détaillées (toutes les colonnes brutes conservées). Aperçu en attente de validation humaine; aucun stock ni vente publié.",metadata:{provider:"promo",imported:false,review_required:true,supplier_count:suppliers.length,product_count:productCount,product_detail_count:detailCount,listing_complete:true,numeric_mapping_validated:false,extraction_method:"authenticated_supplier_listing_full_capture"}});
 await savePreviewPages(env,run.id,pages,Number(payload.checkpoint_count||0));
 await patchRun(env,run.id,{status:"needs_human",finished_at:new Date().toISOString(),rows_found:productCount,rows_matched:0,rows_unmatched:productCount,summary:"PROMO : "+suppliers.length+" lignes fournisseurs complètes, "+productCount+" produits capturés depuis les listes détaillées (toutes les colonnes brutes conservées). "+Number(payload.checkpoint_count||0)+" écrans intermédiaires conservés. Aperçu en attente de validation humaine; aucun stock ni vente publié.",metadata:{provider:"promo",imported:false,review_required:true,supplier_count:suppliers.length,product_count:productCount,product_detail_count:detailCount,checkpoint_count:Number(payload.checkpoint_count||0),listing_complete:true,numeric_mapping_validated:false,extraction_method:"authenticated_supplier_listing_full_capture"}});
 return json({status:"preview_staged",run_id:run.id,supplier_count:suppliers.length,product_count:productCount,product_detail_count:detailCount,pages_saved:pages.length,imported:false,review_required:true});
}
export function parseUbipharmStockRows(payload) {
 const out=[];
 for(const pg of payload?.pages||[])for(const table of pg.tables||[]) {
  const h=(table.headers||[]).map(x=>String(x).trim().toLowerCase());
  const productIdx=h.findIndex(x=>x==="produit");
  if(productIdx<0)continue;
  const idx=(names)=>h.findIndex(x=>names.includes(x));
  const stockIdx=idx(["stock","stock disponible"]);
  const orderIdx=idx(["cde en cours","commande en cours"]);
  const monthStockIdx=idx(["nb mois stock","mois de stock"]);
  const avgIdx=idx(["moy. ventes","moy ventes","moyenne ventes"]);
  const salesIdx=idx(["vente mois","ventes mois"]);
  for(const row of table.rows||[]) {
   const cell=String(row[productIdx]||"").trim();
   const match=cell.match(/(?:^|\n)([0-9]{5,14})\s*$/)||cell.match(/([0-9]{5,14})\s*$/);
   const code=match?.[1]; const designation=cell.replace(/\n[0-9]{5,14}\s*$/,"").trim();
   if(!code||!designation)continue;
   const number=(i)=>{if(i<0)return null;const raw=String(row[i]??"").replace(/[\s\u00a0]/g,"").replace(",",".");if(!raw)return null;const n=Number(raw);return Number.isFinite(n)?n:null};
   out.push({code_externe:code,designation_source:designation,stock_quantity:number(stockIdx),order_quantity:number(orderIdx),stock_months:number(monthStockIdx),average_month_sales:number(avgIdx),cumulative_quantity:number(salesIdx),source_row:row});
  }
 }
 return out;
}
async function persistStockRows(env,id,rows){if(!rows.length)return 0;const m=await env.PROVISIT_DB.prepare("SELECT code_externe,produit_id FROM mappings_produits_grossistes WHERE grossiste_id=?").bind(MANUAL_GROSSISTE_ID).all(),map=new Map((m.results||[]).map(x=>[String(x.code_externe).trim(),x.produit_id])),month=monthStart(beninDateParts()),now=new Date().toISOString(),q=rows.map(r=>env.PROVISIT_DB.prepare("INSERT INTO grossiste_sales_snapshots (id,sync_run_id,grossiste_id,produit_id,code_externe,designation_source,report_month,cumulative_quantity,stock_quantity,order_quantity,source_row,reviewed,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),id,MANUAL_GROSSISTE_ID,map.get(r.code_externe)||null,r.code_externe,r.designation_source,month,r.cumulative_quantity,r.stock_quantity,r.order_quantity,JSON.stringify({portal_row:r.source_row,stock_months:r.stock_months,average_month_sales:r.average_month_sales}),0,now));if(q.length)await env.PROVISIT_DB.batch(q);return rows.length;}
async function manualUbipharmSync(request,env) {
 if(request.method!=="POST")return json({error:"Method not allowed"},405);
 const user=await authorizeAdmin(request,env);
 if(!user)return json({status:"forbidden",error:"Session administrateur invalide ou droits insuffisants."},403);
 if(!env.UBIPHARM_USERNAME||!env.UBIPHARM_PASSWORD)return json({status:"credentials_missing",error:"Identifiants UBIPHARM absents des secrets Cloudflare."},503);
 if(!env.BROWSER)return json({status:"browser_binding_missing"},503);
 const started=new Date().toISOString();
 let run=null,browser=null,stage="run_create";
 try {
  run=await insertRun(env,{grossiste_id:MANUAL_GROSSISTE_ID,source:"manual",status:"running",started_at:started,rows_found:0,rows_matched:0,rows_unmatched:0,summary:"Synchronisation UBIPHARM lancée depuis Provisit."});
  stage="browser_launch"; const {launch}=await import("@cloudflare/playwright"); browser=await timed(launch(env.BROWSER),LIMIT.launch,stage);
  stage="new_page"; const page=await timed(browser.newPage(),10000,stage); page.setDefaultNavigationTimeout(LIMIT.navigation);
  stage="portal_navigation"; await timed(page.goto(PORTAL,{waitUntil:"domcontentloaded",timeout:LIMIT.navigation}),LIMIT.navigation+3000,stage);
  await timed(page.waitForTimeout(1000),3000,"portal_wait");
  const initial=await timed(diagnostics(page),LIMIT.diagnostics,"initial_diagnostics");
  stage="portal_login"; const auth=await login(page,env);
  if(!auth.ok) {
   const detail=auth.diagnostics||await timed(diagnostics(page),LIMIT.diagnostics,"login_failure_diagnostics");
   await savePreviewPages(env,run.id,[{url:page.url(),title:"Diagnostic de connexion UBIPHARM",text:JSON.stringify({reason:auth.reason,initial,afterLogin:detail},null,2),tables:[],diagnostics:detail}]);
   await patchRun(env,run.id,{status:"needs_human",finished_at:new Date().toISOString(),error_code:auth.reason,error_message:"Session UBIPHARM non confirmée.",summary:"Connexion au portail non confirmée. Le diagnostic de connexion a été enregistré pour analyse.",metadata:{portal_authentication:"not_confirmed",reason:auth.reason,initial_diagnostics:initial,after_login:detail}});
   return json({status:auth.reason,run_id:run.id,error:"La connexion UBIPHARM n'a pas pu être confirmée. Le diagnostic est enregistré dans Provisit.",diagnostics:detail},502);
  }
  stage="protected_page_check";
  const statsLink=auth.diagnostics.links.find(l=>l.path==="/StatsVentes");
  if(statsLink) {
   await timed(page.goto(new URL(statsLink.path,PORTAL).href,{waitUntil:"domcontentloaded",timeout:LIMIT.navigation}),LIMIT.navigation+3000,stage);
   await timed(page.waitForTimeout(800),2500,"protected_page_wait");
  }
  const protectedDiagnostics=await timed(diagnostics(page),LIMIT.diagnostics,"protected_page_diagnostics");
  const stockPageVerified=protectedDiagnostics.tables.some(t=>{const headers=(t.headers||[]).map(h=>String(h).trim().toLowerCase());return headers.includes("produit")&&headers.includes("stock")&&headers.includes("vente mois")&&t.rowCount>0;});
  if(protectedDiagnostics.loginVisible||protectedDiagnostics.verificationRequired||!stockPageVerified) {
   await savePreviewPages(env,run.id,[{url:page.url(),title:"Vérification de session UBIPHARM",text:JSON.stringify(protectedDiagnostics,null,2),tables:[],diagnostics:protectedDiagnostics}]);
   await patchRun(env,run.id,{status:"needs_human",finished_at:new Date().toISOString(),error_code:"session_not_verified",summary:"La page protégée ne confirme pas l'accès aux données de stock (ou le formulaire de connexion réapparaît). Aucune donnée de stock n'a été enregistrée.",metadata:{portal_authentication:"not_confirmed",stock_page_verified:stockPageVerified,protected_page:protectedDiagnostics}});
   return json({status:"session_not_verified",run_id:run.id,error:"Le portail n'a pas conservé la session après connexion."},502);
  }
  stage="extract_pages"; const extracted=[await timed(extractPage(page),LIMIT.diagnostics,"extract_current_page")];
  const visited=new Set([new URL(page.url()).pathname]);
  for(const link of protectedDiagnostics.links.filter(l=>["/StatsVentes","/StatsVentesPDF","/Achats"].includes(l.path))) {
   if(visited.has(link.path)||extracted.length>=4)continue; visited.add(link.path);
   try {await timed(page.goto(new URL(link.path,PORTAL).href,{waitUntil:"domcontentloaded",timeout:LIMIT.navigation}),LIMIT.navigation+3000,"navigate_"+link.path);await timed(page.waitForTimeout(600),2000,"page_wait");extracted.push(await timed(extractPage(page),LIMIT.diagnostics,"page_extract"));}
   catch(e){extracted.push({url:new URL(link.path,PORTAL).href,title:"Page non extraite",text:"",tables:[],error:String(e).slice(0,220)});}
  }
  const rows=parseUbipharmStockRows({pages:extracted});
  stage="persist_preview"; await savePreviewPages(env,run.id,extracted);
  stage="persist_stock"; const saved=await persistStockRows(env,run.id,rows);
  const mapRes=await env.PROVISIT_DB.prepare("SELECT code_externe FROM mappings_produits_grossistes WHERE grossiste_id=?").bind(MANUAL_GROSSISTE_ID).all();
   const mappedCodes=new Set((mapRes.results||[]).map(x=>String(x.code_externe).trim()));
  const matched=rows.filter(r=>mappedCodes.has(r.code_externe)).length;
  await patchRun(env,run.id,{status:"needs_human",finished_at:new Date().toISOString(),rows_found:rows.length,rows_matched:matched,rows_unmatched:Math.max(0,rows.length-matched),summary:"Connexion UBIPHARM confirmée. "+saved+" lignes de stock enregistrées en attente de revue administrateur.",metadata:{portal_authentication:"confirmed",stock_rows_saved:saved,pages_extracted:extracted.length,review_required:true,report_month_assigned:monthStart(beninDateParts())}});
  console.log(JSON.stringify({event:"ubipharm_manual_sync",run_id:run.id,authenticated:true,stock_rows:saved,stage:"completed"}));
  return json({status:"needs_human",run_id:run.id,authenticated:true,rows_found:rows.length,stock_rows_saved:saved,rows_matched:matched,rows_unmatched:Math.max(0,rows.length-matched),message:"Relevé UBIPHARM enregistré dans Provisit et disponible pour revue."});
 } catch(error) {
  if(run)try{await patchRun(env,run.id,{status:"failed",finished_at:new Date().toISOString(),error_code:error?.code||stage,error_message:String(error).slice(0,500),summary:"Échec de synchronisation à l'étape "+stage+".",metadata:{stage,portal_authentication:"unknown"}})}catch(updateError){console.error("run_failure_update",String(updateError))}
  console.error(JSON.stringify({event:"ubipharm_manual_sync_failed",run_id:run?.id||null,stage,error:String(error).slice(0,350)}));
  return json({status:"failed",run_id:run?.id||null,stage,error:String(error).slice(0,350)},502);
 } finally {if(browser)try{await timed(browser.close(),LIMIT.close,"browser_close")}catch{}}
}
