export interface ControlCandidate {
 instrumentId:string;assetId:string;exchange:string;kind:'SPOT'|'PERPETUAL'|'INDEX';quoteUnit:string;
 preRealizedVol:number;preQuoteTurnover:number;postReturn:number;overlappingEvent:boolean;
}
export interface MatchedControlResult {
 status:'MATCHED'|'INSUFFICIENT_CONTROLS'|'NO_COMPARABLE_CONTROLS';
 controlInstrumentIds:string[];medianControlReturn:number|null;abnormalReturn:number|null;
 empiricalTailProbability:number|null;methodology:'CROSS_SECTIONAL_MEDIAN_NEAREST_NEIGHBOURS_V1';
}
const median=(xs:number[])=>{const a=[...xs].sort((x,y)=>x-y),m=Math.floor(a.length/2);return a.length%2?a[m]!:((a[m-1]!+a[m]!)/2);};
/**
 * Matched controls are same-exchange, same-instrument-kind, same-quote-unit instruments.
 * Excludes same underlying asset and windows with another known event. Tail probability is
 * descriptive empirical rank, not a causal p-value or a proof of statistical significance.
 */
export function matchEventStudyControls(input:{
 treated:ControlCandidate; candidates:ControlCandidate[]; minControls?:number; maxDistance?:number;
}):MatchedControlResult{
 const min=Math.max(20,Math.min(100,input.minControls??20)),maxDistance=input.maxDistance??1.5,t=input.treated;
 if(!Number.isFinite(t.preRealizedVol)||t.preRealizedVol<=0||!Number.isFinite(t.preQuoteTurnover)||t.preQuoteTurnover<=0||!Number.isFinite(t.postReturn)||!Number.isFinite(maxDistance)||maxDistance<=0||maxDistance>5)
  return {status:'NO_COMPARABLE_CONTROLS',controlInstrumentIds:[],medianControlReturn:null,abnormalReturn:null,empiricalTailProbability:null,methodology:'CROSS_SECTIONAL_MEDIAN_NEAREST_NEIGHBOURS_V1'};
 const seenInstruments=new Set<string>(),seenAssets=new Set<string>();
 const candidates=input.candidates.filter(c=>{
  if(seenInstruments.has(c.instrumentId)||seenAssets.has(c.assetId)||c.instrumentId===t.instrumentId||c.assetId===t.assetId||c.overlappingEvent||
    c.exchange!==t.exchange||c.kind!==t.kind||c.quoteUnit!==t.quoteUnit||
    ![c.preRealizedVol,c.preQuoteTurnover,c.postReturn].every(Number.isFinite)||c.preRealizedVol<=0||c.preQuoteTurnover<=0)return false;
  seenInstruments.add(c.instrumentId);seenAssets.add(c.assetId);return true;
 });
 const distance=(c:ControlCandidate)=>Math.sqrt(Math.log(c.preRealizedVol/t.preRealizedVol)**2+Math.log(c.preQuoteTurnover/t.preQuoteTurnover)**2);
 const matched=candidates.map(c=>({c,d:distance(c)})).filter(x=>Number.isFinite(x.d)&&x.d<=maxDistance).sort((a,b)=>a.d-b.d||a.c.instrumentId.localeCompare(b.c.instrumentId)).slice(0,100);
 if(matched.length<min)return {status:candidates.length?'INSUFFICIENT_CONTROLS':'NO_COMPARABLE_CONTROLS',controlInstrumentIds:matched.map(x=>x.c.instrumentId),medianControlReturn:null,abnormalReturn:null,empiricalTailProbability:null,methodology:'CROSS_SECTIONAL_MEDIAN_NEAREST_NEIGHBOURS_V1'};
 const returns=matched.map(x=>x.c.postReturn),center=median(returns),abnormal=t.postReturn-center;
 const tail=(1+returns.filter(r=>Math.abs(r-center)>=Math.abs(abnormal)).length)/(returns.length+1);
 return {status:'MATCHED',controlInstrumentIds:matched.map(x=>x.c.instrumentId),medianControlReturn:center,abnormalReturn:abnormal,empiricalTailProbability:tail,methodology:'CROSS_SECTIONAL_MEDIAN_NEAREST_NEIGHBOURS_V1'};
}
