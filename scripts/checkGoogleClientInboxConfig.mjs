import 'dotenv/config';
import {config,MAILBOX,SCOPES} from '../services/googleInboxProtocol.js';
try{const c=config();console.log(JSON.stringify({ok:true,mailbox:MAILBOX,redirect_uri:c.redirectUri,scopes:SCOPES,credentials_present:true,emails_sent:0,mailbox_reads:0},null,2));}catch(e){console.error(e.statusCode?e.message:'Google inbox configuration is invalid.');process.exitCode=1;}
