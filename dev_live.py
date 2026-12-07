"""Interactive live browser for the verification stage (KI-Entwicklung › Prüfung).

A headless Chromium (Playwright) on the dashboard server opens the session's isolated app. The browser studio shows
a CDP screencast and forwards the user's mouse, wheel and keyboard input, so the user can try the implemented feature
like in a normal browser window. Developer tools work like a small web inspector: hovering in inspect mode highlights
elements with a DevTools-like box-model overlay, a picked element shows selector, box model, attributes, computed styles and
markup (inline styles are editable), the console evaluates JavaScript in the page and lists log output and errors,
the network list shows every request with headers and on-demand bodies, and storage lists local/session storage and
cookies.

The app never runs in the dashboard's own origin. Requests to loopback, private and link-local addresses are
blocked except for the isolated app itself. All Playwright calls happen on one worker thread per session; HTTP
handlers only enqueue input or wait for command results.
"""

import base64
import ipaddress
import json
import queue
import socket
import threading
import time
from urllib.parse import urlparse

import dev_browser

MAX_SESSIONS = 2
MAX_FAIL_SHOTS = 6
IDLE_SECONDS = 10 * 60
COMMAND_TIMEOUT = 15
# Pages of the isolated app may answer slowly (dev servers compile on the first request).
NAV_TIMEOUT = 60
NAV_COMMANDS = ('goto', 'back', 'forward', 'reload')
MAX_CONSOLE = 500
MAX_NETWORK = 400
MAX_BODY_CHARS = 60000
VIEWPORTS = {'desktop': (1280, 800), 'laptop': (1024, 700), 'tablet': (820, 1100), 'mobile': (390, 780)}
MODIFIERS = ('Alt', 'Control', 'Meta', 'Shift')
BUTTONS = ('left', 'right', 'middle')
INPUT_TYPES = ('down', 'up', 'move', 'wheel', 'key', 'text')
COMMANDS = ('goto', 'back', 'forward', 'reload', 'viewport', 'inspect', 'select', 'unhighlight', 'style', 'evaluate',
            'network-body', 'storage', 'element-shot', 'clear-console')
STYLE_PROPS = ('display', 'position', 'top', 'right', 'bottom', 'left', 'width', 'height', 'min-width', 'max-width',
               'min-height', 'max-height', 'margin', 'padding', 'border', 'border-radius', 'box-sizing', 'color',
               'background-color', 'background-image', 'font-family', 'font-size', 'font-weight', 'line-height',
               'text-align', 'white-space', 'opacity', 'visibility', 'z-index', 'overflow', 'flex-direction',
               'justify-content', 'align-items', 'gap', 'grid-template-columns', 'cursor', 'pointer-events',
               'transform', 'transition', 'box-shadow')

# DevTools-like highlight drawn inside the page (the CDP overlay is not part of headless screencast frames). It lives
# in a closed shadow root on <html>, ignores the pointer and therefore never changes hit testing or the app's layout.
HIGHLIGHT_FN = r'''function(){
  const el=this,doc=document,id='__pd_inspect_overlay';
  let host=doc.getElementById(id);
  if(!host){
    host=doc.createElement('div');host.id=id;
    host.style.cssText='position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    const root=host.attachShadow({mode:'closed'});
    root.innerHTML='<style>div{position:fixed;box-sizing:border-box;pointer-events:none}.m{background:rgba(246,178,107,.55)}.b{background:rgba(255,229,153,.6)}.p{background:rgba(147,196,125,.55)}.c{background:rgba(111,168,220,.6)}'
      +'.t{font:12px/1.4 system-ui,sans-serif;color:#1d2433;background:#fff;border-radius:4px;padding:3px 7px;box-shadow:0 2px 8px rgba(0,0,0,.3);white-space:nowrap}.t b{color:#881280;font-weight:600}.t i{color:#1a1aa6;font-style:normal}.t span{color:#555}</style>'
      +'<div class="m"></div><div class="b"></div><div class="p"></div><div class="c"></div><div class="t"></div>';
    host.__parts=Array.from(root.querySelectorAll('div'));
    doc.documentElement.appendChild(host);
  }
  const cs=getComputedStyle(el),r=el.getBoundingClientRect(),n=(v)=>parseFloat(v)||0;
  const side=(p,s)=>['top','right','bottom','left'].map((d)=>n(cs.getPropertyValue(p+d+(s||''))));
  const m=side('margin-'),b=side('border-','-width'),p=side('padding-');
  const place=(node,x,y,w,h)=>{node.style.left=x+'px';node.style.top=y+'px';node.style.width=Math.max(0,w)+'px';node.style.height=Math.max(0,h)+'px';};
  const parts=host.__parts;
  place(parts[0],r.left-m[3],r.top-m[0],r.width+m[1]+m[3],r.height+m[0]+m[2]);
  place(parts[1],r.left,r.top,r.width,r.height);
  place(parts[2],r.left+b[3],r.top+b[0],r.width-b[1]-b[3],r.height-b[0]-b[2]);
  place(parts[3],r.left+b[3]+p[3],r.top+b[0]+p[0],r.width-b[1]-b[3]-p[1]-p[3],r.height-b[0]-b[2]-p[0]-p[2]);
  const tag=parts[4];
  const cls=el.classList&&el.classList.length?'.'+Array.from(el.classList).slice(0,3).join('.'):'';
  tag.innerHTML='<b>'+el.tagName.toLowerCase()+'</b><i>'+(el.id?'#'+el.id:'')+cls+'</i> <span>'+Math.round(r.width)+' × '+Math.round(r.height)+'</span>';
  tag.style.width='auto';tag.style.height='auto';
  const below=r.top-m[0]<30;
  tag.style.left=Math.max(4,Math.min(r.left,innerWidth-260))+'px';
  tag.style.top=(below?Math.min(r.bottom+m[2]+6,innerHeight-28):r.top-m[0]-28)+'px';
  host.style.display='block';
}'''
UNHIGHLIGHT_JS = "(()=>{const host=document.getElementById('__pd_inspect_overlay');if(host)host.style.display='none';})()"

# Runs with the element as `this`; `full` adds everything the Elements panel shows.
DESCRIBE_FN = r'''function(full){
  const el=this;
  const idSel=(n)=>{if(!n.id)return '';const s='#'+CSS.escape(n.id);try{return document.querySelectorAll(s).length===1?s:'';}catch(e){return '';}};
  const unique=(n)=>{
    if(n===document.documentElement)return 'html';
    const parts=[];let node=n;
    while(node&&node.nodeType===1&&node!==document.documentElement){
      const own=idSel(node);
      if(own){parts.unshift(own);return parts.join(' > ');}
      let part=node.tagName.toLowerCase();
      const parent=node.parentElement;
      if(parent){const same=Array.from(parent.children).filter((c)=>c.tagName===node.tagName);if(same.length>1)part+=':nth-of-type('+(same.indexOf(node)+1)+')';}
      parts.unshift(part);node=parent;
    }
    parts.unshift('html');
    return parts.join(' > ');
  };
  const label=(n)=>n.tagName.toLowerCase()+(n.id?'#'+n.id:'')+(n.classList&&n.classList.length?'.'+Array.from(n.classList).slice(0,2).join('.'):'');
  const r=el.getBoundingClientRect();
  const info={selector:unique(el),label:label(el),rect:{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}};
  if(!full)return info;
  const cs=getComputedStyle(el);
  const sides=(prefix,suffix)=>['top','right','bottom','left'].map((side)=>cs.getPropertyValue(prefix+side+(suffix||'')));
  info.tag=el.tagName.toLowerCase();info.id=el.id||'';info.classes=Array.from(el.classList||[]);
  info.attributes=Array.from(el.attributes).slice(0,40).map((a)=>[a.name,String(a.value).slice(0,500)]);
  info.text=String(el.innerText||el.textContent||'').trim().slice(0,500);
  const html=el.outerHTML||'';info.html=html.slice(0,6000);info.htmlTruncated=html.length>6000;
  info.styles={};PROPS.forEach((p)=>{const v=cs.getPropertyValue(p);if(v!=='')info.styles[p]=v;});
  info.inlineStyle=el.getAttribute('style')||'';
  info.box={margin:sides('margin-'),padding:sides('padding-'),border:sides('border-','-width')};
  const ancestors=[];let p=el.parentElement;while(p){ancestors.unshift({selector:unique(p),label:label(p)});p=p.parentElement;}
  info.ancestors=ancestors;
  info.children=Array.from(el.children).filter((c)=>c.id!=='__pd_inspect_overlay').slice(0,60).map((c)=>({selector:unique(c),label:label(c),text:String(c.innerText||'').trim().slice(0,60)}));
  info.childCount=el.children.length;
  return info;
}'''.replace('PROPS', json.dumps(list(STYLE_PROPS)))

STORAGE_JS = r'''() => {
  const dump=(store)=>{const out=[];try{for(let i=0;i<store.length&&i<200;i++){const k=store.key(i);out.push([k,String(store.getItem(k)).slice(0,2000)]);}}catch(e){}return out;};
  return {local:dump(window.localStorage),session:dump(window.sessionStorage)};
}'''

_sessions = {}
_lock = threading.RLock()
_available = None
_host_cache = {}


class LiveError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def available():
    global _available
    if _available is None:
        try:
            import playwright.sync_api  # noqa: F401
            _available = True
        except ImportError:
            _available = False
    return _available


def _public_host(host):
    """True when every address of the host is globally routable (no loopback, private or link-local network)."""
    host = (host or '').strip('[]').lower()
    if not host:
        return False
    cached = _host_cache.get(host)
    if cached and cached[1] > time.monotonic():
        return cached[0]
    try:
        addresses = [ipaddress.ip_address(host)]
    except ValueError:
        try:
            addresses = [ipaddress.ip_address(info[4][0].split('%')[0]) for info in socket.getaddrinfo(host, None)]
        except (OSError, ValueError):
            addresses = []
    allowed = bool(addresses) and all(address.is_global for address in addresses)
    if len(_host_cache) > 500:
        _host_cache.clear()
    _host_cache[host] = (allowed, time.monotonic() + 300)
    return allowed


def request_allowed(url, app_port):
    """Network guard: the isolated app itself and public hosts are reachable, internal addresses are not."""
    parsed = urlparse(url)
    if parsed.scheme not in ('http', 'https', 'ws', 'wss'):
        return parsed.scheme in ('data', 'blob', 'about')
    host = (parsed.hostname or '').lower()
    try:
        port = parsed.port or (443 if parsed.scheme in ('https', 'wss') else 80)
    except ValueError:
        return False
    if host in ('127.0.0.1', 'localhost', '::1') and port == app_port:
        return True
    return _public_host(host)


def _clamp(value, low, high, default=0):
    try:
        return max(low, min(high, float(value)))
    except (TypeError, ValueError):
        return default


def normalize_input(event, viewport):
    if not isinstance(event, dict) or event.get('type') not in INPUT_TYPES:
        return None
    width, height = viewport
    result = {'type': event['type'],
              'modifiers': [name for name in (event.get('modifiers') or []) if name in MODIFIERS][:4]}
    if result['type'] in ('down', 'up', 'move', 'wheel'):
        result['x'] = _clamp(event.get('x'), 0, width - 1)
        result['y'] = _clamp(event.get('y'), 0, height - 1)
    if result['type'] in ('down', 'up'):
        result['button'] = event.get('button') if event.get('button') in BUTTONS else 'left'
        result['clickCount'] = int(_clamp(event.get('clickCount'), 1, 3, 1))
    if result['type'] == 'wheel':
        result['dx'] = _clamp(event.get('dx'), -3000, 3000)
        result['dy'] = _clamp(event.get('dy'), -3000, 3000)
    if result['type'] == 'key':
        key = str(event.get('key') or '')
        if not key or len(key) > 40:
            return None
        result['key'] = key
    if result['type'] == 'text':
        text = str(event.get('text') or '')[:2000]
        if not text:
            return None
        result['text'] = text
    return result


def resolve_url(base_url, target):
    """Paths are relative to the isolated app; absolute URLs must point to it as well."""
    target = str(target or '/').strip()
    if target.startswith('/') and not target.startswith('//'):
        return base_url + target
    parsed, base = urlparse(target), urlparse(base_url)
    if parsed.scheme in ('http', 'https') and parsed.hostname in ('127.0.0.1', 'localhost') and parsed.port == base.port:
        return base_url + (parsed.path or '/') + ('?' + parsed.query if parsed.query else '') + ('#' + parsed.fragment if parsed.fragment else '')
    raise LiveError('Nur Pfade der geprüften Anwendung sind erlaubt (z. B. /login).')


def _format_remote(obj):
    """Console-like text for a CDP RemoteObject."""
    if not isinstance(obj, dict):
        return str(obj)
    kind = obj.get('type')
    if 'value' in obj:
        value = obj['value']
        return json.dumps(value, ensure_ascii=False) if kind == 'string' else json.dumps(value, ensure_ascii=False, default=str)
    if kind == 'undefined':
        return 'undefined'
    if obj.get('unserializableValue'):
        return obj['unserializableValue']
    preview = obj.get('preview')
    if preview and preview.get('properties') is not None:
        items = []
        for prop in preview['properties'][:30]:
            text = prop.get('value', prop.get('type', ''))
            if prop.get('type') == 'string':
                text = json.dumps(text, ensure_ascii=False)
            items.append(text if preview.get('subtype') == 'array' else prop.get('name', '') + ': ' + str(text))
        more = ', …' if preview.get('overflow') else ''
        body = ', '.join(items) + more
        if preview.get('subtype') == 'array':
            return (obj.get('description') or 'Array') + ' [' + body + ']'
        return (obj.get('description') if obj.get('className') not in ('Object', None) else '') + '{' + body + '}'
    return obj.get('description') or kind or ''


class _Command(object):
    def __init__(self, name, args, wait=True):
        self.name = name
        self.args = args or {}
        self.event = threading.Event() if wait else None
        self.result = None
        self.error = ''


class _Live(object):
    def __init__(self, session_id, base_url, path, viewport):
        self.session_id = session_id
        self.base_url = base_url
        self.app_port = urlparse(base_url).port
        self.start_path = path
        self.viewport_name = viewport if viewport in VIEWPORTS else 'desktop'
        self.viewport = VIEWPORTS[self.viewport_name]
        self.state = 'starting'
        self.error = ''
        # launching (Chromium starts) › loading (main document requested) › ready (DOM loaded) | error (load failed)
        self.phase = 'launching'
        self.page_status = None
        self.load_error = ''
        self.nav_started = None
        self.load_ms = None
        self.frame = ''
        self.frame_seq = 0
        self.frame_at = None
        self.url = ''
        self.title = ''
        self.console = []
        self.console_seq = 0
        self.network = []
        self.network_seq = 0
        self.requests = {}
        self.commands = queue.Queue()
        self.last_poll = time.monotonic()
        self.stop_requested = False
        self.pending_ack = None
        self.popups = []
        # KI browser scenario running in this page, so the user watches it in the live view.
        self.scenario = None
        self.started_at = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())

    # ----- event collection (called on the worker thread) -----

    def add_console(self, kind, text, location=''):
        with _lock:
            self.console_seq += 1
            self.console.append({'seq': self.console_seq, 't': int(time.time() * 1000), 'type': kind,
                                 'text': str(text)[:4000], 'location': str(location)[:300]})
            if len(self.console) > MAX_CONSOLE:
                del self.console[:len(self.console) - MAX_CONSOLE]

    def touch_entry(self, entry, **changes):
        with _lock:
            entry.update(changes)
            self.network_seq += 1
            entry['seq'] = self.network_seq

    def on_request(self, request):
        with _lock:
            self.network_seq += 1
            entry = {'id': self.network_seq, 'seq': self.network_seq, 'method': request.method, 'url': request.url[:2000],
                     'type': request.resource_type, 'status': None, 'started': time.monotonic(), 'durationMs': None,
                     'mime': '', 'size': None, 'error': '', 'blocked': False}
            self.network.append(entry)
            self.requests[id(request)] = (entry, request)
            if len(self.network) > MAX_NETWORK:
                for old in self.network[:len(self.network) - MAX_NETWORK]:
                    self.requests = {key: value for key, value in self.requests.items() if value[0] is not old}
                del self.network[:len(self.network) - MAX_NETWORK]

    def on_response(self, response):
        item = self.requests.get(id(response.request))
        if item:
            headers = response.headers
            size = headers.get('content-length')
            self.touch_entry(item[0], status=response.status, mime=(headers.get('content-type') or '').split(';')[0][:100],
                             size=int(size) if size and size.isdigit() else None)

    def on_finished(self, request):
        item = self.requests.get(id(request))
        if item:
            self.touch_entry(item[0], durationMs=int((time.monotonic() - item[0]['started']) * 1000))

    def on_failed(self, request):
        item = self.requests.get(id(request))
        if item:
            failure = str(request.failure or '')
            self.touch_entry(item[0], durationMs=int((time.monotonic() - item[0]['started']) * 1000), error=failure[:300],
                             blocked='BLOCKED_BY_CLIENT' in failure.upper())

    def on_frame(self, params):
        with _lock:
            self.frame = params.get('data') or ''
            self.frame_seq += 1
            self.frame_at = time.monotonic()
        self.pending_ack = params.get('sessionId')

    def navigation_started(self):
        with _lock:
            self.phase, self.load_error, self.page_status, self.load_ms = 'loading', '', None, None
            self.nav_started = time.monotonic()

    def navigation_answered(self, status):
        with _lock:
            self.page_status = status

    def navigation_loaded(self):
        with _lock:
            if self.phase == 'loading':
                self.phase = 'ready'
                self.load_ms = int((time.monotonic() - self.nav_started) * 1000) if self.nav_started else None

    def navigation_failed(self, message):
        with _lock:
            self.phase, self.load_error = 'error', str(message)[:400]
            self.load_ms = int((time.monotonic() - self.nav_started) * 1000) if self.nav_started else None
        self.add_console('error', 'Seite konnte nicht geladen werden: ' + str(message)[:400])

    # ----- state for the HTTP handlers -----

    def snapshot(self, since_frame, since_console, since_network):
        with _lock:
            self.last_poll = time.monotonic()
            now = time.monotonic()
            data = {'ok': True, 'state': self.state, 'error': self.error, 'url': self.url, 'title': self.title,
                    'phase': self.phase, 'loading': self.phase == 'loading', 'pageStatus': self.page_status, 'loadError': self.load_error,
                    'loadMs': int((now - self.nav_started) * 1000) if self.phase == 'loading' and self.nav_started else self.load_ms,
                    'frameAgeMs': int((now - self.frame_at) * 1000) if self.frame_at else None, 'navTimeout': NAV_TIMEOUT,
                    'viewport': {'name': self.viewport_name, 'width': self.viewport[0], 'height': self.viewport[1]},
                    'frameSeq': self.frame_seq, 'consoleSeq': self.console_seq, 'networkSeq': self.network_seq,
                    'console': [dict(item) for item in self.console if item['seq'] > since_console][-200:],
                    'network': [{key: value for key, value in item.items() if key != 'started'}
                                for item in self.network if item['seq'] > since_network][-200:]}
            if self.frame and self.frame_seq != since_frame:
                data['frame'] = self.frame
            run = self.scenario
            if run:
                done = sum(1 for item in run['results'] if item['status'] in ('passed', 'failed', 'skipped'))
                current = next((item for item in run['results'] if item['status'] == 'running'), None)
                data['scenario'] = {'state': run['state'], 'name': run['name'], 'done': done, 'total': len(run['results']),
                                    'failed': sum(1 for item in run['results'] if item['status'] == 'failed'),
                                    'current': (current.get('description') or (current['action'] + ' ' + current.get('target', '')).strip()) if current else ''}
        return data

    def scenario_snapshot(self, include_frame):
        with _lock:
            run = self.scenario
            if not run:
                return {'ok': True, 'state': 'idle', 'steps': []}
            console = [item for item in self.console if item['seq'] > run['console_from']]
            data = {'ok': True, 'state': run['state'], 'error': run['error'], 'name': run['name'], 'startedAt': run['started_at'],
                    'finishedAt': run['finished_at'], 'url': self.url, 'frameSeq': self.frame_seq,
                    'steps': [{key: value for key, value in item.items() if include_frame or key != 'frame'} for item in run['results']],
                    'console': [{'type': item['type'], 'text': item['text'][:500]} for item in console if item['type'] in ('error', 'warning')][:100],
                    'pageErrors': [item['text'][:800] for item in console if item['type'] == 'exception'][:50],
                    'network': [{'status': item['status'] or 0, 'url': item['url'][:300], 'method': item['method'],
                                 **({'error': item['error'][:200]} if item['error'] else {})}
                                for item in self.network if item['id'] > run['network_from'] and (item['error'] or (item['status'] or 0) >= 400)][:100]}
            if include_frame and self.frame:
                data['frame'] = self.frame
        return data


def _worker(live):
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            try:
                _session_loop(live, browser)
            finally:
                try:
                    browser.close()
                except Exception:
                    pass
        live.state = 'stopped'
    except Exception as exc:
        live.state = 'failed'
        live.error = 'Live-Browser konnte nicht ausgeführt werden: ' + str(exc).split('\nCall log:')[0][:500]
    finally:
        with _lock:
            if live.scenario and live.scenario['state'] == 'running':
                live.scenario['state'] = 'failed'
                live.scenario['error'] = live.error or 'Der Live-Browser wurde während des Szenarios beendet.'
        while True:
            try:
                command = live.commands.get_nowait()
            except queue.Empty:
                break
            if command.event:
                command.error = 'Der Live-Browser wurde beendet.'
                command.event.set()


def _session_loop(live, browser):
    context = browser.new_context(viewport={'width': live.viewport[0], 'height': live.viewport[1]}, device_scale_factor=1)
    context.route('**/*', lambda route, request: route.continue_() if request_allowed(request.url, live.app_port)
                  else route.abort('blockedbyclient'))
    page = context.new_page()
    page.set_default_timeout(COMMAND_TIMEOUT * 1000)
    page.on('console', lambda message: live.add_console(
        message.type, message.text, '{url}:{lineNumber}'.format(**message.location) if message.location and message.location.get('url') else ''))
    page.on('pageerror', lambda error: live.add_console('exception', str(error)))
    page.on('request', live.on_request)
    page.on('response', live.on_response)
    page.on('requestfinished', live.on_finished)
    page.on('requestfailed', live.on_failed)
    page.on('popup', lambda popup: live.popups.append(popup))
    _track_navigation(live, page)
    cdp = context.new_cdp_session(page)
    cdp.on('Page.screencastFrame', live.on_frame)
    _start_screencast(live, cdp)
    live.state = 'running'
    # Waits only for the server's answer: the loop keeps streaming frames while the page itself loads.
    _navigate(live, lambda: page.goto(resolve_url(live.base_url, live.start_path), wait_until='commit', timeout=NAV_TIMEOUT * 1000))
    last_meta = 0
    while not live.stop_requested:
        if live.pending_ack is not None:
            ack, live.pending_ack = live.pending_ack, None
            try:
                cdp.send('Page.screencastFrameAck', {'sessionId': ack})
            except Exception:
                pass
        while live.popups:
            popup = live.popups.pop(0)
            target = popup.url
            try:
                popup.close()
            except Exception:
                pass
            if target and target != 'about:blank' and request_allowed(target, live.app_port):
                live.add_console('info', 'Neues Fenster im selben Tab geöffnet: ' + target)
                try:
                    page.goto(target, wait_until='domcontentloaded')
                except Exception:
                    pass
        handled = 0
        while handled < 40:
            try:
                command = live.commands.get_nowait()
            except queue.Empty:
                break
            handled += 1
            try:
                command.result = _execute(live, page, cdp, command)
            except Exception as exc:
                command.error = str(exc).split('\nCall log:')[0][:600]
            if command.event:
                command.event.set()
        if live.scenario and live.scenario['state'] == 'running' and time.monotonic() >= live.scenario['next_at']:
            _scenario_step(live, page)
        if time.monotonic() - last_meta > 0.5:
            last_meta = time.monotonic()
            live.url = page.url
            try:
                live.title = page.title()[:200]
            except Exception:
                pass
        if time.monotonic() - live.last_poll > IDLE_SECONDS:
            live.add_console('info', 'Live-Browser wegen Inaktivität beendet.')
            break
        page.wait_for_timeout(15 if handled else 30)


def _scenario_step(live, page):
    """Runs one step per loop pass, so screencast frames, polls and user commands keep flowing in between."""
    run = live.scenario
    if not run['opened']:
        run['opened'] = True
        if run['steps'][0]['action'] != 'goto':
            _navigate(live, lambda: page.goto(resolve_url(live.base_url, '/'), wait_until='domcontentloaded', timeout=NAV_TIMEOUT * 1000))
        run['next_at'] = time.monotonic() + run['slow_mo'] / 1000.0
        return
    index = run['index']
    if run['stop'] or index >= len(run['steps']):
        with _lock:
            for item in run['results'][index:]:
                item['status'] = 'skipped'
            run['state'] = 'stopped' if run['stop'] else 'done'
            run['finished_at'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
        return
    result = run['results'][index]
    with _lock:
        result['status'] = 'running'
    started = time.monotonic()
    page.set_default_timeout(dev_browser.STEP_TIMEOUT_MS)
    try:
        dev_browser.execute_step(page, run['steps'][index], live.base_url)
        status, error = 'passed', ''
    except Exception as exc:
        status, error = 'failed', str(exc).split('\nCall log:')[0][:600]
    finally:
        page.set_default_timeout(COMMAND_TIMEOUT * 1000)
    with _lock:
        result['status'] = status
        if error:
            result['error'] = error
        result['durationMs'] = int((time.monotonic() - started) * 1000)
        result['url'] = page.url
    if status == 'failed' and sum(1 for item in run['results'] if item.get('frame')) < MAX_FAIL_SHOTS:
        try:
            result['frame'] = base64.b64encode(page.screenshot(type='jpeg', quality=55)).decode('ascii')
        except Exception:
            pass
    run['index'] = index + 1
    run['next_at'] = time.monotonic() + run['slow_mo'] / 1000.0


def _is_main_navigation(page, request):
    try:
        return request.is_navigation_request() and request.frame == page.main_frame
    except Exception:
        return False


def _track_navigation(live, page):
    """Follows main-document loads, also those the user starts by clicking links or submitting forms."""
    page.on('request', lambda request: _is_main_navigation(page, request) and live.navigation_started())
    page.on('response', lambda response: _is_main_navigation(page, response.request) and live.navigation_answered(response.status))
    page.on('domcontentloaded', lambda _page: live.navigation_loaded())
    # ERR_ABORTED means another navigation replaced this one (or a download); that is no load error.
    page.on('requestfailed', lambda request: _is_main_navigation(page, request) and 'ERR_ABORTED' not in str(request.failure or '').upper()
            and live.navigation_failed(request.failure or 'Netzwerkfehler'))


def _navigate(live, action):
    try:
        response = action()
    except Exception as exc:
        message = str(exc).split('\nCall log:')[0][:400]
        if 'Timeout' in message:
            message = 'Keine Antwort des Prüfservers innerhalb von ' + str(NAV_TIMEOUT) + ' s.'
        if live.phase != 'error':
            live.navigation_failed(message)
        return None
    if response is not None:
        live.navigation_answered(response.status)
    return response


def _start_screencast(live, cdp):
    cdp.send('Page.startScreencast', {'format': 'jpeg', 'quality': 62, 'maxWidth': live.viewport[0],
                                      'maxHeight': live.viewport[1], 'everyNthFrame': 1})


def _element(cdp, expression):
    result = cdp.send('Runtime.evaluate', {'expression': expression, 'objectGroup': 'pd-inspect'})['result']
    return result.get('objectId') if result.get('subtype') == 'node' else None


def _highlight(cdp, object_id):
    cdp.send('Runtime.callFunctionOn', {'objectId': object_id, 'functionDeclaration': HIGHLIGHT_FN})


def _unhighlight(cdp):
    cdp.send('Runtime.evaluate', {'expression': UNHIGHLIGHT_JS})


def _describe(cdp, object_id, full):
    response = cdp.send('Runtime.callFunctionOn', {'objectId': object_id, 'functionDeclaration': DESCRIBE_FN,
                                                   'arguments': [{'value': bool(full)}], 'returnByValue': True})
    return response.get('result', {}).get('value')


def _inspect(cdp, expression, full):
    object_id = _element(cdp, expression)
    try:
        if not object_id:
            _unhighlight(cdp)
            return None
        _highlight(cdp, object_id)
        return _describe(cdp, object_id, full)
    finally:
        cdp.send('Runtime.releaseObjectGroup', {'objectGroup': 'pd-inspect'})


def _execute(live, page, cdp, command):
    name, args = command.name, command.args
    if name == 'input':
        return _input(page, args)
    if name in NAV_COMMANDS:
        target = resolve_url(live.base_url, args.get('target')) if name == 'goto' else ''
        options = {'wait_until': 'commit', 'timeout': NAV_TIMEOUT * 1000}
        actions = {'goto': lambda: page.goto(target, **options), 'back': lambda: page.go_back(**options),
                   'forward': lambda: page.go_forward(**options), 'reload': lambda: page.reload(**options)}
        _navigate(live, actions[name])
        return {'url': page.url, 'phase': live.phase, 'pageStatus': live.page_status, 'loadError': live.load_error}
    if name == 'viewport':
        live.viewport_name = args.get('name') if args.get('name') in VIEWPORTS else 'desktop'
        live.viewport = VIEWPORTS[live.viewport_name]
        page.set_viewport_size({'width': live.viewport[0], 'height': live.viewport[1]})
        cdp.send('Page.stopScreencast')
        _start_screencast(live, cdp)
        return {'viewport': {'name': live.viewport_name, 'width': live.viewport[0], 'height': live.viewport[1]}}
    if name == 'inspect':
        x, y = int(_clamp(args.get('x'), 0, live.viewport[0] - 1)), int(_clamp(args.get('y'), 0, live.viewport[1] - 1))
        return {'element': _inspect(cdp, 'document.elementFromPoint(%d,%d)' % (x, y), args.get('full') is True)}
    if name == 'select':
        return {'element': _inspect(cdp, 'document.querySelector(%s)' % json.dumps(str(args.get('selector') or '')), True)}
    if name == 'unhighlight':
        _unhighlight(cdp)
        return {}
    if name == 'style':
        prop = str(args.get('property') or '').strip()
        if not prop or len(prop) > 80 or not all(ch.isalnum() or ch == '-' for ch in prop):
            raise LiveError('Ungültige CSS-Eigenschaft.')
        object_id = _element(cdp, 'document.querySelector(%s)' % json.dumps(str(args.get('selector') or '')))
        if not object_id:
            raise LiveError('Element nicht mehr vorhanden.')
        try:
            cdp.send('Runtime.callFunctionOn', {'objectId': object_id, 'functionDeclaration': 'function(p,v){if(v)this.style.setProperty(p,v);else this.style.removeProperty(p);}',
                                                'arguments': [{'value': prop}, {'value': str(args.get('value') or '')[:500]}]})
            _highlight(cdp, object_id)
            return {'element': _describe(cdp, object_id, True)}
        finally:
            cdp.send('Runtime.releaseObjectGroup', {'objectGroup': 'pd-inspect'})
    if name == 'evaluate':
        expression = str(args.get('expression') or '')[:20000]
        if not expression.strip():
            raise LiveError('Kein Ausdruck angegeben.')
        live.add_console('input', expression)
        response = cdp.send('Runtime.evaluate', {'expression': expression, 'awaitPromise': True, 'generatePreview': True,
                                                 'replMode': True, 'userGesture': True, 'objectGroup': 'pd-console'})
        cdp.send('Runtime.releaseObjectGroup', {'objectGroup': 'pd-console'})
        if response.get('exceptionDetails'):
            details = response['exceptionDetails']
            text = (details.get('exception') or {}).get('description') or details.get('text') or 'Fehler'
            live.add_console('exception', text)
            return {'ok': False, 'text': text}
        text = _format_remote(response.get('result'))
        live.add_console('result', text)
        return {'ok': True, 'text': text}
    if name == 'network-body':
        entry_id = int(_clamp(args.get('id'), 0, 10 ** 9))
        item = next((value for value in live.requests.values() if value[0]['id'] == entry_id), None)
        if not item:
            raise LiveError('Anfrage nicht mehr verfügbar.')
        entry, request = item
        result = {'requestHeaders': dict(list(request.headers.items())[:60]), 'postData': (request.post_data or '')[:MAX_BODY_CHARS],
                  'responseHeaders': {}, 'body': '', 'bodyTruncated': False}
        response = request.response()
        if response:
            result['responseHeaders'] = dict(list(response.headers.items())[:60])
            if entry['type'] not in ('image', 'media', 'font'):
                try:
                    text = response.body().decode('utf-8', errors='replace')
                    result['body'], result['bodyTruncated'] = text[:MAX_BODY_CHARS], len(text) > MAX_BODY_CHARS
                except Exception as exc:
                    result['body'] = '(Inhalt nicht verfügbar: ' + str(exc).split('\n')[0][:200] + ')'
            else:
                result['body'] = '(Binärinhalt: ' + (entry.get('mime') or entry['type']) + ')'
        return result
    if name == 'storage':
        data = page.evaluate(STORAGE_JS)
        data['cookies'] = [{'name': item['name'], 'value': str(item['value'])[:2000], 'domain': item.get('domain', ''),
                            'path': item.get('path', ''), 'httpOnly': item.get('httpOnly', False), 'secure': item.get('secure', False)}
                           for item in page.context.cookies([page.url])][:200]
        return data
    if name == 'element-shot':
        _unhighlight(cdp)
        locator = page.locator(str(args.get('selector') or 'body')).first
        image = locator.screenshot(type='jpeg', quality=60, timeout=4000)
        return {'image': base64.b64encode(image).decode('ascii')}
    if name == 'clear-console':
        with _lock:
            live.console = []
        return {}
    raise LiveError('Unbekannter Befehl.')


def _input(page, event):
    kind, modifiers = event['type'], event.get('modifiers') or []
    if kind == 'move':
        page.mouse.move(event['x'], event['y'])
    elif kind == 'down':
        for name in modifiers:
            page.keyboard.down(name)
        page.mouse.move(event['x'], event['y'])
        page.mouse.down(button=event['button'], click_count=event['clickCount'])
    elif kind == 'up':
        page.mouse.move(event['x'], event['y'])
        page.mouse.up(button=event['button'], click_count=event['clickCount'])
        for name in reversed(modifiers):
            page.keyboard.up(name)
    elif kind == 'wheel':
        page.mouse.move(event['x'], event['y'])
        page.mouse.wheel(event['dx'], event['dy'])
    elif kind == 'key':
        page.keyboard.press('+'.join(modifiers + [event['key']]))
    elif kind == 'text':
        page.keyboard.type(event['text'])
    return {}


def _get(session_id):
    with _lock:
        live = _sessions.get(session_id)
    if not live or live.state not in ('starting', 'running'):
        raise LiveError('Der Live-Browser läuft nicht.', status=409)
    return live


def start(session_id, base_url, path='/', viewport='desktop'):
    if not available():
        raise LiveError('Playwright ist auf dem Server nicht installiert (pip install playwright && python3 -m playwright install chromium).', status=501)
    target = resolve_url(base_url, path)
    with _lock:
        current = _sessions.get(session_id)
        stale = current and current.state in ('starting', 'running') and current.base_url != base_url
    if stale:
        # The test server was restarted on a new port: the old browser would keep talking to the dead one.
        current.stop_requested = True
        deadline = time.monotonic() + 15
        while current.state in ('starting', 'running') and time.monotonic() < deadline:
            time.sleep(0.1)
    with _lock:
        current = _sessions.get(session_id)
        if current and current.state in ('starting', 'running'):
            current.commands.put(_Command('goto', {'target': target[len(base_url):] or '/'}, wait=False))
            return current.snapshot(-1, 0, 0)
        if sum(1 for item in _sessions.values() if item.state in ('starting', 'running')) >= MAX_SESSIONS:
            raise LiveError('Es laufen bereits ' + str(MAX_SESSIONS) + ' Live-Browser. Bitte einen anderen zuerst beenden.', status=409)
        live = _Live(session_id, base_url, target[len(base_url):] or '/', viewport)
        _sessions[session_id] = live
    threading.Thread(target=_worker, args=(live,), daemon=True).start()
    return live.snapshot(-1, 0, 0)


def run_scenario(session_id, base_url, steps, slow_mo=350, name=''):
    """Runs a KI browser scenario in the session's live browser (started if needed) so it is visible live."""
    try:
        steps = dev_browser.normalize_steps(steps)
    except dev_browser.BrowserError as exc:
        raise LiveError(str(exc))
    with _lock:
        live = _sessions.get(session_id)
        running = live and live.state in ('starting', 'running') and live.base_url == base_url
    if not running:
        start(session_id, base_url, '/')
        with _lock:
            live = _sessions[session_id]
    with _lock:
        if live.scenario and live.scenario['state'] == 'running':
            raise LiveError('Im Live-Browser läuft bereits ein Prüfszenario.', status=409)
        live.scenario = {'name': str(name or '')[:200], 'steps': steps, 'results': [dev_browser.result_entry(index, step) for index, step in enumerate(steps)],
                         'state': 'running', 'error': '', 'index': 0, 'opened': False, 'stop': False,
                         'slow_mo': max(0, min(1500, int(slow_mo or 0))), 'next_at': 0,
                         'console_from': live.console_seq, 'network_from': live.network_seq,
                         'started_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'finished_at': ''}
    return live.scenario_snapshot(False)


def scenario_snapshot(session_id, include_frame=False):
    with _lock:
        live = _sessions.get(session_id)
    if not live:
        return {'ok': True, 'state': 'idle', 'steps': []}
    live.last_poll = time.monotonic()
    return live.scenario_snapshot(include_frame)


def stop_scenario(session_id):
    with _lock:
        live = _sessions.get(session_id)
        if live and live.scenario and live.scenario['state'] == 'running':
            live.scenario['stop'] = True
    return {'ok': True}


def stop(session_id):
    with _lock:
        live = _sessions.get(session_id)
    if live:
        live.stop_requested = True
    return {'ok': True}


def stop_all():
    for key in list(_sessions):
        stop(key)


def snapshot(session_id, since_frame=-1, since_console=0, since_network=0):
    with _lock:
        live = _sessions.get(session_id)
    if not live:
        return {'ok': True, 'state': 'idle'}
    return live.snapshot(since_frame, since_console, since_network)


def send_input(session_id, events):
    live = _get(session_id)
    accepted = 0
    for raw in (events if isinstance(events, list) else [])[:60]:
        event = normalize_input(raw, live.viewport)
        if event:
            live.commands.put(_Command('input', event, wait=False))
            accepted += 1
    return {'ok': True, 'accepted': accepted}


def command(session_id, name, args=None):
    if name not in COMMANDS:
        raise LiveError('Unbekannter Befehl.')
    live = _get(session_id)
    item = _Command(name, args if isinstance(args, dict) else {})
    live.commands.put(item)
    if not item.event.wait((NAV_TIMEOUT if name in NAV_COMMANDS else COMMAND_TIMEOUT) + 5):
        raise LiveError('Der Live-Browser wartet noch auf die Antwort des Prüfservers – bitte gleich erneut versuchen.'
                        if live.phase == 'loading' else 'Der Live-Browser hat nicht rechtzeitig geantwortet.', status=504)
    if item.error:
        raise LiveError(item.error)
    return dict(item.result or {}, ok=True)
