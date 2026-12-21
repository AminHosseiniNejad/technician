/**
 * Local status page for the plant's own staff, served on 127.0.0.1 only (node:http, no dependencies).
 * Shows connection, certificate, subscribed nodes, backlog and the last rows sent upstream, and has the
 * "Stoppa sändning / Stop sending" switch (writes / removes the local stop file).
 * v0.13: the first-run setup on /setup (pairing code, then the PLC passwords; see setup.ts). Setup posts need the
 * local Host, a local Origin (when sent), JSON and the header X-Tagzon-Setup: another website open in a
 * browser on this PC cannot send them (no CORS preflight is ever answered), so it cannot re-pair the gateway.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Gateway } from './gateway.js';
import type { SetupController } from './setup.js';

const LOCAL_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;

function readJson(req: IncomingMessage, limit = 16 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        resolve(v && typeof v === 'object' ? v : {});
      } catch {
        reject(new Error('not JSON'));
      }
    });
    req.on('error', reject);
  });
}

export interface StatusUi {
  server: Server;
  port: number;
  close(): Promise<void>;
}

export function startStatusUi(target: Gateway | (() => Gateway | undefined), port: number, setup?: SetupController): Promise<StatusUi> {
  const current = typeof target === 'function' ? target : () => target;
  const server = createServer(async (req, res) => {
    // localhost only, and refuse other Host headers (DNS rebinding) and cross-site posts
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const gw = current();
    const html = (page: string) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY' }).end(page);
    const json = (code: number, v: unknown) => res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(v));
    if (req.method === 'GET' && url.pathname === '/') {
      html(gw || !setup ? PAGE : SETUP_PAGE);
      return;
    }
    if (setup && req.method === 'GET' && url.pathname === '/setup') {
      html(SETUP_PAGE);
      return;
    }
    if (setup && req.method === 'GET' && url.pathname === '/setup.json') {
      json(200, setup.state());
      return;
    }
    if (setup && req.method === 'POST' && (url.pathname === '/setup/pair' || url.pathname === '/setup/finish')) {
      const origin = req.headers.origin;
      if ((origin && !LOCAL_ORIGIN.test(origin)) || req.headers['x-tagzon-setup'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
        res.writeHead(403).end('forbidden');
        return;
      }
      try {
        const b = await readJson(req);
        const state =
          url.pathname === '/setup/pair'
            ? await setup.pair(String(b.pairing ?? ''), typeof b.apiUrl === 'string' ? b.apiUrl : undefined)
            : await setup.finish({
                opcuaPassword: typeof b.opcuaPassword === 'string' ? b.opcuaPassword : undefined,
                plcPassword: typeof b.plcPassword === 'string' ? b.plcPassword : undefined,
                write: b.write && typeof b.write === 'object' ? (b.write as never) : undefined,
              });
        json(200, state);
      } catch (e) {
        json(400, { error: (e as Error).message });
      }
      return;
    }
    if (!gw) {
      json(409, { error: 'not set up yet', setup: true });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/status.json') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(gw.snapshot()));
      return;
    }
    if (req.method === 'POST' && (url.pathname === '/stop' || url.pathname === '/resume')) {
      const origin = req.headers.origin;
      if (origin && !LOCAL_ORIGIN.test(origin)) {
        res.writeHead(403).end('forbidden');
        return;
      }
      gw.setLocalStop(url.pathname === '/stop');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ stoppedLocally: gw.isStoppedLocally() }));
      return;
    }
    res.writeHead(404).end('not found');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        server,
        port: (server.address() as AddressInfo).port,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

const PAGE = `<!doctype html>
<html lang="sv"><head><meta charset="utf-8"><title>LogiPulse gateway</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{font:14px/1.4 system-ui,sans-serif;margin:0;background:#f5f6f7;color:#1c1e21}
header{background:#1f2933;color:#fff;padding:12px 20px;display:flex;justify-content:space-between;align-items:center}
main{padding:16px 20px;display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(380px,1fr))}
section{background:#fff;border:1px solid #d8dce0;border-radius:6px;padding:12px 16px}
h1{font-size:18px;margin:0}h2{font-size:15px;margin:0 0 8px}
table{border-collapse:collapse;width:100%;font-size:13px}td,th{text-align:left;padding:3px 6px;border-bottom:1px solid #eee;vertical-align:top}
.k{color:#5f6b76;width:40%}.warn{color:#a15c00}.bad{color:#b3261e}.ok{color:#1e7b34}
#stop{font-size:20px;font-weight:600;padding:16px 28px;border-radius:8px;border:0;cursor:pointer;color:#fff;background:#b3261e;width:100%}
#stop.resume{background:#1e7b34}
code{font-size:12px}
</style></head><body>
<header><h1>LogiPulse gateway (läsande / read-only)</h1><span><a href="/setup" style="color:#fff;margin-right:12px">Inställning / Setup</a><span id="ver"></span></span></header>
<main>
<section style="grid-column:1/-1">
<button id="stop">Stoppa sändning / Stop sending</button>
<p id="stopnote" style="margin:8px 0 0;color:#5f6b76">Kopplar från PLC:n och skickar inget nytt. / Disconnects from the PLC and sends nothing new.</p>
</section>
<section><h2>Anslutning / Connection</h2><table id="conn"></table></section>
<section><h2>Certifikat / Certificate</h2><table id="cert"></table></section>
<section><h2>Bevakade noder / Subscribed nodes</h2><table id="nodes"></table></section>
<section><h2>Skickat uppströms / Sent upstream (senaste 20 / last 20)</h2><table id="sent"></table></section>
</main>
<script>
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const rows=(el,r)=>document.getElementById(el).innerHTML=r.map(([k,v,c])=>'<tr><td class="k">'+esc(k)+'</td><td class="'+(c||'')+'">'+esc(v)+'</td></tr>').join('');
async function refresh(){
  let s; try{ s=await (await fetch('/status.json')).json(); }catch(e){ return; }
  const st=s.status;
  document.getElementById('ver').textContent='v'+(st.gatewayVersion||'');
  const btn=document.getElementById('stop');
  btn.textContent=s.stoppedLocally?'Återuppta sändning / Resume sending':'Stoppa sändning / Stop sending';
  btn.className=s.stoppedLocally?'resume':'';
  rows('conn',[
    ['Status / State',st.state,st.state==='connected'?'ok':st.state==='error'?'bad':'warn'],
    ['PLC (endpoint)',s.endpointUrl||'-'],
    ['API',s.apiUrl+(s.proxy?' (via proxy '+s.proxy+')':'')+(s.apiError?' — '+s.apiError:''),s.apiError?'bad':''],
    ['Senaste synk / Last sync',s.lastSyncAt||'-'],
    ['Fel / Error',st.error||'-',st.error?'bad':''],
    ['Bevakade / Subscribed items',st.subscribedItems],
    ['Överlast / Overload',st.overload?'ja / yes':'nej / no',st.overload?'warn':''],
    ['Saknas online / Missing nodes',(st.missingNodes||[]).join(', ')||'-',st.missingNodes&&st.missingNodes.length?'warn':''],
    ['Skrivbara (varning) / Writable (warning)',(st.writableNodes||[]).join(', ')||'-',st.writableNodes&&st.writableNodes.length?'warn':''],
    ['Kö / Backlog',st.backlog+' rader / rows ('+Math.round(s.bufferBytes/1024)+' kB)'],
    ['Kasserade / Dropped (buffer cap)',st.droppedRows,st.droppedRows?'warn':''],
  ]);
  const c=st.serverCertificate;
  rows('cert',c?[
    ['Tumavtryck / Thumbprint (SHA-1)',c.thumbprint],['Subjekt / Subject',c.subject],
    ['Giltigt till / Valid to',c.notAfter,st.certificateExpiresSoon?'warn':''],
    ['Godkänt / Approved',c.approved?'ja / yes':'nej — väntar på admin / no — awaiting admin',c.approved?'ok':'warn'],
  ]:[['-','Ingen anslutning än / Not connected yet']]);
  document.getElementById('nodes').innerHTML='<tr><th>Nyckel / Key</th><th>Nod / Node</th><th>Värde / Value</th><th>Kvalitet / Quality</th></tr>'+
    s.nodes.map(n=>'<tr><td>'+esc(n.key)+'</td><td><code>'+esc(n.nodeId)+'</code></td><td>'+esc(n.value)+'</td><td>'+esc(n.quality)+'</td></tr>').join('');
  document.getElementById('sent').innerHTML='<tr><th>Seq</th><th>Nyckel / Key</th><th>Värde / Value</th><th>Tid / Time</th></tr>'+
    s.lastSent.slice().reverse().map(r=>'<tr><td>'+r.seq+'</td><td>'+esc(r.t==='s'?r.key:r.kind+' '+r.id)+'</td><td>'+esc(r.t==='s'?r.value+' ('+r.quality+')':r.text)+'</td><td>'+esc(r.serverTime)+'</td></tr>').join('');
}
document.getElementById('stop').onclick=async()=>{
  const s=await (await fetch('/status.json')).json();
  await fetch(s.stoppedLocally?'/resume':'/stop',{method:'POST'});
  refresh();
};
refresh(); setInterval(refresh,1000);
</script></body></html>`;

/** First-run setup (v0.13): 1. paste the pairing code from Tagzon, 2. the PLC passwords, typed here only. */
const SETUP_PAGE = `<!doctype html>
<html lang="sv"><head><meta charset="utf-8"><title>LogiPulse gateway: inställning / setup</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{font:15px/1.45 system-ui,sans-serif;margin:0;background:#f5f6f7;color:#1c1e21}
header{background:#1f2933;color:#fff;padding:12px 20px;display:flex;justify-content:space-between;align-items:center}
header a{color:#fff}
main{max-width:720px;margin:0 auto;padding:16px 20px;display:grid;gap:16px}
section{background:#fff;border:1px solid #d8dce0;border-radius:6px;padding:14px 18px}
h1{font-size:18px;margin:0}h2{font-size:16px;margin:0 0 8px}
label{display:block;margin:10px 0 4px;font-weight:600}
input[type=text],input[type=password],textarea{width:100%;box-sizing:border-box;font:14px ui-monospace,monospace;padding:8px;border:1px solid #b8bfc6;border-radius:4px}
textarea{height:70px}
button{font-size:15px;font-weight:600;padding:10px 20px;border-radius:6px;border:0;cursor:pointer;color:#fff;background:#1f5fa8;margin-top:12px}
button:disabled{background:#8a96a3;cursor:default}
.muted{color:#5f6b76;font-size:13px}.err{color:#b3261e;font-weight:600}.ok{color:#1e7b34;font-weight:600}
.step{display:inline-block;background:#1f2933;color:#fff;border-radius:50%;width:24px;height:24px;text-align:center;line-height:24px;margin-right:6px}
table{border-collapse:collapse;width:100%;font-size:13px}td{padding:3px 6px;border-bottom:1px solid #eee}td:first-child{color:#5f6b76;width:35%}
fieldset{border:1px solid #e0b4b0;border-radius:6px;margin-top:14px;padding:8px 14px}legend{font-weight:600;color:#8a1f17}
</style></head><body>
<header><h1>LogiPulse gateway: inställning / setup</h1><a href="/">Status</a></header>
<main>
<section id="managed" hidden><h2>Inställd via inställningar / Configured by settings</h2>
<p>Gatewayen har GATEWAY_ID och GATEWAY_TOKEN i sina inställningar och ställs inte in här. / The gateway has GATEWAY_ID and GATEWAY_TOKEN in its settings and is not set up here.</p></section>

<section id="info" hidden><h2>Ansluten till / Connected to</h2><table id="infotab"></table></section>

<section id="pair" hidden>
<h2><span class="step">1</span>Para ihop med LogiPulse / Pair with LogiPulse</h2>
<p class="muted">I LogiPulse: Online → Inställning → <b>Para ihop en gateway</b>. Kopiera parningskoden (giltig 15 min, en gång) och klistra in den här.<br>
In LogiPulse: Online → Settings → <b>Pair a gateway</b>. Copy the pairing code (valid 15 min, once) and paste it here.</p>
<label for="pairing">Parningskod / Pairing code</label>
<textarea id="pairing" spellcheck="false" autocomplete="off" placeholder="tpair1...."></textarea>
<p class="muted" id="pairtarget" hidden></p>
<p class="muted" id="againnote" hidden>Att para ihop igen ersätter anslutningen. / Pairing again replaces the connection.</p>
<button id="pairbtn">Para ihop / Pair</button>
<p id="pairmsg" role="status"></p>
</section>

<section id="pw" hidden>
<h2><span class="step">2</span>PLC-lösenord / PLC passwords</h2>
<p class="muted">Lösenorden sparas bara på den här datorn (<code>gateway.json</code> i gatewayens datamapp) och skickas aldrig till LogiPulse.<br>
The passwords are kept on this PC only (<code>gateway.json</code> in the gateway's data folder) and never sent to LogiPulse.</p>
<div id="opcuafields" hidden>
<label for="opcuapw">Lösenord för läsanvändaren <span id="ruser"></span> (OPC UA) / Password of the read user (OPC UA)</label>
<input id="opcuapw" type="password" autocomplete="new-password">
<fieldset><legend>Skriva värden (valfritt, avstängt som standard) / Writing values (optional, off by default)</legend>
<p class="muted">Bara om kunden vill använda LogiPulses skrivtjänst: en egen PLC-användare med skrivrätt till de godkända värdena, aldrig läsanvändaren. Godkännanden, gränser och PLC:ns frigivningsbit gäller ändå.<br>
Only if the customer wants LogiPulse's write service: its own PLC user with write rights to the approved values, never the read user. Approvals, limits and the PLC enable bit still apply.</p>
<label><input id="wen" type="checkbox"> Tillåt skrivning från den här gatewayen / Allow writing from this gateway</label>
<label for="wuser">Skrivanvändare / Write user</label><input id="wuser" type="text" autocomplete="off" placeholder="logipulse-rw">
<label for="wpw">Lösenord / Password</label><input id="wpw" type="password" autocomplete="new-password">
<label for="wkeys">Egen lista över värden (valfritt) / Own list of values (optional)</label><input id="wkeys" type="text" placeholder="db:Plant_Data.Limits.Max_Level, db:...">
</fieldset>
</div>
<div id="webapifields" hidden>
<label for="plcpw">Lösenord för webbserveranvändaren <span id="wapiuser"></span> (Web API) / Password of the web server user (Web API)</label>
<input id="plcpw" type="password" autocomplete="new-password">
</div>
<p class="muted" id="keepnote" hidden>Tomt fält = behåll sparat lösenord. / Empty field = keep the saved password.</p>
<button id="finishbtn">Spara och starta / Save and start</button>
<p id="finishmsg" role="status"></p>
</section>

<section id="done" hidden><h2 class="ok">Klar / Done</h2>
<p>Gatewayen kör. Godkänn PLC:ns certifikat i LogiPulse (Online → Inställning) om det inte är gjort. / The gateway is running. Approve the PLC certificate in LogiPulse (Online → Settings) if not done yet.</p>
<p><a href="/">Till statussidan / To the status page</a></p></section>
</main>
<script>
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const post=async(path,body)=>{const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json','x-tagzon-setup':'1'},body:JSON.stringify(body)});const j=await r.json().catch(()=>({error:'HTTP '+r.status}));if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j;};
const PROTO={opcua:'OPC UA',webapi:'S7-1500 Web API',s7:'S7comm'};
function show(s){
  for(const id of ['managed','info','pair','pw','done'])$(id).hidden=true;
  if(s.mode==='managed'){$('managed').hidden=false;return;}
  if(s.gatewayId){$('info').hidden=false;$('infotab').innerHTML=[['LogiPulse',s.apiUrl],['Gateway',s.gatewayId],['Protokoll / Protocol',PROTO[s.protocol]||s.protocol],['PLC',s.endpointUrl],['Användare / User',s.username||'-'],['Parad / Paired',s.pairedAt]].map(([k,v])=>'<tr><td>'+esc(k)+'</td><td>'+esc(v)+'</td></tr>').join('');}
  if(s.mode==='unpaired'||s.canPairAgain){$('pair').hidden=false;$('againnote').hidden=s.mode==='unpaired';}
  if(s.mode==='needs-passwords'||(s.mode==='ready'&&s.protocol!=='s7')){
    $('pw').hidden=false;$('opcuafields').hidden=s.protocol!=='opcua';$('webapifields').hidden=s.protocol!=='webapi';
    $('ruser').textContent=s.username?'"'+s.username+'"':'';$('wapiuser').textContent=s.username?'"'+s.username+'"':'';
    $('keepnote').hidden=!(s.hasOpcuaPassword||s.hasPlcPassword);
    if(s.write){$('wen').checked=s.write.enabled;$('wuser').value=s.write.username||'';$('wkeys').value=(s.write.keys||[]).join(', ');}
  }
  if(s.mode==='ready')$('done').hidden=false;
}
async function load(){show(await (await fetch('/setup.json')).json());}
// v0.19: the server a pairing code points at, shown before pairing (the code is tpair1.<base64url address>.<code>)
function target(){
  const m=/^tpair1\\.([A-Za-z0-9_-]+)\\./.exec($('pairing').value.trim());let a='';
  if(m)try{a=new TextDecoder().decode(Uint8Array.from(atob(m[1].replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0)));}catch{}
  $('pairtarget').hidden=!a;$('pairtarget').innerHTML=a?'Koden parar ihop med / The code pairs with: <b>'+esc(a)+'</b>':'';
}
$('pairing').oninput=target;
// v0.19: the installed service's launcher opens this page as /#pair=<code>. The code is only filled in: pairing still
// needs a click here, so a link from another website cannot pair this gateway by itself. The fragment never reaches
// the server and is removed from the address bar.
{const m=/^#pair=([A-Za-z0-9._-]{1,600})$/.exec(location.hash);if(m){$('pairing').value=m[1];target();}if(location.hash)history.replaceState(null,'',location.pathname);}
$('pairbtn').onclick=async()=>{
  $('pairbtn').disabled=true;$('pairmsg').className='';$('pairmsg').textContent='Parar ihop … / Pairing …';
  try{const s=await post('/setup/pair',{pairing:$('pairing').value});$('pairing').value='';$('pairmsg').textContent='';show(s);}
  catch(e){$('pairmsg').className='err';$('pairmsg').textContent=e.message;}
  finally{$('pairbtn').disabled=false;}
};
$('finishbtn').onclick=async()=>{
  $('finishbtn').disabled=true;$('finishmsg').className='';$('finishmsg').textContent='';
  try{
    const s=await post('/setup/finish',{opcuaPassword:$('opcuapw').value,plcPassword:$('plcpw').value,write:{enabled:$('wen').checked,username:$('wuser').value,password:$('wpw').value,keys:$('wkeys').value}});
    for(const id of ['opcuapw','plcpw','wpw'])$(id).value='';
    show(s);
  }catch(e){$('finishmsg').className='err';$('finishmsg').textContent=e.message;}
  finally{$('finishbtn').disabled=false;}
};
load();
</script></body></html>`;
