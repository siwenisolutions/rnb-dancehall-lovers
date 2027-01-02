// Tries the ways in that were closed: run the local services and `npx wrangler dev --port 8787` (README), then `node tools/dev/attack-test.mjs`.
// Local only: it writes to the local database.
import {execFileSync} from 'child_process';
const B='http://localhost:8787';let pass=0,fail=0;
const ok=(n,c,x='')=>{c?pass++:fail++;console.log(c?'ok  ':'FAIL',n,c?'':JSON.stringify(x).slice(0,300))};
const sql=q=>execFileSync('psql',['-h','localhost','-U','postgres','rnb','-Atqc',q],{env:{...process.env,PGPASSWORD:'pg'}}).toString().trim();
let ipn=10;const ip=()=>'10.0.0.'+(++ipn%250);
const call=async(m,p,{body,token,cookie,admin,addr=ip(),redirect='manual'}={})=>{const h={'cf-connecting-ip':addr};if(body)h['content-type']='application/json';if(token)h.authorization='Bearer '+token;if(cookie)h.cookie=cookie;if(admin)h['x-rnb-admin']='1';const r=await fetch(B+p,{method:m,headers:h,body:body&&JSON.stringify(body),redirect});const t=await r.text();let j=null;try{j=JSON.parse(t)}catch{}return{s:r.status,j,t,h:r.headers,ck:(r.headers.getSetCookie()||[])}};
const run=Date.now().toString(36);
const reg=async n=>(await call('POST','/api/app/register',{body:{email:n+run+'@x.co',password:'Purple-Night-4242',name:n,username:n+run}})).j;
const a=await reg('ann'),b=await reg('ben');ok('two accounts',a?.token&&b?.token,a);
const A=a.account.id,Bid=b.account.id;
// 1 order does not change email
const pid=sql("insert into products(name,price_cents,active,in_stock) values('Cap',500,true,true) returning id");
sql(`update buyers set credit_cents=5000,email_ok_at=now() where id=${A}`);
const o=await call('POST','/api/orders',{token:a.token,body:{items:[{product_id:+pid,qty:1}],name:'Ann',phone:'0771234567',email:'boss@rnb.co',city:'Byo',address:'1 St',method:'credit'}});
ok('merch paid with credit',o.s===201&&o.j.status==='paid',o);ok('login email unchanged',sql(`select email from buyers where id=${A}`)==='ann'+run+'@x.co');ok('receipt keeps typed email',sql(`select email from orders where ref='${o.j?.ref}'`)==='boss@rnb.co');
// 2 parallel wrong passwords lock
await Promise.all(Array.from({length:12},()=>call('POST','/api/app/login',{body:{email:'ben'+run+'@x.co',password:'nope'}})));
ok('12 tries at once lock the account',(await call('POST','/api/app/login',{body:{email:'ben'+run+'@x.co',password:'Purple-Night-4242'}})).s===429);
sql(`update buyers set locked_until=null,failed_logins=0 where id=${Bid}`);ok('right password works after',(await call('POST','/api/app/login',{body:{email:'ben'+run+'@x.co',password:'Purple-Night-4242'}})).s===200);
// 3 photo privacy
const px='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
sql(`update buyers set photo='${px}' where id in (${A},${Bid})`);const v=sql(`select left(md5(photo),8) from buyers where id=${A}`);
ok('public photo opens',(await call('GET',`/api/app/people/${A}/photo`)).s===200);
await call('POST','/api/app/privacy',{token:a.token,body:{private:true}});
ok('private photo refused by number',(await call('GET',`/api/app/people/${A}/photo`)).s===404);ok('private photo opens with its address',(await call('GET',`/api/app/people/${A}/photo?v=${v}`)).s===200);
// 4 post media
const fd=async(tok,cap)=>{const f=new FormData();f.append('caption',cap);f.append('files',new Blob([Buffer.from(px.split(',')[1],'base64')],{type:'image/png'}),'a.png');const r=await fetch(B+'/api/app/posts',{method:'POST',headers:{authorization:'Bearer '+tok,'cf-connecting-ip':ip()},body:f});return{s:r.status,j:await r.json()}};
const p=await fd(a.token,'mine');ok('post made',p.s===201,p);const m=p.j.post?.media[0];
ok('private picture refused',(await call('GET',`/media/${m.id}.webp`)).s===404);const w=await call('GET',`/media/${m.id}.webp?k=${m.k}`);ok('private picture opens with key',w.s===200&&/private/.test(w.h.get('cache-control')),[w.s,w.h.get('cache-control')]);ok('still refused after someone opened it',(await call('GET',`/media/${m.id}.webp`)).s===404);ok('wrong key refused',(await call('GET',`/media/${m.id}.webp?k=${m.k.slice(0,-1)}x`)).s===404);
const q=await fd(b.token,'hello');const mb=q.j.post.media[0];const r1=await call('GET',`/media/${mb.id}.webp`);ok('public picture opens without key, kept an hour',r1.s===200&&/3600/.test(r1.h.get('cache-control')),r1.h.get('cache-control'));
// 5 google login tied to browser
const st=await call('GET','/api/buyer/oauth/google/start');const state=new URL(st.h.get('location')).searchParams.get('state');ok('start sets its cookie',st.ck.some(c=>/^rnb_oauth=[0-9a-f]{32}/.test(c)),st.ck);
ok('callback without the cookie refused',/expired/.test((await call('GET','/api/buyer/oauth/google/callback?code=x&state='+encodeURIComponent(state))).h.get('location')));
ok('callback with it goes on',/error=google/.test((await call('GET','/api/buyer/oauth/google/callback?code=x&state='+encodeURIComponent(state),{cookie:st.ck[0].split(';')[0]})).h.get('location')));
// 6 broken cookies and payment messages
ok('broken cookie is ignored',(await call('GET','/api/buyer',{cookie:'rnb_buyer_id=%E0%A4%A'})).s===200);ok('broken payment message answered',(await call('POST','/api/paynow/result',{body:{x:'%E0%A4%A'}})).s===200);
// 7 photos list
const ev=sql("insert into events(title,venue,starts_at) values('Old night','Hall',now()-interval '5 days') returning id"),fu=sql("insert into events(title,venue,starts_at) values('Next','Hall',now()+interval '5 days') returning id");
sql(`insert into media(category,event_id,mime,width,height,in_bucket,slot) select 'event',${ev},'image/webp',1,1,true,case when g=1 then 'poster' end from generate_series(1,50) g`);sql(`insert into media(category,event_id,mime,width,height,in_bucket) values('event',${fu},'image/webp',1,1,true)`);
const ph=await call('GET','/api/app/photos?x='+run);ok('all 49 photos, no poster, no future night',ph.j.events?.[ev]?.length===49&&!ph.j.events[fu]&&ph.h.get('access-control-allow-origin')==='*',ph);
// 8 ownership
ok("cannot delete another's post",(await call('DELETE',`/api/app/posts/${q.j.post.id}`,{token:a.token})).s===404);
const t=await call('GET','/api/app/orders',{token:b.token});ok("other people's orders not shown",t.j.orders.length===0);ok('orders need login',(await call('GET','/api/app/orders')).s===401);ok('admin needs login',(await call('GET','/api/admin/shop/orders')).s===401);ok('forged token',(await call('GET','/api/app/orders',{token:`b1.${A}.1.9999999999999.abc`})).s===401);
console.log(pass,'passed',fail,'failed');
