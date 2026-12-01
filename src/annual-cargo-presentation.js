// Visual status for the annual table; counts and classifications come from annualCargoSummary.
export function annualSentProgress(sent,total){
  if(total<=0)return {rate:null,band:'empty',percent:'—'};
  const rate=Math.min(100,Math.max(0,sent/total*100));
  const band=rate<25?'red':rate<50?'amber':rate<80?'green':'strong';
  // One decimal keeps the displayed value consistent with the color near a cutoff.
  return {rate,band,percent:`${rate.toFixed(1).replace(/\.0$/,'')} %`};
}
