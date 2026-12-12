import { randomUUID } from 'node:crypto';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { createPool,type Db } from '../src/db/pool';
import { makeApp,registeredClient,type TestContext } from './helpers';
import { isolatedUrl,TEST_ADMIN_DATABASE_URL,TEST_DATABASE_URL,testConfig } from './env';

const NOW=new Date('2026-12-12T16:30:00.000Z');
const uuid=()=>randomUUID();
const hash=(c:string)=>c.repeat(64);
type Fixture={eventId:string;crosswalkId:string;assetId:string;instrumentId:string;eventSourceId:string;marketSourceId:string};
describe('Build 8 event-study execution (PostgreSQL + authenticated API)',()=>{
 let ctx:TestContext|undefined,owner:Db|undefined;
 let fixture:Fixture,client:Awaited<ReturnType<typeof registeredClient>>['client'];
 const runtimeUrl=isolatedUrl(TEST_DATABASE_URL,'eventstudy');
 const ownerUrl=isolatedUrl(TEST_ADMIN_DATABASE_URL,'eventstudy');
 const o=()=>{if(!owner)throw new Error('Owner database unavailable');return owner;};
 const app=()=>{if(!ctx)throw new Error('Test app unavailable');return ctx;};
 beforeAll(async()=>{
  ctx=await makeApp({env:{DATABASE_URL:runtimeUrl,DATABASE_MIGRATION_URL:ownerUrl},now:()=>NOW});
  owner=createPool(testConfig({DATABASE_URL:ownerUrl,DATABASE_MIGRATION_URL:ownerUrl}));
  const suffix=uuid().replaceAll('-','');
  const eventSourceId='event-study-source-'+suffix;
  const marketSourceId='event-study-market-'+suffix;
  const assetId='asset-event-study-'+suffix;
  const underlyingId='underlying-event-study-'+suffix;
  const instrumentId='event-study-spot-'+suffix;
  const eventId=uuid(),observationId=uuid(),linkId=uuid(),crosswalkId=uuid();
  const chain='eip155:1',contract='0x'+suffix.slice(0,40);
  await o().query(`INSERT INTO intel_content_sources(source_id,display_name,source_class,homepage_url,enabled)
    VALUES($1,'Event study fixture','SYNTHETIC_FIXTURE','https://example.org',true)`,[eventSourceId]);
  await o().query(`INSERT INTO intel_source_rights(
    source_id,version,status,effective_at,expires_at,revoked_at,can_ingest,can_store_metadata,
    can_store_headline,can_store_excerpt,can_derive,can_model_process,can_display_title,
    can_display_derived,can_display_excerpt,can_alert,can_export,can_retain_history,
    can_historical_replay,attribution_text,max_excerpt_chars,terms_reference,terms_evidence_sha256)
    VALUES($1,1,'APPROVED','2026-01-01T00:00:00Z','2027-12-31T00:00:00Z',NULL,
      true,true,true,true,true,true,true,true,true,true,true,true,true,
      'Synthetic test attribution',4000,'https://example.org/terms',$2)`,[eventSourceId,hash('a')]);
  await o().query(`INSERT INTO intel_assets(asset_id,symbol,name,chain_id,contract_address,identity_status,identity_evidence)
    VALUES($1,'TST','Test Coin',$2,$3,'VERIFIED','Controlled synthetic fixture identity')`,[assetId,chain,contract]);
  await o().query(`INSERT INTO underlying_assets(asset_id,symbol,name,data_class)
    VALUES($1,'TST','Test Underlying','SYNTHETIC')`,[underlyingId]);
  await o().query(`INSERT INTO instruments(instrument_id,asset_id,kind,exchange,price_unit,base_unit,quote_unit,source_id,data_class)
    VALUES($1,$2,'SPOT','Test Exchange','USD','TST','USD',$3,'SYNTHETIC')`,[instrumentId,underlyingId,marketSourceId]);
  const policy={sourceId:marketSourceId,version:'v1',dataClass:'SYNTHETIC',status:'GRANTED',
    purposes:['INGESTION','STORAGE','FEATURE_CALCULATION','CUSTOMER_DISPLAY'],
    approvalReference:'INTERNAL-SYNTHETIC-TEST',expiresAt:'2027-12-31T00:00:00.000Z',notes:'Synthetic-only fixture'};
  await o().query(`INSERT INTO data_source_policies(source_id,version,status,policy) VALUES($1,'v1','GRANTED',$2)`,[marketSourceId,JSON.stringify(policy)]);
  await o().query(`INSERT INTO intel_source_observations(
    observation_id,source_id,rights_version,source_event_id,publisher,headline,content_sha256,language,
    observed_category,published_at,event_occurred_at,first_seen_at,ingested_at,data_class)
    VALUES($1,$2,1,'notice-1','Fixture Publisher','Fixture protocol upgrade',$3,'en','PROTOCOL_UPGRADE',
      '2026-12-12T16:00:00Z','2026-12-12T16:00:00Z','2026-12-12T16:01:00Z','2026-12-12T16:02:00Z','SYNTHETIC')`,
    [observationId,eventSourceId,hash('b')]);
  await o().query(`INSERT INTO intel_events(event_id,canonical_key,canonical_key_version)
    VALUES($1,$2,'event-key-v1')`,[eventId,hash('c')]);
  await o().query(`INSERT INTO intel_event_versions(
    event_id,version,category,status,severity,source_confidence,title,event_occurred_at,time_precision,content_sha256)
    VALUES($1,1,'PROTOCOL_UPGRADE','CORROBORATED','MEDIUM','PRIMARY_CONFIRMED',
      'Test protocol upgrade','2026-12-12T16:00:00Z','EXACT',$2)`,[eventId,hash('d')]);
  await o().query(`INSERT INTO intel_event_observations(event_id,event_version,observation_id,lineage_type)
    VALUES($1,1,$2,'ORIGINATES')`,[eventId,observationId]);
  await o().query(`INSERT INTO intel_event_asset_links(
    link_id,link_fingerprint,event_id,event_version,asset_id,relationship,mechanism,confidence)
    VALUES($1,$2,$3,1,$4,'DIRECT','Protocol upgrade directly affects the asset','HIGH')`,
    [linkId,hash('e'),eventId,assetId]);
  await o().query(`INSERT INTO intel_event_asset_link_evidence(link_id,observation_id) VALUES($1,$2)`,[linkId,observationId]);
  await o().query(`INSERT INTO intel_asset_instrument_crosswalk(
    crosswalk_id,asset_id,instrument_id,relationship,verification_status,evidence_url,evidence_sha256,valid_from)
    VALUES($1,$2,$3,'SAME_ASSET_SPOT','VERIFIED','https://example.org/identity',$4,'2026-01-01T00:00:00Z')`,
    [crosswalkId,assetId,instrumentId,hash('f')]);
  const prices=[100,101,102,103,105,106];
  const times=['15:50:00','15:55:00','16:00:00','16:05:00','16:10:00','16:15:00'];
  for(let i=0;i<times.length;i++){
    const close=prices[i]!,at='2026-12-12T'+times[i]+'Z';
    await o().query(`INSERT INTO market_observations(
      instrument_id,timeframe_sec,observed_at,received_at,open,high,low,close,base_volume,quote_turnover,
      trade_count,units,source_id,data_class,transform_version)
      VALUES($1,300,$2,$3,$4,$5,$6,$4,$7,1000,10,$8,$9,'SYNTHETIC','test-event-study-v1')`,
      [instrumentId,at,new Date(Date.parse(at)+1000).toISOString(),close,close*1.01,close*0.99,10,
       JSON.stringify({price:'USD',base:'TST',quote:'USD'}),marketSourceId]);
  }
  fixture={eventId,crosswalkId,assetId,instrumentId,eventSourceId,marketSourceId};
  const auth=await registeredClient(app().app);client=auth.client;
 });
 afterAll(async()=>{await owner?.end();await ctx?.close();});
 const request=(overrides:Record<string,unknown>={})=>client.post('/fundamental/event-studies',{
  eventId:fixture.eventId,eventVersion:1,crosswalkId:fixture.crosswalkId,
  timeframeSec:300,preBars:3,postBars:3,anchorBasis:'FIRST_PUBLISHED',...overrides,
 });
 it('requires an authenticated application session',async()=>{
  const res=await app().app.inject({method:'POST',url:'/fundamental/event-studies',payload:{
    eventId:fixture.eventId,eventVersion:1,crosswalkId:fixture.crosswalkId,timeframeSec:300,preBars:3,postBars:3,anchorBasis:'FIRST_PUBLISHED'
  }});
  expect(res.statusCode).toBe(401);
 });
 it('computes a complete rights-checked study and returns idempotent result on retry',async()=>{
  const first=await request();expect(first.statusCode).toBe(200);
  expect(first.json().idempotent).toBe(false);expect(first.json().dataClass).toBe('SYNTHETIC');
  expect(first.json().quality.postBarCount).toBe(3);
  const second=await request();expect(second.statusCode).toBe(200);
  expect(second.json().idempotent).toBe(true);expect(second.json().studyId).toBe(first.json().studyId);
  const count=await o().query('SELECT count(*)::int AS n FROM intel_event_study_results WHERE study_id=$1',[first.json().studyId]);
  expect(count.rows[0].n).toBe(1);
 });
 it('abstains and persists nothing when the requested historical window is incomplete',async()=>{
  const before=await o().query('SELECT count(*)::int AS n FROM intel_event_study_runs');
  const res=await request({preBars:4});
  expect(res.statusCode).toBe(409);expect(res.json().error.code).toBe('CONFLICT');
  const after=await o().query('SELECT count(*)::int AS n FROM intel_event_study_runs');
  expect(after.rows[0].n).toBe(before.rows[0].n);
 });
 it('rejects a crosswalk that was not valid at the event anchor',async()=>{
  const crosswalkId=uuid();
  await o().query(`INSERT INTO intel_asset_instrument_crosswalk(
    crosswalk_id,asset_id,instrument_id,relationship,verification_status,evidence_url,evidence_sha256,valid_from)
    VALUES($1,$2,$3,'SAME_ASSET_SPOT','VERIFIED','https://example.org/identity',$4,'2026-12-13T00:00:00Z')`,
    [crosswalkId,fixture.assetId,fixture.instrumentId,hash('g')]);
  const res=await request({crosswalkId});
  expect(res.statusCode).toBe(409);
 });
 it('rejects a retired crosswalk',async()=>{
  const crosswalkId=uuid();
  await o().query(`INSERT INTO intel_asset_instrument_crosswalk(
    crosswalk_id,asset_id,instrument_id,relationship,verification_status,evidence_url,evidence_sha256,valid_from)
    VALUES($1,$2,$3,'SAME_ASSET_SPOT','VERIFIED','https://example.org/identity',$4,'2026-02-01T00:00:00Z')`,
    [crosswalkId,fixture.assetId,fixture.instrumentId,hash('h')]);
  await o().query(`INSERT INTO intel_asset_instrument_crosswalk_retirements(
    retirement_id,crosswalk_id,reason,evidence_url,evidence_sha256)
    VALUES($1,$2,'Superseded mapping evidence','https://example.org/retirement',$3)`,
    [uuid(),crosswalkId,hash('i')]);
  const res=await request({crosswalkId});
  expect(res.statusCode).toBe(404);
 });
 it('rejects market-data whose latest source policy no longer grants study use',async()=>{
  const policy={sourceId:fixture.marketSourceId,version:'v2',dataClass:'SYNTHETIC',status:'UNKNOWN',
    purposes:[],approvalReference:null,expiresAt:null,notes:'Rights intentionally unknown'};
  await o().query(`INSERT INTO data_source_policies(source_id,version,status,policy) VALUES($1,'v2','UNKNOWN',$2)`,
    [fixture.marketSourceId,JSON.stringify(policy)]);
  const res=await request();expect(res.statusCode).toBe(403);expect(res.json().error.code).toBe('DATA_RIGHTS_DENIED');
 });
 it('blocks an event source when its latest rights version is suspended',async()=>{
  await o().query(`INSERT INTO intel_source_rights(
    source_id,version,status,effective_at,expires_at,revoked_at,can_ingest,can_store_metadata,
    can_store_headline,can_store_excerpt,can_derive,can_model_process,can_display_title,
    can_display_derived,can_display_excerpt,can_alert,can_export,can_retain_history,
    can_historical_replay,attribution_text,max_excerpt_chars,terms_reference,terms_evidence_sha256)
    VALUES($1,2,'SUSPENDED','2026-01-01T00:00:00Z','2027-12-31T00:00:00Z',NULL,
      true,true,true,true,true,true,true,true,true,true,true,true,true,
      'Suspended test attribution',4000,'https://example.org/terms',$2)`,[fixture.eventSourceId,hash('j')]);
  const res=await request();expect(res.statusCode).toBe(403);expect(res.json().error.code).toBe('DATA_RIGHTS_DENIED');
 });
 it('rechecks source enablement after acquiring the rights lock',async()=>{
  await o().query('UPDATE intel_content_sources SET enabled=false WHERE source_id=$1',[fixture.eventSourceId]);
  const res=await request();expect(res.statusCode).toBe(403);expect(res.json().error.code).toBe('DATA_RIGHTS_DENIED');
 });
});
