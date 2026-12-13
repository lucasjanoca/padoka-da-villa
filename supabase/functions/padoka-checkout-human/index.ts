import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";
const allowed=new Set(["https://lucasjanoca.github.io","https://padoka-da-villa.pages.dev"]);
Deno.serve(async(req)=>{
 const origin=req.headers.get("origin")||"";
 const headers={"Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin","Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info","Access-Control-Allow-Methods":"POST,OPTIONS",...(allowed.has(origin)?{"Access-Control-Allow-Origin":origin}:{})};
 const json=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers});
 if(!allowed.has(origin))return json(403,{error:"origin_not_allowed"});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST")return json(405,{error:"method_not_allowed"});
 try{
  if(!req.headers.get("content-type")?.toLowerCase().startsWith("application/json"))return json(415,{error:"json_required"});
  const bearer=req.headers.get("authorization")||"";
  if(!bearer.toLowerCase().startsWith("bearer "))return json(401,{error:"login_required"});
  if(Number(req.headers.get("content-length")||0)>4096||!req.body)return json(413,{error:"request_too_large"});
  const reader=req.body.getReader(),decoder=new TextDecoder();let size=0,raw="";
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>4096){await reader.cancel();return json(413,{error:"request_too_large"});}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
  let body;try{body=JSON.parse(raw);}catch{return json(400,{error:"invalid_json"});}
  const token=body?.turnstileToken,requestId=body?.requestId;
  if(typeof token!=="string"||!token.trim()||token.length>2048)return json(403,{error:"human_verification_required"});
  if(typeof requestId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId))return json(400,{error:"invalid_request"});
  const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:userData,error:authError}=await db.auth.getUser(bearer.slice(7).trim());
  const user=userData?.user;
  if(authError||!user||user.is_anonymous||!user.email_confirmed_at)return json(401,{error:"login_required"});
  const {data:secret,error:secretError}=await db.rpc("padoka_checkout_turnstile_secret");
  if(secretError||!secret)return json(503,{error:"verification_unavailable"});
  const res=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",body:new URLSearchParams({secret,response:token}),signal:AbortSignal.timeout(8000)});
  if(!res.ok)return json(503,{error:"verification_unavailable"});
  const result=await res.json();
  if(result.success!==true||result.action!=="padoka_checkout"||result.hostname!==new URL(origin).hostname)return json(403,{error:"human_verification_failed"});
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
  const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
  const {data:issued,error:issueError}=await db.rpc("padoka_issue_checkout_ticket",{p_user:user.id,p_request:requestId,p_hash:hash});
  if(issueError)return json(503,{error:"verification_unavailable"});
  if(issued!==true)return json(403,{error:"human_verification_failed"});
  return json(200,{ok:true});
 }catch{return json(503,{error:"verification_unavailable"});}
});
