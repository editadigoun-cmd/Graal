import { chromium } from "playwright";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { writeFile } from "node:fs/promises";

const PORTAL = "https://service16co.eurapharma.com/cgiphl/pw_call.pgm?PGMA=VID020";
const rl = createInterface({ input, output });
const ask = (q) => rl.question(q);
const normalize = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

function parseSuppliers(text) {
  const rows = [];
  for (const raw of String(text || "").replace(/\u00a0/g, " ").split(/\r?\n/)) {
    const m = raw.trim().match(/^(\d{1,2})\s+(.+?)\s+[—–-]\s+(\d{3,5})\s+[—–-]\s+(\d{3})\s+[—–-]\s+([A-Z])$/);
    if (m) rows.push({ line:Number(m[1]), name:m[2].replace(/\s+P$/i,"").trim(), code:m[3], suffix:m[4], status:m[5] });
  }
  return [...new Map(rows.map(x=>[x.line,x])).values()].sort((a,b)=>a.line-b.line);
}
function parseProducts(text) {
  const lines=String(text||"").split(/\r?\n/).map(x=>x.replace(/\u00a0/g," ").trim()), rows=[];
  for(let i=0;i<lines.length-3;i++){
    if(!/^\d{1,3}$/.test(lines[i])||!/^\d{13}$/.test(lines[i+1]))continue;
    const index=Number(lines[i]),code=lines[i+1],designation=lines[i+2],values=[];let j=i+3;
    while(j<lines.length&&!(/^\d{1,3}$/.test(lines[j])&&/^\d{13}$/.test(lines[j+1]||""))&&/^\d+$/.test(lines[j]))values.push(lines[j++]);
    if(designation&&values.length)rows.push({index,code,designation,values});
  }
  return [...new Map(rows.map(x=>[x.code,x])).values()];
}
async function capture(page){
  return page.evaluate(()=>{
    const visible=e=>!!(e.offsetWidth||e.offsetHeight||e.getClientRects().length);
    const tables=[...document.querySelectorAll("table")].filter(visible).map((t,index)=>{
      const rows=[...t.querySelectorAll("tr")].filter(visible).map(tr=>[...tr.querySelectorAll("th,td")].map(td=>(td.innerText||td.textContent||"").trim().replace(/\s+/g," ").slice(0,500))).filter(r=>r.length);
      return{index:index+1,headers:rows[0]||[],rows:rows.slice(1,501),truncated:rows.length>501};
    }).filter(t=>t.rows.length);
    const formFields=[...document.querySelectorAll('input[id^="f3_"],input[id^="f4_"],input[id^="f5_"]')].map(e=>({id:e.id,type:e.type||"",value:String(e.value||"").slice(0,300)}));
    return{url:location.href,title:document.title,text:(document.body?.innerText||"").trim().slice(0,20000),tables,formFields};
  });
}
async function clickLabel(page,pattern,label){
  const els=page.locator('button:visible,input[type="button"]:visible,input[type="submit"]:visible,a:visible');
  for(let i=0,n=await els.count();i<n;i++){
    const el=els.nth(i),m=await el.evaluate(e=>({text:(e.innerText||e.textContent||"").trim(),value:e.value||""}));
    if(pattern.test((m.text+" "+m.value).trim())){await el.click({timeout:12000});await page.waitForTimeout(650);return true;}
  }
  console.log("Bouton non trouvé :",label);return false;
}
async function setField(page,selector,value){
  const el=page.locator(selector).first();if(!(await el.count()))return false;
  await el.evaluate((e,v)=>{e.value=String(v);e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));},String(value));return true;
}
async function ensureSupplierList(page){
  const c=await capture(page);
  if(/Choix\s*N°\s*de\s*ligne/i.test(c.text)&&parseSuppliers(c.text).length)return true;
  const open=page.locator('[id="4_btn"]').first();
  if(await open.count()){await open.evaluate(e=>e.click());await page.waitForTimeout(900);}
  else await clickLabel(page,/autre fournisseur/i,"ouvrir la liste fournisseurs");
  const next=await capture(page);return /Choix\s*N°\s*de\s*ligne/i.test(next.text)&&parseSuppliers(next.text).length>0;
}
async function enterLine(page,selector,line,label){
  if(!(await setField(page,selector,line)))throw new Error(label+": champ absent");
  if(!(await clickLabel(page,/entrée|entree/i,label)) )throw new Error(label+": bouton ENTREE absent");
  await page.waitForTimeout(450);
}

const browser=await chromium.launch({headless:false}).catch(()=>chromium.launch({headless:false}));
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  page.setDefaultTimeout(12000);
  await page.goto(PORTAL,{waitUntil:"domcontentloaded",timeout:45000});
  console.log("\nConnecte-toi manuellement dans la fenêtre Chrome.");
  console.log("Quand tu es sur l'écran Statistiques fournisseurs, reviens ici.");
  await ask("Appuie sur Entrée pour démarrer la collecte...");
  if(!(await ensureSupplierList(page)))throw new Error("Liste fournisseurs non reconnue.");
  const suppliers=parseSuppliers((await capture(page)).text);
  if(!suppliers.length)throw new Error("Aucun fournisseur détecté.");
  console.log(\`\${suppliers.length} lignes fournisseurs détectées.\`);
  const supplierResults=[];
  for(const supplier of suppliers){
    console.log(\`\nFournisseur \${supplier.line}: \${supplier.name} / \${supplier.suffix}\`);
    if(!(await ensureSupplierList(page)))throw new Error("Retour à la liste fournisseurs impossible.");
    await enterLine(page,"#f3_46_phl",supplier.line,"Sélection fournisseur");
    if(!(await clickLabel(page,/visualisation directe/i,"visualisation directe")))throw new Error("Bouton Visualisation directe absent.");
    const supplierPage=await capture(page),listing=await capture(page),products=parseProducts(listing.text);
    const expected=Number(listing.formFields.find(x=>x.id==="f5_220")?.value);
    const listingComplete=Number.isFinite(expected)&&expected>0&&products.length===expected;
    const productDetails=[],detailErrors=[];
    console.log(\`  Produits : \${products.length}/\${expected||"?"}\`);
    if(listingComplete){
      for(const product of products){
        console.log(\`  Fiche \${product.index}: \${product.designation}\`);
        await enterLine(page,"#f5_223_phl",product.index,"Sélection produit");
        const detail=await capture(page),detailText=String(detail.text||"").replace(/\u00a0/g," ");
        const identity=detailText.includes(product.code)||normalize(detailText).includes(normalize(product.designation));
        const stillListing=parseProducts(detailText).length>0;
        if(identity&&!stillListing)productDetails.push({gtin:product.code,page:1,row:product.index,detail,detail_verified:true});
        else detailErrors.push({gtin:product.code,row:product.index,error:"detail_not_verified",excerpt:detailText.slice(0,500)});
        if(!(await clickLabel(page,/^retour$/i,"retour liste produits"))){detailErrors.push({gtin:product.code,error:"return_to_product_list_failed"});break;}
        const restored=parseProducts((await capture(page)).text);
        if(!restored.some(x=>x.code===product.code)||restored.length!==products.length){detailErrors.push({gtin:product.code,error:"product_list_not_restored"});break;}
      }
    }
    const detailsComplete=listingComplete&&productDetails.length===products.length&&detailErrors.length===0;
    supplierResults.push({line:supplier.line,supplierName:supplier.name,supplierCode:supplier.code,supplierSuffix:supplier.suffix,supplierPage,productPages:[{page:1,content:listing,gtins:products.map(p=>p.code)}],productCount:products.length,expectedProductCount:expected,listingComplete,productDetails,detailsComplete,detailErrors});
    if(!(await clickLabel(page,/^retour$/i,"retour fournisseur")))throw new Error("Retour fournisseur impossible.");
    if(!(await clickLabel(page,/^exit$/i,"retour liste fournisseurs")))throw new Error("Retour liste fournisseurs impossible.");
  }
  const productCount=supplierResults.reduce((n,s)=>n+s.productCount,0),detailCount=supplierResults.reduce((n,s)=>n+s.productDetails.length,0);
  const listingComplete=supplierResults.length===suppliers.length&&supplierResults.every(s=>s.listingComplete);
  const detailsComplete=listingComplete&&supplierResults.every(s=>s.detailsComplete)&&detailCount===productCount;
  const payload={provider:"promo",status:detailsComplete?"authenticated_full_detail_preview":"authenticated_listing_details_incomplete",authenticated:true,listingComplete,detailsComplete,source:PORTAL,supplierResults,summary:{supplierCount:supplierResults.length,productCount,productDetails:detailCount,supplierLinesDetected:suppliers},reviewRequired:true,imported:false,capturedAt:new Date().toISOString()};
  const filename=\`promo-capture-\${new Date().toISOString().replace(/[:.]/g,"-")}.json\`;
  await writeFile(filename,JSON.stringify(payload,null,2),"utf8");
  console.log(\`\nFichier créé : \${filename}\`);
  console.log(\`Fournisseurs \${supplierResults.length}/\${suppliers.length}; produits \${productCount}; fiches vérifiées \${detailCount}/\${productCount}.\`);
  console.log("Aucun import effectué. Transmets le fichier pour contrôle.");
}finally{await browser.close();rl.close();}
