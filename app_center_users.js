'use strict';

const {createHash}=require('node:crypto');
const DAY=86400000;
const tenantId='MCN';
// Las cuentas anteriores de Mecan se crearon en colecciones exclusivas sin tenantId.
const scope={$or:[{tenantId},{tenantId:{$exists:false}}]};
const dateValue=d=>d?+new Date(d)||0:0;
const day=d=>Math.floor((dateValue(d)-3*3600000)/DAY);
const text=v=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const sessionTag=s=>createHash('sha256').update('mecan-device:'+s._id).digest('hex');
const platform=req=>{
 const ua=String(req.headers['user-agent']||'');
 if(/MecanIOS\/|iPhone|iPad|iPod/i.test(ua))return 'iOS';
 if(/Android/i.test(ua))return 'Android';
 return 'Web';
};
function permitted(auth,req){
 const u=req.user;
 if(!u||req.centerTenant!==tenantId)return false;
 if(String(u.role).toLowerCase()==='superadmin')return true;
 if(String(u.tenantId).toUpperCase()!==tenantId)return false;
 return auth?.hasAccess?auth.hasAccess(u,'notifications'):(!Array.isArray(u.allowedPages)||u.allowedPages.includes('notifications'));
}
async function recordAccess(db,accountId,type,req){
 const at=new Date();
 try{
  const bucket=Math.floor(+at/(type==='profile'?300000:1000));
  const id=createHash('sha256').update([tenantId,accountId,type,bucket].join(':')).digest('hex');
  await db.collection('mecan_account_events').updateOne({_id:id,tenantId,accountId},
   {$setOnInsert:{at,type,platform:platform(req),expiresAt:new Date(+at+365*DAY)}},{upsert:true});
 }catch{console.error('[mecan-account] activity_unavailable');}
}
function validLinks(group,account,sessions){
 const members=group.members.filter(m=>m.tenantId===tenantId);
 const links=members.filter(m=>m.accountId&&m.accountLinkedAt);
 if(!links.length||links.some(m=>m.accountId!==account._id))return null;
 const current=links.find(m=>m.installId===group.installId&&m.pushToken===group.pushToken);
 const linked=links.find(m=>m.installId===group.installId);
 if(!linked)return null;
 const canSend=!!current&&!!group.pushToken&&!group.archived&&!current.disabled&&!current.centerArchivedAt&&current.pushPermission!==false&&
  sessions.some(s=>current.accountSessionTag?sessionTag(s)===current.accountSessionTag:
    !s.startedAt&&sessions.length===1&&dateValue(s.expiresAt)-30*DAY<=dateValue(current.accountLinkedAt));
 return {installId:group.installId,shortId:String(group.installId).slice(-8),name:group.label||group.deviceName,
  platform:linked.platform||'App',linkedAt:linked.accountLinkedAt,
  lastActivityAt:dateValue(linked.lastActivityAt)>=dateValue(linked.accountLinkedAt)?linked.lastActivityAt:null,canSend};
}
function summarize(a,sessions,groups,recent,now){
 const active=sessions.filter(s=>(s.sessionVersion??null)===(a.sessionVersion??null)&&dateValue(s.expiresAt)>now);
 const devices=groups.map(g=>validLinks(g,a,active)).filter(Boolean);
 const dates=[a.createdAt,a.lastActiveAt,...recent].map(dateValue).filter(d=>d>0&&d<=now);
 const last=dates.length?Math.max(...dates):0;
 const activeDays=new Set(dates.filter(d=>d>=now-30*DAY).map(day)).size;
 return {id:a._id,name:a.name,email:a.email,phone:a.phone,emailVerified:!!a.emailVerifiedAt,phoneVerified:!!a.phoneVerifiedAt,
  createdAt:a.createdAt,lastAccessAt:last?new Date(last):null,sessionCount:active.length,deviceCount:devices.length,
  reachable:devices.filter(d=>d.canSend).length,activeDays,
  recent:dateValue(a.createdAt)>=now-7*DAY,returning:activeDays>=2,inactive:!!last&&last<now-30*DAY,
  sessions:active.map(s=>({platform:s.platform||'Sin identificar',startedAt:s.startedAt||null,expiresAt:s.expiresAt})),devices};
}
function by(rows,key){
 const map=new Map();
 for(const r of rows){const value=key(r);if(!map.has(value))map.set(value,[]);map.get(value).push(r);}
 return map;
}
async function accounts(db,groups,id){
 const now=Date.now(),filter={...scope,expiresAt:{$gt:new Date(now)},...(id?{_id:id}:{})};
 const rows=await db.collection('mecan_accounts').find(filter,{projection:{name:1,email:1,phone:1,emailVerifiedAt:1,phoneVerifiedAt:1,
  createdAt:1,lastActiveAt:1,sessionVersion:1}}).toArray();
 if(!rows.length)return [];
 const ids=rows.map(a=>a._id);
 const [sessions,events]=await Promise.all([
  db.collection('mecan_account_sessions').find({...scope,accountId:{$in:ids},expiresAt:{$gt:new Date(now)}},
   {projection:{accountId:1,sessionVersion:1,platform:1,startedAt:1,expiresAt:1}}).toArray(),
  db.collection('mecan_account_events').aggregate([
   {$match:{tenantId,accountId:{$in:ids},at:{$gte:new Date(now-30*DAY)},type:{$in:['login','resume','profile','register']}}},
   {$group:{_id:{accountId:'$accountId',day:{$dateToString:{date:'$at',format:'%Y-%m-%d',timezone:'America/Argentina/Buenos_Aires'}}},at:{$max:'$at'}}}
  ]).toArray()
 ]);
 const active=by(sessions,s=>s.accountId),visits=by(events,r=>r._id.accountId);
 const linked=by(groups,g=>g.members.find(d=>d.accountId)?.accountId);
 return rows.map(a=>summarize(a,active.get(a._id)||[],linked.get(a._id)||[],(visits.get(a._id)||[]).map(r=>r.at),now))
  .sort((a,b)=>dateValue(b.lastAccessAt)-dateValue(a.lastAccessAt)||String(a.id).localeCompare(String(b.id)));
}
function userId(id){return typeof id==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(id);}
async function targets(db,groups,id,ids){
 if(!userId(id)||!ids.length||ids.length!==new Set(ids).size)return [];
 const [account]=await accounts(db,groups,id);
 if(!account)return [];
 const eligible=account.devices.filter(d=>d.canSend&&ids.includes(d.installId));
 if(eligible.length!==ids.length)return [];
 return groups.filter(g=>ids.includes(g.installId));
}
function mountCenterUsers(app,{auth,guard,access,wrap,getDb,list}){
 const protect=(req,res,next)=>{
  res.set('Cache-Control','private, no-store');
  if(!permitted(auth,req))return res.sendStatus(403);
  next();
 };
 const directory=wrap(async(req,res)=>{
  const db=await getDb(),rows=await accounts(db,await list(db,tenantId));
  const filters={all:()=>true,session:u=>u.sessionCount>0,recent:u=>u.recent,returning:u=>u.returning,inactive:u=>u.inactive,
   offline:u=>!u.sessionCount,reachable:u=>u.reachable>0};
  const selected=Object.hasOwn(filters,req.query.filter)?req.query.filter:'all';
  const search=text(typeof req.body?.search==='string'?req.body.search.trim().slice(0,150):'');
  const digits=search.replace(/\D/g,'');
  const matched=rows.filter(filters[selected]).filter(u=>!search||text([u.name,u.email,u.phone].join(' ')).includes(search)||
   (digits&&/^[+\d ()-]+$/.test(search)&&String(u.phone).replace(/\D/g,'').includes(digits)));
  const page=Math.min(Math.max(1,parseInt(req.query.page,10)||1),Math.max(1,Math.ceil(matched.length/25)));
  res.json({counts:Object.fromEntries(Object.entries(filters).map(([k,fn])=>[k,rows.filter(fn).length])),
   page,total:matched.length,rows:matched.slice((page-1)*25,page*25).map(({sessions,devices,...row})=>row)});
 });
 app.get('/api/customer-notifications/:tenant/center/users',guard,access,protect,directory);
 app.post('/api/customer-notifications/:tenant/center/users/search',guard,access,protect,require('express').json({limit:'2kb'}),directory);
 app.get('/api/customer-notifications/:tenant/center/users/:id',guard,access,protect,wrap(async(req,res)=>{
  if(!userId(req.params.id))return res.sendStatus(404);
  const db=await getDb(),[user]=await accounts(db,await list(db,tenantId),req.params.id);
  if(!user)return res.sendStatus(404);
  const events=await db.collection('mecan_account_events').find({tenantId,accountId:user.id,expiresAt:{$gt:new Date()}},
   {projection:{_id:0,at:1,type:1,platform:1}}).sort({at:-1}).limit(100).toArray();
  const clauses=user.devices.map(d=>({installId:d.installId,at:{$gte:d.linkedAt}}));
  const activity=clauses.length?await db.collection('customer_app_activity').find({tenantId,$or:clauses,
   expiresAt:{$gt:new Date()}},{projection:{_id:0,type:1,at:1,installId:1}}).sort({at:-1}).limit(100).toArray():[];
  res.json({user,events,activity});
 }));
}
module.exports={mountCenterUsers,targets,permitted,recordAccess,sessionTag,platform,accounts};
