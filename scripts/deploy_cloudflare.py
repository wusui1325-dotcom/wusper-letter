#!/usr/bin/env python3
"""Deploy Wusper Letter (Workers Static Assets + Durable Objects + Custom Domain)
directly via Cloudflare REST API using Python requests."""

import base64
import hashlib
import json
import mimetypes
import os
import sys
from pathlib import Path
import requests

UA = 'Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)'

ROOT = Path(__file__).resolve().parent.parent
PUBLIC_DIR = ROOT / 'public'
SRC_DIR = ROOT / 'src'

SCRIPT_NAME = 'wusper-letter'
HOSTNAME = 'letter.wusper.com'
ZONE_NAME = 'wusper.com'


def get_headers(token, extra=None):
    h = {'Authorization': f'Bearer {token}', 'User-Agent': UA}
    if extra:
        h.update(extra)
    return h


def asset_hash(raw_bytes: bytes, ext: str) -> str:
    """Cloudflare Workers Assets hash: first 32 hex chars of sha256(base64(bytes) + ext)."""
    b64 = base64.b64encode(raw_bytes).decode('ascii')
    return hashlib.sha256((b64 + ext).encode('utf-8')).hexdigest()[:32]


def upload_assets(account_id: str, token: str) -> str:
    manifest = {}
    hash_to_file = {}

    for path in sorted(PUBLIC_DIR.rglob('*')):
        if not path.is_file():
            continue
        rel = '/' + path.relative_to(PUBLIC_DIR).as_posix()
        raw = path.read_bytes()
        ext = path.suffix.lstrip('.').lower()
        h = asset_hash(raw, ext)
        manifest[rel] = {'hash': h, 'size': len(raw)}
        mime, _ = mimetypes.guess_type(str(path))
        if path.suffix == '.webp':
            mime = 'image/webp'
        elif path.suffix == '.js':
            mime = 'application/javascript; charset=utf-8'
        elif path.suffix == '.css':
            mime = 'text/css; charset=utf-8'
        elif path.suffix == '.html':
            mime = 'text/html; charset=utf-8'
        elif path.suffix == '.txt':
            mime = 'text/plain; charset=utf-8'
        hash_to_file[h] = (raw, mime or 'application/octet-stream', rel)

    print(f'[1/3] Starting asset upload session ({len(manifest)} files)...')
    url = f'https://api.cloudflare.com/client/v4/accounts/{account_id}/workers/scripts/{SCRIPT_NAME}/assets-upload-session'
    r = requests.post(url, headers=get_headers(token, {'Content-Type': 'application/json'}), json={'manifest': manifest}, timeout=30)
    data = r.json()
    if not data.get('success'):
        raise RuntimeError(f'Asset upload session failed ({r.status_code}): {data}')

    result = data['result']
    jwt = result['jwt']
    buckets = result.get('buckets') or []
    print(f'      Buckets to upload: {len(buckets)}')

    completion_jwt = jwt
    for idx, bucket in enumerate(buckets):
        form_files = []
        for h in bucket:
            raw, mime, rel = hash_to_file[h]
            b64_payload = base64.b64encode(raw).decode('ascii')
            form_files.append((h, (h, b64_payload, mime)))
        up_url = f'https://api.cloudflare.com/client/v4/accounts/{account_id}/workers/assets/upload?base64=true'
        ur = requests.post(up_url, headers=get_headers(jwt), files=form_files, timeout=60)
        udata = ur.json()
        if not udata.get('success'):
            raise RuntimeError(f'Bucket {idx} upload failed ({ur.status_code}): {udata}')
        if udata.get('result', {}).get('jwt'):
            completion_jwt = udata['result']['jwt']
        print(f'      Uploaded bucket {idx + 1}/{len(buckets)} ({len(bucket)} files)')

    return completion_jwt


def deploy_worker(account_id: str, token: str, assets_jwt: str):
    print('[2/3] Deploying Worker + Durable Objects + Static Assets...')
    # Check if script already exists (for migrations tag handling)
    check_url = f'https://api.cloudflare.com/client/v4/accounts/{account_id}/workers/scripts/{SCRIPT_NAME}'
    exists = requests.get(check_url, headers=get_headers(token), timeout=15).status_code == 200

    metadata = {
        'main_module': 'index.js',
        'compatibility_date': '2025-03-01',
        'assets': {
            'jwt': assets_jwt,
            'config': {
                'run_worker_first': ['/api/*', '/ws/*'],
            },
        },
        'bindings': [
            {'type': 'assets', 'name': 'ASSETS'},
            {'type': 'durable_object_namespace', 'name': 'GAME_ROOM', 'class_name': 'GameRoom'},
            {'type': 'durable_object_namespace', 'name': 'ROOM_DIRECTORY', 'class_name': 'RoomDirectory'},
        ],
    }
    if not exists:
        metadata['migrations'] = {
            'new_tag': 'v1',
            'new_sqlite_classes': ['GameRoom', 'RoomDirectory'],
        }

    files = [
        ('metadata', (None, json.dumps(metadata), 'application/json')),
    ]
    for path in sorted(SRC_DIR.glob('*.js')):
        files.append((path.name, (path.name, path.read_bytes(), 'application/javascript+module')))

    r = requests.put(check_url, headers=get_headers(token), files=files, timeout=90)
    data = r.json()
    if not data.get('success'):
        raise RuntimeError(f'Worker deploy failed ({r.status_code}): {data}')
    print(f'      Worker deployed: {SCRIPT_NAME} (etag: {data["result"].get("etag", "")[:12]})')


def bind_custom_domain(account_id: str, token: str):
    print(f'[3/3] Binding custom domain {HOSTNAME}...')
    zr = requests.get(
        f'https://api.cloudflare.com/client/v4/zones?name={ZONE_NAME}',
        headers=get_headers(token),
        timeout=15,
    ).json()
    zones = zr.get('result') or []
    if not zones:
        raise RuntimeError(f'Zone {ZONE_NAME} not found')
    zone_id = zones[0]['id']

    dr = requests.put(
        f'https://api.cloudflare.com/client/v4/accounts/{account_id}/workers/domains',
        headers=get_headers(token, {'Content-Type': 'application/json'}),
        json={
            'environment': 'production',
            'hostname': HOSTNAME,
            'service': SCRIPT_NAME,
            'zone_id': zone_id,
        },
        timeout=20,
    )
    ddata = dr.json()
    if not ddata.get('success'):
        raise RuntimeError(f'Domain bind failed ({dr.status_code}): {ddata}')
    print(f'      Custom domain active: https://{HOSTNAME}')




def purge_cache(token: str):
    print('[4/4] Purging Cloudflare cache for wusper.com...')
    zr = requests.get(
        f'https://api.cloudflare.com/client/v4/zones?name={ZONE_NAME}',
        headers=get_headers(token),
        timeout=15,
    ).json()
    zones = zr.get('result') or []
    if not zones:
        raise RuntimeError(f'Zone {ZONE_NAME} not found')
    zone_id = zones[0]['id']
    pr = requests.post(
        f'https://api.cloudflare.com/client/v4/zones/{zone_id}/purge_cache',
        headers=get_headers(token, {'Content-Type': 'application/json'}),
        json={'purge_everything': True},
        timeout=20,
    )
    pdata = pr.json()
    if not pdata.get('success'):
        raise RuntimeError(f'Cache purge failed ({pr.status_code}): {pdata}')
    print('      Cloudflare edge cache purged successfully!')

def main():
    token = os.environ.get('CLOUDFLARE_API_TOKEN', '').strip()
    account_id = os.environ.get('CLOUDFLARE_ACCOUNT_ID', '').strip()
    if not token or not account_id:
        print('Missing CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID', file=sys.stderr)
        sys.exit(1)

    jwt = upload_assets(account_id, token)
    deploy_worker(account_id, token, jwt)
    bind_custom_domain(account_id, token)
    purge_cache(token)
    print('Deployment complete!')


if __name__ == '__main__':
    main()
