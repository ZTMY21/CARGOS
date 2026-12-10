import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {summarizeBoxPreparationBatch} from '../src/conditioning-batch-summary.js';
import {attachConditioningWorkspace} from '../src/conditioning-workspace.js';
import {JSDOM} from 'jsdom';
import ExcelJS from 'exceljs';
import {drawBoxBarcode} from '../src/box-code128.js';
import {physicalBoxKey,matchesAssignedBoxCode} from '../src/search.js';
import {createReceptionFixture,appendReceivedBoxes} from '../server/reception-workbook.js';
import {readMasterRows} from '../server/im-master-workbook.js';
import {updateConditioningWorkbooks} from '../server/conditioning-workbooks.js';

test('Code 128 representa el código completo y conserva sus ceros',()=>{
  const dom=new JSDOM('<svg hidden></svg>');
  const svg=dom.window.document.querySelector('svg');
  drawBoxBarcode(svg,'TD0900000019');
  assert.equal(svg.hasAttribute('hidden'),false);
  assert.equal(svg.getAttribute('viewBox'),'0 0 187 58');
  assert.equal(svg.getAttribute('aria-label'),'Código de barras TD0900000019');
  assert.equal(svg.querySelectorAll('rect').length,46);
  for(const code of ['TD0900000019','T0900000019','D0900000019','P 0900-000019','0900000019']){
    assert.equal(physicalBoxKey(code),'0900000019');
    assert.equal(matchesAssignedBoxCode('TD0900000019',code,true),true);
  }
  assert.equal(matchesAssignedBoxCode('TD0900000019','900000019',true),false);
  drawBoxBarcode(svg,'');
  assert.equal(svg.hasAttribute('hidden'),true);
  dom.window.close();
});

test('preparación, primer despacho y retorno actualizan copias sin duplicar filas',async()=>{
  const fixture=await createReceptionFixture();
  const reception=await appendReceivedBoxes(fixture.bytes,[{clave:'9000000200',codigo:'TD9000000200'}],{minimumBoxes:1});
  const archive=new ExcelJS.Workbook(),sheet=archive.addWorksheet('REGISTRO');
  sheet.addRow(['N°','FECHA DE PREPARACIÓN','RESPONSABLE','CÓDIGO DE BARRAS','CARGOS','FECHA DE ENVÍO']);
  sheet.addRow([1,'20/06/2025','OPERADOR','TD0900000019','00123-124-125-126','20/06/2025']);
  const historical=Buffer.from(await archive.xlsx.writeBuffer());
  const common={preparada:'2026-11-08',responsable:'Operador de prueba'};
  const newBox={...common,id:'nueva',codigo:'TD9000000200',origen:'nueva',cargos:['00943','942']};
  const requested={...common,id:'retorno-1',solicitud:'solicitud-1',codigo:'TD0900000019',origen:'solicitada',
    cargos:['00123','124','125','126'],solicitada:'2026-11-02'};
  const first=await updateConditioningWorkbooks(reception.bytes,historical,[newBox,requested]);
  const rows=await readMasterRows(first.maestro,{minimumBoxes:1});
  assert.equal(rows.at(-1).celda,'00943-942');
  assert.equal(rows.at(-1).preparacion,'2026-11-08');
  assert.equal(rows.at(-1).envio,'');
  assert.deepEqual(first.historico,historical);
  const shipment=[{...newBox,enviada:'2026-11-08'},{...requested,enviada:'2026-11-08'}];
  const sent=await updateConditioningWorkbooks(first.maestro,first.historico,shipment);
  const retry=await updateConditioningWorkbooks(sent.maestro,sent.historico,shipment);
  const result=new ExcelJS.Workbook();
  await result.xlsx.load(retry.historico);
  assert.equal(result.worksheets[0].getCell('F2').value,'08/11/2026');
  assert.equal(result.worksheets[0].getCell('K2').value,null);
  assert.equal(result.worksheets[0].getCell('Q2').value,null);
  assert.equal(result.worksheets[0].getCell('D3').value,newBox.codigo);
  assert.deepEqual(retry.historico,sent.historico);
});

test('pantalla recibe Enter, habilita el guardado por año y muestra reintento si falla Excel',async()=>{
  const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const dom=new JSDOM(html);
  globalThis.document=dom.window.document;
  let outcome='inexistente',saves=0,scan;
  const prepared={codigo:'TD0900000019',origen:'nueva',cargos:['00943','942'],preparada:'2026-11-08',
    responsable:'Operador',revision:1,sincronizada:0};
  const repository={
    async conditioning(action,data){
      if(action==='listar')return {nuevas:1,solicitadas:0,preparadas:saves,listado:saves?[prepared]:[]};
      if(action==='buscar'){
        scan=data.p_codigo;
        if(scan==='TD0900000018')return {codigo:scan,origen:'solicitada',status:'no_recibida',cargos:['00943']};
        return {codigo:prepared.codigo,origen:'nueva',status:'disponible'};
      }
      if(action==='cargo'){
        assert.equal(data.p_anio,2025);
        return {status:outcome,codigo:'00943'};
      }
      saves++;
      return prepared;
    },
    async reception(){return null;},
    async conditioningExcel(){throw Error('network');}
  };
  const controller=attachConditioningWorkspace({repository});
  try{
    const get=id=>document.getElementById(id);
    const settle=()=>new Promise(resolve=>setImmediate(resolve));
    controller.activate();
    assert.equal(get('acondCargo1').readOnly,true);
    assert.match(get('acondCargoHint').textContent,/Primero consulta/);
    get('acondScan').value='TD0900000018';
    get('acondScanForm').requestSubmit();
    await settle();
    assert.equal(get('acondCargo1').readOnly,true);
    assert.match(get('acondCargoHint').textContent,/Confirma la recepción/);
    get('acondScan').value='P0900000019';
    get('acondScanForm').requestSubmit();
    await settle();
    assert.equal(scan,'P0900000019');
    assert.equal(get('acondBarcodeCode').textContent,prepared.codigo);
    assert.equal(get('acondBarcode').hasAttribute('hidden'),false);
    assert.equal(get('acondCargo1').readOnly,false);
    assert.match(get('acondCargoHint').textContent,/Enter o la flecha/);
    get('acondYears').querySelector('[value="2025"]').click();
    const cargo=get('acondCargo1');
    cargo.value='943';
    cargo.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Enter'}));
    await settle();
    assert.match(cargo.parentElement.textContent,/No existe el cargo/);
    assert.equal(get('acondSave').disabled,true);
    outcome='disponible';
    cargo.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Enter'}));
    await settle();
    get('acondSave').click();
    await settle();
    assert.equal(saves,1);
    assert.equal(get('acondPrepared').textContent,'1');
    assert.equal(get('acondProgressTrack').hidden,true);
    assert.equal(get('acondRetry').hidden,false);
    assert.match(get('acondList').textContent,/00943-94208\/11\/2026/);
    assert.equal(get('acondSave').disabled,true);
    assert.equal(document.querySelectorAll('#grp-acondicionamiento progress').length,1);
  }finally{
    controller.reset();
    dom.window.close();
    delete globalThis.document;
  }
});

test('Acondicionamiento explica la autorización vencida y recupera el reintento',async()=>{
  const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const dom=new JSDOM(html);
  globalThis.document=dom.window.document;
  let connected=false,calls=0;
  const row={codigo:'T2044214964',origen:'nueva',cargos:['701','705'],revision:1,sincronizada:0};
  const controller=attachConditioningWorkspace({live:true,repository:{
    async conditioning(){return {nuevas:1,solicitadas:0,preparadas:1,listado:[row]};},
    async reception(){return null;},
    async conditioningExcel(){
      calls++;
      if(!connected)throw Object.assign(Error('Google Drive'),{code:'DRIVE_REAUTH_REQUIRED'});
      row.sincronizada=1;
      return {verified:true,count:1};
    }
  }});
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  try{
    controller.activate();await settle();
    const retry=document.getElementById('acondRetry');
    assert.equal(retry.hidden,false);
    retry.click();await settle();
    assert.equal(calls,1);
    assert.match(document.getElementById('acondMessage').textContent,/autorización de Google Drive venció/);
    const link=retry.nextElementSibling;
    assert.equal(link.hidden,false);
    assert.equal(link.getAttribute('href'),'/api/drive-connect?action=start');
    connected=true;
    retry.click();await settle();
    assert.equal(calls,2);
    assert.equal(link.hidden,true);
    assert.equal(retry.hidden,true);
    assert.match(document.getElementById('acondMessage').textContent,/Excel Maestro verificado/);
  }finally{controller.reset();dom.window.close();delete globalThis.document;}
});

test('avance de preparación usa la misma solicitud y el total del Centro de escaneo',async()=>{
  const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const dom=new JSDOM(html);
  globalThis.document=dom.window.document;
  const lecturas=Array.from({length:30},(_,i)=>({
    codigo:'T'+String(9400000000+i),guardado:'2026-11-08',origen:'maestro'
  }));
  const listado=lecturas.slice(0,7).map(({codigo},i)=>({
    codigo:codigo.replace(/^T/,'TD'),origen:'nueva',preparada:'2026-11-08',...(i===0?{}:{solicitud:'vigente'})
  }));
  listado.push({codigo:lecturas[7].codigo,origen:'nueva',solicitud:'anterior',preparada:'2026-11-08'});
  listado.push({codigo:lecturas[8].codigo,origen:'solicitada',preparada:'2026-11-08'});
  const repository={
    async conditioning(){return {nuevas:30,solicitadas:1,preparadas:9,listado};},
    async reception(){return {id:'vigente',cantidad:100,lecturas};},
    async conditioningBatchShipments(){return [
      {codigo:lecturas[9].codigo,origen:'nueva',solicitud:'vigente',enviada:'2026-11-10'},
      {codigo:lecturas[0].codigo,origen:'nueva',solicitud:'vigente',enviada:'2026-11-10'}
    ];}
  };
  const controller=attachConditioningWorkspace({repository});
  try{
    const el=id=>document.getElementById(id);
    const settle=()=>new Promise(resolve=>setImmediate(resolve));
    controller.activate();
    await settle();
    assert.equal(el('acondNew').textContent,'100');
    assert.equal(el('acondReceptionCount').textContent,'30 de 100 registradas · 70 por registrar');
    assert.equal(el('acondPrepared').textContent,'8 de 100');
    assert.equal(el('acondPercent').textContent,'8%');
    const summary=summarizeBoxPreparationBatch(
      {id:'vigente',tipo:'Cajas nuevas para acondicionar',cantidadCajas:100},
      null,await repository.reception(),listado,await repository.conditioningBatchShipments());
    assert.equal(el('acondPrepared').textContent,summary.prepared+' de '+summary.total);
    assert.equal(el('acondPercent').textContent,summary.preparedPct+'%');

    const codigo='T9400000080';
    lecturas.push({codigo,guardado:null,origen:'escaneo'});
    listado.push({codigo,origen:'nueva',solicitud:'vigente',preparada:'2026-11-08'});
    controller.activate();
    await settle();
    assert.equal(el('acondReceptionCount').textContent,'31 de 100 registradas · 69 por registrar');
    assert.equal(el('acondPrepared').textContent,'8 de 100');
    lecturas.at(-1).guardado='2026-11-08';
    controller.activate();
    await settle();
    assert.equal(el('acondPrepared').textContent,'9 de 100');
  }finally{
    controller.reset();
    dom.window.close();
    delete globalThis.document;
  }
});

test('Acondicionamiento deja como historial el requerimiento al preparar la última caja',async()=>{
  const markup=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const dom=new JSDOM(markup);
  globalThis.document=dom.window.document;
  const first={id:'first',numero:'REQ-00001',cantidadCajas:100};
  const second={id:'second',numero:'REQ-00002',cantidadCajas:100};
  const saved=Array.from({length:100},(_,i)=>({codigo:'T'+String(i+1).padStart(10,'0'),
    guardado:'2026-11-13',origen:'nueva',solicitud:first.id,preparada:'2026-11-15'}));
  const work=saved.slice(0,69);
  const control=attachConditioningWorkspace({getRequests:()=>[first,second],repository:{
    async conditioning(){return {nuevas:100,solicitadas:0,preparadas:work.length,listado:work};},
    async reception(action,id){return {id,cantidad:100,lecturas:id===first.id?saved:[]};},
    async conditioningBatchShipments(id){return id===first.id?saved.slice(70).map(row=>({...row,enviada:'2026-11-16'})):[];}
  }});
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const el=id=>document.getElementById(id);
  try{
    control.activate();await settle();
    assert.equal(el('acondPrepared').textContent,'99 de 100');
    assert.equal(el('acondBatchSelection').children.length,2);
    work.push(saved[69]);
    control.activate();await settle();
    assert.equal(el('acondBatchSelection').children.length,1);
    assert.equal(el('acondBatchSelection').firstElementChild.textContent,'REQ-00002');
    assert.match(el('acondClosed').textContent,/REQ-00001 · 100\/100 cajas acondicionadas/);
    assert.equal(el('acondPrepared').textContent,'0 de 100');
  }finally{
    control.reset();dom.window.close();delete globalThis.document;
  }
});

test('modo celular corta lecturas repetidas, valida las filas y confirma solo después del guardado',async()=>{
  const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const dom=new JSDOM(html);
  globalThis.document=dom.window.document;
  let captures,signal,lookups=0,saves=0,releaseSave;
  const code='TD0900000019';
  const repository={
    async conditioning(action,data){
      if(action==='listar')return {nuevas:1,solicitadas:0,preparadas:0,listado:[]};
      if(action==='buscar'){
        lookups++;
        assert.equal(data.p_codigo,'P0900000019');
        return {codigo:code,origen:'nueva',status:'disponible'};
      }
      if(action==='cargo'){
        const cargo=data.p_cargos[0];
        return cargo==='946'?{status:'inexistente'}:{status:'disponible',codigo:cargo};
      }
      assert.equal(action,'preparar');
      assert.equal(data.p_codigo,code);
      assert.equal(data.p_anio,2025);
      assert.deepEqual(data.p_cargos,['945','947']);
      saves++;
      return new Promise(resolve=>{releaseSave=resolve;});
    },
    async reception(){return null;},
    async conditioningExcel(){return {verified:true,count:1};}
  };
  const controller=attachConditioningWorkspace({repository,scanCamera:async(_video,abort,onCode)=>{
    signal=abort;
    captures=onCode;
  }});
  try{
    const el=id=>document.getElementById(id);
    const settle=()=>new Promise(resolve=>setImmediate(resolve));
    controller.activate();
    el('acondMobile').click();
    assert.equal(el('acondKpis').hidden,false);
    el('acondOpenCamera').click();
    assert.equal(el('acondCamera').hidden,false);
    captures('P0900000019');
    captures('P0900000019');
    await settle();
    assert.equal(signal.aborted,true);
    assert.equal(lookups,1);
    assert.match(el('acondReadCode').textContent,/P0900000019.*TD0900000019/);
    el('acondContinue').click();
    el('acondYears').querySelector('[value="2025"]').click();
    el('acondCargo1').value='945';
    el('acondCargo2').value='946';
    el('acondNext').click();
    await settle();
    assert.equal(el('acondSave').hidden,true);
    assert.match(el('acondCargo2').parentElement.textContent,/No existe/);
    el('acondCargo2').value='0945';
    el('acondNext').click();
    await settle();
    assert.equal(el('acondSave').hidden,true);
    assert.match(el('acondCargo2').parentElement.textContent,/Cargo duplicado/);
    el('acondCargo2').value='947';
    el('acondNext').click();
    await settle();
    assert.equal(el('acondSave').hidden,false);
    assert.equal(saves,0);
    el('acondSave').click();
    el('acondSave').click();
    assert.equal(saves,1);
    assert.equal(el('acondDone').hidden,true);
    releaseSave({codigo:code,origen:'nueva',cargos:['945','947'],anios:[2025]});
    await settle();
    assert.equal(el('acondDone').hidden,false);
    assert.equal(el('acondDoneCount').textContent,'2');
    el('acondAnother').click();
    assert.equal(el('acondOpenCamera').hidden,false);
    assert.equal(el('acondCargo1').value,'');
    el('acondLaptop').click();
    assert.equal(el('acondLaptop').getAttribute('aria-pressed'),'true');
    assert.equal(el('acondPreparation').hidden,false);
  }finally{
    controller.reset();
    dom.window.close();
    delete globalThis.document;
  }
});
