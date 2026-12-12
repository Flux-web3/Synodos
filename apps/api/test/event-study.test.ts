import {describe,expect,it} from 'vitest';
import {calculateEventStudy,EventStudyInputError,type EventStudyBar} from '../src/intel/eventStudy';
function bars(start:number,closes:number[]):EventStudyBar[]{return closes.map((close,i)=>({observedAt:new Date(start+i*300000).toISOString(),open:close,high:close*1.01,low:close*0.99,close,quoteTurnover:1000}));}
describe('deterministic event study',()=>{
 const start=Date.parse('2026-01-01T00:00:00.000Z');
 it('calculates returns, turnover and excursions',()=>{
  const r=calculateEventStudy({bars:bars(start,[100,101,102,103,104,105,106]),anchorAt:new Date(start+900000).toISOString(),timeframeSec:300,preBars:4,postBars:3});
  expect(r.qualityStatus).toBe('VALID');expect(r.preReturn).toBeCloseTo(.03,10);expect(r.postReturn).toBeCloseTo(106/103-1,10);expect(r.turnoverRatio).toBe(0.75);expect(r.maxFavourableExcursion).toBeGreaterThan(.03);expect(r.maxAdverseExcursion).toBeLessThan(0);
 });
 it('abstains on insufficient bars',()=>{
  const r=calculateEventStudy({bars:bars(start,[100,101,102]),anchorAt:new Date(start+300000).toISOString(),timeframeSec:300,preBars:3,postBars:3});
  expect(r.qualityStatus).toBe('INSUFFICIENT');expect(r.postReturn).toBeNull();expect(r.preReturn).toBeNull();expect(r.postQuoteTurnover).toBeNull();
 });
 it('flags gaps instead of filling them',()=>{
  const b=bars(start,[100,101,102,103,104,105,106]);b.splice(2,1);
  const r=calculateEventStudy({bars:b,anchorAt:new Date(start+900000).toISOString(),timeframeSec:300,preBars:2,postBars:3});
  expect(r.qualityStatus).toBe('GAP');expect(r.reasonCodes).toContain('NON_CONTIGUOUS_BARS');expect(r.postReturn).toBeNull();
 });
 it('rejects invalid OHLCV and timeframe',()=>{
  expect(()=>calculateEventStudy({bars:bars(start,[100,101,102]),anchorAt:new Date(start).toISOString(),timeframeSec:0,preBars:2,postBars:2})).toThrow(EventStudyInputError);
 });
});
