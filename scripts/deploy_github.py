#!/usr/bin/env python3
"""Create and push the wusper-letter open-source repository to GitHub
using pure Python (GitHub REST + Git Data API, no git CLI required)."""

import base64
import os
import sys
from pathlib import Path
import requests

UA = 'Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)'

ROOT = Path(__file__).resolve().parent.parent
REPO_NAME = 'wusper-letter'
REPO_DESC = 'Wusper Letter — 64x64 English Word Search Sprint with real-time multiplayer on Cloudflare Workers & Durable Objects.'
HOMEPAGE = 'https://letter.wusper.com'

SKIP_DIRS = {'node_modules', '.wrangler', '.git', '__pycache__'}
SKIP_FILES = {'.env', '.dev.vars', '.DS_Store', 'package-lock.json'}


def gh_headers(pat: str):
    return {
        'Authorization': f'token {pat}',
        'Accept': 'application/vnd.github+json',
        'User-Agent': UA,
    }


def collect_files():
    items = []
    for path in sorted(ROOT.rglob('*')):
        if not path.is_file():
            continue
        rel = path.relative_to(ROOT)
        if any(part in SKIP_DIRS for part in rel.parts):
            continue
        if path.name in SKIP_FILES:
            continue
        items.append((rel.as_posix(), path))
    return items


def ensure_repo(owner: str, pat: str):
    h = gh_headers(pat)
    r = requests.get(f'https://api.github.com/repos/{owner}/{REPO_NAME}', headers=h, timeout=20)
    if r.status_code == 200:
        print(f'[1/4] Repository {owner}/{REPO_NAME} already exists.')
        return r.json()

    print(f'[1/4] Creating public open-source repository {owner}/{REPO_NAME}...')
    cr = requests.post(
        'https://api.github.com/user/repos',
        headers=h,
        json={
            'name': REPO_NAME,
            'description': REPO_DESC,
            'homepage': HOMEPAGE,
            'private': False,
            'has_issues': True,
            'has_wiki': False,
            'auto_init': True,
        },
        timeout=20,
    )
    if cr.status_code not in (200, 201):
        raise RuntimeError(f'Failed to create repo ({cr.status_code}): {cr.text}')
    return cr.json()


def push_all_files(owner: str, pat: str):
    h = gh_headers(pat)
    base_url = f'https://api.github.com/repos/{owner}/{REPO_NAME}'

    # Get current main branch HEAD commit & tree
    ref = requests.get(f'{base_url}/git/ref/heads/main', headers=h, timeout=20)
    if ref.status_code != 200:
        raise RuntimeError(f'Could not read heads/main ({ref.status_code}): {ref.text}')
    parent_sha = ref.json()['object']['sha']

    files = collect_files()
    print(f'[2/4] Uploading {len(files)} blobs via GitHub Git Data API...')
    tree_entries = []

    for idx, (rel_path, full_path) in enumerate(files, 1):
        raw = full_path.read_bytes()
        b64 = base64.b64encode(raw).decode('ascii')
        br = requests.post(
            f'{base_url}/git/blobs',
            headers=h,
            json={'content': b64, 'encoding': 'base64'},
            timeout=45,
        )
        if br.status_code not in (200, 201):
            raise RuntimeError(f'Blob upload failed for {rel_path} ({br.status_code}): {br.text}')
        blob_sha = br.json()['sha']
        mode = '100755' if rel_path.endswith('.py') else '100644'
        tree_entries.append({
            'path': rel_path,
            'mode': mode,
            'type': 'blob',
            'sha': blob_sha,
        })
        if idx % 8 == 0 or idx == len(files):
            print(f'      Uploaded {idx}/{len(files)} files')

    print('[3/4] Creating Git tree and commit...')
    tr = requests.post(
        f'{base_url}/git/trees',
        headers=h,
        json={'tree': tree_entries},
        timeout=30,
    )
    if tr.status_code not in (200, 201):
        raise RuntimeError(f'Create tree failed ({tr.status_code}): {tr.text}')
    tree_sha = tr.json()['sha']

    cm = requests.post(
        f'{base_url}/git/commits',
        headers=h,
        json={
            'message': 'Initial release: Wusper Letter 64x64 English Word Sprint with real-time multiplayer',
            'tree': tree_sha,
            'parents': [parent_sha],
        },
        timeout=30,
    )
    if cm.status_code not in (200, 201):
        raise RuntimeError(f'Create commit failed ({cm.status_code}): {cm.text}')
    commit_sha = cm.json()['sha']

    print('[4/4] Updating refs/heads/main...')
    up = requests.patch(
        f'{base_url}/git/refs/heads/main',
        headers=h,
        json={'sha': commit_sha, 'force': False},
        timeout=20,
    )
    if up.status_code not in (200, 201):
        raise RuntimeError(f'Update ref failed ({up.status_code}): {up.text}')

    # Set repository topics for discoverability
    requests.put(
        f'{base_url}/topics',
        headers=h,
        json={'names': ['word-search', 'cloudflare-workers', 'durable-objects', 'multiplayer-game', 'canvas', 'wusper']},
        timeout=15,
    )

    print(f'Pushed successfully! Commit: {commit_sha[:10]}')
    print(f'Repository URL: https://github.com/{owner}/{REPO_NAME}')


def main():
    pat = os.environ.get('GITHUB_PAT', '').strip()
    if not pat:
        print('Missing GITHUB_PAT environment variable.', file=sys.stderr)
        sys.exit(1)

    me = requests.get('https://api.github.com/user', headers=gh_headers(pat), timeout=15)
    if me.status_code != 200:
        raise RuntimeError(f'GitHub auth failed ({me.status_code})')
    owner = me.json()['login']

    ensure_repo(owner, pat)
    push_all_files(owner, pat)


if __name__ == '__main__':
    main()
