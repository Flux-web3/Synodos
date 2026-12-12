import {describe,it,expect} from 'vitest';
import {matchEventStudyControls,type ControlCandidate} from '../src/intel/eventStudyResearch';
const treated:ControlCandidate={instrumentId:'T',assetId:'asset-t',exchange:'X',kind:'SPOT',quoteUnit:'USDT',preRealizedVol:.02,preQuoteTurnover:1_000_000,postReturn:.08,overlappingEvent:false};
const controls=Array.from({length:24},(_,i):ControlCandidate=>({instrumentId:'C'+i,assetId:'asset-'+i,exchange:'X',kind:'SPOT',quoteUnit:'USDT',preRealizedVol:.02+(i%4)*.0001,preQuoteTurnover:1_000_000+(i%5)*1000,postReturn:(i-12)*.001,overlappingEvent:false}));
describe('matched event-study controls',()=>{
 it('matches only comparable controls and reports robust abnormal return',()=>{const r=matchEventStudyControls({treated,candidates:controls});expect(r.status).toBe('MATCHED');expect(r.controlInstrumentIds).toHaveLength(24);expect(r.abnormalReturn).toBeCloseTo(.0805,6);});
 it('excludes same-asset and overlapping-event controls',()=>{const r=matchEventStudyControls({treated,candidates:[...controls,{...controls[0]!,instrumentId:'same',assetId:treated.assetId},{...controls[1]!,instrumentId:'overlap',overlappingEvent:true}]});expect(r.controlInstrumentIds).not.toContain('same');expect(r.controlInstrumentIds).not.toContain('overlap');});
 it('abstains below the minimum independent control count',()=>{const r=matchEventStudyControls({treated,candidates:controls.slice(0,5)});expect(r.status).toBe('INSUFFICIENT_CONTROLS');expect(r.abnormalReturn).toBeNull();});
 it('does not compare across venue, kind or quote unit',()=>{const r=matchEventStudyControls({treated,candidates:controls.map(c=>({...c,exchange:'OTHER'}))});expect(r.status).toBe('NO_COMPARABLE_CONTROLS');});
 it('counts only one control per independent underlying asset',()=>{const dup=[...controls,...controls.map(c=>({...c,instrumentId:c.instrumentId+'-duplicate'}))];const r=matchEventStudyControls({treated,candidates:dup});expect(r.controlInstrumentIds).toHaveLength(24);});
});
