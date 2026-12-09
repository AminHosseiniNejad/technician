/**
 * Local status page for the plant's own staff, served on 127.0.0.1 only (node:http, no dependencies).
 * Shows connection, certificate, subscribed nodes, backlog and the last rows sent upstream, and has the
 * "Stoppa sändning / Stop sending" switch (writes / removes the local stop file).
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Gateway } from './gateway.js';

export interface StatusUi {
  server: Server;
  port: number;
  close(): Promise<void>;
}

export function startStatusUi(gw: Gateway, port: number): Promise<StatusUi> {
  const server = createServer((req, res) => {
    // localhost only, and refuse other Host headers (DNS rebinding) and cross-site posts
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(PAGE);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/status.json') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(gw.snapshot()));
      return;
    }
    if (req.method === 'POST' && (url.pathname === '/stop' || url.pathname === '/resume')) {
      const origin = req.headers.origin;
      if (origin && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin)) {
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
<html lang="sv"><head><meta charset="utf-8"><title>Technician gateway</title>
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
<header><h1>Technician gateway (läsande / read-only)</h1><span id="ver"></span></header>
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
    ['API',s.apiUrl+(s.apiError?' — '+s.apiError:''),s.apiError?'bad':''],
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
