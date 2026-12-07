"""Live browser check of the isolated runtime (KI-Entwicklung › Prüfung).

Runs an AI-generated scenario in a headless Chromium (Playwright) on the dashboard server against the session's
isolated app. After every step a JPEG frame is captured; the browser studio polls the latest frame, step results,
console errors and failed requests, so the user can watch the check live. Navigation is restricted to paths of the
isolated app, and the app never runs inside the dashboard's own origin.
"""

import base64
import threading
import time

MAX_STEPS = 40
MAX_PARALLEL = 2
STEP_TIMEOUT_MS = 8000
VIEWPORT = {'width': 1280, 'height': 800}
ACTIONS = ('goto', 'click', 'fill', 'press', 'select', 'check', 'waitFor', 'expectText', 'expectVisible',
           'expectHidden', 'expectUrl', 'wait', 'screenshot')

_runs = {}
_lock = threading.RLock()
_available = None


class BrowserError(Exception):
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


def _now():
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def normalize_steps(steps):
    if not isinstance(steps, list) or not steps:
        raise BrowserError('Das Browser-Szenario enthält keine Schritte.')
    result = []
    for raw in steps[:MAX_STEPS]:
        if not isinstance(raw, dict) or raw.get('action') not in ACTIONS:
            continue
        step = {'action': raw['action']}
        for key in ('selector', 'value', 'text', 'path', 'key', 'description'):
            if raw.get(key) is not None:
                step[key] = str(raw[key])[:1000]
        if step['action'] == 'goto':
            path = step.get('path') or step.get('value') or '/'
            if not path.startswith('/') or path.startswith('//'):
                continue
            step['path'] = path
        if step['action'] == 'wait':
            try:
                step['ms'] = max(0, min(5000, int(raw.get('ms') or raw.get('value') or 500)))
            except (TypeError, ValueError):
                step['ms'] = 500
        if step['action'] in ('click', 'fill', 'press', 'select', 'check', 'waitFor', 'expectVisible', 'expectHidden') and not step.get('selector'):
            continue
        result.append(step)
    if not result:
        raise BrowserError('Das Browser-Szenario enthält keine gültigen Schritte.')
    return result


def _result_entry(index, step):
    """Display data of a step: target, entered value and expected text, so the live view can show what is checked."""
    action = step['action']
    entry = {'index': index, 'action': action, 'target': step.get('selector') or step.get('path') or '',
             'description': step.get('description', ''), 'status': 'pending'}
    if action in ('fill', 'select'):
        entry['value'] = step.get('value', '')
    elif action == 'press':
        entry['value'] = step.get('key') or step.get('value') or 'Enter'
    elif action == 'expectText':
        entry['expected'] = step.get('text') or step.get('value') or ''
    elif action == 'expectUrl':
        entry['expected'] = step.get('text') or step.get('value') or step.get('path') or ''
        entry['target'] = step.get('selector') or ''
    elif action == 'wait':
        entry['value'] = str(step.get('ms', 500)) + ' ms'
    return entry


class _Run(object):
    def __init__(self, session_id, base_url, steps, slow_mo):
        self.session_id = session_id
        self.base_url = base_url
        self.steps = steps
        self.slow_mo = slow_mo
        self.state = 'running'
        self.results = [_result_entry(index, step) for index, step in enumerate(steps)]
        self.frame = b''
        self.frame_seq = 0
        self.url = ''
        self.console = []
        self.page_errors = []
        self.network = []
        self.error = ''
        self.started_at = _now()
        self.finished_at = ''
        self.stop_requested = False

    def set_frame(self, page):
        try:
            data = page.screenshot(type='jpeg', quality=55)
        except Exception:
            return None
        with _lock:
            self.frame, self.url = data, page.url
            self.frame_seq += 1
        return data


def _execute(page, step, base_url):
    action, selector = step['action'], step.get('selector')
    if action == 'goto':
        page.goto(base_url + step['path'], wait_until='domcontentloaded')
    elif action == 'click':
        page.locator(selector).first.click()
    elif action == 'fill':
        page.locator(selector).first.fill(step.get('value', ''))
    elif action == 'press':
        page.locator(selector).first.press(step.get('key') or step.get('value') or 'Enter')
    elif action == 'select':
        page.locator(selector).first.select_option(step.get('value', ''))
    elif action == 'check':
        page.locator(selector).first.check()
    elif action == 'waitFor':
        page.locator(selector).first.wait_for(state='visible')
    elif action == 'expectVisible':
        page.locator(selector).first.wait_for(state='visible')
    elif action == 'expectHidden':
        page.locator(selector).first.wait_for(state='hidden')
    elif action == 'expectText':
        text = step.get('text') or step.get('value') or ''
        scope = page.locator(selector).first if selector else page.locator('body')
        deadline = time.monotonic() + STEP_TIMEOUT_MS / 1000.0
        while True:
            content = scope.inner_text()
            if text in content:
                return
            if time.monotonic() > deadline:
                raise AssertionError('Text „' + text[:120] + '“ nicht gefunden. Sichtbar: ' + content[:300].replace('\n', ' '))
            time.sleep(0.25)
    elif action == 'expectUrl':
        expected = step.get('text') or step.get('value') or step.get('path') or ''
        deadline = time.monotonic() + STEP_TIMEOUT_MS / 1000.0
        while expected not in page.url:
            if time.monotonic() > deadline:
                raise AssertionError('URL enthält „' + expected + '“ nicht (aktuell ' + page.url + ').')
            time.sleep(0.25)
    elif action == 'wait':
        page.wait_for_timeout(step.get('ms', 500))


def _run(run):
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True, slow_mo=run.slow_mo)
            try:
                context = browser.new_context(viewport=VIEWPORT, ignore_https_errors=False)
                page = context.new_page()
                page.set_default_timeout(STEP_TIMEOUT_MS)
                page.on('console', lambda message: message.type in ('error', 'warning') and run.console.append(
                    {'type': message.type, 'text': message.text[:500]}) if len(run.console) < 100 else None)
                page.on('pageerror', lambda error: run.page_errors.append(str(error)[:800]) if len(run.page_errors) < 50 else None)
                page.on('response', lambda response: response.status >= 400 and len(run.network) < 100 and run.network.append(
                    {'status': response.status, 'url': response.url[:300], 'method': response.request.method}))
                page.on('requestfailed', lambda request: len(run.network) < 100 and run.network.append(
                    {'status': 0, 'url': request.url[:300], 'method': request.method, 'error': str(request.failure or '')[:200]}))
                if run.steps[0]['action'] != 'goto':
                    page.goto(run.base_url + '/', wait_until='domcontentloaded')
                for index, step in enumerate(run.steps):
                    if run.stop_requested:
                        run.results[index]['status'] = 'skipped'
                        continue
                    result = run.results[index]
                    result['status'] = 'running'
                    started = time.monotonic()
                    try:
                        _execute(page, step, run.base_url)
                        result['status'] = 'passed'
                    except Exception as exc:
                        result['status'] = 'failed'
                        result['error'] = str(exc).split('\nCall log:')[0][:600]
                    result['durationMs'] = int((time.monotonic() - started) * 1000)
                    frame = run.set_frame(page)
                    result['url'] = run.url
                    if result['status'] == 'failed' and frame and sum(1 for item in run.results if item.get('frame')) < 6:
                        result['frame'] = base64.b64encode(frame).decode('ascii')
            finally:
                browser.close()
        run.state = 'stopped' if run.stop_requested else 'done'
    except Exception as exc:
        run.state = 'failed'
        run.error = 'Browser konnte nicht ausgeführt werden: ' + str(exc)[:500]
    run.finished_at = _now()


def start(session_id, base_url, steps, slow_mo=350):
    if not available():
        raise BrowserError('Playwright ist auf dem Server nicht installiert (pip install playwright && playwright install chromium).', status=501)
    steps = normalize_steps(steps)
    with _lock:
        current = _runs.get(session_id)
        if current and current.state == 'running':
            raise BrowserError('Für diese Sitzung läuft bereits eine Browser-Prüfung.', status=409)
        if sum(1 for item in _runs.values() if item.state == 'running') >= MAX_PARALLEL:
            raise BrowserError('Es laufen bereits ' + str(MAX_PARALLEL) + ' Browser-Prüfungen. Bitte kurz warten.', status=409)
        run = _Run(session_id, base_url, steps, max(0, min(1500, int(slow_mo or 0))))
        _runs[session_id] = run
    threading.Thread(target=_run, args=(run,), daemon=True).start()
    return snapshot(session_id)


def stop(session_id):
    with _lock:
        run = _runs.get(session_id)
    if run:
        run.stop_requested = True
    return {'ok': True}


def snapshot(session_id, since_frame=-1):
    with _lock:
        run = _runs.get(session_id)
        if not run:
            return {'ok': True, 'state': 'idle', 'steps': []}
        data = {'ok': True, 'state': run.state, 'error': run.error, 'startedAt': run.started_at, 'finishedAt': run.finished_at,
                'url': run.url, 'frameSeq': run.frame_seq, 'steps': [dict(item) for item in run.results],
                'console': list(run.console), 'pageErrors': list(run.page_errors), 'network': list(run.network)}
        if run.frame and run.frame_seq != since_frame:
            data['frame'] = base64.b64encode(run.frame).decode('ascii')
    if since_frame >= 0:
        for step in data['steps']:
            step.pop('frame', None)
    return data
