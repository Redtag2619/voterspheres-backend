// HTML is converted to text only. No provider markup is inserted into the DOM.
const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',ndash:'–',mdash:'—',rsquo:'’',lsquo:'‘',rdquo:'”',ldquo:'“',hellip:'…',bull:'•',copy:'©',reg:'®',trade:'™',euro:'€',pound:'£',cent:'¢',yen:'¥'};
export function htmlToReadableText(input){
 let value=String(input||'').slice(0,400000);
 value=value.replace(/<!--[\s\S]*?(?:-->|$)/g,'');
 value=value.replace(/<(script|style|head|title|template|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,'');
 value=value.replace(/<\s*br\b[^>]*>/gi,'\n').replace(/<\s*li\b[^>]*>/gi,'\n• ').replace(/<\/?(?:p|div|section|article|h[1-6]|tr|table|ul|ol|blockquote|hr)\b[^>]*>/gi,'\n').replace(/<\/?t[dh]\b[^>]*>/gi,'\t');
 value=value.replace(/<[^>]*(?:>|$)/g,'');
 value=value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(whole,key)=>{if(key[0]!=='#')return entities[key]??whole;const n=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):parseInt(key.slice(1),10);return n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):'�';});
 return value.replace(/\r\n?/g,'\n').replace(/[ \t]+/g,' ').replace(/ *\n */g,'\n').replace(/\n{3,}/g,'\n\n').trim().slice(0,100000);
}
function decode(part){const data=part?.body?.data;if(!data)return '';let charset=/charset\s*=\s*["']?([^\s;"']+)/i.exec((part.headers||[]).find(h=>String(h.name).toLowerCase()==='content-type')?.value||'')?.[1]||'utf-8';try{return new TextDecoder(charset).decode(Buffer.from(data,'base64url'));}catch{return Buffer.from(data,'base64url').toString('utf8');}}
export function readableBody(part,depth=0){
 if(depth>20||!part||part.filename)return {text:'',format:'unavailable'};
 const type=String(part.mimeType||'').toLowerCase();
 if(type==='text/plain'){const text=decode(part).trim().slice(0,100000);return {text,format:text?'plain':'unavailable'};}
 if(type==='text/html'){const text=htmlToReadableText(decode(part));return {text,format:text?'html_as_text':'unavailable'};}
 // Attached forwarded messages are opened in Gmail, not merged into the current body.
 if(type==='message/rfc822')return {text:'',format:'unavailable'};
 const parts=(part.parts||[]).slice(0,100).map(p=>readableBody(p,depth+1)).filter(p=>p.text);
 if(type==='multipart/alternative')return parts.find(p=>p.format==='plain')||parts[0]||{text:'',format:'unavailable'};
 return {text:parts.map(p=>p.text).join('\n\n').slice(0,100000),format:parts.some(p=>p.format==='html_as_text')?'html_as_text':parts.length?'plain':'unavailable'};
}
