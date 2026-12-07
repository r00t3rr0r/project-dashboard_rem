"""Browser scenario steps and page inspection for KI-Entwicklung.

Validates AI-generated browser scenarios and executes their steps; the verification stage runs them inside the
session's live browser (dev_live.run_scenario), so the user watches every step. `inspect_page` opens local pages in
a headless Chromium for Copilot's browser_check tool. Navigation is restricted to paths of the isolated app, and the
app never runs inside the dashboard's own origin.
"""

import os
import time
import urllib.parse

MAX_STEPS = 40
STEP_TIMEOUT_MS = 8000
VIEWPORT = {'width': 1280, 'height': 800}
ACTIONS = ('goto', 'click', 'fill', 'press', 'select', 'check', 'waitFor', 'expectText', 'expectVisible',
           'expectHidden', 'expectUrl', 'wait', 'screenshot')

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


def result_entry(index, step):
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


def execute_step(page, step, base_url):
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


INSPECT_TIMEOUT_MS = 20000
_LOCAL_HOSTS = ('127.0.0.1', 'localhost', '::1')


def local_target(url, roots, blocked_ports=()):
    """URL for an agent page check: http(s) on this machine or a file inside one of ``roots`` (absolute or relative to
    the first root). Anything else is rejected, so the check never reaches other hosts or files of the server."""
    value = str(url or '').strip()
    parsed = urllib.parse.urlparse(value)
    if parsed.scheme in ('http', 'https'):
        if (parsed.hostname or '') not in _LOCAL_HOSTS:
            raise BrowserError('Nur lokale Adressen (127.0.0.1/localhost) können geöffnet werden.')
        if (parsed.port or (443 if parsed.scheme == 'https' else 80)) in blocked_ports:
            raise BrowserError('Das Dashboard selbst kann nicht geöffnet werden; starte die Anwendung auf einem eigenen Port.')
        return value
    if parsed.scheme not in ('', 'file') or not roots:
        raise BrowserError('Erlaubt sind http://127.0.0.1:<port>/… oder Dateien der Arbeitskopie bzw. des Scratch-Verzeichnisses.')
    path = urllib.parse.unquote(parsed.path) if parsed.scheme == 'file' else value
    full = os.path.realpath(path if os.path.isabs(path) else os.path.join(roots[0], path))
    for root in roots:
        root = os.path.realpath(root)
        if full == root or full.startswith(root + os.sep):
            if not os.path.isfile(full):
                raise BrowserError('Datei nicht gefunden: ' + path)
            return 'file://' + urllib.parse.quote(full)
    raise BrowserError('Die Datei liegt außerhalb der Arbeitskopie und des Scratch-Verzeichnisses.')


def inspect_page(url, steps=None, roots=(), full_page=False, blocked_ports=()):
    """Opens a local page headless, runs optional steps and returns screenshot (JPEG), title, visible text and errors."""
    if not available():
        raise BrowserError('Playwright ist auf dem Server nicht installiert (pip install playwright && playwright install chromium).', status=501)
    target = local_target(url, list(roots), blocked_ports)
    steps = normalize_steps(steps) if steps else []
    parsed = urllib.parse.urlparse(target)
    base_url = parsed.scheme + '://' + parsed.netloc if parsed.scheme in ('http', 'https') else ''
    report = {'url': target, 'steps': [], 'console': [], 'pageErrors': [], 'network': []}
    from playwright.sync_api import sync_playwright
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        try:
            page = browser.new_context(viewport=VIEWPORT).new_page()
            page.set_default_timeout(STEP_TIMEOUT_MS)
            page.on('console', lambda message: message.type in ('error', 'warning') and len(report['console']) < 50 and report['console'].append(
                {'type': message.type, 'text': message.text[:400]}))
            page.on('pageerror', lambda error: len(report['pageErrors']) < 30 and report['pageErrors'].append(str(error)[:600]))
            page.on('response', lambda response: response.status >= 400 and len(report['network']) < 50 and report['network'].append(
                {'status': response.status, 'url': response.url[:300], 'method': response.request.method}))
            page.on('requestfailed', lambda request: len(report['network']) < 50 and report['network'].append(
                {'status': 0, 'url': request.url[:300], 'method': request.method, 'error': str(request.failure or '')[:200]}))
            try:
                response = page.goto(target, wait_until='load', timeout=INSPECT_TIMEOUT_MS)
                report['status'] = response.status if response is not None else None
            except Exception as exc:
                raise BrowserError('Seite konnte nicht geladen werden: ' + str(exc).split('\nCall log:')[0][:400])
            for index, step in enumerate(steps):
                entry = result_entry(index, step)
                try:
                    if step['action'] == 'goto' and not base_url:
                        raise AssertionError('goto mit Pfad ist nur bei http-Seiten möglich.')
                    execute_step(page, step, base_url)
                    entry['status'] = 'passed'
                except Exception as exc:
                    entry['status'] = 'failed'
                    entry['error'] = str(exc).split('\nCall log:')[0][:400]
                report['steps'].append(entry)
            page.wait_for_timeout(400)
            report['finalUrl'] = page.url
            report['title'] = page.title()[:300]
            try:
                report['text'] = page.locator('body').inner_text(timeout=3000)[:4000]
            except Exception:
                report['text'] = ''
            report['screenshot'] = page.screenshot(type='jpeg', quality=70, full_page=bool(full_page))
        finally:
            browser.close()
    return report
