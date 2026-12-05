export function normalizeCandidateWebsite(value) {
 const raw=String(value??'').trim();
 if(!raw||/\s/.test(raw)||/^https?:\/\/https?:/i.test(raw))return null;
 let input=raw;
 if(raw.startsWith('//'))input='https:'+raw;
 else if(!/^https?:\/\//i.test(raw)){
  if(/^[a-z][a-z0-9+.-]*:/i.test(raw))return null;
  input='https://'+raw;
 }
 try{
  const url=new URL(input);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||!url.hostname.includes('.')||['http','https'].includes(url.hostname.toLowerCase()))return null;
  return url.href;
 }catch{return null;}
}
