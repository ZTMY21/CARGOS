import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import * as XLSX from 'xlsx';
import {attachScanImport} from '../src/scan-import-ui.js';
import {attachInterventionExperience} from '../src/intervention-experience.js';

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
function exampleFile(){
 const book=XLSX.utils.book_new();
 XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([
  ['Fecha','Cargo','Grupo','Codigo'],
  ['30/10/2026','941','1','01-0FF01-0217573'],
  ['31/10/2026','942','1','01-0FF01-0217573'],
  ['31/10/2026','942','1','01-0FF01-0217574']
 ]),'CARGOS NUEVOS 2026');
 const raw=XLSX.write(book,{type:'array',bookType:'xlsx'});
 const bytes=new Uint8Array(raw);
 return {name:'facturas-hoy.xlsx',size:bytes.byteLength,lastModified:17,
  arrayBuffer:async()=>bytes.slice().buffer};
}
function setPayload(event,key,payload){
 Object.defineProperty(event,key,{configurable:true,value:payload});
 return event;
}
async function withApp(work){
 const dom=new JSDOM(html);
 const saved=globalThis.document;
 globalThis.document=dom.window.document;
 let called=0;
 try{
  attachScanImport({supabase:{auth:{getSession:async()=>{called++;throw Error('No debe llamarse la API en preview');}}},
   isAdmin:()=>true,appReady:()=>true,isPreview:()=>true});
  const ui=attachInterventionExperience({doc:dom.window.document});
  try{await work({dom,doc:dom.window.document,apiCalls:()=>called});}
  finally{ui.disconnect();}
 }finally{globalThis.document=saved;dom.window.close();}
}
async function until(condition){
 for(let i=0;i<150;i++){
  if(condition())return;
  await new Promise(resolve=>setTimeout(resolve,10));
 }
 throw Error('La validación del Excel no terminó.');
}
test('arrastrar un Excel al cuadro lo selecciona y permite validar 942, sin carga automática',async()=>{
 await withApp(async({dom,doc,apiCalls})=>{
  const zone=doc.getElementById('ivDropzone'),excel=exampleFile();
  const drag=new dom.window.Event('dragover',{bubbles:true,cancelable:true});
  setPayload(drag,'dataTransfer',{files:[excel],dropEffect:'none'});
  zone.dispatchEvent(drag);
  assert.equal(drag.defaultPrevented,true);
  assert.equal(zone.classList.contains('is-dragging'),true);
  const drop=setPayload(new dom.window.Event('drop',{bubbles:true,cancelable:true}),
    'dataTransfer',{files:[excel]});
  zone.dispatchEvent(drop);
  assert.equal(drop.defaultPrevented,true);
  assert.equal(zone.classList.contains('is-dragging'),false);
  assert.equal(zone.dataset.droppedFileName,'facturas-hoy.xlsx');
  assert.equal(doc.getElementById('scanFileName').textContent,'facturas-hoy.xlsx');
  assert.equal(doc.getElementById('scanSave').disabled,true);
  assert.equal(doc.getElementById('scanSummary').hidden,true);
  doc.getElementById('scanValidate').click();
  await until(()=>doc.getElementById('scanStage').textContent.includes('Validación terminada'));
  assert.equal(doc.getElementById('scanCrossCargo').textContent,'1');
  assert.equal(doc.getElementById('scanValid').textContent,'2');
  assert.match(doc.getElementById('scanSample').textContent,/942/);
  assert.equal(doc.getElementById('scanSave').disabled,true);
  assert.equal(apiCalls(),0);
 });
});
test('pegar un archivo con Ctrl+V en el cuadro lo selecciona sin crear cargos',async()=>{
 await withApp(async({dom,doc})=>{
  const zone=doc.getElementById('ivDropzone'),excel=exampleFile();
  const paste=setPayload(new dom.window.Event('paste',{bubbles:true,cancelable:true}),
    'clipboardData',{files:[excel]});
  zone.dispatchEvent(paste);
  assert.equal(paste.defaultPrevented,true);
  assert.equal(doc.getElementById('scanFileName').textContent,'facturas-hoy.xlsx');
  assert.equal(doc.getElementById('scanSave').disabled,true);
  assert.equal(doc.getElementById('scanSummary').hidden,true);
 });
});
test('rechaza tipos inválidos y múltiples archivos sin perder el archivo anterior',async()=>{
 await withApp(async({dom,doc})=>{
  const zone=doc.getElementById('ivDropzone'),excel=exampleFile();
  zone.dispatchEvent(setPayload(new dom.window.Event('drop',{bubbles:true,cancelable:true}),
    'dataTransfer',{files:[excel]}));
  const dropped=doc.getElementById('scanFileName').textContent;
  zone.dispatchEvent(setPayload(new dom.window.Event('drop',{bubbles:true,cancelable:true}),
    'dataTransfer',{files:[{...excel,name:'archivo.pdf'}]}));
  assert.match(doc.getElementById('ivFileStatus').textContent,/Solo se permiten/);
  assert.equal(doc.getElementById('scanFileName').textContent,dropped);
  zone.dispatchEvent(setPayload(new dom.window.Event('drop',{bubbles:true,cancelable:true}),
    'dataTransfer',{files:[excel,excel]}));
  assert.match(doc.getElementById('ivFileStatus').textContent,/único archivo/);
  assert.equal(doc.getElementById('scanSave').disabled,true);
 });
});
test('el selector normal sigue funcionando y reemplaza al Excel arrastrado',async()=>{
 await withApp(async({dom,doc})=>{
  const zone=doc.getElementById('ivDropzone'),input=doc.getElementById('scanFile');
  zone.dispatchEvent(setPayload(new dom.window.Event('drop',{bubbles:true,cancelable:true}),
    'dataTransfer',{files:[exampleFile()]}));
  Object.defineProperty(input,'files',{configurable:true,value:[{name:'nuevo.xlsx',size:100,lastModified:23}]});
  input.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
  assert.equal(zone.dataset.droppedFileName,undefined);
  assert.equal(doc.getElementById('scanFileName').textContent,'nuevo.xlsx');
  assert.equal(doc.getElementById('scanSave').disabled,true);
 });
});

test('Resultados muestra cargos nuevos aunque la verificación de Drive falle y bloquea Confirmar',async()=>{
 const dom=new JSDOM(html),doc=dom.window.document;
 const oldDocument=globalThis.document,oldFetch=globalThis.fetch;
 let requested=0,posts=0;
 globalThis.document=doc;
 globalThis.fetch=async(url,options={})=>{
  requested++;
  if(options.method==='POST')posts++;
  return Response.json({error:'DRIVE_NO_PREPARADO'},{status:503});
 };
 const supabase={auth:{getSession:async()=>({data:{session:{access_token:'token'}}})}};
 const ui=(()=>{
  attachScanImport({supabase,isAdmin:()=>true,appReady:()=>true,isPreview:()=>false});
  return attachInterventionExperience({doc});
 })();
 try{
  const zone=doc.getElementById('ivDropzone'),excel=exampleFile();
  zone.dispatchEvent(setPayload(new dom.window.Event('drop',{bubbles:true,cancelable:true}),
    'dataTransfer',{files:[excel]}));
  await until(()=>doc.getElementById('scanResultStatus').textContent.includes('preliminares'));
  assert.equal(doc.getElementById('scanCrossCargo').textContent,'1');
  assert.equal(doc.getElementById('scanValid').textContent,'2');
  assert.equal(doc.getElementById('scanSummary').hidden,false);
  assert.match(doc.getElementById('scanSample').textContent,/942/);
  assert.equal(doc.getElementById('scanSave').disabled,true);
  assert.equal(requested,1);
  assert.equal(posts,0);
 }finally{
  ui.disconnect();globalThis.document=oldDocument;globalThis.fetch=oldFetch;dom.window.close();
 }
});
test('Resultados aparece automáticamente sin pulsar Validar cuando se elige archivo',async()=>{
 await withApp(async({dom,doc})=>{
  const input=doc.getElementById('scanFile'),excel=exampleFile();
  Object.defineProperty(input,'files',{configurable:true,value:[excel]});
  input.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
  await until(()=>doc.getElementById('scanStage').textContent.includes('Validación terminada'));
  assert.equal(doc.getElementById('scanSummary').hidden,false);
  assert.equal(doc.getElementById('scanCrossCargo').textContent,'1');
  assert.equal(doc.getElementById('scanSave').disabled,true);
 });
});

test('si la carga supera el tiempo del servidor conserva el Excel para revalidar',async()=>{
 const dom=new JSDOM(html),doc=dom.window.document;
 const oldDocument=globalThis.document,oldFetch=globalThis.fetch,oldConfirm=globalThis.confirm;
 globalThis.document=doc;
 globalThis.confirm=()=>true;
 globalThis.fetch=async(_url,options={})=>options.method==='GET'
   ?Response.json({original:{lastCargo:941,cargos:[941]},depurado:{lastCargo:941,cargos:[941]},
     indexedLastCargo:941,indexedCargos:[],writesEnabled:true})
   :new Response('Gateway Timeout',{status:504,headers:{'Content-Type':'text/plain'}});
 try{
  attachScanImport({supabase:{auth:{getSession:async()=>({data:{session:{access_token:'test-only'}}})}},
    isAdmin:()=>true,appReady:()=>true,isPreview:()=>false});
  const ui=attachInterventionExperience({doc});
  try{
   const zone=doc.getElementById('ivDropzone');
   zone.dispatchEvent(setPayload(new dom.window.Event('drop',{bubbles:true,cancelable:true}),
     'dataTransfer',{files:[exampleFile()]}));
   await until(()=>doc.getElementById('scanSave').disabled===false);
   doc.getElementById('scanSave').click();
   await until(()=>doc.getElementById('scanStatus').textContent.includes('agotó el tiempo'));
   assert.match(doc.getElementById('scanStatus').textContent,/Valida otra vez/);
   assert.equal(doc.getElementById('scanFileName').textContent.startsWith('facturas-hoy.xlsx'),true);
   assert.equal(doc.getElementById('scanSave').disabled,true);
  }finally{ui.disconnect();}
 }finally{
  globalThis.document=oldDocument;globalThis.fetch=oldFetch;globalThis.confirm=oldConfirm;
  dom.window.close();
 }
});

test('tras confirmar los dos Excel y el índice, se refrescan los KPI sin nueva carga',async()=>{
 const dom=new JSDOM(html),doc=dom.window.document;
 const oldDocument=globalThis.document,oldFetch=globalThis.fetch,oldConfirm=globalThis.confirm;
 let updates=[], refreshed=0;
 globalThis.document=doc;
 globalThis.confirm=()=>true;
 globalThis.fetch=async(url,options={})=>{
   if(options.method==='GET')return Response.json({
     original:{lastCargo:941,cargos:[941]},depurado:{lastCargo:941,cargos:[941]},
     indexedLastCargo:941,indexedCargos:[],writesEnabled:true
   });
   const body=JSON.parse(options.body||'{}');
   updates.push(body.action+':'+(body.target||'index'));
   return Response.json({verified:true,indexed:true,saved:2});
 };
 try{
  attachScanImport({supabase:{auth:{getSession:async()=>({data:{session:{access_token:'test-only'}}})}},
    isAdmin:()=>true,appReady:()=>true,isPreview:()=>false,
    onCompleted:async()=>{refreshed++;}});
  const ui=attachInterventionExperience({doc});
  try{
   const zone=doc.getElementById('ivDropzone');
   zone.dispatchEvent(setPayload(new dom.window.Event('drop',{bubbles:true,cancelable:true}),
     'dataTransfer',{files:[exampleFile()]}));
   await until(()=>doc.getElementById('scanSave').disabled===false);
   assert.equal(refreshed,0,'selección y vista previa no refrescan métricas');
   assert.equal(updates.length,0,'vista previa no escribe libros');
   doc.getElementById('scanSave').click();
   await until(()=>refreshed===1);
   assert.deepEqual(updates,['commit:original','commit:depurado','finalize:index']);
   assert.equal(doc.getElementById('scanSave').disabled,true);
  }finally{ui.disconnect();}
 }finally{
  globalThis.document=oldDocument;globalThis.fetch=oldFetch;
  globalThis.confirm=oldConfirm;dom.window.close();
 }
});

test('primer cargo 2027 comprueba ambos libros antes de escribir y respeta Confirmar carga',async()=>{
 const dom=new JSDOM(html),doc=dom.window.document;
 const oldDocument=globalThis.document,oldFetch=globalThis.fetch,oldConfirm=globalThis.confirm;
 const actions=[];let refreshed=0;
 globalThis.document=doc;globalThis.confirm=()=>true;
 globalThis.fetch=async(_url,options={})=>{
  if(options.method==='GET')return Response.json({
    original:{cargos:[958]},depurado:{cargos:[958]},indexedLastCargo:958,indexedCargos:[958],indexedYears:{958:2026},supportedYears:[2026,2027],writesEnabled:true
  });
  const b=JSON.parse(options.body);
  actions.push(b.action+':'+(b.target||'index'));
  return Response.json({verified:true,preflight:b.action==='preflight',indexed:true,saved:b.action==='preflight'?0:1});
 };
 try{
  attachScanImport({supabase:{auth:{getSession:async()=>({data:{session:{access_token:'test-only'}}})}},isAdmin:()=>true,appReady:()=>true,isPreview:()=>false,onCompleted:async()=>{refreshed++;}});
  doc.getElementById('scanPaste').value='01/01/2027\t959\t1\tDEMO';
  doc.getElementById('scanValidate').click();
  await until(()=>!doc.getElementById('scanSave').disabled);
  assert.deepEqual(actions,[]);
  doc.getElementById('scanSave').click();
  await until(()=>refreshed===1);
  assert.deepEqual(actions,['preflight:original','preflight:depurado','commit:original','commit:depurado','finalize:index']);
 }finally{
  globalThis.document=oldDocument;globalThis.fetch=oldFetch;globalThis.confirm=oldConfirm;dom.window.close();
 }
});
test('primer cargo 2027 no escribe si la comprobación del depurado falla',async()=>{
 const dom=new JSDOM(html),doc=dom.window.document;
 const oldDocument=globalThis.document,oldFetch=globalThis.fetch,oldConfirm=globalThis.confirm;
 const actions=[];
 globalThis.document=doc;globalThis.confirm=()=>true;
 globalThis.fetch=async(_url,options={})=>{
  if(options.method==='GET')return Response.json({
    original:{cargos:[958]},depurado:{cargos:[958]},indexedLastCargo:958,indexedCargos:[958],indexedYears:{958:2026},supportedYears:[2026,2027],writesEnabled:true
  });
  const b=JSON.parse(options.body);
  actions.push(b.action+':'+b.target);
  return b.target==='depurado'?Response.json({error:'ESTRUCTURA_2027_INCOMPATIBLE'},{status:409}):Response.json({verified:true,preflight:true,saved:0});
 };
 try{
  attachScanImport({supabase:{auth:{getSession:async()=>({data:{session:{access_token:'test-only'}}})}},isAdmin:()=>true,appReady:()=>true,isPreview:()=>false});
  doc.getElementById('scanPaste').value='01/01/2027\t959\t1\tDEMO';
  doc.getElementById('scanValidate').click();
  await until(()=>!doc.getElementById('scanSave').disabled);
  doc.getElementById('scanSave').click();
  await until(()=>doc.getElementById('scanStatus').textContent.includes('ESTRUCTURA_2027_INCOMPATIBLE'));
  assert.deepEqual(actions,['preflight:original','preflight:depurado']);
  assert.equal(doc.getElementById('scanSave').disabled,true);
 }finally{
  globalThis.document=oldDocument;globalThis.fetch=oldFetch;globalThis.confirm=oldConfirm;dom.window.close();
 }
});
