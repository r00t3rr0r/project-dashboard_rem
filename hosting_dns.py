"""Public DNS, RDAP and certificate-transparency information for monitored hosts."""

import http.client
import ipaddress
import json
import re
import socket
import ssl
import subprocess
from datetime import datetime, timedelta, timezone
from urllib.parse import quote, urlsplit

import hosting_monitor


REFRESH_HOURS = 24
RETRY_HOURS = 1
MAX_RESPONSE = 2 * 1024 * 1024
DNS_TYPES = ('A', 'AAAA', 'CNAME', 'MX', 'TXT', 'CAA')
NAME_RE = re.compile(r'^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$', re.I)


def valid_name(value):
    try:
        name = value.rstrip('.').encode('idna').decode('ascii').lower()
    except UnicodeError:
        return ''
    return name if NAME_RE.fullmatch(name) else ''


def fetch_json(url):
    """Fetch bounded HTTPS data without redirects or connections to private addresses."""
    parsed = urlsplit(url)
    if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password
            or parsed.port not in (None, 443) or parsed.fragment):
        raise ValueError('Ungültige HTTPS-Datenquelle.')
    addresses = socket.getaddrinfo(parsed.hostname, 443, type=socket.SOCK_STREAM)
    if not addresses or any(not hosting_monitor.is_public_address(item[4][0]) for item in addresses):
        raise ValueError('Datenquelle hat keine ausschließlich öffentlichen Adressen.')
    last_error = None
    for family, socktype, proto, _, address in addresses[:4]:
        sock = socket.socket(family, socktype, proto)
        try:
            sock.settimeout(8)
            sock.connect(address)
            sock = ssl.create_default_context().wrap_socket(sock, server_hostname=parsed.hostname)
            path = parsed.path or '/'
            if parsed.query:
                path += '?' + parsed.query
            request = ('GET ' + path + ' HTTP/1.1\r\nHost: ' + parsed.hostname
                       + '\r\nUser-Agent: ProjectDashboard-DNS/1.0\r\nAccept: application/json\r\nConnection: close\r\n\r\n')
            sock.sendall(request.encode('ascii'))
            response = http.client.HTTPResponse(sock)
            response.begin()
            if response.status != 200:
                raise ValueError('HTTP ' + str(response.status))
            body = response.read(MAX_RESPONSE + 1)
            if len(body) > MAX_RESPONSE:
                raise ValueError('Antwort überschreitet das Größenlimit.')
            return json.loads(body)
        except (OSError, ssl.SSLError, http.client.HTTPException) as exc:
            last_error = exc
        finally:
            sock.close()
    raise OSError('Datenquelle nicht erreichbar: ' + str(last_error))


def dns_query(name, record_type):
    try:
        proc = subprocess.run(
            ['dig', '+time=2', '+tries=1', '+noall', '+comments', '+answer', name, record_type],
            capture_output=True, text=True, timeout=5, check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ValueError('DNS-Abfrage fehlgeschlagen: ' + str(exc)) from exc
    status = re.search(r'\bstatus: ([A-Z]+)', proc.stdout)
    if proc.returncode or not status or status.group(1) not in ('NOERROR', 'NXDOMAIN'):
        raise ValueError('DNS-Abfrage fehlgeschlagen: ' + (status.group(1) if status else proc.stderr.strip()[:160] or 'keine Antwort'))
    records = []
    for line in proc.stdout.splitlines():
        if not line or line.startswith(';'):
            continue
        parts = line.split(None, 4)
        if len(parts) == 5 and parts[3].upper() == record_type:
            records.append(parts[4][:1000])
    return list(dict.fromkeys(records))[:32]


def provider_for(nameservers):
    providers = {
        'cloudflare.com': 'Cloudflare', 'awsdns.com': 'Amazon Route 53',
        'awsdns.net': 'Amazon Route 53', 'awsdns.org': 'Amazon Route 53',
        'awsdns.co.uk': 'Amazon Route 53', 'googledomains.com': 'Google Domains',
        'google.com': 'Google Cloud DNS', 'azure-dns.com': 'Microsoft Azure DNS',
        'azure-dns.net': 'Microsoft Azure DNS', 'azure-dns.org': 'Microsoft Azure DNS',
        'azure-dns.info': 'Microsoft Azure DNS', 'domaincontrol.com': 'GoDaddy',
    }
    matches = set()
    for name in nameservers:
        name = name.rstrip('.').lower()
        matches.update(provider for suffix, provider in providers.items()
                       if name == suffix or name.endswith('.' + suffix))
    return ', '.join(sorted(matches))


def registration(host):
    bootstrap = fetch_json('https://data.iana.org/rdap/dns.json')
    if not isinstance(bootstrap, dict) or not isinstance(bootstrap.get('services'), list):
        raise ValueError('Ungültige IANA-RDAP-Zuordnung.')
    suffix = host.rsplit('.', 1)[-1]
    services = bootstrap['services']
    urls = next((entry[1] for entry in services if isinstance(entry, list) and len(entry) == 2
                 and isinstance(entry[0], list) and isinstance(entry[1], list) and suffix in entry[0]), [])
    if not urls:
        raise ValueError('Keine RDAP-Registrierungsstelle für diese Endung bekannt.')
    base = next((url for url in urls if isinstance(url, str) and url.startswith('https://')), '')
    if not base:
        raise ValueError('Keine HTTPS-RDAP-Registrierungsstelle verfügbar.')
    labels = host.split('.')
    last_error = None
    for index in range(min(len(labels) - 1, 8)):
        candidate = '.'.join(labels[index:])
        try:
            data = fetch_json(base.rstrip('/') + '/domain/' + quote(candidate, safe=''))
        except ValueError as exc:
            if str(exc) == 'HTTP 404':
                last_error = exc
                continue
            raise
        if not isinstance(data, dict) or not isinstance(data.get('ldhName'), str):
            raise ValueError('Ungültige RDAP-Antwort.')
        domain = valid_name(data.get('ldhName', ''))
        if not domain or not (host == domain or host.endswith('.' + domain)):
            raise ValueError('RDAP-Antwort enthält eine abweichende Domain.')
        registrar = ''
        for entity in data.get('entities', []):
            if not isinstance(entity, dict):
                raise ValueError('Ungültige RDAP-Registrar-Angaben.')
            if 'registrar' not in entity.get('roles', []):
                continue
            vcard = entity.get('vcardArray', [])
            if isinstance(vcard, list) and len(vcard) > 1 and isinstance(vcard[1], list):
                registrar = next((str(field[3]) for field in vcard[1]
                                  if isinstance(field, list) and len(field) > 3 and field[0] == 'fn'), '')
            if registrar:
                break
        events = {}
        for event in data.get('events', []):
            if not isinstance(event, dict):
                raise ValueError('Ungültige RDAP-Ereignisse.')
            if event.get('eventAction') in ('registration', 'expiration', 'last changed'):
                events[event['eventAction']] = str(event.get('eventDate', ''))[:80]
        return {'domain': domain, 'registrar': registrar[:300], 'events': events,
                'status': [str(item)[:100] for item in data.get('status', [])[:20]], 'source': base}
    raise ValueError('Keine RDAP-Registrierung gefunden.' if last_error else 'Ungültiger Domainname.')


def certificate_names(domain):
    url = 'https://crt.sh/?q=' + quote('%.' + domain, safe='') + '&output=json'
    data = fetch_json(url)
    if not isinstance(data, list):
        raise ValueError('Ungültige Zertifikatstransparenz-Antwort.')
    names = set()
    for item in data:
        if not isinstance(item, dict):
            raise ValueError('Ungültiger Zertifikatstransparenz-Eintrag.')
        for raw in str(item.get('name_value', '')).splitlines():
            wildcard = raw.startswith('*.')
            name = valid_name(raw[2:] if wildcard else raw)
            if name and (name.endswith('.' + domain) or (wildcard and name == domain)):
                names.add(('*.' if wildcard else '') + name)
    return sorted(names)[:100]


def collect(host, addresses):
    result = {'host': host, 'records': {}, 'nameservers': [], 'reverse': {},
              'registration': {}, 'subdomains': [], 'errors': []}
    try:
        ipaddress.ip_address(host)
        result['errors'].append('Für eine IP-Adresse sind Domain-Registrierung und Subdomains nicht verfügbar.')
        domain_host = False
    except ValueError:
        domain_host = bool(valid_name(host))
        if not domain_host:
            result['errors'].append('Ungültiger DNS-Hostname.')
    if domain_host:
        host = valid_name(host)
        for record_type in DNS_TYPES:
            try:
                values = dns_query(host, record_type)
                if values:
                    result['records'][record_type] = values
            except ValueError as exc:
                result['errors'].append(record_type + ': ' + str(exc))
        labels = host.split('.')
        for index in range(min(len(labels) - 1, 8)):
            zone = '.'.join(labels[index:])
            try:
                if dns_query(zone, 'SOA'):
                    result['zone'] = zone
                    result['nameservers'] = dns_query(zone, 'NS')
                    break
            except ValueError as exc:
                result['errors'].append('Nameserver: ' + str(exc))
                break
        if not result.get('zone') and not any(error.startswith('Nameserver:') for error in result['errors']):
            result['errors'].append('Nameserver: Keine zuständige DNS-Zone gefunden.')
        result['dnsProvider'] = provider_for(result['nameservers'])
        try:
            result['registration'] = registration(host)
        except (ValueError, OSError, json.JSONDecodeError, TypeError, KeyError) as exc:
            result['errors'].append('RDAP: ' + str(exc)[:200])
        domain = result['registration'].get('domain')
        if domain:
            try:
                result['subdomains'] = certificate_names(domain)
            except (ValueError, OSError, json.JSONDecodeError, TypeError, KeyError) as exc:
                result['errors'].append('Zertifikatstransparenz: ' + str(exc)[:200])
        else:
            result['errors'].append('Subdomains: Registrierungsdomain nicht verfügbar.')
        domain = result['registration'].get('domain') or result.get('zone')
        if domain:
            known = {host} if host.endswith('.' + domain) else set()
            for value in result['nameservers'] + result['records'].get('MX', []) + result['records'].get('CNAME', []):
                name = valid_name(value.split()[-1])
                if name.endswith('.' + domain):
                    known.add(name)
            result['dnsNames'] = sorted(known)[:100]
    for address in addresses[:4]:
        try:
            ip = ipaddress.ip_address(address)
            if hosting_monitor.is_public_address(address):
                values = dns_query(ip.reverse_pointer, 'PTR')
                if values:
                    result['reverse'][address] = values
        except ValueError as exc:
            result['errors'].append('Reverse-DNS ' + str(address) + ': ' + str(exc))
    return result


def init_table(connection):
    connection.execute('CREATE TABLE IF NOT EXISTS hosting_dns_info ('
                       'project_id TEXT PRIMARY KEY, url TEXT NOT NULL, host TEXT NOT NULL, '
                       'checked_at TEXT NOT NULL, result TEXT NOT NULL)')
    connection.commit()


def read_info(connection):
    init_table(connection)
    rows = connection.execute('SELECT project_id, url, checked_at, result FROM hosting_dns_info').fetchall()
    info = {}
    for project_id, url, checked_at, result in rows:
        item = json.loads(result)
        item.update(url=url, checkedAt=checked_at)
        info[project_id] = item
    return info


def run_discovery(open_connection, now):
    connection = open_connection()
    try:
        init_table(connection)
        projects = hosting_monitor.get_projects(connection)
        checks = hosting_monitor.read_checks(connection)
        previous = read_info(connection)
    finally:
        connection.close()
    for project in projects:
        if not isinstance(project, dict) or not isinstance(project.get('hosting'), dict):
            continue
        project_id = str(project.get('id') or '')
        url = project['hosting'].get('url')
        check = next((item for item in checks.get(project_id, []) if item.get('url') == url), None)
        dns = check.get('dns') if check else None
        if not project_id or not isinstance(url, str) or not isinstance(dns, dict) or not dns.get('host'):
            continue
        host = dns['host']
        old = previous.get(project_id, {})
        try:
            age = datetime.now(timezone.utc) - datetime.fromisoformat(old.get('checkedAt', '').replace('Z', '+00:00'))
        except (ValueError, TypeError):
            age = timedelta.max
        interval = RETRY_HOURS if old.get('errors') else REFRESH_HOURS
        if old.get('url') == url and old.get('host') == host and age < timedelta(hours=interval):
            continue
        result = collect(host, dns.get('addresses') or [])
        checked_at = now()
        result['sourceCheckedAt'] = {}
        for key in ('registration', 'subdomains'):
            if result.get(key):
                result['sourceCheckedAt'][key] = checked_at
        if old.get('url') == url and old.get('host') == host:
            for key, prefixes, label in (
                ('registration', ('RDAP:',), 'Registrierungsdaten'),
                ('subdomains', ('Zertifikatstransparenz:', 'Subdomains:'), 'Zertifikatsnamen'),
            ):
                if (key == 'subdomains' and result.get('registration') and old.get('registration')
                        and result['registration'].get('domain') != old['registration'].get('domain')):
                    continue
                if not result.get(key) and old.get(key) and any(error.startswith(prefixes) for error in result['errors']):
                    result[key] = old[key]
                    old_time = old.get('sourceCheckedAt', {}).get(key, old['checkedAt'])
                    result['sourceCheckedAt'][key] = old_time
                    result['errors'].append(label + ' stammen von einer vorherigen Abfrage (' + old_time + ').')
        connection = open_connection()
        try:
            current = next((item for item in hosting_monitor.get_projects(connection)
                            if isinstance(item, dict) and str(item.get('id') or '') == project_id), None)
            if not current or not isinstance(current.get('hosting'), dict) or current['hosting'].get('url') != url:
                continue
            connection.execute('INSERT OR REPLACE INTO hosting_dns_info(project_id, url, host, checked_at, result) '
                               'VALUES (?, ?, ?, ?, ?)', (project_id, url, host, checked_at, json.dumps(result)))
            connection.commit()
        finally:
            connection.close()
