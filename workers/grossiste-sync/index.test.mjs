import test from "node:test";
// Regression coverage for PROMO numeric parsing and supplier listings.
import assert from "node:assert/strict";
import worker, { parseUbipharmRows, parseUbipharmStockRows, buildUbipharmSnapshotRows, normalizePromoHeader, parsePromoNumber, parsePromoListingMetrics, parsePromoProductRows, parsePromoSupplierRows, parsePromoOpenOrderLines, isPromoSupplierComplete, getPromoLoginFailure } from "./index.mjs";
const env = { SYNC_TOKEN: "test-token" };
const req = (path, method="GET", token=null) => new Request("https://sync.example"+path, { method, headers: token ? {authorization:"Bearer "+token} : {} });
test("health endpoint reports UBIPHARM read-only extraction mode", async () => { const res=await worker.fetch(req("/health"),env); const data=await res.json(); assert.equal(res.status,200); assert.equal(data.mode,"read-only-portal-extraction"); assert.equal(data.provider,"ubipharm"); });
test("inspect endpoint requires token", async () => { assert.equal((await worker.fetch(req("/inspect/ubipharm","POST"),env)).status,401); });
test("authenticated inspection requires token", async () => { assert.equal((await worker.fetch(req("/inspect/ubipharm/authenticated","POST"),env)).status,401); });
test("extract endpoint requires token", async () => { assert.equal((await worker.fetch(req("/extract/ubipharm","POST"),env)).status,401); });
test("PROMO authenticated inspection requires token", async () => { assert.equal((await worker.fetch(req("/inspect/promo/authenticated","POST"),env)).status,401); });
test("PROMO authenticated inspection is paused until explicitly enabled", async () => { const res=await worker.fetch(req("/inspect/promo/authenticated","POST","test-token"),env); const data=await res.json(); assert.equal(res.status,423); assert.equal(data.status,"promo_sync_paused"); });
test("PROMO authenticated inspection requires configured credentials once enabled", async () => { const enabledEnv={...env,PROMO_SYNC_ENABLED:"true"}; const res=await worker.fetch(req("/inspect/promo/authenticated","POST","test-token"),enabledEnv); const data=await res.json(); assert.equal(res.status,503); assert.equal(data.status,"credentials_missing"); });
test("PROMO initial inspection requires token", async () => { assert.equal((await worker.fetch(req("/inspect/promo","POST"),env)).status,401); });
test("unknown route rejected", async () => { assert.equal((await worker.fetch(req("/inspect/other","POST","test-token"))).status,404); });
test("missing browser binding returns safe configuration status", async () => { const res=await worker.fetch(req("/inspect/ubipharm","POST","test-token"),env); const data=await res.json(); assert.equal(res.status,503); assert.equal(data.status,"browser_binding_missing"); });
test("authenticated route requires configured credentials", async () => { const res=await worker.fetch(req("/inspect/ubipharm/authenticated","POST","test-token"),env); const data=await res.json(); assert.equal(res.status,503); assert.equal(data.status,"credentials_missing"); });
test("extract route requires configured credentials", async () => { const res=await worker.fetch(req("/extract/ubipharm","POST","test-token"),env); const data=await res.json(); assert.equal(res.status,503); assert.equal(data.status,"credentials_missing"); });

test("parses cumulative monthly sales rows from UBIPHARM stats table",()=>{
 const payload={pages:[{tables:[{headers:["","Etab","Produit","Nb mois stock","Stock","Cde en cours","Moy. ventes","Vente mois"],rows:[["","COO","PROTON 20MG GEL B/14\\n8036782","0.00","0","0","0","25"],["","COO","CINET 10MG B/40\\n8003191","3.0","0","0","1","31"]]}]}]};
 const rows=parseUbipharmRows(payload);
 assert.equal(rows.length,2);
 assert.deepEqual(rows.map(r=>[r.code_externe,r.cumul_mois]),[["8036782",25],["8003191",31]]);
});
test("parses the M-1 column separately from current-month sales",()=>{
 const payload={pages:[{tables:[{headers:["Produit","M-1","Vente mois"],rows:[["PROTON 20MG GEL B/14\\n8036782","125","3"]]}]}]};
 const rows=parseUbipharmRows(payload);
 assert.equal(rows.length,1);
 assert.equal(rows[0].cumul_mois,3);
 assert.equal(rows[0].cumul_m1,125);
});
test("first-of-month capture stores M-1 as a previous-month cumulative checkpoint",()=>{
 const rows=[{code_externe:"8036782",produit_source:"PROTON",cumul_mois:2,cumul_m1:125,raw_row:["PROTON","125","2"]}];
 const records=buildUbipharmSnapshotRows(rows,"2026-12-01","2026-12-01");
 assert.equal(records.length,2);
 assert.equal(records[0].mois_reference,"2026-12-01");
 assert.equal(records[1].mois_reference,"2026-11-01");
 assert.equal(records[1].date_capture,"2026-12-01");
 assert.equal(records[1].cumul_mois,125);
 assert.equal(records[1].raw_row.rollover_column,"M-1");
});
test("non-first-day capture does not create a previous-month rollover row",()=>{
 const rows=[{code_externe:"8036782",produit_source:"PROTON",cumul_mois:7,cumul_m1:125,raw_row:[]}];
 assert.equal(buildUbipharmSnapshotRows(rows,"2026-12-02","2026-12-01").length,1);
});
test("ignores rows without product code or numeric cumulative value",()=>{
 const payload={pages:[{tables:[{headers:["Produit","Vente mois"],rows:[["A","4"],["B",""],["No code","2"]]}]}]};
 assert.equal(parseUbipharmRows(payload).length,0);
});


test("PROMO numeric parser preserves zeroes and whitespace thousands",()=>{
 assert.equal(parsePromoNumber("0"),0);
 assert.equal(parsePromoNumber("1 304"),1304);
 assert.equal(parsePromoNumber("1\u00a0304"),1304);
 assert.equal(parsePromoNumber("12,5"),12.5);
 assert.equal(parsePromoNumber(""),null);
});
test("PROMO listing metrics skips CIP/ACL and reads current month sales",()=>{
 const metrics=parsePromoListingMetrics(["836","3","0","842","1157","1254651","811","373","663","1061","698","675"]);
 assert.equal(metrics.stock_total,836);
 assert.equal(metrics.cip_acl_code,"1254651");
 assert.equal(metrics.current_month_sales,1061);
 assert.equal(metrics.average_sales_3_months,698);
 assert.equal(metrics.average_sales_12_months,675);
 assert.deepEqual(metrics.monthly_sales,{m_minus_7:3,m_minus_6:0,m_minus_5:842,m_minus_4:1157,m_minus_3:811,m_minus_2:373,m_minus_1:663});
});
test("PROMO parser detects M orders when mode shares a segment with order reference",()=>{
 const text="16.0.5376\nM ! 3/09/26 ! 1.344 ! 16.0.1.798 ! CO ! 25/10/26 ! ! 16.0.5434\nM ! 13/10/26 ! 992 !";
 const rows=parsePromoOpenOrderLines(text);
 assert.equal(rows.length,2);
 assert.deepEqual(rows.map(x=>x.quantity),[1344,992]);
});
test("PROMO header normalization handles accents",()=>{
 assert.equal(normalizePromoHeader("Quantité commandée"),"quantite commandee");
 assert.equal(normalizePromoHeader("Vente du mois en cours"),"vente du mois en cours");
});
test("PROMO supplier listing parser reads all supplier rows from inline terminal format",()=>{
 const text=[
  "Choix N° de ligne : ENTREE",
  "1 STOCKPHARMA P — 996 — 000 — N",
  "2 STOCKPHARMA P — 996 — 059 — N",
  "3 OZONE/HEALTH AFRICA LTD SARL — 4753 — 000 — N",
  "4 PIEX — 6743 — 059 — N",
  "5 TEDIS — 8948 — 000 — N",
  "6 TEDIS — 8948 — 059 — N"
 ].join("\n");
 const rows=parsePromoSupplierRows(text);
 assert.equal(rows.length,6);
 assert.deepEqual(rows.map(r=>[r.line,r.name,r.code,r.suffix]),[
  [1,"STOCKPHARMA","996","000"],
  [2,"STOCKPHARMA","996","059"],
  [3,"OZONE/HEALTH AFRICA LTD SARL","4753","000"],
  [4,"PIEX","6743","059"],
  [5,"TEDIS","8948","000"],
  [6,"TEDIS","8948","059"]
 ]);
});
test("PROMO completeness requires one verified detail for every listed GTIN",()=>{
 const listing={content:{text:["1","9100001254651","BIO-RITMO AMP 10ML B/20","944","3"].join("\n")}};
 const base={listingComplete:true,detailsComplete:true,productCount:1,expectedProductCount:1,productPages:[listing],productDetails:[{gtin:"9100001254651",detail_verified:true}]};
 assert.equal(isPromoSupplierComplete(base),true);
 assert.equal(isPromoSupplierComplete({...base,productDetails:[]}),false);
 assert.equal(isPromoSupplierComplete({...base,productDetails:[{gtin:"0000000000000",detail_verified:true}]}),false);
 assert.equal(isPromoSupplierComplete({...base,productDetails:[{gtin:"9100001254651",detail_verified:false}]}),false);
});
test("PROMO supplier parser reads the portal's vertical five-line supplier rows",()=>{
 const text=["Choix N° de ligne :","ENTREE","STATISTIQUES FOURNISSEURS","C1","Retour",
 "1","STOCKPHARMA P","996","000","N",
 "2","STOCKPHARMA P","996","059","N",
 "3","OZONE/HEALTH AFRICA LTD SARL","4753","000","N",
 "4","PIEX","6743","059","N",
 "5","TEDIS","8948","000","N",
 "6","TEDIS","8948","059","N"].join("\n");
 const rows=parsePromoSupplierRows(text);
 assert.equal(rows.length,6);
 assert.deepEqual(rows.map(r=>[r.line,r.name,r.code,r.suffix,r.status]),[
  [1,"STOCKPHARMA","996","000","N"],
  [2,"STOCKPHARMA","996","059","N"],
  [3,"OZONE/HEALTH AFRICA LTD SARL","4753","000","N"],
  [4,"PIEX","6743","059","N"],
  [5,"TEDIS","8948","000","N"],
  [6,"TEDIS","8948","059","N"]
 ]);
});
test("PROMO listing parser keeps zero-valued numeric columns and GTIN",()=>{
 const text=[
  "STOCKPHARMA","C9","Choix N° de ligne :","ENTREE",
  "1","9100001254651","BIO-RITMO AMP 10ML B/20",
  "944","3","0","842","1157","1254651","811","265","663","1061","698","675",
  "Lg. CIP/ACL CIP13/ACL/GTIN Libellé du produit Total m-7 m-6 m-5 m-4 m-3 m-2 m-1"
 ].join("\n");
 const rows=parsePromoProductRows(text);
 assert.equal(rows.length,1);
 assert.equal(rows[0].code,"9100001254651");
 assert.deepEqual(rows[0].values,["944","3","0","842","1157","1254651","811","265","663","1061","698","675"]);
});

test("PROMO login rejection is detected from the portal response",()=>{
 const failure=getPromoLoginFailure([{path:"/cgiphl/pw_login.pgm",body:'val=1;error="CPF1394";texterror="CPF1394 User profile cannot sign on."'}]);
 assert.deepEqual(failure,{code:"CPF1394",message:"CPF1394 User profile cannot sign on."});
});
test("PROMO successful login response is not treated as a rejection",()=>{
 assert.equal(getPromoLoginFailure([{path:"/cgiphl/pw_login.pgm",body:"val=0;day=99;limit=30;"}]),null);
});
test("manual sync route rejects unauthenticated requests", async () => {
 const res=await worker.fetch(req("/sync/ubipharm","POST"),env);
 assert.equal(res.status,403);
 const data=await res.json();
 assert.equal(data.status,"forbidden");
});
test("manual sync route supports browser preflight", async () => {
 const res=await worker.fetch(req("/sync/ubipharm","OPTIONS"),env);
 assert.equal(res.status,204);
 assert.equal(res.headers.get("access-control-allow-origin"),"*");
});
test("parses stock, orders and monthly sales from UBIPHARM rows",()=>{
 const payload={pages:[{tables:[{headers:["Produit","Nb mois stock","Stock","Cde en cours","Moy. ventes","Vente mois"],rows:[["PROTON 20MG GEL B/14\\n8036782","2.5","18","4","7.2","25"]]}]}]};
 const rows=parseUbipharmStockRows(payload);
 assert.equal(rows.length,1);
 assert.deepEqual([rows[0].code_externe,rows[0].stock_quantity,rows[0].order_quantity,rows[0].cumulative_quantity],["8036782",18,4,25]);
});
