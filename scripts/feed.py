"""Collect public newsroom feeds and normalize them for SwiftPost."""
import html
import ipaddress
import json
import re
import socket
import subprocess
import sys
from datetime import datetime
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skills/skill-rss-aggregator/scripts'))
from rss_digest import parse_feed, _parse_date, _strip_html

SAAS_PODCAST_FEED = 'https://feeds.transistor.fm/the-saas-podcast-real-lessons-on-growing-profitable-saas'


def download(url):
    if url == 'http://www.geekpark.net/rss':
        url = 'https://www.geekpark.net/rss/'
    for _ in range(4):
        parts = urlsplit(url)
        port = 80 if url == 'http://www.geekpark.net/rss' else 443
        if (parts.scheme != 'https' and port != 80 or not parts.hostname or parts.username
                or parts.password or parts.port not in (None, port) or not re.fullmatch(r'[a-zA-Z0-9.-]+', parts.hostname)):
            raise ValueError('仅支持公开 HTTPS 订阅地址')
        addresses = socket.getaddrinfo(parts.hostname, port, socket.AF_INET)
        ips = [ipaddress.ip_address(record[4][0]) for record in addresses]
        public = next((ip for ip in ips if ip.is_global and not ip.is_multicast), None)
        # AIHOT is a fixed HTTPS source. Allow the local system's VPN mapping for this exact feed;
        # curl still validates the public hostname's TLS certificate, and redirects are rechecked.
        vpn_range = ipaddress.ip_network('198.18.0.0/15')
        if public is None and url == 'https://aihot.news/feed.xml':
            public = next((ip for ip in ips if ip in vpn_range), None)
        if public is None:
            raise ValueError('来源未解析到可访问的公网 IP')
        headers = ['--referer', 'https://news.qq.com/'] if parts.hostname == 'i.news.qq.com' else []
        compression = [] if parts.hostname in ('36kr.com', 'www.36kr.com') else ['--compressed']
        # The podcast publishes its full episode archive in a single feed.
        max_bytes = 8_000_000 if url == SAAS_PODCAST_FEED else 4_000_000
        result = subprocess.run([
            '/usr/bin/curl', '-q', '--noproxy', '*', '--globoff', '-sS', *compression,
            '--max-time', '8', '--max-filesize', str(max_bytes), '--user-agent', 'Mozilla/5.0 SwiftPost/1.0',
            '--resolve', f'{parts.hostname}:{port}:{public}', *headers,
            '-w', '\n%{http_code}\n%{redirect_url}', '--', url,
        ], capture_output=True)
        if result.returncode:
            raise ValueError(f'订阅下载失败，curl 错误码 {result.returncode}')
        raw, status, redirect = result.stdout.rsplit(b'\n', 2)
        if redirect and status.startswith(b'3'):
            url = redirect.decode()
            continue
        if not status.startswith(b'2'):
            raise ValueError(f'来源返回 HTTP {status.decode()}')
        if len(raw) > max_bytes or b'<!ENTITY' in raw.upper():
            raise ValueError('源过大或 XML 含实体声明')
        return raw.decode('utf-8-sig', 'replace'), url
    raise ValueError('重定向过多')


class FlashLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.items = []
        self.href = ''
        self.text = []

    def handle_starttag(self, tag, attrs):
        if tag == 'a':
            attrs = dict(attrs)
            self.href = attrs.get('href', '') if 'item-title' in attrs.get('class', '').split() else ''
            self.text = []

    def handle_data(self, data):
        if self.href:
            self.text.append(data)

    def handle_endtag(self, tag):
        if tag == 'a' and self.href:
            self.items.append(dict(title=''.join(self.text).strip(), link=self.href))
            self.href = ''


def collect(url):
    host = urlsplit(url).hostname
    if url == 'https://36kr.com/newsflashes':
        try:
            document, base = download(url)
            parser = FlashLinks()
            parser.feed(document)
            if parser.items:
                return '36氪', parser.items, base
        except (OSError, ValueError):
            pass
        try:
            document, base = download('https://www.36kr.com/newsflashes')
            parser = FlashLinks()
            parser.feed(document)
            if parser.items:
                return '36氪', parser.items, base
        except (OSError, ValueError):
            pass
        url = 'https://www.36kr.com/feed-newsflash'
    try:
        document, base = download(url)
    except (OSError, ValueError):
        if host != 'api-one.wallstcn.com':
            raise
        document, base = download(url.replace('api-one.wallstcn.com', 'api-one-wscn.awtmt.com', 1))
    if host == 'api-one.wallstcn.com':
        payload = json.loads(document)
        resources = [row['resource'] for row in payload['data']['items'] if row.get('resource')]
        return '华尔街见闻', [
            dict(title=row.get('title') or row.get('content_short'), link=row.get('uri'),
                 summary=row.get('content_short'), published=row.get('display_time'))
            for row in resources
        ], base
    if host == 'i.news.qq.com':
        data = json.loads(document)
        if not data.get('data'):
            raise ValueError(f"腾讯新闻接口返回错误码 {data.get('ret', '未知')}")
        return '腾讯新闻', [
            dict(title=row.get('title'), link=row.get('url') or row.get('link_info', {}).get('url'),
                 published=row.get('pub_time') or row.get('publish_time'))
            for tab in data['data']['tabs'] for row in tab.get('articleList', [])
        ], base
    name, items = parse_feed(re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', '', document))
    return name, items, base


def main(url):
    name, items, base = collect(url)
    rows = []
    for item in items[:80]:
        if not item.get('title') or not item.get('link'):
            continue
        link = urljoin(base, item['link'])
        if urlsplit(link).scheme not in ('http', 'https') or len(link) > 1500:
            continue
        published = item.get('published') or ''
        date = datetime.fromtimestamp(published) if isinstance(published, (int, float)) else _parse_date(published)
        rows.append(dict(title=html.unescape(_strip_html(item['title']))[:180], link=link,
                         summary=html.unescape(_strip_html(item.get('summary') or ''))[:400],
                         time=int(date.timestamp() * 1000) if date else 0))
    if not rows:
        raise ValueError('来源未返回可用条目')
    print(json.dumps(dict(name=name[:80], items=rows)))


if __name__ == '__main__':
    try:
        main(sys.argv[1])
    except socket.gaierror:
        sys.exit('DNS 无法解析来源域名')
    except (ValueError, OSError, KeyError, TypeError) as error:
        sys.exit(str(error)[:100])
