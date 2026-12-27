import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {readScanWorkbook} from '../src/scan-workbook.js';
import {SCAN_HEADERS,validateScanRows} from '../src/scan-rows.js';
import {planCargoImport} from '../src/scan-cargo-plan.js';
import {inspectMaster,appendMasterCargo,replaceLastMasterCargo} from '../server/cargo-excel-book.js';
const office='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg='http://schemas.openxmlformats.org/package/2006/relationships';
const makeRow=(d,c,n='DEMO')=>[d,String(c),'1',n,'','','2','FACTURA','','',''];
const plans={original:{cargos:[958]},depurado:{cargos:[958]},indexedCargos:[958],indexedLastCargo:958,indexedYears:{958:2026}};
const ready=rows=>validateScanRows(rows,50000).ready;
test('continúa la secuencia entre diciembre y enero y bloquea saltos/reuso de otro año',()=>{
  const r=planCargoImport(ready([makeRow('31/12/2026',959),makeRow('01/01/2027',960)]),plans);
  assert.deepEqual(r.cargos.map(x=>x.cargo),[959,960]);
  assert.throws(()=>planCargoImport(ready([makeRow('01/01/2027',960)]),plans),/Falta el cargo 959/);
  assert.equal(planCargoImport(ready([makeRow('01/01/2027',958)]),plans).invalid.length,1);
  assert.throws(()=>planCargoImport(ready([makeRow('01/01/2027',959),makeRow('31/12/2026',960)]),plans),/retroceder/);
});
test('reintento parcial e indexación 2027 sin duplicar',()=>{
 const r=ready([makeRow('01/01/2027',959)]);
 const p=planCargoImport(r,{...plans,original:{cargos:[958,959]}});
 assert.deepEqual(p.cargos[0].missing,{original:false,depurado:true});
 const done=planCargoImport(r,{...plans,original:{cargos:[958,959]},depurado:{cargos:[958,959]},indexedCargos:[958,959],indexedLastCargo:959,indexedYears:{958:2026,959:2027}});
 assert.equal(done.cargos.length,0);
});
test('lector reúne ambas hojas anuales y no confunde el primer cargo 2027',async()=>{
 const b=XLSX.utils.book_new();
 XLSX.utils.book_append_sheet(b,XLSX.utils.aoa_to_sheet([SCAN_HEADERS,makeRow('31/12/2026',959)]),'CARGOS NUEVOS 2026');
 XLSX.utils.book_append_sheet(b,XLSX.utils.aoa_to_sheet([SCAN_HEADERS,makeRow('01/01/2027',960)]),'CARGOS NUEVOS 2027');
 const f=new File([XLSX.write(b,{type:'array',bookType:'xlsx'})],'prueba.xlsx');
 const data=await readScanWorkbook(f,{minCargo:958});
 assert.equal(data.count,2);
 assert.deepEqual(data.rows.map(r=>Number(r[1])),[959,960]);
});
async function fixture(macro){
 const z=new JSZip();
 z.file('xl/workbook.xml','<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="'+office+'"><sheets><sheet name="CARGOS NUEVOS 2026" sheetId="1" r:id="rId1"/><sheet name="Histórico" sheetId="2" r:id="rId2"/></sheets></workbook>');
 z.file('xl/_rels/workbook.xml.rels','<Relationships xmlns="'+pkg+'"><Relationship Id="rId1" Type="'+office+'/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="'+office+'/worksheet" Target="worksheets/sheet2.xml"/></Relationships>');
 z.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
 z.file('xl/worksheets/sheet1.xml','<worksheet><dimension ref="A1:K2"/><sheetData><row r="1"></row><row r="2"><c r="B2" s="3"><v>958</v></c></row></sheetData></worksheet>');
 z.file('xl/worksheets/sheet2.xml','HISTORICO');
 z.file('xl/tables/table1.xml','<table name="TablaConsolidada" id="1" ref="A1:K2"><autoFilter ref="A1:K2"/></table>');
 if(macro)z.file('xl/vbaProject.bin',Buffer.from('MACRO'));
 return z.generateAsync({type:'nodebuffer'});
}
test('crea hoja 2027 una vez en ambas variantes, conserva hoja 2026 y recupera último cargo',async()=>{
 for(const target of ['original','depurado']){
  const b=await fixture(target==='original');
  const old=await JSZip.loadAsync(b);
  const x=await appendMasterCargo(b,target,959,[makeRow('01/01/2027',959)]);
  const one=await inspectMaster(x.bytes,target,2027);
  assert.equal(one.lastCargo,959);assert.equal(one.rows,2);assert.equal(one.cargoYears[959],2027);
  await assert.rejects(appendMasterCargo(x.bytes,target,959,[makeRow('31/12/2026',959)]),/CARGO_Y_ANIO/);
  await assert.rejects(appendMasterCargo(x.bytes,target,960,[makeRow('31/12/2026',960)]),/YA_SE_INICIO/);
  const retry=await appendMasterCargo(x.bytes,target,959,[makeRow('01/01/2027',959)]);
  assert.equal(retry.alreadyExists,true);
  const replaced=await replaceLastMasterCargo(x.bytes,target,959,[makeRow('01/01/2027',959,'DEMO-CORREGIDO')]);
  const y=await appendMasterCargo(replaced.bytes,target,960,[makeRow('02/01/2027',960)]);
  const after=await inspectMaster(y.bytes,target,2027);
  assert.equal(after.rows,3);assert.equal(after.lastCargo,960);
  const z=await JSZip.loadAsync(y.bytes);
  for(const path of ['xl/worksheets/sheet1.xml','xl/tables/table1.xml','xl/worksheets/sheet2.xml',...(target==='original'?['xl/vbaProject.bin']:[])])
    assert.deepEqual(await z.file(path).async('nodebuffer'),await old.file(path).async('nodebuffer'));
  assert.equal((await z.file('xl/workbook.xml').async('string')).match(/name="CARGOS NUEVOS 2027"/g).length,1);
 }
});
test('RPC 2027 conserva registros e índice, bloquea año cruzado y acceso anónimo',async()=>{
 const db=new PGlite();
 await db.exec(`
 create role anon; create role authenticated;
 create schema auth; create schema private;
 create function auth.uid() returns uuid language sql as 'select case when current_setting(''test.uid'',true)=''ok'' then ''00000000-0000-0000-0000-000000000001''::uuid end';
 create function private.kardex_has_access(boolean) returns boolean language sql as 'select true';
 create table auth.users(id uuid,email text);
 insert into auth.users values('00000000-0000-0000-0000-000000000001','test@example.invalid');
 create table public.documentos(id uuid default gen_random_uuid(),kardex text default 'TEST',tipo_doc text,periodo date,ubicacion text,cargos text[],usuario text,hoja_origen text,fecha_origen date,anio_origen integer,clave_origen text,datos_origen jsonb,facturas text,cantidad_facturas int generated always as (cardinality(string_to_array(facturas,','))) stored,folios int);
 insert into public.documentos(cargos,anio_origen,fecha_origen,periodo,clave_origen,hoja_origen,facturas) values(array['958'],2026,'2026-12-31','2026-12-31','legacy','CARGOS NUEVOS 2026','DEMO');
 `);
 await db.exec(readFileSync(new URL('../db/proposals/cargos-2027.sql',import.meta.url),'utf8'));
 await assert.rejects(db.query('select public.kardex_excel_estado()'),/Acceso administrativo/);
 await db.exec("set test.uid='ok'");
 let data=await db.query('select public.kardex_excel_estado() as data');
 assert.equal(data.rows[0].data.indexedLastCargo,958);
 assert.deepEqual(data.rows[0].data.supportedYears,[2026,2027]);
 const q=(year,cargo,date)=>db.query('select public.kardex_excel_finalizar($1,$2,$3,$4,$5) as data',[year,String(cargo),date,1,{"DEMO":["1"]}]);
 await assert.rejects(q(2027,958,'2027-01-01'),/OTRO_ANIO/);
 await q(2027,959,'2027-01-01');
 const repeat=await q(2027,959,'2027-01-01');assert.equal(repeat.rows[0].data.ya_registrado,true);
 await assert.rejects(q(2026,960,'2026-12-31'),/YA_SE_INICIO/);
 const check=await db.query('select cargos,anio_origen,hoja_origen from public.documentos order by anio_origen');
 assert.deepEqual(check.rows.map(r=>[r.cargos[0],r.anio_origen,r.hoja_origen]),[['958',2026,'CARGOS NUEVOS 2026'],['959',2027,'CARGOS NUEVOS 2027']]);
 await db.close();
});
