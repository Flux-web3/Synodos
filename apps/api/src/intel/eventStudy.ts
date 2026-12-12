export interface EventStudyBar {
  observedAt: string; open: number; high: number; low: number; close: number; quoteTurnover: number;
}
export interface EventStudyMetrics {
  preReturn:number|null; postReturn:number|null; preQuoteTurnover:number|null; postQuoteTurnover:number|null;
  turnoverRatio:number|null; preRealizedVol:number|null; postRealizedVol:number|null; realizedVolRatio:number|null;
  maxFavourableExcursion:number|null; maxAdverseExcursion:number|null; preBarCount:number; postBarCount:number;
  qualityStatus:'VALID'|'INSUFFICIENT'|'GAP'; reasonCodes:string[];
}
export class EventStudyInputError extends Error { readonly code='INVALID_EVENT_STUDY_INPUT'; }
const positive=(n:number)=>Number.isFinite(n)&&n>0;
function volatility(closes:number[]):number|null {
 if(closes.length<3)return null;
 const r=closes.slice(1).map((v,i)=>Math.log(v/closes[i]!));
 const mean=r.reduce((a,b)=>a+b,0)/r.length;
 return Math.sqrt(r.reduce((a,b)=>a+(b-mean)**2,0)/r.length);
}
/** Deterministic descriptive event-window calculation; never an inference of causality. */
export function calculateEventStudy(input:{bars:EventStudyBar[];anchorAt:string;timeframeSec:number;preBars:number;postBars:number}):EventStudyMetrics {
 if(!Number.isInteger(input.timeframeSec)||input.timeframeSec<=0||!Number.isInteger(input.preBars)||input.preBars<2||!Number.isInteger(input.postBars)||input.postBars<2)throw new EventStudyInputError('Invalid timeframe or window.');
 const anchor=Date.parse(input.anchorAt); if(!Number.isFinite(anchor))throw new EventStudyInputError('Invalid anchor.');
 const bars=[...input.bars].sort((a,b)=>Date.parse(a.observedAt)-Date.parse(b.observedAt));
 const seen=new Set<number>();
 for(const b of bars){
  const t=Date.parse(b.observedAt);
  if(!Number.isFinite(t)||t%(input.timeframeSec*1000)!==0||seen.has(t)||![b.open,b.high,b.low,b.close].every(positive)||b.high<Math.max(b.open,b.close,b.low)||b.low>Math.min(b.open,b.close,b.high)||!Number.isFinite(b.quoteTurnover)||b.quoteTurnover<0)throw new EventStudyInputError('Invalid OHLCV bar.');
  seen.add(t);
 }
 // market_observations.observed_at is the candle close time; the first post-event candle must close strictly after the anchor.
 const ix=bars.findIndex(b=>Date.parse(b.observedAt)>anchor);
 const pre=ix<0?[]:bars.slice(Math.max(0,ix-input.preBars),ix);
 const post=ix<0?[]:bars.slice(ix,ix+input.postBars);
 const combined=[...pre,...post], step=input.timeframeSec*1000;
 const contiguous=combined.every((b,i)=>i===0||Date.parse(b.observedAt)-Date.parse(combined[i-1]!.observedAt)===step);
 const gap=!contiguous||pre.length!==input.preBars||post.length!==input.postBars;
 const preTurn=pre.reduce((s,b)=>s+b.quoteTurnover,0),postTurn=post.reduce((s,b)=>s+b.quoteTurnover,0);
 const base=pre.length>=2?pre[0]!.close:null,postBase=pre.length?pre[pre.length-1]!.close:null,terminal=post.length?post[post.length-1]!.close:null;
 const high=post.length?Math.max(...post.map(b=>b.high)):null,low=post.length?Math.min(...post.map(b=>b.low)):null;
 const result:EventStudyMetrics={
  preReturn:base===null?null:pre[pre.length-1]!.close/base-1,
  postReturn:postBase===null||terminal===null?null:terminal/postBase-1,
  preQuoteTurnover:pre.length?preTurn:null,postQuoteTurnover:post.length?postTurn:null,
  turnoverRatio:preTurn>0?postTurn/preTurn:null,
  preRealizedVol:volatility(pre.map(b=>b.close)),postRealizedVol:volatility(post.map(b=>b.close)),
  realizedVolRatio:null,
  maxFavourableExcursion:postBase===null||high===null?null:high/postBase-1,
  maxAdverseExcursion:postBase===null||low===null?null:low/postBase-1,
  preBarCount:pre.length,postBarCount:post.length,qualityStatus:'VALID',reasonCodes:[]
 };
 if(result.preRealizedVol!==null&&result.postRealizedVol!==null&&result.preRealizedVol>0)result.realizedVolRatio=result.postRealizedVol/result.preRealizedVol;
 if(gap){
  result.qualityStatus=pre.length<input.preBars||post.length<input.postBars?'INSUFFICIENT':'GAP';
  result.reasonCodes.push(result.qualityStatus==='GAP'?'NON_CONTIGUOUS_BARS':'INSUFFICIENT_WINDOW_BARS');
  // Abstain completely on incomplete windows: partial calculations must not be mistaken for valid event effects.
  result.preReturn=null;result.postReturn=null;result.preQuoteTurnover=null;result.postQuoteTurnover=null;result.turnoverRatio=null;
  result.preRealizedVol=null;result.postRealizedVol=null;result.realizedVolRatio=null;
  result.maxFavourableExcursion=null;result.maxAdverseExcursion=null;
 }
 return result;
}
