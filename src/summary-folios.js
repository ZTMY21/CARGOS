// No consultar Drive ni convertir valores ausentes en cero.
export function persistedFolioTotal(rows){
  let total=0;
  for(const doc of rows){
    if(doc.cargos?.length!==1 || doc.folios===null || doc.folios===undefined || String(doc.folios).trim()==='')return null;
    const value=Number(doc.folios);
    if(!Number.isSafeInteger(value)||value<0)return null;
    total+=value;
    if(!Number.isSafeInteger(total))return null;
  }
  return total;
}
