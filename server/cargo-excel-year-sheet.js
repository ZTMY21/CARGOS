import {SCAN_HEADERS} from '../src/scan-rows.js';
const main='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const office='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg='http://schemas.openxmlformats.org/package/2006/relationships';
const content='application/vnd.openxmlformats-officedocument.spreadsheetml.';
const declaration='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const label='CARGOS NUEVOS 2027';
const tableName='TablaConsolidada2027';
const attribute=(xml,key)=>xml.match(new RegExp('(?:^|\\s)'+key+'="([^"]*)"'))?.[1];
const append=(xml,close,addition)=>{
  if(xml.split(close).length!==2)throw Error('ESTRUCTURA_2027_INCOMPATIBLE');
  return xml.replace(close,addition+close);
};
const part=(base,target)=>{
  if(!target)throw Error('RELACION_2027_INCOMPLETA');
  const path=target.startsWith('/')?target.slice(1):base+target;
  const stack=[];
  for(const section of path.split('/')){
    if(section==='..'){if(!stack.length)throw Error('RUTA_2027_INVALIDA');stack.pop();}
    else if(section&&section!=='.')stack.push(section);
  }
  return stack.join('/');
};
const read=(zip,path)=>{
  if(!zip.file(path))throw Error('PARTE_2027_NO_IDENTIFICADA');
  return zip.file(path).async('string');
};
const relationship=(xml,id,type)=>{
  const matches=[...xml.matchAll(/<Relationship\b[^>]*\/>/g)].map(x=>x[0])
    .filter(x=>(!id||attribute(x,'Id')===id)&&attribute(x,'Type')===office+'/'+type);
  if(matches.length!==1)throw Error('RELACION_2027_INCOMPATIBLE');
  return attribute(matches[0],'Target');
};
export async function find2027(zip,workbook){
  const sheets=[...workbook.matchAll(/<sheet\b[^>]*\/>/g)].map(x=>x[0]).filter(x=>attribute(x,'name')===label);
  if(!sheets.length)return null;
  if(sheets.length!==1)throw Error('HOJA_2027_DUPLICADA');
  const id=attribute(sheets[0],'r:id');
  if(!id)throw Error('RELACION_2027_INCOMPLETA');
  const rels=await read(zip,'xl/_rels/workbook.xml.rels');
  const sheet=part('xl/',relationship(rels,id,'worksheet'));
  const xml=await read(zip,sheet);
  const tableParts=[...xml.matchAll(/<tablePart\b[^>]*\/>/g)];
  if(tableParts.length!==1)throw Error('TABLA_2027_NO_IDENTIFICADA');
  const tableRel=attribute(tableParts[0][0],'r:id');
  if(!tableRel)throw Error('RELACION_2027_INCOMPLETA');
  const base=sheet.slice(0,sheet.lastIndexOf('/')+1);
  const sheetRels=await read(zip,base+'_rels/'+sheet.slice(base.length)+'.rels');
  const table=part(base,relationship(sheetRels,tableRel,'table'));
  const tableXml=await read(zip,table);
  if(attribute(tableXml.match(/<table\b[^>]*>/)?.[0]||'', 'name')!==tableName)
    throw Error('TABLA_2027_NO_IDENTIFICADA');
  return {sheet,table,xml,tableXml};
}
export async function create2027(zip,workbook,legacy){
  if(await find2027(zip,workbook))throw Error('HOJA_2027_DUPLICADA');
  const relPath='xl/_rels/workbook.xml.rels',ctPath='[Content_Types].xml';
  const rels=await read(zip,relPath),types=await read(zip,ctPath);
  const ids=[...workbook.matchAll(/\bsheetId="(\d+)"/g)].map(x=>Number(x[1]));
  const relIds=[...rels.matchAll(/\bId="rId(\d+)"/g)].map(x=>Number(x[1]));
  if(!ids.length||!relIds.length||!workbook.includes('xmlns:r='))throw Error('ESTRUCTURA_2027_INCOMPATIBLE');
  const sheetId=Math.max(...ids)+1,rId='rId'+(Math.max(...relIds)+1);
  const sheet='xl/worksheets/sheetCargo2027.xml',table='xl/tables/tableCargo2027.xml';
  const sheetRels='xl/worksheets/_rels/sheetCargo2027.xml.rels';
  if([sheet,table,sheetRels].some(p=>zip.file(p)))throw Error('PARTES_2027_YA_EXISTEN');
  const tableIds=[];
  for(const path of Object.keys(zip.files).filter(p=>/^xl\/tables\/[^/]+\.xml$/.test(p))){
    const xml=await read(zip,path),tag=xml.match(/<table\b[^>]*>/)?.[0]||'';
    const n=Number(attribute(tag,'id'));
    if(!Number.isSafeInteger(n)||n<1||[attribute(tag,'name'),attribute(tag,'displayName')].includes(tableName))
      throw Error('TABLAS_EXISTENTES_INCOMPATIBLES');
    tableIds.push(n);
  }
  const tableId=Math.max(0,...tableIds)+1;
  const newWorkbook=append(workbook,'</sheets>', '<sheet name="'+label+'" sheetId="'+sheetId+'" r:id="'+rId+'"/>');
  const newRels=append(rels,'</Relationships>','<Relationship Id="'+rId+'" Type="'+office+'/worksheet" Target="worksheets/sheetCargo2027.xml"/>');
  const newTypes=append(types,'</Types>','<Override PartName="/'+sheet+'" ContentType="'+content+'worksheet+xml"/><Override PartName="/'+table+'" ContentType="'+content+'table+xml"/>');
  const header=legacy.xml.match(/<row\b[^>]*\br="1"[^>]*>[\s\S]*?<\/row>/)?.[0]||'';
  const headers=SCAN_HEADERS.map((h,i)=>{
    const col='ABCDEFGHIJK'[i],tag=header.match(new RegExp('<c\\b[^>]*\\br="'+col+'1"[^>]*>'))?.[0]||'';
    const style=attribute(tag,'s');
    return '<c r="'+col+'1"'+(style?' s="'+style+'"':'')+' t="inlineStr"><is><t>'+h+'</t></is></c>';
  }).join('');
  const cols=legacy.xml.match(/<cols>[\s\S]*?<\/cols>/)?.[0]||'';
  const xml=declaration+'<worksheet xmlns="'+main+'" xmlns:r="'+office+'"><dimension ref="A1:K1"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>'+cols+'<sheetData><row r="1">'+headers+'</row></sheetData><tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>';
  const tableXml=declaration+'<table xmlns="'+main+'" id="'+tableId+'" name="'+tableName+'" displayName="'+tableName+'" ref="A1:K1" totalsRowShown="0"><autoFilter ref="A1:K1"/><tableColumns count="11">'+SCAN_HEADERS.map((h,i)=>'<tableColumn id="'+(i+1)+'" name="'+h+'"/>').join('')+'</tableColumns><tableStyleInfo name="TableStyleMedium2" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>';
  zip.file('xl/workbook.xml',newWorkbook);
  zip.file(relPath,newRels);
  zip.file(ctPath,newTypes);
  zip.file(sheet,xml);
  zip.file(table,tableXml);
  zip.file(sheetRels,declaration+'<Relationships xmlns="'+pkg+'"><Relationship Id="rId1" Type="'+office+'/table" Target="../tables/tableCargo2027.xml"/></Relationships>');
  return {sheet,table,xml,tableXml};
}
