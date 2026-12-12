import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {Db} from '../db/pool';
import {authOf,requireAuth} from '../http/security';
import {AppError} from '../errors';
import {executeEventStudy,EventStudyExecutionError} from './eventStudyExecution';

const Body=z.object({
 eventId:z.string().uuid(),eventVersion:z.number().int().positive(),crosswalkId:z.string().uuid(),
 timeframeSec:z.number().int().min(60).max(86400),preBars:z.number().int().min(3).max(500),postBars:z.number().int().min(3).max(500),
 anchorBasis:z.enum(['EVENT_OCCURRED','FIRST_PUBLISHED','FIRST_SEEN'])
}).strict();
export function registerEventStudyRoutes(app:FastifyInstance,db:Db,now:()=>Date):void{
 app.post('/fundamental/event-studies',{preHandler:requireAuth},async(req)=>{
  const userId=authOf(req).user.id;if(!userId)throw new AppError('UNAUTHENTICATED',401,'Authentication required');
  const body=Body.parse(req.body);
  try{return await executeEventStudy(db,body,now());}
  catch(e){if(e instanceof EventStudyExecutionError){
   const notFound=['EVENT_VERSION_NOT_FOUND','CROSSWALK_UNVERIFIED','CROSSWALK_RETIRED','EVENT_SOURCE_MISSING','EVENT_SOURCE_POLICY_MISSING','EVENT_ASSET_LINK_MISSING','ANCHOR_UNAVAILABLE'].includes(e.code);
   const forbidden=['MARKET_RIGHTS_MISSING','MARKET_RIGHTS_AMBIGUOUS','MARKET_RIGHTS_MALFORMED','MARKET_RIGHTS_BLOCKED','MARKET_RIGHTS_ROW_MISMATCH','EVENT_RIGHTS_BLOCKED','EVENT_SOURCE_DISABLED'].includes(e.code);
   const invalid=['INVALID_CLOCK','INVALID_ID','INVALID_WINDOW','FUTURE_ANCHOR','EVENT_ANCHOR_PRECISION_UNSUPPORTED','EVENT_SOURCE_SET_CHANGED'].includes(e.code);
   throw new AppError(forbidden?'DATA_RIGHTS_DENIED':notFound?'NOT_FOUND':invalid?'VALIDATION_FAILED':'CONFLICT',forbidden?403:notFound?404:invalid?400:409,e.message);
  }throw e;}
 });
}
