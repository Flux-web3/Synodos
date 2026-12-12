import {describe,it,expect} from 'vitest';
import {assertMarketStudyPolicy,EventStudyExecutionError} from '../src/intel/eventStudyExecution';
const NOW=new Date('2026-12-12T12:00:00.000Z');
const policy=(overrides:Record<string,unknown>={})=>({sourceId:'synthetic-fix',version:'2026-11-24.1',dataClass:'SYNTHETIC',status:'GRANTED',purposes:['STORAGE','FEATURE_CALCULATION','CUSTOMER_DISPLAY'],approvalReference:'SYNTHETIC-IN-REPO',expiresAt:'2027-12-31T00:00:00.000Z',...overrides});
describe('event-study market-data rights',()=>{
 it('allows only a current source policy for the exact source and data class',()=>{expect(assertMarketStudyPolicy(policy(),'synthetic-fix','SYNTHETIC',NOW).version).toBe('2026-11-24.1');});
 it('fails closed for missing, unknown, expired, malformed or wrong-class policy',()=>{
  for(const p of [null,policy({status:'UNKNOWN'}),policy({expiresAt:'2026-01-01T00:00:00.000Z'}),policy({dataClass:'VENUE_API'}),policy({purposes:['STORAGE']})])
   expect(()=>assertMarketStudyPolicy(p,'synthetic-fix','SYNTHETIC',NOW)).toThrow(EventStudyExecutionError);
 });
});
