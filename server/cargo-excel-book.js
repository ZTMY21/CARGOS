import JSZip from 'jszip';
import {createHash} from 'node:crypto';
import {find2027,create2027} from './cargo-excel-year-sheet.js';
import {normalizeDate} from '../src/scan-rows.js';

export const MASTERS=Object.freeze({
  original:{id:'1E4wmCkdei32i6NEcLh4ztQaK8_fOz5u3',name:'Lista de Cargos 2021-2026(2).xlsm',
    mime:'application/vnd.ms-excel.sheet.macroenabled.12'},
  depurado:{id:'16s2rreNgACVhPsckh8-vSFUwWMjcpvwr',name:'Lista_de_Cargos_2021-2026_DEPURADO_2026_SIN_MACROS.xlsx',
    mime:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}
});
const SHEET='xl/worksheets/sheet1.xml',TABLE='xl/tables/table1.xml';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const normalizedCode=s=>String(s??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9]/g,'');
const escapeXml=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));

const normalizeInputRow=row=>row.map((v,index)=>{
  const value=String(v??'').trim();
  if([1,2,6].includes(index)&&/^\d+$/.test(value))return String(Number(value));
  return index===0?value.replace(/\//g,'-'):value;
});
export function cargoFingerprint(rows){
  return createHash('sha256').update(JSON.stringify(rows.map(normalizeInputRow))).digest('hex');
}
function decodeCellXml(xml){
  const v=xml.match(/<is><t(?:\s[^>]*)?>([\s\S]*?)<\/t><\/is>/)?.[1]??
    xml.match(/<v>([\s\S]*?)<\/v>/)?.[1]??'';
  return v.replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'");
}
function rawRowValues(xml,rowNumber,shared=null){
  return [...'ABCDEFGHIJK'].map(col=>{
    const regex=new RegExp('<c\\b[^>]*r="'+col+rowNumber+'"[^>]*(?:\\/>|>([\\s\\S]*?)<\\/c>)');
    const matched=xml.match(regex);
    const value=decodeCellXml(matched?.[1]||'');
    if(shared&&matched&&/\bt="s"/.test(matched[0].split('>')[0])){
      const i=Number(value);
      if(!Number.isSafeInteger(i)||i<0||i>=shared.length)throw Error('CADENA_COMPARTIDA_2027_INVALIDA');
      return shared[i];
    }
    return value;
  });
}

function extractBook(xml,table,{year=null,shared=null}={}){
  // La dimensión es opcional en OOXML: Excel puede guardar un .xlsm sin ella.
  // La tabla consolidada es la fuente del rango, y no se modifica el histórico.
  const tableRef=table.match(/<table\b[^>]*\bref="A1:K(\d+)"/)?.[1];
  const dimension=xml.match(/<dimension\b[^>]*\bref="A1:K(\d+)"\s*\/>/);
  if(!tableRef||(/<dimension\b/.test(xml)&&!dimension))
    throw Error('CABECERAS_MAESTRAS_INCOMPATIBLES');
  const count=Number(tableRef);
  if(dimension&&Number(dimension[1])!==count)
    throw Error('RANGO_MAESTRO_NO_COINCIDE');
  if(count<1||count>1048576)throw Error('RANGO_MAESTRO_INVALIDO');
  const cargoRows=new Map(),codes=new Map(),details=new Map();
  let lastRow=0,lastDataRowXml='';
  for(const match of xml.matchAll(/<row\b[^>]*\br="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)){
    const rowNumber=Number(match[1]),part=match[2];
    if(rowNumber<=lastRow||rowNumber>count)throw Error('FILAS_MAESTRAS_FUERA_DE_RANGO');
    lastRow=rowNumber;
    if(rowNumber<2)continue;
    // El original conserva cargos históricos como 653.0 y filas de formato vacías.
    const found=part.match(/<c\s+[^>]*r="B\d+"[^>]*><v>(\d+(?:\.0+)?)<\/v><\/c>/);
    if(!found){
      if(/<(?:v|is|f)\b/.test(part))throw Error('CARGO_INVALIDO_EN_MAESTRO');
      continue; // Solo filas sin valores ni fórmulas; nunca saltar datos.
    }
    const cargo=Number(found[1]);
    if(!Number.isSafeInteger(cargo)||cargo<1)throw Error('CARGO_INVALIDO_EN_MAESTRO');
    cargoRows.set(cargo,(cargoRows.get(cargo)||0)+1);
    lastDataRowXml=match[0];
    if(cargo>=942){
      const raw=rawRowValues(part,rowNumber,shared);
      if(year&&(!normalizeDate(raw[0])||Number(normalizeDate(raw[0]).iso.slice(0,4))!==year))
        throw Error('FECHA_DEL_CARGO_2027_INVALIDA');
      const rows=details.get(cargo)||[];rows.push(raw);details.set(cargo,rows);
      const code=part.match(/<c\s+[^>]*r="D\d+"[^>]*>(?:<is><t[^>]*>([\s\S]*?)<\/t><\/is>|<v>([^<]*)<\/v>)<\/c>/);
      if(code){
        const set=codes.get(cargo)||new Set();set.add(normalizedCode(year?raw[3]:code[1]||code[2]));codes.set(cargo,set);
      }
    }
  }
  if(lastRow!==count)throw Error('RANGO_MAESTRO_INVALIDO');
  // Copiar el formato de la última fila con un cargo real, no de las filas
  // vacías de formato que permanecen al final del maestro original.
  const templateStyles={};
  for(const cellMatch of lastDataRowXml.matchAll(/<c\b[^>]*\br="([A-K])\d+"[^>]*\bs="(\d+)"/g))
    templateStyles[cellMatch[1]]=cellMatch[2];
  const numericStyle=templateStyles.B||templateStyles.C||templateStyles.G||'3';
  const textStyle=templateStyles.A||templateStyles.D||'2';
  for(const column of 'ABCDEFGHIJK')
    if(!templateStyles[column])templateStyles[column]='BCG'.includes(column)?numericStyle:textStyle;
  const rowStart=lastDataRowXml.match(/^<row\b[^>]*>/)?.[0]||'';
  const height=rowStart.match(/\sht="([0-9.]+)"/)?.[1];
  const rowAttributes=height?' ht="'+height+'" customHeight="1"':' spans="1:11"';
  return {rows:count,template:{styles:templateStyles,rowAttributes},
    cargos:[...cargoRows.keys()].sort((a,b)=>a-b),
    counts:Object.fromEntries(cargoRows),distinctCodes:Object.fromEntries([...codes].map(([n,set])=>[n,set.size])),
    fingerprints:Object.fromEntries([...details].map(([n,rows])=>[n,cargoFingerprint(rows)])),
    lastCargo:Math.max(0,...cargoRows.keys())};
}
export async function inspectMaster(bytes,target,year=2026){
  if(!MASTERS[target])throw Error('MAESTRO_DESCONOCIDO');
  if(![2026,2027].includes(year))throw Error('ANIO_NO_ADMITIDO');
  const zip=await JSZip.loadAsync(bytes);
  const files=[SHEET,TABLE,'xl/workbook.xml'];
  if(files.some(f=>!zip.file(f)))throw Error('ESTRUCTURA_MAESTRA_INVALIDA');
  if(target==='original'&&!zip.file('xl/vbaProject.bin'))throw Error('MACRO_HISTORICA_AUSENTE');
  if(target==='depurado'&&zip.file('xl/vbaProject.bin'))throw Error('DEPURADO_CONTIENE_MACROS');
  const xml=await zip.file(SHEET).async('string'),table=await zip.file(TABLE).async('string');
  const workbook=await zip.file('xl/workbook.xml').async('string');
  if(!workbook.includes('CARGOS NUEVOS 2026'))throw Error('HOJA_2026_NO_IDENTIFICADA');
  const old=extractBook(xml,table),ref='A1:K'+old.rows;
  if(!table.includes('name="TablaConsolidada"')||!table.includes('ref="'+ref+'"'))
    throw Error('TABLA_MAESTRA_NO_COINCIDE');
  let newer=await find2027(zip,workbook);
  const has2027=Boolean(newer);
  if(!newer&&year===2027)newer=await create2027(zip,workbook,{xml,table});
  let shared=null;
  if(newer&&/\bt="s"/.test(newer.xml)){
    if(!zip.file('xl/sharedStrings.xml'))throw Error('CADENAS_COMPARTIDAS_2027_AUSENTES');
    const raw=await zip.file('xl/sharedStrings.xml').async('string');
    shared=[...raw.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map(x=>
      [...x[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(t=>decodeCellXml('<v>'+t[1]+'</v>')).join(''));
  }
  const fresh=newer?extractBook(newer.xml,newer.tableXml,{year:2027,shared}):null;
  if(fresh&&fresh.cargos.some((n,i)=>n!==old.lastCargo+i+1))
    throw Error('CORRELATIVO_2027_DISCONTINUADO');
  if(fresh&&fresh.cargos.some(n=>n<=old.lastCargo))
    throw Error('CARGOS_2026_Y_2027_SUPERPUESTOS');
  const selected=year===2026?old:fresh;
  // The first 2027 sheet is empty: inherit data row styles from 2026.
  const template=year===2027&&!fresh.cargos.length?old.template:selected.template;
  return {...selected,template,zip,year,has2027,
    xml:year===2026?xml:newer.xml,table:year===2026?table:newer.tableXml,
    sheetPath:year===2026?SHEET:newer.sheet,tablePath:year===2026?TABLE:newer.table,
    cargos:[...old.cargos,...(fresh?.cargos||[])],
    cargoYears:Object.fromEntries([...old.cargos.map(n=>[n,2026]),...(fresh?.cargos||[]).map(n=>[n,2027])]),
    counts:{...old.counts,...fresh?.counts},
    distinctCodes:{...old.distinctCodes,...fresh?.distinctCodes},
    fingerprints:{...old.fingerprints,...fresh?.fingerprints},
    lastCargo:Math.max(old.lastCargo,fresh?.lastCargo||0)};
}
function cargoRowYear(rows){
  const years=new Set((rows||[]).map(r=>Number(normalizeDate(r[0])?.iso.slice(0,4))));
  if(years.size!==1||![2026,2027].includes([...years][0]))throw Error('CARGO_Y_ANIO_NO_COINCIDEN');
  return [...years][0];
}
function cell(column,row,value,style){
  const r=column+row,v=String(value??'').trim();
  const prefix='<c r="'+r+'" s="'+style+'"';
  if(!v)return prefix+'/>';
  if(['B','C','G'].includes(column)&&/^\d+$/.test(v))
    return prefix+'><v>'+Number(v)+'</v></c>';
  const text=column==='A'?v.replace(/\//g,'-'):v;
  return prefix+' t="inlineStr"><is><t xml:space="preserve">'+escapeXml(text)+'</t></is></c>';
}
export async function appendMasterCargo(bytes,target,cargo,rows){
  const year=cargoRowYear(rows),info=await inspectMaster(bytes,target,year);
  if(info.cargos.includes(cargo)&&info.cargoYears[cargo]!==year)throw Error('CARGO_Y_ANIO_NO_COINCIDEN');
  if(year===2026&&info.has2027&&!info.cargos.includes(cargo))throw Error('YA_SE_INICIO_2027');
  if(info.cargos.includes(cargo))return {alreadyExists:true,cargo,rowsAdded:0,originalCount:info.counts[cargo],
    bytes:null,sha256:null,lastCargo:info.lastCargo};
  if(info.lastCargo!==cargo-1)throw Error('CARGO_NO_CORRELATIVO: siguiente '+(info.lastCargo+1));
  if(!Array.isArray(rows)||!rows.length||rows.length>15000||info.rows+rows.length>1048576)
    throw Error('FILAS_CARGO_INVALIDAS');
  if(rows.some(r=>!Array.isArray(r)||r.length!==11||Number(r[1])!==cargo))
    throw Error('DATOS_CARGO_NO_COINCIDEN');
  const append=rows.map((data,index)=>{
    const line=info.rows+1+index;
    return '<row r="'+line+'"'+info.template.rowAttributes+'>'+[...'ABCDEFGHIJK']
      .map((col,i)=>cell(col,line,data[i],info.template.styles[col])).join('')+'</row>';
  }).join('');
  const after=info.rows+rows.length;
  const oldRef='A1:K'+info.rows,newRef='A1:K'+after;
  let patched=info.xml;
  if(/<dimension\b/.test(patched)){
    patched=patched.replace('<dimension ref="'+oldRef+'"/>','<dimension ref="'+newRef+'"/>');
    if(patched===info.xml)throw Error('DIMENSION_NO_ACTUALIZADA');
  }
  if(patched.split('</sheetData>').length!==2)throw Error('HOJA_MAESTRA_INESPERADA');
  patched=patched.replace('</sheetData>',append+'</sheetData>');
  patched=patched.replaceAll('ref="'+oldRef+'"','ref="'+newRef+'"');
  const table=info.table.replaceAll('ref="'+oldRef+'"','ref="'+newRef+'"');
  if(table===info.table)throw Error('FILTRO_MAESTRO_NO_ACTUALIZADO');
  info.zip.file(info.sheetPath,patched);info.zip.file(info.tablePath,table);
  const output=await info.zip.generateAsync({type:'nodebuffer',compression:'DEFLATE',compressionOptions:{level:6}});
  const check=await inspectMaster(output,target,year);
  if(check.rows!==after||check.counts[cargo]!==rows.length)throw Error('VERIFICACION_DE_CARGO_FALLIDA');
  return {alreadyExists:false,cargo,rowsAdded:rows.length,bytes:output,sha256:digest(output),
    lastCargo:check.lastCargo,newSize:output.length};
}


/**
 * Reconcile an orphaned latest cargo: it is still present in this Excel master
 * but absent from the already-validated database index. Never replace history.
 * The caller must authorize an administrator, verify DB lastCargo=cargo-1,
 * hold the per-master lease, and back up the exact current Drive revision.
 */
export async function replaceLastMasterCargo(bytes,target,cargo,rows){
  const year=cargoRowYear(rows),info=await inspectMaster(bytes,target,year);
  if(info.lastCargo!==cargo||!info.cargos.includes(cargo)||info.cargoYears[cargo]!==year)
    throw Error('CORRECCION_SOLO_ULTIMO_CARGO');
  const oldCount=info.counts[cargo];
  if(!Number.isSafeInteger(oldCount)||oldCount<1)
    throw Error('CARGO_ANTERIOR_INCONSISTENTE');
  if(!Array.isArray(rows)||!rows.length||rows.length>15000||
     info.rows-oldCount+rows.length>1048576)
    throw Error('FILAS_CARGO_INVALIDAS');
  if(rows.some(r=>!Array.isArray(r)||r.length!==11||Number(r[1])!==cargo))
    throw Error('DATOS_CARGO_NO_COINCIDEN');

  // Only a contiguous tail containing this same cargo can be replaced.
  const first=info.rows-oldCount+1;
  const start=info.xml.indexOf('<row r="'+first+'"');
  const end=info.xml.indexOf('</sheetData>',start);
  if(start<0||end<0)throw Error('TRAMO_CARGO_NO_IDENTIFICADO');
  const oldTail=info.xml.slice(start,end);
  const existing=[...oldTail.matchAll(/<row\b[^>]*\br="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)];
  if(existing.length!==oldCount)throw Error('TRAMO_CARGO_INCOMPLETO');
  for(let i=0;i<existing.length;i++){
    const num=Number(existing[i][1]);
    const recorded=existing[i][2].match(/<c\s+[^>]*r="B\d+"[^>]*><v>(\d+)<\/v><\/c>/)?.[1];
    if(num!==first+i||Number(recorded)!==cargo)
      throw Error('OTROS_CARGOS_MEZCLADOS_EN_TRAMO');
  }

  const append=rows.map((data,index)=>{
    const line=first+index;
    return '<row r="'+line+'"'+info.template.rowAttributes+'>'+[...'ABCDEFGHIJK']
      .map((col,i)=>cell(col,line,data[i],info.template.styles[col])).join('')+'</row>';
  }).join('');
  const last=first+rows.length-1;
  const oldRef='A1:K'+info.rows,newRef='A1:K'+last;
  let patched=info.xml.slice(0,start)+append+info.xml.slice(end);
  if(/<dimension\b/.test(info.xml)&&!patched.includes('<dimension ref="'+oldRef+'"/>'))
    throw Error('DIMENSION_NO_ACTUALIZADA');
  patched=patched.replaceAll('ref="'+oldRef+'"','ref="'+newRef+'"');
  const table=info.table.replaceAll('ref="'+oldRef+'"','ref="'+newRef+'"');
  // The range is supposed to stay identical when old and corrected cargos
  // contain the same number of rows (e.g. 944: 432 -> 432).
  // inspectMaster below validates that the table actually matches the sheet.
  if(!table.includes('ref="'+newRef+'"'))
    throw Error('FILTRO_MAESTRO_NO_ACTUALIZADO');
  info.zip.file(info.sheetPath,patched);info.zip.file(info.tablePath,table);
  const output=await info.zip.generateAsync({
    type:'nodebuffer',compression:'DEFLATE',compressionOptions:{level:6}
  });
  const check=await inspectMaster(output,target,year);
  if(check.rows!==last||check.lastCargo!==cargo||
     check.counts[cargo]!==rows.length||
     info.cargos.some(n=>n!==cargo&&check.counts[n]!==info.counts[n]))
    throw Error('VERIFICACION_DE_CORRECCION_FALLIDA');
  return {alreadyExists:false,replaced:true,cargo,rowsAdded:rows.length,
    previousRows:oldCount,bytes:output,sha256:digest(output),
    lastCargo:check.lastCargo,newSize:output.length};
}
