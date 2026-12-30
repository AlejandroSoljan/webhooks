// Asisto | Cuentas de clientes Mecan | 2026-11-12
'use strict';
const crypto=require('crypto'),{promisify}=require('util'),scrypt=promisify(crypto.scrypt);
const {platform,sessionTag,recordAccess}=require('./app_center_users');
const {RESET_URL}=require('./msm_wweb');
const validPassword=p=>typeof p==='string'&&p.length>=8&&p.length<=128&&!!p.trim();
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const clean=(s,n=160)=>typeof s==='string'?s.trim().slice(0,n):'';
const email=s=>clean(s,254).toLowerCase();
const token=()=>crypto.randomBytes(32).toString('base64url');
async function passwordHash(password){const salt=token();return salt+':'+(await scrypt(password,salt,64)).toString('hex');}
async function passwordMatches(password,stored){if(typeof stored!=='string')return false;const [salt,key]=stored.split(':');const actual=await scrypt(password,salt,64);const expected=Buffer.from(key||'','hex');return expected.length===actual.length&&crypto.timingSafeEqual(expected,actual);}
function mailer(){const nodemailer=require('nodemailer');const host=process.env.MECAN_MAIL_HOST,user=process.env.MECAN_MAIL_USER,pass=process.env.MECAN_MAIL_PASSWORD,from=process.env.MECAN_MAIL_FROM;const port=Number(process.env.MECAN_MAIL_PORT||465);if(!host||!user||!pass||!from)throw Error('mail_not_configured');const transport=nodemailer.createTransport({host,port,secure:port===465,requireTLS:true,auth:{user,pass},connectionTimeout:10000,socketTimeout:15000,tls:{rejectUnauthorized:true}});return async(to,code,purpose)=>transport.sendMail({from:{name:'Mecan',address:from},to:{address:to},subject:purpose==='reset'?'Recuperá tu cuenta Mecan':'Verificá tu correo en Mecan',text:purpose==='reset'?'Cambiá tu contraseña de Mecan con este enlace de un solo uso. Vence en 10 minutos. No lo compartas. Si no lo pediste, ignorá este correo.\n\n'+code:`Tu código de Mecan es ${code}. Vence en 10 minutos. No lo compartas. Si no solicitaste este código, ignorá este correo.`,disableFileAccess:true,disableUrlAccess:true});}
function mountMecanAccounts(app,{getDb,sendMail,sendWhatsApp,centralOnly=true,enabled=()=>process.env.MECAN_ACCOUNTS_ENABLED!=='false',verificationEnabled=()=>process.env.MECAN_EMAIL_VERIFY_ENABLED==='true',whatsappVerificationEnabled=()=>process.env.MECAN_WHATSAPP_VERIFY_ENABLED==='true'}={}){
 if(app.locals.mecanAccountsMounted)return;app.locals.mecanAccountsMounted=true;
 const base='/api/mecan-account',origin='https://asistobot.com.ar',cookie='__Host-mecan_account';let initialized;
 async function dbReady(){const db=await getDb();if(centralOnly&&db.databaseName!=='Cluster0')throw Error('central_database_required');if(!initialized)initialized=Promise.all([db.collection('mecan_accounts').createIndex({email:1},{unique:true}),db.collection('mecan_accounts').createIndex({expiresAt:1},{expireAfterSeconds:0}),db.collection('mecan_account_sessions').createIndex({cookieHash:1},{sparse:true}),db.collection('mecan_account_events').createIndex({tenantId:1,accountId:1,at:-1}),...['mecan_account_events','mecan_account_sessions','mecan_account_challenges','mecan_account_limits'].map(c=>db.collection(c).createIndex({expiresAt:1},{expireAfterSeconds:0}))]).catch(e=>{initialized=null;throw e;});await initialized;return db;}
 const wrap=fn=>async(req,res)=>{res.set('Cache-Control','no-store');try{if(!enabled())return res.status(503).json({error:'El registro estará disponible próximamente.'});await fn(req,res,await dbReady());}catch(e){console.error('[mecan-account]',e.code===11000?'duplicate':e.name);res.status(503).json({error:'No pudimos completar la operación. Intentá nuevamente.'});}};
 app.use(base,require('express').json({limit:'8kb'}),(req,res,next)=>{if(req.method!=='GET'&&req.headers.origin!==origin)return res.status(403).json({error:'Origen no permitido.'});next();});
 async function limit(db,key,max,windowMs){const bucket=Math.floor(Date.now()/windowMs),id=sha(key+':'+bucket);const d=await db.collection('mecan_account_limits').findOneAndUpdate({_id:id},{$inc:{count:1},$setOnInsert:{expiresAt:new Date((bucket+2)*windowMs)}},{upsert:true,returnDocument:'after'});return d.count<=max;}
 const sessions=db=>db.collection('mecan_account_sessions');
 const deviceId=ref=>'android:'+sha(ref);
 const deviceRef=value=>typeof value==='string'&&/^[\w-]{43}$/.test(value);
 function readPublicKey(value){
  if(typeof value!=='string'||!/^[\w-]{122}$/.test(value))return null;
  try{
   const key=crypto.createPublicKey({key:Buffer.from(value,'base64url'),format:'der',type:'spki'});
   if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails.namedCurve!=='prime256v1')return null;
   return key.export({format:'der',type:'spki'}).toString('base64url')===value?key:null;
  }catch{return null;}
 }
 function cookieFilter(req){
  const raw=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookie+'='))?.slice(cookie.length+1);
  if(!raw)return null;
  const digest=sha(raw);
  return {$or:[{_id:digest},{cookieHash:digest}]};
 }
 function setSessionCookie(res,raw,expiresAt){
  res.cookie(cookie,raw,{secure:true,httpOnly:true,sameSite:'lax',path:'/',maxAge:Math.max(0,+expiresAt-Date.now())});
 }
 const ownerFilter=s=>({_id:s.accountId,sessionVersion:s.sessionVersion??null,expiresAt:{$gt:new Date()}});
 async function session(req,db){
  const query=cookieFilter(req);
  if(!query)return null;
  const s=await sessions(db).findOne({...query,expiresAt:{$gt:new Date()}});
  const ref=req.headers['x-mecan-device'];
  if(!s||(ref&&(!deviceRef(ref)||deviceId(ref)!==s._id)))return null;
  req.mecanSession=s;
  return db.collection('mecan_accounts').findOne(ownerFilter(s));
 }
 async function grant(req,res,db,account,event='login'){
  const accountId=account._id,sessionVersion=account.sessionVersion??null;
  await db.collection('mecan_accounts').updateOne({_id:accountId},{$set:{lastActiveAt:new Date(),expiresAt:new Date(Date.now()+365*86400000)}});
  const raw=token(),expiresAt=new Date(Date.now()+30*86400000);
  const publicKey=req.body?.deviceKey;
  const ref=readPublicKey(publicKey)?token():null;
  const binding=ref?{_id:deviceId(ref),publicKey,cookieHash:sha(raw)}:{_id:sha(raw)};
  await sessions(db).insertOne({...binding,accountId,sessionVersion,expiresAt,tenantId:'MCN',startedAt:new Date(),platform:platform(req)});
  await recordAccess(db,accountId,event,req);
  if(ref)res.set('X-Mecan-Device',ref);
  setSessionCookie(res,raw,expiresAt);
 }
 // Solo sesiones vinculadas al autenticar. Ni el installId ni el token de push son credenciales.
 app.post(base+'/resume-challenge',wrap(async(req,res,db)=>{
  const ref=req.body?.ref;
  if(!deviceRef(ref))return res.sendStatus(400);
  if(!await limit(db,'resume-start:'+req.ip,120,60000))return res.sendStatus(429);
  const challenge=token();
  await sessions(db).updateOne({_id:deviceId(ref),expiresAt:{$gt:new Date()}},
   {$set:{resumeHash:sha(challenge),resumeUntil:new Date(Date.now()+60000)}});
  res.json({challenge});
 }));
 app.post(base+'/resume',wrap(async(req,res,db)=>{
  const {ref,challenge,signature}=req.body||{};
  const deny=()=>res.status(401).json({error:'Ingresá nuevamente.'});
  if(!deviceRef(ref)||!deviceRef(challenge)||typeof signature!=='string'||!/^[\w-]{86}$/.test(signature))return deny();
  if(!await limit(db,'resume-check:'+req.ip,120,60000))return res.sendStatus(429);
  const live=()=>({_id:deviceId(ref),resumeHash:sha(challenge),resumeUntil:{$gt:new Date()},expiresAt:{$gt:new Date()}});
  const s=await sessions(db).findOne(live()),key=readPublicKey(s?.publicKey);
  const proof=Buffer.from('mecan-session-v1\n'+origin+'\n'+ref+'\n'+challenge);
  if(!key||!crypto.verify('sha256',proof,{key,dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url')))return deny();
  const account=await db.collection('mecan_accounts').findOne(ownerFilter(s),{projection:{_id:1}});
  if(!account)return deny();
  // Rotar la cookie dentro de la misma sesión. No prolongar los 30 días ni recrear una sesión revocada.
  const raw=token();
  const restored=await sessions(db).updateOne(live(),{$set:{cookieHash:sha(raw)},$unset:{resumeHash:'',resumeUntil:''}});
  if(!restored.modifiedCount)return deny();
  await recordAccess(db,s.accountId,'resume',req);
  setSessionCookie(res,raw,s.expiresAt);
  res.json({ok:true});
 }));
 const profile=a=>({name:a.name,email:a.email,phone:a.phone,emailVerified:!!a.emailVerifiedAt,phoneVerified:!!a.phoneVerifiedAt,promotions:!!a.promotions,features:a.features||[]});
 app.get(base+'/me',wrap(async(req,res,db)=>{const a=await session(req,db);if(a)await db.collection('mecan_accounts').updateOne({_id:a._id},{$set:{lastActiveAt:new Date(),expiresAt:new Date(Date.now()+365*86400000)}});if(a)await recordAccess(db,a._id,'profile',req);res.json({account:a?profile(a):null,recovery:recoveryChannels(),verification:{email:verificationEnabled(),whatsapp:whatsappVerificationEnabled()}});}));
 const {normalizeRecipient}=require('./mecan_whatsapp_verification');
 async function requestCode(db,res,recipient,details){
  if(typeof sendWhatsApp!=='function')return res.status(503).json({error:'La verificación por WhatsApp no está disponible en este momento.'});
  if(!await limit(db,'whatsapp:'+recipient,5,3600000)||!await limit(db,'whatsapp-cooldown:'+recipient,1,60000))return res.status(429).json({error:'Esperá unos minutos antes de pedir otro código.'});
  const raw=token(),code=String(crypto.randomInt(100000,1000000));
  const challenge={...details,_id:sha(raw),verificationChannel:'whatsapp',phone:'+'+recipient,codeHash:sha(raw+':'+code),attempts:0,createdAt:new Date(),expiresAt:new Date(Date.now()+600000)};
  const pending=db.collection('mecan_account_challenges');
  await pending.insertOne(challenge);
  try{await sendWhatsApp(challenge.phone,code,'register');}
  catch{await pending.deleteOne({_id:challenge._id,consumedAt:{$exists:false}});return res.status(503).json({error:'No pudimos enviar el código por WhatsApp. Intentá de nuevo en un minuto.'});}
  res.json({challenge:raw,channel:'whatsapp',message:'Ingresá el código que pediste para el WhatsApp terminado en '+recipient.slice(-4)+'.'});
 }
 app.post(base+'/phone-request',wrap(async(req,res,db)=>{
  if(!whatsappVerificationEnabled())return res.sendStatus(404);
  const a=await session(req,db);
  if(!a)return res.status(401).json({error:'Ingresá de nuevo para verificar tu celular.'});
  if(a.phoneVerifiedAt)return res.status(409).json({error:'Tu WhatsApp ya está verificado.'});
  const recipient=normalizeRecipient(a.phone);
  if(!recipient)return res.status(400).json({error:'Revisá el celular de tu cuenta con soporte.'});
  if(!await limit(db,'register-ip:'+req.ip,10,3600000))return res.status(429).json({error:'Esperá unos minutos antes de intentarlo nuevamente.'});
  return requestCode(db,res,recipient,{purpose:'profile_whatsapp',accountId:a._id});
 }));
 app.post(base+'/register',wrap(async(req,res,db)=>{
  const address=email(req.body.email),name=clean(req.body.name,100),phone=clean(req.body.phone,30),password=req.body.password;
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)||!name||!/^\+?[\d ()-]{7,25}$/.test(phone)||!validPassword(password)||req.body.privacyAccepted!==true)return res.status(400).json({error:'Revisá los datos. La contraseña debe tener entre 8 y 128 caracteres y tenés que aceptar la política de privacidad.'});
  if(!await limit(db,'register-ip:'+req.ip,10,3600000)||!await limit(db,'mail:'+address,5,3600000))return res.status(429).json({error:'Esperá unos minutos antes de intentarlo nuevamente.'});
  if(whatsappVerificationEnabled()){
   const recipient=normalizeRecipient(phone);
   if(!recipient)return res.status(400).json({error:'Ingresá tu WhatsApp con código de área y sin 0 ni 15. Para otros países, usá el prefijo internacional con +.'});
   const existing=await db.collection('mecan_accounts').findOne({email:address});
   if(existing){
    // Misma respuesta pública para todas las altas. El destino siempre es el teléfono ingresado.
    const matches=await passwordMatches(password,existing.passwordHash);
    const canResume=matches&&normalizeRecipient(existing.phone)===recipient&&existing.expiresAt>new Date();
    return requestCode(db,res,recipient,{purpose:'register_whatsapp',accountId:existing._id,
     ...(canResume?{credentialVersion:sha(existing.passwordHash)}:{loginRequired:true})});
   }
   return requestCode(db,res,recipient,{purpose:'register_whatsapp',email:address,name,passwordHash:await passwordHash(password),promotions:false,privacyVersion:'2026-11-12',consentedAt:new Date()});
  }
  if(!verificationEnabled()){const a={_id:crypto.randomUUID(),email:address,name,phone,passwordHash:await passwordHash(password),promotions:req.body.promotions===true,privacyVersion:'2026-11-12',consentedAt:new Date(),createdAt:new Date(),emailVerifiedAt:null,phoneVerifiedAt:null,features:[],expiresAt:new Date(Date.now()+365*86400000)};try{await db.collection('mecan_accounts').insertOne(a);}catch(e){if(e.code===11000)return res.status(409).json({error:'No se pudo registrar ese correo. Si ya tenés una cuenta, ingresá o recuperá tu contraseña.'});throw e;}await grant(req,res,db,a,'register');return res.json({account:profile(a)});}
  const raw=token(),code=String(crypto.randomInt(100000,1000000)),exists=await db.collection('mecan_accounts').findOne({email:address});
  if(!exists){const send=sendMail||mailer();await db.collection('mecan_account_challenges').insertOne({_id:sha(raw),purpose:'register',email:address,name,phone,passwordHash:await passwordHash(password),promotions:req.body.promotions===true,privacyVersion:'2026-11-12',consentedAt:new Date(),codeHash:sha(raw+':'+code),attempts:0,createdAt:new Date(),expiresAt:new Date(Date.now()+600000)});await send(address,code,'register');}
  res.json({challenge:raw,message:'Si el correo puede registrarse, recibirás un código. Si ya tenés cuenta, ingresá o recuperá tu contraseña.'});
 }));
 app.post(base+'/verify',wrap(async(req,res,db)=>{if(!verificationEnabled()&&!whatsappVerificationEnabled())return res.status(503).json({error:'La verificación está deshabilitada.'});
  if(!await limit(db,'verify:'+req.ip,30,900000))return res.sendStatus(429);
  const raw=clean(req.body.challenge,100),code=String(req.body.code||'').trim();if(!/^[A-Za-z0-9_-]{43}$/.test(raw)||!/^\d{6}$/.test(code))return res.status(400).json({error:'Código inválido.'});
  const fromProfile=req.body.fromProfile===true;
  const owner=fromProfile&&whatsappVerificationEnabled()?await session(req,db):null;
  if(fromProfile&&!owner)return res.status(401).json({error:'Ingresá de nuevo para verificar tu celular.'});
  const scope=fromProfile?{purpose:'profile_whatsapp',accountId:owner._id}:{purpose:whatsappVerificationEnabled()?'register_whatsapp':'register'};
  const c=await db.collection('mecan_account_challenges').findOneAndUpdate({_id:sha(raw),...scope,consumedAt:{$exists:false},expiresAt:{$gt:new Date()},attempts:{$lt:5}},{$inc:{attempts:1}},{returnDocument:'after'});
  if(!c||c.codeHash!==sha(raw+':'+code))return res.status(400).json({error:'Código incorrecto o vencido.'});
  const claimed=await db.collection('mecan_account_challenges').updateOne({_id:c._id,consumedAt:{$exists:false}},{$set:{consumedAt:new Date()}});if(!claimed.modifiedCount)return res.status(400).json({error:'Este código ya fue utilizado.'});
  if(Object.hasOwn(c,'accountId')){
   const login=()=>res.status(409).json({loginRequired:true,error:'No pudimos completar el registro. Si ya tenés cuenta, ingresá con tu contraseña anterior.'});
   if(c.loginRequired)return login();
   const accounts=db.collection('mecan_accounts');
   const current=await accounts.findOne({_id:c.accountId,expiresAt:{$gt:new Date()}});
   if(!current||normalizeRecipient(current.phone)!==normalizeRecipient(c.phone)||
     (!fromProfile&&sha(current.passwordHash)!==c.credentialVersion))return login();
   const updated=await accounts.findOneAndUpdate({_id:current._id,phone:current.phone,passwordHash:current.passwordHash,expiresAt:{$gt:new Date()}},
    {$set:{phoneVerifiedAt:current.phoneVerifiedAt||new Date()}},{returnDocument:'after'});
   if(!updated)return login();
   if(!fromProfile)await grant(req,res,db,updated);
   return res.json({account:profile(updated)});
  }
  const a={_id:crypto.randomUUID(),expiresAt:new Date(Date.now()+365*86400000),email:c.email,name:c.name,phone:c.phone,passwordHash:c.passwordHash,promotions:c.promotions,privacyVersion:c.privacyVersion,consentedAt:c.consentedAt,...(c.purpose==='register_whatsapp'?{phoneVerifiedAt:new Date()}:{emailVerifiedAt:new Date()}),createdAt:new Date(),features:[]};
  try{await db.collection('mecan_accounts').insertOne(a);}catch(e){if(e.code===11000)return res.status(409).json({error:'Ya existe una cuenta con ese correo. Ingresá o recuperá tu contraseña.'});throw e;}
  await grant(req,res,db,a,'register');res.json({account:profile(a)});
 }));
 app.post(base+'/login',wrap(async(req,res,db)=>{const address=email(req.body.email),password=req.body.password;if(typeof password!=='string'||password.length>128)return res.sendStatus(400);if(!await limit(db,'login-ip:'+req.ip,30,900000)||!await limit(db,'login-mail:'+address,10,900000))return res.status(429).json({error:'Esperá unos minutos antes de intentar nuevamente.'});const a=await db.collection('mecan_accounts').findOne({email:address,expiresAt:{$gt:new Date()}});const ok=await passwordMatches(password,a?.passwordHash||('dummy:'+Buffer.alloc(64).toString('hex')));if(!a||!ok)return res.status(401).json({error:'Correo o contraseña incorrectos.'});await grant(req,res,db,a);res.json({account:profile(a)});}));
 app.post(base+'/logout',wrap(async(req,res,db)=>{
  const query=cookieFilter(req);
  const ended=query&&await sessions(db).findOneAndDelete(query);
  if(ended){
   await unlink(db,ended.accountId,{$or:[{accountSessionTag:sessionTag(ended)},{accountSessionTag:{$exists:false}}]});
   await recordAccess(db,ended.accountId,'logout',req);
  }
  res.clearCookie(cookie,{secure:true,httpOnly:true,sameSite:'lax',path:'/'});
  res.json({ok:true});
 }));
 // El enlace no lleva datos de la cuenta. La vista previa nunca consume el desafío.
 app.get('/recuperar-mecan',(req,res)=>{
  if(req.hostname!=='asistobot.com.ar')return res.sendStatus(404);
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
   'Content-Security-Policy':"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
  res.sendFile(require('path').join(__dirname,'mecan_account.html'));
 });
 function recoveryChannels(){
  const smtp=process.env.MECAN_MAIL_HOST&&process.env.MECAN_MAIL_USER&&process.env.MECAN_MAIL_PASSWORD&&process.env.MECAN_MAIL_FROM;
  return {whatsapp:whatsappVerificationEnabled()&&typeof sendWhatsApp==='function',
   email:verificationEnabled()&&(typeof sendMail==='function'||!!smtp)};
 }
 function resetDestination(a,channel){
  // Las cuentas de alta directa no tenían verificación de ningún canal.
  // Nunca usar el teléfono sin verificar si ya hay un correo verificado.
  if(channel==='email')return a.emailVerifiedAt?a.email:'';
  if(channel!=='whatsapp'||(!a.phoneVerifiedAt&&a.emailVerifiedAt))return '';
  const number=normalizeRecipient(a.phone);
  return number?'+'+number:'';
 }
 async function deliverReset(db,address,channel){
  const a=await db.collection('mecan_accounts').findOne({email:address,expiresAt:{$gt:new Date()}});
  if(!a)return;
  const to=resetDestination(a,channel);
  if(!to||!await limit(db,'reset-contact:'+to,5,3600000)||!await limit(db,'reset-cooldown:'+to,1,60000))return;
  const raw=token(),pending=db.collection('mecan_account_challenges');
  const challenge={_id:sha(raw),purpose:'password_link',accountId:a._id,channel,destinationHash:sha(to),
   addressHash:sha(address),credentialVersion:sha(a.passwordHash),attempts:0,createdAt:new Date(),expiresAt:new Date(Date.now()+600000)};
  await pending.insertOne(challenge);
  try{
   const send=channel==='whatsapp'?sendWhatsApp:(sendMail||mailer());
   await send(to,RESET_URL+raw,'reset');
  }catch{
   await pending.deleteOne({_id:challenge._id,consumedAt:{$exists:false}});
   throw Error('delivery_failed');
  }
 }
 app.post(base+'/reset-request',wrap(async(req,res,db)=>{
  const address=email(req.body?.email),available=recoveryChannels();
  const channel=req.body?.channel??(available.whatsapp?'whatsapp':'email');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address))return res.status(400).json({error:'Revisá tu correo electrónico.'});
  if(!['email','whatsapp'].includes(channel)||!available[channel])return res.status(503).json({error:'Ese medio de recuperación no está disponible en este momento.'});
  if(!await limit(db,'reset-ip:'+req.ip,10,3600000)||!await limit(db,'reset-mail:'+address,5,3600000))
   return res.status(429).json({error:'Esperá un rato antes de pedir otro enlace.'});
  // No exponer la existencia de la cuenta, sus contactos ni la latencia del proveedor.
  res.status(202).json({ok:true});
  await deliverReset(db,address,channel).catch(()=>console.error('[mecan-account] reset_delivery_failed',channel));
 }));
 app.post(base+'/reset',wrap(async(req,res,db)=>{
  if(!await limit(db,'reset-verify:'+req.ip,30,900000))return res.status(429).json({error:'Esperá unos minutos antes de volver a intentar.'});
  const raw=req.body?.token,address=email(req.body?.email),password=req.body?.password;
  const invalid=()=>res.status(400).json({error:'Revisá el correo. Si el enlace venció o ya lo usaste, pedí otro.'});
  if(typeof raw!=='string'||!/^[\w-]{43}$/.test(raw)||!address)return invalid();
  if(!validPassword(password))return res.status(400).json({error:'Usá una contraseña de 8 a 128 caracteres.'});
  const pending=db.collection('mecan_account_challenges'),accounts=db.collection('mecan_accounts');
  const filter={_id:sha(raw),purpose:'password_link',consumedAt:{$exists:false},expiresAt:{$gt:new Date()}};
  const c=await pending.findOneAndUpdate({...filter,attempts:{$lt:5}},{$inc:{attempts:1}},{returnDocument:'after'});
  if(!c||c.addressHash!==sha(address)||!recoveryChannels()[c.channel])return invalid();
  const a=await accounts.findOne({_id:c.accountId,email:address,expiresAt:{$gt:new Date()}});
  if(!a||sha(a.passwordHash)!==c.credentialVersion||sha(resetDestination(a,c.channel))!==c.destinationHash)return invalid();
  const nextHash=await passwordHash(password);
  const claim=await pending.updateOne({...filter,expiresAt:{$gt:new Date()}},{$set:{consumedAt:new Date()}});
  if(!claim.modifiedCount)return invalid();
  // El cambio de versión invalida sesiones y enlaces anteriores incluso con solicitudes simultáneas.
  const sessionVersion=token();
  const updated=await accounts.updateOne({_id:a._id,email:address,phone:a.phone,passwordHash:a.passwordHash,expiresAt:{$gt:new Date()}},
   {$set:{passwordHash:nextHash,sessionVersion}});
  if(!updated.modifiedCount)return invalid();
  await Promise.all([
   db.collection('mecan_account_sessions').deleteMany({accountId:a._id,sessionVersion:{$ne:sessionVersion}}),
   unlink(db,a._id),
   pending.deleteMany({purpose:'password_link',accountId:a._id,credentialVersion:c.credentialVersion})
  ]).catch(()=>console.error('[mecan-account] reset_cleanup_failed'));
  res.json({ok:true});
 }));
 function unlink(db,accountId,extra={}){
  return db.collection('customer_app_devices').updateMany({tenantId:'MCN',accountId,...extra},
   {$unset:{accountId:'',accountLinkedAt:'',accountSessionTag:''}});
 }
 app.post(base+'/link-device',wrap(async(req,res,db)=>{
  const a=await session(req,db);if(!a)return res.sendStatus(401);
  const installId=clean(req.body.installId,120),pushToken=clean(req.body.pushToken,500);
  if(!installId||!pushToken)return res.sendStatus(400);
  const result=await db.collection('customer_app_devices').updateOne({tenantId:'MCN',installId,pushToken,disabled:{$ne:true}},
   [{$set:{accountId:a._id,accountSessionTag:sessionTag(req.mecanSession),
    accountLinkedAt:{$cond:[{$eq:['$accountId',a._id]},{$ifNull:['$accountLinkedAt','$$NOW']},'$$NOW']}}}]);
  if(!result.matchedCount)return res.sendStatus(403);
  res.json({ok:true});
 }));
 app.post(base+'/delete',wrap(async(req,res,db)=>{const a=await session(req,db);if(!a)return res.sendStatus(401);if(!await limit(db,'delete:'+req.ip,5,900000))return res.sendStatus(429);const password=req.body.password;if(typeof password!=='string'||password.length>128||req.body.confirm!==true||!await passwordMatches(password,a.passwordHash))return res.status(400).json({error:'Confirmá la eliminación con tu contraseña.'});await db.collection('mecan_account_sessions').deleteMany({accountId:a._id});await unlink(db,a._id);await db.collection('mecan_account_events').deleteMany({tenantId:'MCN',accountId:a._id});await db.collection('mecan_account_challenges').deleteMany({$or:[{email:a.email},{accountId:a._id}]});await db.collection('mecan_accounts').deleteOne({_id:a._id});res.clearCookie(cookie,{secure:true,httpOnly:true,sameSite:'lax',path:'/'});res.json({ok:true});}));
 app.get('/customer-app/MCN/account',(req,res)=>{if(req.hostname!=='asistobot.com.ar')return res.redirect(origin+'/customer-app/MCN/account');res.set('Cache-Control','no-store').sendFile(require('path').join(__dirname,'mecan_account.html'));});
}
module.exports={mountMecanAccounts,passwordHash,passwordMatches,mailer};
