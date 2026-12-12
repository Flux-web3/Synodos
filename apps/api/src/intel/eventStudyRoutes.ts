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
  catch(e){if(e instanceof EventStudyExecutionError)throw new AppError(e.code, e.code==='INVALID_ID'||e.code==='INVALID_WINDOW'?400:409,e.message);throw e;}
 });
}
