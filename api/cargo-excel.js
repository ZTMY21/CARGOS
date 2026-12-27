import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {ArchiveError,configuration} from '../server/archive/security.js';
import {authorize} from '../server/archive/repository.js';
import {DriveClient} from '../server/archive/drive-client.js';
import {MASTERS,inspectMaster,appendMasterCargo,replaceLastMasterCargo,cargoFingerprint} from '../server/cargo-excel-book.js';
import {validateScanRows,normalizeInvoice} from '../src/scan-rows.js';
import {foliosForImportedRows} from '../src/summary-folios.js';

// Un archivo de entrada de 500 MB NUNCA se envía a Vercel: solo llegan las filas nuevas.
// A cargo commit downloads, backs up and verifies a large Excel in one request.
// Stay below the 150-second per-master lease so another write cannot start mid-request.
export const config={maxDuration:120};
const prefix='https://www.googleapis.com/drive/v3/files/';
const uploadBase='https://www.googleapis.com/upload/drive/v3/files/';
const output=(res,status,body)=>{
  res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');
  res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');
  res.end(JSON.stringify(body));
};
async function jsonInput(req,max=3500000){
  if(req.body!==undefined){
    const value=typeof req.body==='string'?JSON.parse(req.body):req.body;
    if(Buffer.byteLength(JSON.stringify(value))>max)throw new ArchiveError('CARGO_DEMASIADO_GRANDE',413);
    return value;
  }
  const chunks=[];let n=0;
  for await(const chunk of req){n+=chunk.length;if(n>max)throw new ArchiveError('CARGO_DEMASIADO_GRANDE',413);chunks.push(chunk);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function validateCargo(body){
  const cargo=Number(body?.cargo),rows=body?.rows;
  if(!Number.isSafeInteger(cargo)||cargo<942||cargo>9999999)throw new ArchiveError('CARGO_INVALIDO',422);
  if(!Array.isArray(rows)||rows.length===0||rows.length>15000)throw new ArchiveError('FILAS_INVALIDAS',422);
  const checked=validateScanRows(rows,15000);
  if(checked.errors.length||checked.ready.length!==rows.length)
    throw new ArchiveError('FILAS_INVALIDAS',422);
  if(checked.ready.some(r=>!['2026','2027'].includes(r.iso.slice(0,4))||Number(r.cargo)!==cargo))
    throw new ArchiveError('CARGO_Y_ANIO_NO_COINCIDEN',422);
  const dates=new Set(checked.ready.map(r=>r.iso));
  if(dates.size!==1)throw new ArchiveError('FECHAS_DE_CARGO_DISTINTAS',422);
  return {cargo,year:Number([...dates][0].slice(0,4)),rows:checked.ready.map(r=>r.values),date:[...dates][0],
    codes:new Set(checked.ready.map(r=>normalizeInvoice(r.codigo))).size};
}
const hex=bytes=>createHash('md5').update(bytes).digest('hex');
export function createCargoExcelHandler({env=process.env,fetcher=fetch}={}){
  return async(req,res)=>{
    try{
      if(!['GET','POST'].includes(req.method))throw new ArchiveError('METODO_NO_ADMITIDO',405);
      if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)throw new ArchiveError('ORIGEN_NO_ADMITIDO',403);
      await authorize(req,env,{admin:true,fetcher});
      if(!configuration(env).enabled)throw new ArchiveError('DRIVE_NO_PREPARADO',503);
      const client=new DriveClient(env,{fetcher});
      const originalsId=await client.folder('originals');
      const secret=Buffer.from(env.KARDEX_DRIVE_SESSION_KEY||'','base64');
      if(secret.length<32)throw new ArchiveError('FIRMA_DE_CARGA_NO_PREPARADA',503);
      const signature=(target,cargo,rows,codes,fingerprint,md5,size)=>
        createHmac('sha256',secret)
          .update(JSON.stringify([target,cargo,rows,codes,fingerprint,md5,size]))
          .digest('hex');
      const sameSignature=(a,b)=>typeof a==='string'&&/^[a-f0-9]{64}$/.test(a)&&
        typeof b==='string'&&/^[a-f0-9]{64}$/.test(b)&&
        timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
      const rpc=async(name,data)=>{
        const response=await fetcher(env.SUPABASE_URL+'/rest/v1/rpc/'+name,{
          method:'POST',headers:{
            apikey:env.SUPABASE_ANON_KEY,Authorization:req.headers.authorization,
            'Content-Type':'application/json'
          },body:JSON.stringify(data||{}),signal:AbortSignal.timeout(15000),redirect:'error'
        });
        if(!response.ok){
          const detail=await response.json().catch(()=>({}));
          console.error(JSON.stringify({event:'excel_rpc_failed',name,status:response.status,code:detail.code||'unknown'}));
          throw new ArchiveError(name==='kardex_excel_finalizar_con_folios'
            ?'NO_SE_PUDO_FINALIZAR_INDICE_KARDEX':'VERIFICACION_DE_CARGA_NO_REGISTRADA',503);
        }
        return response.json();
      };
      const verifiedReceipt=async(target,cargo,rows,codes,fingerprint,master)=>{
        const md5=master.md5Checksum?.toLowerCase();
        if(!md5||!/^[a-f0-9]{32}$/.test(md5)||!Number.isSafeInteger(Number(master.size)))
          throw new ArchiveError('NO_SE_PUDO_VERIFICAR_CHECKSUM_DRIVE',503);
        const size=Number(master.size);
        const firma=signature(target,cargo,rows,codes,fingerprint,md5,size);
        await rpc('kardex_excel_guardar_recibo',{
          p_destino:target,p_cargo:cargo,p_filas:rows,p_codigos:codes,
          p_huella:fingerprint,p_master_md5:md5,p_master_size:size,p_firma:firma
        });
      };
      const request=async(id,fields)=>await(await client.request(prefix+id+'?fields='+encodeURIComponent(fields)+'&supportsAllDrives=true')).json();
      const meta=async target=>{
        const f=MASTERS[target];
        if(!f)throw new ArchiveError('MAESTRO_NO_VALIDO',400);
        const m=await request(f.id,'id,name,size,mimeType,parents,trashed,md5Checksum,headRevisionId,capabilities(canEdit)');
        if(m.trashed||m.name!==f.name||m.mimeType!==f.mime||
          !m.parents?.includes(originalsId)||m.capabilities?.canEdit===false||Number(m.size)<100000)
          throw new ArchiveError('MAESTRO_MODIFICADO_O_NO_DISPONIBLE',409);
        return m;
      };
      const media=async(target,m)=>{
        const r=await fetcher(prefix+MASTERS[target].id+'?alt=media',{headers:{Authorization:'Bearer '+await client.token()},
          signal:AbortSignal.timeout(45000),redirect:'error'});
        if(!r.ok)throw new ArchiveError('ERROR_AL_DESCARGAR_MAESTRO',503);
        const buf=Buffer.from(await r.arrayBuffer());
        if(buf.byteLength!==Number(m.size)||m.md5Checksum&&hex(buf)!==m.md5Checksum)
          throw new ArchiveError('REVISION_MAESTRA_INCONSISTENTE',409);
        return buf;
      };
      const read=async (target,year)=>{
        const m=await meta(target),buf=await media(target,m);
        return {m,buf,info:await inspectMaster(buf,target,year)};
      };
      const short=({m,info})=>({name:m.name,lastCargo:info.lastCargo,cargos:info.cargos,
        counts:info.counts,distinctCodes:info.distinctCodes,revision:m.headRevisionId,rows:info.rows});
      if(req.method==='GET'){
        // Solo consultar identidades de los dos Excel (no descargar 32/64 MB).
        // La lectura y verificación completa se hace en POST justo antes de escribir.
        const index=await fetcher(env.SUPABASE_URL+'/rest/v1/rpc/kardex_excel_estado',{
          method:'POST',headers:{apikey:env.SUPABASE_ANON_KEY,Authorization:req.headers.authorization,'Content-Type':'application/json'},
          body:'{}',signal:AbortSignal.timeout(12000),redirect:'error'});
        if(!index.ok)throw new ArchiveError('INDICE_KARDEX_NO_DISPONIBLE',503);
        const current=await index.json();
        const [a,b]=await Promise.all([meta('original'),meta('depurado')]);
        const indexedCargos=(current.indexedCargos||[])
          .map(Number).filter(n=>Number.isSafeInteger(n)&&n>=942);
        const cargos=[941,...new Set(indexedCargos)].sort((a,b)=>a-b);
        const indexLast=Number(current.indexedLastCargo)||941;
        const info=m=>({name:m.name,revision:m.headRevisionId||m.md5Checksum||null,
          lastCargo:Math.max(941,indexLast),cargos});
        return output(res,200,{ready:true,year:Math.max(2026,Number(new Intl.DateTimeFormat('en',{timeZone:'America/Lima',year:'numeric'}).format(new Date()))),
          original:info(a),depurado:info(b),
          indexedCargos,indexedLastCargo:indexLast,indexedYears:current.indexedYears||{},supportedYears:current.supportedYears||[2026],
          comparison:'indice_de_consulta_con_identidad_drive; se verifican ambas filas originales al confirmar',
          writesEnabled:env.VERCEL_ENV==='production'});
      }
      const body=await jsonInput(req),action=body?.action;
      if(!['preflight','commit','finalize'].includes(action))throw new ArchiveError('ACCION_INVALIDA',400);
      const {cargo,year,rows,date,codes}=validateCargo(body);
      if(env.VERCEL_ENV!=='production')throw new ArchiveError('PREVIEW_SIN_ESCRITURA',403);
      if(action==='preflight'){
        const target=body.target;
        if(!MASTERS[target])throw new ArchiveError('MAESTRO_NO_VALIDO',400);
        const {info}=await read(target,year);
        if(info.cargos.includes(cargo)){
          if(info.cargoYears?.[cargo]!==year)throw new ArchiveError('CARGO_Y_ANIO_NO_COINCIDEN',409);
          if(info.lastCargo!==cargo)throw new ArchiveError('CARGO_YA_CONFIRMADO_O_NO_ES_ULTIMO',409);
        }else if(info.lastCargo!==cargo-1||(year===2026&&info.has2027)){
          throw new ArchiveError('CORRELATIVO_DESCONTINUADO_SIGUIENTE_'+(info.lastCargo+1),409);
        }
        return output(res,200,{target,cargo,verified:true,preflight:true,saved:0});
      }
      if(action==='commit'){
        const target=body.target;if(!MASTERS[target])throw new ArchiveError('MAESTRO_NO_VALIDO',400);
        const leaseReq=async(path,data)=>{
          const result=await fetcher(env.SUPABASE_URL+'/rest/v1/rpc/'+path,{
            method:'POST',headers:{apikey:env.SUPABASE_ANON_KEY,Authorization:req.headers.authorization,'Content-Type':'application/json'},
            body:JSON.stringify(data),signal:AbortSignal.timeout(15000),redirect:'error'
          });
          if(!result.ok)throw new ArchiveError('OTRA_CARGA_DEL_MISMO_EXCEL_EN_CURSO',423);
          return result.json();
        };
        const indexState=await leaseReq('kardex_excel_estado',{});
        if(year===2027&&!indexState.supportedYears?.includes(2027))throw new ArchiveError('INDICE_2027_NO_PREPARADO',409);
        if((indexState.indexedCargos||[]).map(Number).includes(cargo))
          throw new ArchiveError('CARGO_YA_EXISTE_EN_KARDEX',409);
        const lease=await leaseReq('kardex_excel_tomar_lease',{p_destino:target,p_cargo:cargo});
        try{
        const current=await read(target,year);
        const before=current.info;
        if(year===2026&&before.has2027&&!before.cargos.includes(cargo))throw new ArchiveError('YA_SE_INICIO_2027',409);
        // The database may have rolled back the last cargo while this Drive
        // master still contains its old rows. Reconcile that tail only; never
        // overwrite a confirmed cargo or anything preceding the latest one.
        let replacePending=false;
        if(before.cargos.includes(cargo)){
          if(before.cargoYears?.[cargo]!==year)throw new ArchiveError('CARGO_Y_ANIO_NO_COINCIDEN',409);
          const same=before.counts[cargo]===rows.length&&
            before.distinctCodes[cargo]===codes&&
            before.fingerprints[cargo]===cargoFingerprint(rows);
          if(same){
            await verifiedReceipt(target,cargo,rows.length,codes,cargoFingerprint(rows),current.m);
            return output(res,200,{target,cargo,verified:true,alreadyPresent:true,saved:0});
          }
          if(before.lastCargo!==cargo||Number(indexState.indexedLastCargo)!==cargo-1)
            throw new ArchiveError('CARGO_YA_CONFIRMADO_O_NO_ES_ULTIMO',409);
          replacePending=true;
        }else if(before.lastCargo!==cargo-1){
          throw new ArchiveError('CORRELATIVO_DESCONTINUADO_SIGUIENTE_'+(before.lastCargo+1),409);
        }
        // Verifica el respaldo del libro antes de sobrescribirlo.
        const backupsId=await client.folder('backups');
        const day=new Date().toISOString().slice(0,10);
        const backupName='PREVIO_FACTURAS_'+target+'_'+day+'_'+(current.m.md5Checksum||'').slice(0,12)+'_'+MASTERS[target].name;
        const q='name = '+String.fromCharCode(39)+backupName+String.fromCharCode(39)+
          ' and '+String.fromCharCode(39)+backupsId+String.fromCharCode(39)+' in parents and trashed = false';
        const found=await(await client.request(prefix+'?q='+encodeURIComponent(q)+'&fields=files(id,name,size,parents)&pageSize=10')).json();
        if(!(found.files||[]).some(f=>Number(f.size)>100000)){
          const copied=await(await client.request(prefix+MASTERS[target].id+'/copy?fields=id,size,name,parents',
            {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:backupName,parents:[backupsId]})})).json();
          if(!copied.id||Number(copied.size)<100000)throw new ArchiveError('RESPALDO_PREVIO_NO_CONFIRMADO',503);
        }
        const updated=replacePending
          ?await replaceLastMasterCargo(current.buf,target,cargo,rows)
          :await appendMasterCargo(current.buf,target,cargo,rows);
        if(!updated.bytes||updated.rowsAdded!==rows.length)throw new ArchiveError('ERROR_AL_GENERAR_EXCEL',503);
        // Evitar sobrescribir modificaciones realizadas entre la descarga y la escritura.
        const again=await meta(target);
        if(again.headRevisionId!==current.m.headRevisionId||again.md5Checksum!==current.m.md5Checksum)
          throw new ArchiveError('EL_EXCEL_CAMBIO_DURANTE_LA_CARGA',409);
        const upload=await fetcher(uploadBase+MASTERS[target].id+'?uploadType=media&fields='+encodeURIComponent('id,size,md5Checksum'),
          {method:'PATCH',headers:{Authorization:'Bearer '+await client.token(),'Content-Type':MASTERS[target].mime},
            body:updated.bytes,signal:AbortSignal.timeout(45000),redirect:'error'}).catch(()=>null);
        if(!upload?.ok)throw new ArchiveError('ESCRITURA_PENDIENTE_DE_VERIFICACION',503);
        const after=await meta(target);
        if(Number(after.size)!==updated.newSize||after.md5Checksum!==hex(updated.bytes))
          throw new ArchiveError('ESCRITURA_PENDIENTE_DE_VERIFICACION',503);
        await verifiedReceipt(target,cargo,rows.length,codes,cargoFingerprint(rows),after);
        return output(res,200,{target,cargo,verified:true,alreadyPresent:false,replaced:replacePending,saved:rows.length,
          revision:after.headRevisionId});
        }finally{
          try{await leaseReq('kardex_excel_liberar_lease',{p_destino:target,p_token:lease});}
          catch{console.error(JSON.stringify({event:'excel_lease_release_failed',target}));}
        }
      }
      // La descarga completa de los libros ya fue verificada al confirmar cada destino.
      // En esta fase se verifican metadatos y recibos HMAC; no se descargan 100 MB otra vez.
      const fingerprint=cargoFingerprint(rows);
      const [one,two,receipts]=await Promise.all([
        meta('original'),meta('depurado'),rpc('kardex_excel_consultar_recibos',{p_cargo:cargo})
      ]);
      for(const [target,master] of [['original',one],['depurado',two]]){
        const receipt=Array.isArray(receipts)?receipts.find(x=>x.destino===target):null;
        if(!receipt||Number(receipt.cargo)!==cargo||
          Number(receipt.filas)!==rows.length||Number(receipt.codigos)!==codes||
          receipt.huella!==fingerprint||receipt.master_md5!==master.md5Checksum?.toLowerCase()||
          Number(receipt.master_size)!==Number(master.size)||
          !sameSignature(receipt.firma,signature(target,cargo,rows.length,codes,
            fingerprint,receipt.master_md5,Number(receipt.master_size))))
          throw new ArchiveError('AMBOS_EXCEL_NO_VERIFICADOS_REVALIDA_EL_CARGO',409);
      }
      const groups={};
      for(const r of rows){
        const code=normalizeInvoice(r[3]),group=String(r[2]);
        if(!groups[code])groups[code]=[];
        if(!groups[code].includes(group))groups[code].push(group);
      }
      const indexed=await rpc('kardex_excel_finalizar_con_folios',{
        p_anio:year,p_cargo:String(cargo),p_fecha:date,p_filas:rows.length,
        p_grupos_por_codigo:groups,p_folios:foliosForImportedRows(rows)
      });
      return output(res,200,{cargo,verified:true,indexed:true,saved:rows.length,codes,
        documentId:indexed.documento_id||indexed.id||null,
        detail:'Los dos Excel se verificaron y el índice del Kárdex fue actualizado.'});
    }catch(error){
      const known=error instanceof ArchiveError;
      // Log only stable symbolic internal error codes, never invoice data or
      // provider response bodies. Keep a useful diagnostic for future failures.
      if(!known){
        const reason=typeof error?.message==='string'&&/^[A-Z][A-Z0-9_]{4,80}$/.test(error.message)
          ?error.message:'UNEXPECTED_INTERNAL_FAILURE';
        console.error(JSON.stringify({event:'cargo_excel_error',code:'EXCEL_DUAL_UNAVAILABLE',reason}));
      }
      return output(res,known?error.status:503,{error:known?error.code:'EXCEL_DUAL_UNAVAILABLE',
        message:known&&error.code==='ESCRITURA_PENDIENTE_DE_VERIFICACION'
          ?'El intento pudo haberse guardado. Vuelve a validar ambos Excel antes de reintentar; nunca repitas a ciegas.':null});
    }
  };
}
export default createCargoExcelHandler();
