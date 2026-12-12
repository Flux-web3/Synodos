import { createHash, randomUUID } from 'node:crypto';
import { assertRightsPolicyCurrent } from './fundamentalEvents';
import { calculateEventStudy, type EventStudyBar, type EventStudyMetrics } from './eventStudy';
import type { Db, Tx } from '../db/pool';
import { withTransaction } from '../db/pool';
import { lockSources } from './currentRights';

export class EventStudyExecutionError extends Error {
  constructor(readonly code:string,message:string){super(message);}
}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
type RunInput={eventId:string;eventVersion:number;crosswalkId:string;timeframeSec:number;preBars:number;postBars:number;anchorBasis:'EVENT_OCCURRED'|'FIRST_PUBLISHED'|'FIRST_SEEN'};
const METHODOLOGY_VERSION='event-study-v2';
type SourceVersion={source_id:string;version:number;policy:unknown;enabled:boolean};
type MarketStudyPolicy={sourceId:string;version:string;dataClass:string;status:string;purposes:string[];approvalReference:string|null;expiresAt:string|null};
type IntelRightsPolicy={sourceId:string;version:number;status:'APPROVED'|'SUSPENDED'|'REVOKED';effectiveAt:string;expiresAt:string;revokedAt:string|null;canIngest:boolean;canStoreMetadata:boolean;canStoreHeadline:boolean;canStoreExcerpt:boolean;canDerive:boolean;canModelProcess:boolean;canDisplayTitle:boolean;canDisplayDerived:boolean;canDisplayExcerpt:boolean;canAlert:boolean;canExport:boolean;canRetainHistory:boolean;canHistoricalReplay:boolean;maxExcerptChars:number};
type StudyRow={study_id:string;study_fingerprint:string;data_class:'SYNTHETIC'|'VENUE_API';quality:EventStudyMetrics};

export function assertMarketStudyPolicy(raw:unknown,sourceId:string,expectedDataClass:string,at:Date):MarketStudyPolicy{
 if(!raw||typeof raw!=='object')throw new EventStudyExecutionError('MARKET_RIGHTS_MALFORMED','Market-data policy is malformed.');
 const p=raw as Partial<MarketStudyPolicy>;
 if(p.sourceId!==sourceId||p.dataClass!==expectedDataClass||p.status!=='GRANTED'||typeof p.version!=='string'||
   typeof p.approvalReference!=='string'||!p.approvalReference.trim()||typeof p.expiresAt!=='string'||
   !Number.isFinite(Date.parse(p.expiresAt))||new Date(p.expiresAt)<=at||!Array.isArray(p.purposes)||
   !['STORAGE','FEATURE_CALCULATION','CUSTOMER_DISPLAY'].every(x=>p.purposes!.includes(x)))
  throw new EventStudyExecutionError('MARKET_RIGHTS_BLOCKED','Market-data policy must be current and grant storage, feature calculation and customer display for this data class.');
 return p as MarketStudyPolicy;
}
async function sourcePolicy(tx:Tx,sourceId:string,expectedDataClass:string,at:Date):Promise<MarketStudyPolicy>{
 await lockSources(tx,[{kind:'UNDERLYING',id:sourceId}],'shared');
 const r=await tx.query<{policy:unknown;recorded_at:Date;version:string;status:string}>(`SELECT policy,recorded_at,version,status FROM data_source_policies WHERE source_id=$1 ORDER BY recorded_at DESC,version DESC LIMIT 2`,[sourceId]);
 if(!r.rows[0])throw new EventStudyExecutionError('MARKET_RIGHTS_MISSING','No current market-data source policy exists.');
 if(r.rows[1]&&r.rows[0].recorded_at.getTime()===r.rows[1].recorded_at.getTime()&&JSON.stringify(r.rows[0].policy)!==JSON.stringify(r.rows[1].policy))
  throw new EventStudyExecutionError('MARKET_RIGHTS_AMBIGUOUS','Market-data policy is ambiguous.');
 const policy=assertMarketStudyPolicy(r.rows[0].policy,sourceId,expectedDataClass,at);
 if(r.rows[0].version!==policy.version||r.rows[0].status!==policy.status)throw new EventStudyExecutionError('MARKET_RIGHTS_ROW_MISMATCH','The stored market policy metadata does not match its policy document.');
 return policy;
}
async function eventSources(tx:Tx,eventId:string,version:number,at:Date){
 const sources=await tx.query<{source_id:string}>(`
  SELECT DISTINCT s.source_id FROM intel_event_observations eo
  JOIN intel_source_observations o ON o.observation_id=eo.observation_id
  JOIN intel_content_sources s ON s.source_id=o.source_id
  WHERE eo.event_id=$1 AND eo.event_version=$2 ORDER BY s.source_id`,[eventId,version]);
 if(!sources.rows.length)throw new EventStudyExecutionError('EVENT_SOURCE_MISSING','The selected event version has no source evidence.');
 // Lock source rights first, matching CFIE ingestion's lock order; then freeze this event version's lineage.
 for(const source of sources.rows){
  await tx.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('intel-source-rights:' || $1,0))",[source.source_id]);
 }
 await tx.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('intel-event-version:' || $1 || ':' || $2,0))",[eventId,version]);
 const r=await tx.query<SourceVersion>(`
 SELECT s.source_id,rr.version,s.enabled, jsonb_build_object(
          'sourceId',rr.source_id,'version',rr.version,'status',rr.status,
          'effectiveAt',rr.effective_at,'expiresAt',rr.expires_at,'revokedAt',rr.revoked_at,
          'canIngest',rr.can_ingest,'canStoreMetadata',rr.can_store_metadata,
          'canStoreHeadline',rr.can_store_headline,'canStoreExcerpt',rr.can_store_excerpt,
          'canDerive',rr.can_derive,'canModelProcess',rr.can_model_process,
          'canDisplayTitle',rr.can_display_title,'canDisplayDerived',rr.can_display_derived,
          'canDisplayExcerpt',rr.can_display_excerpt,'canAlert',rr.can_alert,'canExport',rr.can_export,
          'canRetainHistory',rr.can_retain_history,'canHistoricalReplay',rr.can_historical_replay,
          'maxExcerptChars',rr.max_excerpt_chars
        ) AS policy
 FROM intel_event_observations eo
 JOIN intel_source_observations o ON o.observation_id=eo.observation_id
 JOIN intel_content_sources s ON s.source_id=o.source_id
 JOIN LATERAL (SELECT * FROM intel_source_rights x WHERE x.source_id=o.source_id ORDER BY version DESC LIMIT 1) rr ON true
 WHERE eo.event_id=$1 AND eo.event_version=$2 ORDER BY s.source_id`,[eventId,version]);
 const seen=new Set<string>(),versions=[];
 for(const row of r.rows){
  if(seen.has(row.source_id))continue;seen.add(row.source_id);
  if(!row.enabled)throw new EventStudyExecutionError('EVENT_SOURCE_DISABLED','An event source is disabled.');
  const p=row.policy as IntelRightsPolicy;
  for(const purpose of ['DERIVE','DISPLAY','DISPLAY_DERIVED','HISTORY'] as const){
   try{assertRightsPolicyCurrent(p,at,purpose);}catch{throw new EventStudyExecutionError('EVENT_RIGHTS_BLOCKED',`An event source does not permit ${purpose}.`);}
  }
  versions.push({sourceId:row.source_id,version:p.version});
 }
 const initialIds=sources.rows.map(x=>x.source_id).sort(),finalIds=[...seen].sort();
 if(initialIds.length!==finalIds.length||initialIds.some((id,i)=>id!==finalIds[i]))
  throw new EventStudyExecutionError('EVENT_SOURCE_SET_CHANGED','Event-source lineage changed during study preparation; retry against a stable event version.');
 return versions;
}
export async function executeEventStudy(db:Db,input:RunInput,now:Date=new Date()){
 if(!Number.isFinite(now.getTime()))throw new EventStudyExecutionError('INVALID_CLOCK','Invalid execution clock.');
 if(!/^[0-9a-f-]{36}$/i.test(input.eventId)||!/^[0-9a-f-]{36}$/i.test(input.crosswalkId)||!Number.isInteger(input.eventVersion)||input.eventVersion<1)
  throw new EventStudyExecutionError('INVALID_ID','Valid event, version and crosswalk are required.');
 if(!Number.isInteger(input.timeframeSec)||input.timeframeSec<60||input.timeframeSec>86400||!Number.isInteger(input.preBars)||input.preBars<3||input.preBars>500||!Number.isInteger(input.postBars)||input.postBars<3||input.postBars>500)
  throw new EventStudyExecutionError('INVALID_WINDOW','Window/timeframe is outside supported bounds.');
 return withTransaction(db,async tx=>{
  await tx.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('intel-asset-crosswalk:' || $1,0))",[input.crosswalkId]);
  const cross=await tx.query<any>(`SELECT c.asset_id,c.instrument_id,c.relationship,c.valid_from,c.valid_to,a.identity_status,
    i.kind,i.exchange,i.source_id,i.data_class,
    EXISTS (SELECT 1 FROM intel_asset_instrument_crosswalk_retirements cr WHERE cr.crosswalk_id=c.crosswalk_id) AS retired
    FROM intel_asset_instrument_crosswalk c JOIN intel_assets a ON a.asset_id=c.asset_id
    JOIN instruments i ON i.instrument_id=c.instrument_id
    WHERE c.crosswalk_id=$1 AND c.verification_status='VERIFIED' AND a.identity_status='VERIFIED'`,[input.crosswalkId]);
  const cw=cross.rows[0];if(!cw)throw new EventStudyExecutionError('CROSSWALK_UNVERIFIED','No verified asset/instrument crosswalk exists.');
  if(cw.retired)throw new EventStudyExecutionError('CROSSWALK_RETIRED','The owner has retired this asset/instrument crosswalk.');
  if((cw.relationship==='SAME_ASSET_SPOT'&&cw.kind!=='SPOT')||(cw.relationship==='SAME_ASSET_PERPETUAL'&&cw.kind!=='PERPETUAL')||(cw.relationship==='INDEX_REFERENCE'&&cw.kind!=='INDEX'))
   throw new EventStudyExecutionError('CROSSWALK_KIND_MISMATCH','Crosswalk relationship does not match the instrument kind.');
  const eventPolicyVersions=await eventSources(tx,input.eventId,input.eventVersion,now);
  const ev=await tx.query<any>(`SELECT v.event_id,v.version,v.event_occurred_at,v.time_precision,
    (SELECT min(o.published_at) FROM intel_event_observations eo JOIN intel_source_observations o ON o.observation_id=eo.observation_id WHERE eo.event_id=v.event_id AND eo.event_version=v.version) AS first_published,
    (SELECT min(o.first_seen_at) FROM intel_event_observations eo JOIN intel_source_observations o ON o.observation_id=eo.observation_id WHERE eo.event_id=v.event_id AND eo.event_version=v.version) AS first_seen
    FROM intel_event_versions v WHERE v.event_id=$1 AND v.version=$2`,[input.eventId,input.eventVersion]);
  const event=ev.rows[0];if(!event)throw new EventStudyExecutionError('EVENT_VERSION_NOT_FOUND','Event version not found.');
  const link=await tx.query(`SELECT 1 FROM intel_event_asset_links l WHERE l.event_id=$1 AND l.event_version=$2 AND l.asset_id=$3
   AND l.relationship='DIRECT' AND l.confidence='HIGH' AND EXISTS(SELECT 1 FROM intel_event_asset_link_evidence e WHERE e.link_id=l.link_id) LIMIT 1`,
   [input.eventId,input.eventVersion,cw.asset_id]);
  if(!link.rowCount)throw new EventStudyExecutionError('EVENT_ASSET_LINK_MISSING','A directly evidenced event-to-asset link is required.');
  if(input.anchorBasis==='EVENT_OCCURRED'&&event.time_precision!=='EXACT')throw new EventStudyExecutionError('EVENT_ANCHOR_PRECISION_UNSUPPORTED','Event-occurrence anchors require an exact timestamp.');
  const anchorValue=input.anchorBasis==='EVENT_OCCURRED'?event.event_occurred_at:input.anchorBasis==='FIRST_PUBLISHED'?event.first_published:event.first_seen;
  if(!anchorValue)throw new EventStudyExecutionError('ANCHOR_UNAVAILABLE','The requested event anchor is unavailable.');
  const anchor=new Date(anchorValue);if(anchor>now)throw new EventStudyExecutionError('FUTURE_ANCHOR','Event anchor is in the future.');
  if(new Date(cw.valid_from)>anchor||(cw.valid_to&&new Date(cw.valid_to)<=anchor))throw new EventStudyExecutionError('CROSSWALK_NOT_VALID_AT_EVENT','The crosswalk was not valid at the selected event anchor.');
  const dataClass=cw.data_class as 'SYNTHETIC'|'VENUE_API';
  if(!['SYNTHETIC','VENUE_API'].includes(dataClass))throw new EventStudyExecutionError('DATA_CLASS_INVALID','Unsupported market-data class.');
  const marketPolicy=await sourcePolicy(tx,cw.source_id,dataClass,now);
  const policyVersion=marketPolicy.version;
  const barsQ=await tx.query<any>(`
   WITH pre AS (SELECT observed_at,open,high,low,close,quote_turnover,source_id,data_class
      FROM market_observations WHERE instrument_id=$1 AND timeframe_sec=$2 AND observed_at<=$3 AND observed_at <= $4 ORDER BY observed_at DESC LIMIT $5),
   post AS (SELECT observed_at,open,high,low,close,quote_turnover,source_id,data_class
      FROM market_observations WHERE instrument_id=$1 AND timeframe_sec=$2 AND observed_at > $3 AND observed_at <= $4 ORDER BY observed_at ASC LIMIT $6)
   SELECT * FROM pre UNION ALL SELECT * FROM post ORDER BY observed_at ASC`,
   [cw.instrument_id,input.timeframeSec,anchor.toISOString(),now.toISOString(),input.preBars,input.postBars]);
  const bars:EventStudyBar[]=barsQ.rows.map(b=>({observedAt:new Date(b.observed_at).toISOString(),open:Number(b.open),high:Number(b.high),low:Number(b.low),close:Number(b.close),quoteTurnover:Number(b.quote_turnover)}));
  const quality=calculateEventStudy({bars,anchorAt:anchor.toISOString(),timeframeSec:input.timeframeSec,preBars:input.preBars,postBars:input.postBars});
  const actualSources=new Set(barsQ.rows.map(b=>b.source_id)),actualClasses=new Set(barsQ.rows.map(b=>b.data_class));
  if(actualSources.size>1||actualClasses.size>1||[...actualSources].some(s=>s!==cw.source_id)||[...actualClasses].some(c=>c!==dataClass))
   throw new EventStudyExecutionError('MARKET_SOURCE_MISMATCH','Historical bars do not match the instrument source and data class.');
  if(quality.qualityStatus!=='VALID')throw new EventStudyExecutionError('WINDOW_QUALITY_FAILED','Historical window is incomplete or contains gaps.');
  const fingerprint=hash({methodologyVersion:METHODOLOGY_VERSION,eventId:input.eventId,eventVersion:input.eventVersion,crosswalkId:input.crosswalkId,instrumentId:cw.instrument_id,dataClass,timeframeSec:input.timeframeSec,preBars:input.preBars,postBars:input.postBars,anchorBasis:input.anchorBasis,anchor:anchor.toISOString(),source:cw.source_id,policyVersion,eventPolicyVersions});
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[fingerprint]);
  const existing=await tx.query<StudyRow>('SELECT study_id,study_fingerprint,data_class,quality FROM intel_event_study_runs WHERE study_fingerprint=$1',[fingerprint]);
  if(existing.rows[0])return {studyId:existing.rows[0].study_id,idempotent:true,quality:existing.rows[0].quality,dataClass:existing.rows[0].data_class};
  const studyId=randomUUID();
  await tx.query(`INSERT INTO intel_event_study_runs(study_id,methodology_version,asset_id,event_id,event_version,instrument_id,crosswalk_id,source_id,source_policy_version,data_class,timeframe_sec,event_anchor_at,anchor_basis,window_spec,quality,study_fingerprint,event_source_policy_versions)
   VALUES($1,$17,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
   [studyId,cw.asset_id,input.eventId,input.eventVersion,cw.instrument_id,input.crosswalkId,cw.source_id,policyVersion,dataClass,input.timeframeSec,anchor.toISOString(),input.anchorBasis,
    JSON.stringify({preBars:input.preBars,postBars:input.postBars}),JSON.stringify(quality),fingerprint,JSON.stringify(eventPolicyVersions),METHODOLOGY_VERSION]);
  await tx.query(`INSERT INTO intel_event_study_results(study_id,horizon_sec,pre_return,post_return,pre_quote_turnover,post_quote_turnover,turnover_ratio,pre_realized_vol,post_realized_vol,realized_vol_ratio,max_favourable_excursion,max_adverse_excursion,pre_bar_count,post_bar_count,quality_status,reason_codes)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
   [studyId,input.postBars*input.timeframeSec,quality.preReturn,quality.postReturn,quality.preQuoteTurnover,quality.postQuoteTurnover,quality.turnoverRatio,quality.preRealizedVol,quality.postRealizedVol,quality.realizedVolRatio,quality.maxFavourableExcursion,quality.maxAdverseExcursion,quality.preBarCount,quality.postBarCount,quality.qualityStatus,quality.reasonCodes]);
  return {studyId,idempotent:false,quality,dataClass};
 });
}
