import 'dotenv/config';import {postmarkConfig} from '../services/postmarkLeadEmail.js';
try{const {from,stream}=postmarkConfig();console.log(JSON.stringify({ok:true,sender:from,message_stream:stream,server_token_present:true,emails_sent:0,note:'Local configuration only. Provider acceptance and delivery are checked when an operator sends an email.'},null,2));}
catch(e){console.error(e.message);process.exitCode=1;}
