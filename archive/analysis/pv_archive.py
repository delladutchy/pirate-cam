#!/usr/bin/env python3
"""Pirate View historical archive — local analysis with DuckDB (runs on your Mac; nothing here is deployed).

  pip install -r archive/analysis/requirements.txt          # duckdb, boto3

  # 1. incremental, checksum-verified copy of the bucket on your Mac. Read-only R2 token from the environment only:
  export R2_ACCOUNT_ID=…  R2_ACCESS_KEY_ID=…  R2_SECRET_ACCESS_KEY=…     (typed with `read -s`, never saved)
  python3 archive/analysis/pv_archive.py sync     ~/PirateViewArchive       # new objects only; sha256/MD5 checked
  python3 archive/analysis/pv_archive.py check    ~/PirateViewArchive       # re-hash every local file (exit 2 on damage)
  python3 archive/analysis/pv_archive.py backup   ~/PirateViewArchive /Volumes/<drive>/PirateViewArchive
  python3 archive/analysis/pv_archive.py restore  ~/PirateViewArchive --bucket <new bucket>   # temporary write token R2W_*
  python3 archive/analysis/pv_archive.py compare  ~/PirateViewArchive <other copy>
  python3 archive/analysis/pv_archive.py reconcile ~/PirateViewArchive      # rebuild the Worker's storage ledger
  # 2. turn the hourly bundles into Parquet tables (de-duplicated, corrections applied)
  python3 archive/analysis/pv_archive.py build    ~/PirateViewArchive
  # 3. questions
  python3 archive/analysis/pv_archive.py health   ~/PirateViewArchive      # gaps, failures, measured growth
  python3 archive/analysis/pv_archive.py verify   ~/PirateViewArchive      # forecast vs measured, by lead time
  python3 archive/analysis/pv_archive.py similar  ~/PirateViewArchive --spot bethany --at 2026-12-03T15
  python3 archive/analysis/pv_archive.py seasonal ~/PirateViewArchive
  python3 archive/analysis/pv_archive.py journal  ~/PirateViewArchive      # your sessions vs what was forecast
  python3 archive/analysis/pv_archive.py sql      ~/PirateViewArchive "select …"   # ad-hoc DuckDB

Every number printed is descriptive evidence. Nothing here changes production scoring.
"""
import argparse, gzip, hashlib, json, math, os, sys
from pathlib import Path

JSON_MODE = False
ALLOWANCE = 10e9                      # R2 free tier, Standard storage (GB-month)
THRESHOLDS = [(0.70, 'warn70'), (0.85, 'warn85'), (0.95, 'critical95')]
BUCKET = os.environ.get('R2_BUCKET', 'pirate-view-archive')
# the CO-OPS station each spot's observed wind comes from (js/config/spots.js `sources.obs`)
OBS_STATION = {'dewey': '8557380', 'bethany': '8570283', 'southside': '8557380', 'northside': '8557380', 'conquest': '8557380'}
BUOY = '44084'
KT_TO_MPH, M_TO_FT = 1.15078, 3.28084
LEAD_BINS = [(0, 1), (1, 3), (3, 6), (6, 12), (12, 24), (24, 48), (48, 96), (96, 168)]


def duck():
    import duckdb
    con = duckdb.connect()
    con.execute("SET TimeZone='UTC'")
    return con


# ── backups: sync (incremental, verified), check, second copy, restore, ledger reconcile ─────────────
# Local layout: <archive>/<object key> (same keys as the bucket) + <archive>/manifest.json with, per key:
# size, sha256 (of the bytes on disk), md5, the bucket's ETag and, for hourly bundles, the sha256 R2 verified on upload.
MANIFEST = 'manifest.json'


def s3_client(prefix='R2'):
    import boto3
    acct, kid, sec = (os.environ.get(k) for k in (f'{prefix}_ACCOUNT_ID', f'{prefix}_ACCESS_KEY_ID', f'{prefix}_SECRET_ACCESS_KEY'))
    if not (acct and kid and sec):
        sys.exit(f'set {prefix}_ACCOUNT_ID, {prefix}_ACCESS_KEY_ID and {prefix}_SECRET_ACCESS_KEY in the environment (typed with read -s, never saved)')
    return boto3.client('s3', endpoint_url=f'https://{acct}.r2.cloudflarestorage.com', aws_access_key_id=kid,
                        aws_secret_access_key=sec, region_name='auto')


def digests(path):
    sha, md5 = hashlib.sha256(), hashlib.md5()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''): sha.update(chunk); md5.update(chunk)
    return sha.hexdigest(), md5.hexdigest()


def load_manifest(root):
    p = root / MANIFEST
    return json.loads(p.read_text()) if p.exists() else {}


def save_manifest(root, m):
    tmp = root / (MANIFEST + '.part'); tmp.write_text(json.dumps(m, indent=0, sort_keys=True)); tmp.replace(root / MANIFEST)


def bundle_ok(path):
    """A bundle must decompress completely and start with its header line."""
    try:
        with gzip.open(path, 'rt') as f:
            first = json.loads(f.readline())
            for _ in f: pass
        return first.get('table') == '_header'
    except Exception:
        return False


def cmd_sync(a, s3=None, bucket=None):
    s3 = s3 or s3_client(); bucket = bucket or BUCKET
    root = Path(a.archive).expanduser(); root.mkdir(parents=True, exist_ok=True)
    man = load_manifest(root); listed = {}; new = failed = 0; problems = []
    if getattr(a, 'repair', False):   # re-fetch local files that no longer match their checksum (the damaged copy is kept aside)
        for key, info in list(man.items()):
            p = root / key
            if p.exists() and digests(p)[0] != info['sha256']:
                p.replace(p.with_name(p.name + '.corrupt')); del man[key]; problems.append(f'repairing {key}')
    for page in s3.get_paginator('list_objects_v2').paginate(Bucket=bucket):
        for o in page.get('Contents', []):
            listed[o['Key']] = {'size': o['Size'], 'etag': o['ETag'].strip('"')}
    for key, info in sorted(listed.items()):
        mutable = key.startswith('status/')
        have = man.get(key)
        if have and not mutable and have['size'] == info['size'] and have.get('etag') == info['etag'] and (root / key).exists():
            continue
        dest = root / key; dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(dest.name + '.part')
        s3.download_file(bucket, key, str(tmp))
        sha, md5 = digests(tmp)
        expect_sha = s3.head_object(Bucket=bucket, Key=key).get('Metadata', {}).get('sha256') if key.endswith('.ndjson.gz') else None
        bad = bool(expect_sha and expect_sha != sha) or (key.endswith('.ndjson.gz') and not bundle_ok(tmp)) or tmp.stat().st_size != info['size']
        if not bad and not expect_sha and info['etag'] != md5:
            # no stored sha256 and the ETag is not a plain MD5: accept only if a second, independent download is identical
            tmp2 = dest.with_name(dest.name + '.part2'); s3.download_file(bucket, key, str(tmp2))
            bad = digests(tmp2)[0] != sha; tmp2.unlink()
        if bad:
            failed += 1; problems.append(key); tmp.unlink(); continue
        if dest.exists() and not mutable and man.get(key, {}).get('sha256') not in (None, sha):
            # an archived object changed in the bucket: keep BOTH, never overwrite the local copy
            dest = dest.with_name(dest.name + f'.changed-{sha[:12]}'); problems.append(f'{key} changed in bucket → kept as {dest.name}')
        tmp.replace(dest)
        man[key if dest.name == Path(key).name else str(dest.relative_to(root))] = {'size': info['size'], 'sha256': sha, 'md5': md5, 'etag': info['etag'],
                    'r2sha256': expect_sha, 'downloaded': __import__('datetime').datetime.utcnow().isoformat() + 'Z'}
        new += 0 if mutable else 1
    gone = sorted(k for k in man if not k.startswith('status/') and '.changed-' not in k and k not in listed)
    save_manifest(root, man)
    usage = json.loads((root / 'status/usage.json').read_text()) if (root / 'status/usage.json').exists() else {}
    v1 = sum(i['size'] for k, i in listed.items() if k.startswith('v1/')); total = sum(i['size'] for i in listed.values())
    emit('sync', {'objectsInBucket': len(listed), 'downloadedNew': new, 'checksumFailures': failed, 'problems': problems[:20],
                  'missingFromBucketButKeptLocally': gone[:20], 'bucketBytes': total, 'archiveBytes': v1,
                  'ledgerBytes': usage.get('bytes'), 'ledgerDrift': (v1 - usage['bytes']) if 'bytes' in usage else None,
                  'pctOfFree': round(total / ALLOWANCE * 100, 3), 'level': level(total)})
    if 'bytes' in usage and v1 > usage['bytes'] * 1.02 + 1e6:
        print('! the bucket holds more than the Worker ledger counts — run `reconcile` and upload the corrected ledger', file=sys.stderr)


def cmd_check(a):
    """Re-verify every local file against the manifest (sha256), and every bundle's gzip/header integrity."""
    root = Path(a.archive).expanduser(); man = load_manifest(root)
    ok = bad = missing = 0; issues = []
    for key, info in sorted(man.items()):
        p = root / key
        if not p.exists(): missing += 1; issues.append(f'missing {key}'); continue
        sha, _ = digests(p)
        if sha != info['sha256'] or (info.get('r2sha256') and info['r2sha256'] != sha) or (key.endswith('.ndjson.gz') and not bundle_ok(p)):
            bad += 1; issues.append(f'corrupt {key}'); continue
        ok += 1
    untracked = [str(p.relative_to(root)) for p in (root / 'v1').glob('**/*') if p.is_file() and str(p.relative_to(root)) not in man] if (root / 'v1').exists() else []
    emit('check', {'verified': ok, 'corrupt': bad, 'missing': missing, 'untracked': untracked[:20], 'issues': issues[:40], 'healthy': bad == 0 and missing == 0})
    return bad == 0 and missing == 0


def cmd_backup(a):
    """Incremental second copy (e.g. an external drive): copies new/changed files, verifies each copy, never deletes."""
    import shutil
    src = Path(a.archive).expanduser(); dst = Path(a.dest).expanduser(); dst.mkdir(parents=True, exist_ok=True)
    man = load_manifest(src); dman = load_manifest(dst); copied = skipped = 0; failed = []
    for key, info in sorted(man.items()):
        if dman.get(key, {}).get('sha256') == info['sha256'] and (dst / key).exists(): skipped += 1; continue
        if key in dman and not key.startswith('status/') and dman[key]['sha256'] != info['sha256']:
            failed.append(f'{key}: differs from the existing backup copy — not overwritten'); continue
        (dst / key).parent.mkdir(parents=True, exist_ok=True)
        tmp = dst / (key + '.part'); shutil.copyfile(src / key, tmp)
        if digests(tmp)[0] != info['sha256']: tmp.unlink(); failed.append(f'{key}: copy did not verify'); continue
        tmp.replace(dst / key); dman[key] = info; copied += 1
    save_manifest(dst, dman)
    emit('backup', {'copied': copied, 'alreadyBackedUp': skipped, 'failed': failed[:20], 'dest': str(dst)})


def cmd_restore(a, s3=None):
    """Upload a verified local copy into a NEW (or empty) bucket. Needs a temporary write token (R2W_* variables)."""
    if not cmd_check(a): sys.exit('local copy failed verification — not restoring')
    s3 = s3 or s3_client('R2W'); root = Path(a.archive).expanduser(); man = load_manifest(root)
    existing = set()
    for page in s3.get_paginator('list_objects_v2').paginate(Bucket=a.bucket):
        existing |= {o['Key'] for o in page.get('Contents', [])}
    up = skip = 0; bad = []
    for key, info in sorted(man.items()):
        if not key.startswith('v1/') or '.changed-' in key: continue
        if key in existing: skip += 1; continue
        extra = {'ContentType': 'application/gzip' if key.endswith('.gz') else 'application/json'}
        if info.get('r2sha256'): extra['Metadata'] = {'sha256': info['r2sha256']}
        s3.upload_file(str(root / key), a.bucket, key, ExtraArgs=extra)
        h = s3.head_object(Bucket=a.bucket, Key=key)
        if h['ContentLength'] != info['size'] or h['ETag'].strip('"') not in (info['md5'], info.get('etag')): bad.append(key)
        else: up += 1
    emit('restore', {'bucket': a.bucket, 'uploaded': up, 'alreadyPresent': skip, 'verifyFailures': bad[:20],
                     'next': 'sync the restored bucket into an empty folder, then `compare` the two folders'})


def cmd_compare(a):
    m1, m2 = load_manifest(Path(a.archive).expanduser()), load_manifest(Path(a.other).expanduser())
    keep = lambda k: k.startswith('v1/') and '.changed-' not in k     # side copies of changed objects are local evidence, not archive content
    k1 = {k: v['sha256'] for k, v in m1.items() if keep(k)}; k2 = {k: v['sha256'] for k, v in m2.items() if keep(k)}
    diff = sorted(k for k in k1.keys() & k2.keys() if k1[k] != k2[k])
    emit('compare', {'identical': not diff and k1.keys() == k2.keys(), 'onlyInFirst': sorted(k1.keys() - k2.keys())[:20],
                     'onlyInSecond': sorted(k2.keys() - k1.keys())[:20], 'different': diff[:20], 'objects': len(k1)})


def cmd_reconcile(a):
    """Rebuild the Worker's storage ledger from the real bucket listing (after a lost/corrupt ledger or drift)."""
    root = Path(a.archive).expanduser(); man = load_manifest(root)
    hourly = {k: v for k, v in man.items() if k.startswith('v1/') and '.changed-' not in k}
    old = json.loads((root / 'status/usage.json').read_text()) if (root / 'status/usage.json').exists() else {}
    months = old.get('months', {})
    for k, v in hourly.items():
        if k.startswith('v1/hourly/'):
            mo = k.split('/')[2] + '-' + k.split('/')[3]
            months.setdefault(mo, {'bytes': 0, 'classA': 0, 'classB': 0, 'collectorCpuMs': 0, 'collectorWallMs': 0, 'runs': 0})
    by = {}
    for k, v in hourly.items():
        if k.startswith('v1/hourly/'): mo = k.split('/')[2] + '-' + k.split('/')[3]; by[mo] = by.get(mo, 0) + v['size']
    for mo, b in by.items(): months[mo]['bytes'] = max(months[mo].get('bytes', 0), b)
    ledger = {**old, 'bytes': sum(v['size'] for v in hourly.values()), 'objects': sum(1 for k in hourly if k.startswith('v1/hourly/')),
              'months': months, 'reconciledAt': __import__('datetime').datetime.utcnow().isoformat() + 'Z', 'reconciledFrom': 'bucket listing (pv_archive.py sync)'}
    out = root / 'ledger-reconciled.json'; out.write_text(json.dumps(ledger))
    emit('reconcile', {'ledgerBytes': ledger['bytes'], 'objects': ledger['objects'], 'file': str(out),
                       'upload': f'npx wrangler r2 object put {BUCKET}/status/usage.json --file "{out}" --content-type application/json --remote'})


def level(b):
    lv = 'ok'
    for f, name in THRESHOLDS:
        if b >= f * ALLOWANCE: lv = name
    return lv


# ── build: bundles → Parquet ──────────────────────────────────────────────────────────────────────
TABLE_KEYS = {  # natural keys for de-duplication (first archived copy wins)
    'buoy_spectra': ['station', 't'], 'buoy_bulk': ['station', 't'], 'buoy_raw': ['station', 'file', 't'],
    'coops_obs': ['station', 'product', 't'], 'nwps_runs': ['run'], 'nws_grid': ['grid_id', 'update_time'],
    'tide_predictions': ['station', 'day'], 'forecasts': ['spot_id', 'issued_at'], 'collections': ['id'],
    'inputs': ['issued_at', 'url'],
}


def corrections(root):
    out = []
    for p in sorted((root / 'v1' / 'corrections').glob('**/*.json')) if (root / 'v1' / 'corrections').exists() else []:
        try: out.append(json.loads(p.read_text()))
        except Exception as e: print(f'! unreadable correction {p}: {e}')
    return out


def cmd_build(a):
    root = Path(a.archive).expanduser(); out = root / 'parquet'; out.mkdir(parents=True, exist_ok=True)
    glob = str(root / 'v1' / 'hourly' / '**' / '*.ndjson.gz')
    con = duck()
    con.execute(f"""CREATE TABLE raw AS SELECT "table" AS tbl, "row" AS r, filename AS src
        FROM read_json('{glob}', format='newline_delimited', columns={{'table':'VARCHAR','row':'JSON'}}, filename=true)""")
    fixes = corrections(root)
    excluded_hours = [c['hour'] for c in fixes if c.get('action') == 'exclude-bundle']
    if excluded_hours:
        con.execute("DELETE FROM raw WHERE regexp_extract(src, '(\\d{4}-\\d\\d-\\d\\dT\\d\\d)\\.ndjson\\.gz$', 1) IN (SELECT unnest(?))", [excluded_hours])
    counts = {}
    for tbl, keys in TABLE_KEYS.items():
        part = ', '.join(f"r->>'{k}'" for k in keys)
        con.execute(f"""CREATE OR REPLACE TABLE t_{tbl} AS SELECT r, src FROM raw WHERE tbl = '{tbl}'
            QUALIFY row_number() OVER (PARTITION BY {part} ORDER BY src) = 1""")
        for c in fixes:
            if c.get('action') == 'exclude-row' and c.get('table') == tbl:
                cond = ' AND '.join(f"r->>'{k}' = ?" for k in c['match'])
                con.execute(f'DELETE FROM t_{tbl} WHERE {cond}', list(map(str, c['match'].values())))
        counts[tbl] = con.execute(f'SELECT count(*) FROM t_{tbl}').fetchone()[0]
    # forecasts, one row per spot × issue hour × valid hour; columns located by name (archive versions may add columns)
    rows = []
    for (cols_json,) in con.execute("SELECT DISTINCT json_extract(json(r->>'hours'), '$.columns')::VARCHAR FROM t_forecasts").fetchall():
        cols = json.loads(cols_json)
        sel = []
        for i, c in enumerate(cols):
            if c == 't': continue
            sel.append(f"x->>'$[{i}]' AS \"{c}\"")
        # project the few per-forecast fields BEFORE unnesting: carrying the whole forecast JSON into every
        # one of its ~160 rows used ~2 GB for 5 archived hours (2026-12-01); now memory scales with the rows
        rows.append(f"""SELECT spot_id, issued_at, (x->>'$[0]')::TIMESTAMPTZ AS t, versions, v_waves, v_skim, v_sports, v_config,
                {', '.join(sel)}
            , (i = 0) AS is_now
            FROM (SELECT spot_id, issued_at, versions, v_waves, v_skim, v_sports, v_config, unnest(range(len(L))) AS i, unnest(L) AS x FROM (
                  SELECT r->>'spot_id' AS spot_id, (r->>'issued_at')::TIMESTAMPTZ AS issued_at, r->'versions' AS versions, r->>'$.versions.waves' AS v_waves,
                         r->>'$.versions.skim' AS v_skim, r->>'$.versions.sports' AS v_sports, r->>'$.versions.config' AS v_config,
                         json_extract(json(r->>'hours'), '$.rows[*]') AS L FROM t_forecasts
                  WHERE json_extract(json(r->>'hours'), '$.columns')::VARCHAR = '{cols_json.replace("'", "''")}'))""")
    if rows:
        con.execute('CREATE TABLE fh AS ' + ' UNION ALL BY NAME '.join(rows))
        num = [c for (c, t) in con.execute("SELECT column_name, data_type FROM information_schema.columns WHERE table_name='fh'").fetchall()
               if c not in ('spot_id', 'issued_at', 't', 'is_now', 'versions', 'v_waves', 'v_skim', 'v_sports', 'v_config', 'skimLabel', 'best', 'conf', 'confEnv',
                            'confRiding', 'access', 'approachKind', 'teSource', 'waveMode', 'waveSource', 'nwpsRun', 'windSource', 'reachTier',
                            'energyModel', 'tideRising', 'daylight', 'skimmable', 'waveStale', 'surfCloseoutObserved', 'bodyCloseoutObserved')]
        casts = ', '.join(f'TRY_CAST("{c}" AS DOUBLE) AS "{c}"' for c in num)
        con.execute(f"""COPY (SELECT * EXCLUDE ({', '.join(f'"{c}"' for c in num)}), {casts},
                 round(epoch(t - issued_at) / 3600, 2) AS lead_h, 'issued' AS snapshot FROM fh) TO '{out / 'forecast_hours.parquet'}' (FORMAT parquet)""")
        counts['forecast_hours'] = con.execute('SELECT count(*) FROM fh').fetchone()[0]
    # measurements, typed
    con.execute(f"""COPY (SELECT r->>'station' AS station, (r->>'t')::TIMESTAMPTZ AS t,
        TRY_CAST(r->>'$.row.WVHT' AS DOUBLE) AS wvht_m, TRY_CAST(r->>'$.row.DPD' AS DOUBLE) AS dpd_s, TRY_CAST(r->>'$.row.APD' AS DOUBLE) AS apd_s,
        TRY_CAST(r->>'$.row.MWD' AS DOUBLE) AS mwd_deg, TRY_CAST(r->>'$.row.WSPD' AS DOUBLE) AS wspd_ms, TRY_CAST(r->>'$.row.WDIR' AS DOUBLE) AS wdir_deg,
        TRY_CAST(r->>'$.row.WTMP' AS DOUBLE) AS wtmp_c, r->>'line' AS line,
        coalesce(TRY_CAST(r->>'recovered' AS BOOLEAN), false) AS recovered, TRY_CAST(r->>'lag_h' AS DOUBLE) AS lag_h, (r->>'retrieved_at')::TIMESTAMPTZ AS retrieved_at FROM t_buoy_bulk) TO '{out / 'buoy_bulk.parquet'}' (FORMAT parquet)""")
    con.execute(f"""COPY (SELECT r->>'station' AS station, r->>'product' AS product, (r->>'t')::TIMESTAMPTZ AS t,
        TRY_CAST(r->>'$.value.s' AS DOUBLE) AS speed_kt, TRY_CAST(r->>'$.value.d' AS DOUBLE) AS dir_deg, TRY_CAST(r->>'$.value.g' AS DOUBLE) AS gust_kt,
        TRY_CAST(r->>'$.value.v' AS DOUBLE) AS value, r->>'$.value.f' AS flags, r->>'$.value.q' AS quality,
        coalesce(TRY_CAST(r->>'recovered' AS BOOLEAN), false) AS recovered, TRY_CAST(r->>'lag_h' AS DOUBLE) AS lag_h, (r->>'retrieved_at')::TIMESTAMPTZ AS retrieved_at FROM t_coops_obs) TO '{out / 'coops_obs.parquet'}' (FORMAT parquet)""")
    con.execute(f"""COPY (SELECT r->>'station' AS station, (r->>'t')::TIMESTAMPTZ AS t, TRY_CAST(r->>'sep_freq' AS DOUBLE) AS sep_freq,
        r->>'bands' AS bands_json, r->'partitions' AS partitions, r->>'method' AS method, r->>'sha256' AS sha256,
        coalesce(TRY_CAST(r->>'recovered' AS BOOLEAN), false) AS recovered, TRY_CAST(r->>'lag_h' AS DOUBLE) AS lag_h FROM t_buoy_spectra) TO '{out / 'buoy_spectra.parquet'}' (FORMAT parquet)""")
    con.execute(f"""COPY (SELECT r->>'station' AS station, r->>'file' AS file, (r->>'t')::TIMESTAMPTZ AS t, r->>'line' AS line FROM t_buoy_raw) TO '{out / 'buoy_raw.parquet'}' (FORMAT parquet)""")
    con.execute(f"""COPY (SELECT r->>'run' AS run, r->>'ref_time' AS ref_time, r->>'posted_at' AS posted_at, r->>'data' AS data_json FROM t_nwps_runs) TO '{out / 'nwps_runs.parquet'}' (FORMAT parquet)""")
    con.execute(f"""COPY (SELECT r->>'grid_id' AS grid_id, (r->>'slot')::TIMESTAMPTZ AS slot, r->>'update_time' AS update_time, r->>'data' AS data_json FROM t_nws_grid) TO '{out / 'nws_grid.parquet'}' (FORMAT parquet)""")
    con.execute(f"""COPY (SELECT r->>'station' AS station, r->>'day' AS day, r->>'data' AS data_json FROM t_tide_predictions) TO '{out / 'tide_predictions.parquet'}' (FORMAT parquet)""")
    con.execute(f"""COPY (SELECT (r->>'issued_at')::TIMESTAMPTZ AS issued_at, r->>'url' AS url, TRY_CAST(r->>'status' AS INT) AS status, TRY_CAST(r->>'bytes' AS INT) AS bytes,
        r->>'sha256' AS sha256, (r->>'same')::BOOLEAN AS same FROM t_inputs) TO '{out / 'inputs_index.parquet'}' (FORMAT parquet)""")
    con.execute(f"""COPY (SELECT r->>'id' AS hour, (r->>'started_at')::TIMESTAMPTZ AS started_at, r->>'status' AS status, r->'steps' AS steps,
        r->'app_version' AS versions, src FROM t_collections) TO '{out / 'collections.parquet'}' (FORMAT parquet)""")
    # journal (sessions + calibration observations)
    jdir = root / 'v1' / 'journal'
    jrows = []
    for p in sorted(jdir.glob('**/*.json')) if jdir.exists() else []:
        e = json.loads(p.read_text()); rec = e.get('record', {})
        if any(c.get('action') == 'exclude-journal' and c.get('id') == rec.get('id') for c in fixes): continue
        sup = rec.get('supersedes')
        jrows.append({'id': rec.get('id'), 'kind': e.get('kind'), 'spot_id': rec.get('spotId'),
                      't': rec.get('start') or rec.get('t'), 't_end': rec.get('end'), 'sport': rec.get('sport'),
                      'rating': rec.get('rating', (rec.get('observed') or {}).get('rating')),
                      'rating_surf': (rec.get('observed') or {}).get('ratingSurf'), 'rating_body': (rec.get('observed') or {}).get('ratingBody'),
                      'shorebreak_ft': rec.get('shorebreakFt', (rec.get('observed') or {}).get('shorebreakFt')),
                      'biggest_ft': rec.get('biggestFt', (rec.get('observed') or {}).get('biggestFt')),
                      'supersedes': sup, 'record': json.dumps(rec)})
    superseded = {r['supersedes'] for r in jrows if r['supersedes']}
    jrows = [r for r in jrows if r['id'] not in superseded]
    (out / 'journal.json').write_text(json.dumps(jrows))
    con.execute(f"""COPY (SELECT id, kind, spot_id, t::TIMESTAMPTZ AS t, t_end::TIMESTAMPTZ AS t_end, sport, TRY_CAST(rating AS DOUBLE) AS rating,
        TRY_CAST(rating_surf AS DOUBLE) AS rating_surf, TRY_CAST(rating_body AS DOUBLE) AS rating_body, TRY_CAST(shorebreak_ft AS DOUBLE) AS shorebreak_ft,
        TRY_CAST(biggest_ft AS DOUBLE) AS biggest_ft, record FROM read_json('{out / 'journal.json'}', columns={{'id':'VARCHAR','kind':'VARCHAR','spot_id':'VARCHAR','t':'VARCHAR','t_end':'VARCHAR','sport':'VARCHAR','rating':'VARCHAR','rating_surf':'VARCHAR','rating_body':'VARCHAR','shorebreak_ft':'VARCHAR','biggest_ft':'VARCHAR','supersedes':'VARCHAR','record':'VARCHAR'}}))
        TO '{out / 'journal.parquet'}' (FORMAT parquet)""")
    counts['journal'] = len(jrows); counts['corrections'] = len(fixes)
    emit('build', {'parquet': str(out), 'rows': counts})


def views(a):
    root = Path(a.archive).expanduser(); pq = root / 'parquet'
    if not (pq / 'forecast_hours.parquet').exists(): sys.exit('run `build` first')
    con = duck()
    for f in pq.glob('*.parquet'):
        con.execute(f"CREATE VIEW {f.stem} AS SELECT * FROM read_parquet('{f}')")
    # what the app showed at the moment of each hourly run (the timeline's "now" entry)
    con.execute("CREATE VIEW now_rows AS SELECT * FROM forecast_hours WHERE is_now")
    return con, root


JSON_OUT = {}


def emit(name, obj):
    if JSON_MODE: JSON_OUT[name] = obj
    else: print(json.dumps(obj, indent=1, default=str))


def show(con, sql, params=None, title=None, name=None):
    res = con.execute(sql, params or [])
    cols = [d[0] for d in res.description]; data = res.fetchall()
    if JSON_MODE:
        JSON_OUT[name or title or 'rows'] = [dict(zip(cols, r)) for r in data]
        return data
    if title: print(f'\n{title}')
    w = [max(len(str(c)), *(len(fmt(r[i])) for r in data)) if data else len(str(c)) for i, c in enumerate(cols)]
    print('  '.join(str(c).ljust(w[i]) for i, c in enumerate(cols)))
    for r in data: print('  '.join(fmt(v).ljust(w[i]) for i, v in enumerate(r)))
    return data


def fmt(v):
    if v is None: return '–'
    if isinstance(v, float): return f'{v:.3g}' if abs(v) < 1000 else f'{v:.0f}'
    return str(v)


# ── health ────────────────────────────────────────────────────────────────────────────────────────
def cmd_health(a):
    con, root = views(a)
    files = sorted((root / 'v1' / 'hourly').glob('**/*.ndjson.gz'))
    sizes = [(p.name[:13], p.stat().st_size) for p in files]
    total = sum(s for _, s in sizes)
    emit('summary', {'bundles': len(sizes), 'firstHour': sizes[0][0] if sizes else None, 'lastHour': sizes[-1][0] if sizes else None,
                     'bytes': total, 'pctOfFree': round(total / ALLOWANCE * 100, 3), 'level': level(total)})
    if not sizes: return
    show(con, """WITH h AS (SELECT range AS hour FROM range((SELECT date_trunc('hour', min(started_at)) FROM collections)::TIMESTAMP,
                    date_trunc('hour', greatest(now() - INTERVAL 1 HOUR, (SELECT max(started_at) FROM collections)))::TIMESTAMP + INTERVAL 1 HOUR, INTERVAL 1 HOUR))
        SELECT strftime(h.hour, '%Y-%m-%d') AS day, count(*) AS hours, count(c.hour) AS archived, count(*) FILTER (WHERE c.hour IS NULL) AS missing,
               count(*) FILTER (WHERE c.status = 'partial') AS partial, count(*) FILTER (WHERE c.status = 'failed') AS failed
        FROM h LEFT JOIN collections c ON c.hour = strftime(h.hour, '%Y-%m-%dT%H') GROUP BY 1 ORDER BY 1 DESC LIMIT 14""", title='Coverage, last 14 days (UTC)', name='coverage')
    show(con, """WITH h AS (SELECT range AS hour FROM range((SELECT date_trunc('hour', min(started_at)) FROM collections)::TIMESTAMP,
                    date_trunc('hour', greatest(now() - INTERVAL 1 HOUR, (SELECT max(started_at) FROM collections)))::TIMESTAMP + INTERVAL 1 HOUR, INTERVAL 1 HOUR))
        SELECT strftime(h.hour, '%Y-%m-%dT%H') AS missing_hour FROM h LEFT JOIN collections c ON c.hour = strftime(h.hour, '%Y-%m-%dT%H')
        WHERE c.hour IS NULL ORDER BY 1 DESC LIMIT 48""", title='Missed hours (newest first)', name='missing')
    show(con, """WITH h AS (SELECT range AS hour FROM range((SELECT date_trunc('hour', min(started_at)) FROM collections)::TIMESTAMP,
                    date_trunc('hour', greatest(now() - INTERVAL 1 HOUR, (SELECT max(started_at) FROM collections)))::TIMESTAMP + INTERVAL 1 HOUR, INTERVAL 1 HOUR)),
             miss AS (SELECT h.hour FROM h LEFT JOIN collections c ON c.hour = strftime(h.hour, '%Y-%m-%dT%H') WHERE c.hour IS NULL)
        SELECT strftime(m.hour, '%Y-%m-%dT%H') AS hour,
          'missed — not recoverable' AS forecast_snapshot,
          (SELECT count(*) FROM coops_obs o WHERE date_trunc('hour', o.t) = m.hour) AS station_values_recovered,
          (SELECT count(*) FROM buoy_bulk b WHERE date_trunc('hour', b.t) = m.hour) AS buoy_records_recovered
        FROM miss m ORDER BY 1 DESC LIMIT 48""", title='Missed hours: the forecast snapshot is lost for good; measurements from those hours were recovered later where NOAA still had them', name='missedVsRecovered')
    show(con, """SELECT 'buoy_bulk' AS tbl, count(*) FILTER (WHERE recovered) AS recovered_rows, count(*) AS rows, max(lag_h) AS max_lag_h FROM buoy_bulk
        UNION ALL SELECT 'coops_obs', count(*) FILTER (WHERE recovered), count(*), max(lag_h) FROM coops_obs
        UNION ALL SELECT 'buoy_spectra', count(*) FILTER (WHERE recovered), count(*), max(lag_h) FROM buoy_spectra""",
         title='Measurements stored late by catch-up (recovered = stored more than 3 h after their own time; values are NOAA\'s originals)', name='recovered')
    show(con, """SELECT k AS step, count(*) FILTER (WHERE (v->>'ok')::BOOLEAN = false) AS failures, any_value(v->>'error') AS example
        FROM (SELECT unnest(map_keys(steps::MAP(VARCHAR, JSON))) AS k, unnest(map_values(steps::MAP(VARCHAR, JSON))) AS v FROM collections)
        WHERE json_type(v, '$.ok') IS NOT NULL GROUP BY 1 HAVING failures > 0 ORDER BY 2 DESC""", title='Failed steps (all time)', name='failedSteps')
    # measured growth → projection (uses real object sizes, not estimates)
    days = {}
    for h, s in sizes: days[h[:10]] = days.get(h[:10], 0) + s
    recent = sorted(days.items())[-30:]
    if len(recent) >= 2:
        full = [b for d, b in recent[1:-1]] or [b for _, b in recent]
        per_day = sum(full) / len(full)
        yrs = {name: max(0.0, (f * ALLOWANCE - total) / (per_day * 365)) for f, name in THRESHOLDS}
        emit('growth', {'measuredBytesPerDay': round(per_day), 'projectedGBPerYear': round(per_day * 365 / 1e9, 3),
                        'yearsUntil': {k: round(v, 1) for k, v in yrs.items()}})


# ── verify: forecasts against measurements, by lead time ──────────────────────────────────────────
def lead_case():
    return 'CASE ' + ' '.join(f"WHEN lead_h >= {a} AND lead_h < {b} THEN '{a:>3}-{b}h'" for a, b in LEAD_BINS) + ' END'


def cmd_verify(a):
    con, _ = views(a)
    lc = lead_case()
    show(con, f"""WITH b AS (SELECT t, wvht_m * {M_TO_FT} AS obs_ft FROM buoy_bulk WHERE station = '{BUOY}' AND wvht_m IS NOT NULL),
        p AS (SELECT f.spot_id, f.v_waves, f.waveMode, f.lead_h, f.modelFt, f.correctedFt, f.hybridFt, b.obs_ft
              FROM forecast_hours f ASOF JOIN b ON f.t >= b.t WHERE f.t - b.t <= INTERVAL 40 MINUTE AND b.obs_ft > 0.3 AND f.spot_id = 'bethany')
        SELECT {lc} AS lead, v_waves, count(*) AS n,
          exp(avg(abs(ln(modelFt / obs_ft)))) AS model_x, exp(avg(abs(ln(hybridFt / obs_ft)))) AS hybrid_x,
          exp(avg(ln(hybridFt / obs_ft))) AS hybrid_bias
        FROM p WHERE modelFt > 0 AND hybridFt > 0 GROUP BY 1, 2 ORDER BY 2, 1""",
         name='waves', title=f'Waves: Bethany nearshore forecast vs buoy {BUOY} Hs (offshore — a proxy: ratios include shoaling; read the lead-time trend, not the absolute level). Metric exp(mean |ln f/o|); 1.00 = perfect')
    show(con, f"""WITH o AS (SELECT station, t, speed_kt * {KT_TO_MPH} AS obs_mph, dir_deg FROM coops_obs WHERE product = 'wind' AND speed_kt IS NOT NULL),
        st AS (SELECT * FROM (VALUES {', '.join(f"('{k}', '{v}')" for k, v in OBS_STATION.items())}) s(spot_id, station)),
        p AS (SELECT f.lead_h, f.windMph, f.windFrom, f.windSource, o.obs_mph, o.dir_deg FROM forecast_hours f JOIN st USING (spot_id)
              JOIN o ON o.station = st.station AND o.t = f.t)
        SELECT {lc} AS lead, count(*) AS n, avg(abs(windMph - obs_mph)) AS speed_mae_mph, avg(windMph - obs_mph) AS speed_bias_mph,
          avg(abs(((windFrom - dir_deg + 540) % 360) - 180)) FILTER (WHERE obs_mph >= 5) AS dir_mae_deg
        FROM p WHERE windMph IS NOT NULL GROUP BY 1 ORDER BY 1""", title='Wind: forecast vs the spot\'s CO-OPS station (calibrates the wind blend τ)', name='wind')
    if not JSON_MODE: print('\nSample sizes are hours, not independent events: consecutive hours are strongly correlated. Treat < 30 days as indicative only.')


# ── similar sessions ──────────────────────────────────────────────────────────────────────────────
FEATS = [('approachHsM', 2.0), ('tp', 1.5), ('dir_s', 1.0), ('dir_c', 1.0), ('wind_u', 1.0), ('wind_v', 1.0), ('tideNorm', 1.0), ('tide_r', 0.5)]


def feature_sql(src):
    return f"""SELECT *, sin(radians(dirFrom)) AS dir_s, cos(radians(dirFrom)) AS dir_c,
        windMph * sin(radians(windFrom)) AS wind_u, windMph * cos(radians(windFrom)) AS wind_v,
        CASE WHEN tideRising = 'true' THEN 1.0 ELSE 0.0 END AS tide_r FROM {src}"""


def cmd_similar(a):
    con, _ = views(a)
    at = a.at.replace('Z', '')
    at = at if len(at) > 13 else at + ':00'
    con.execute(f'CREATE VIEW nf AS {feature_sql("now_rows")}')
    # target: what the app saw at that hour if archived; else the newest forecast issued before it for that hour
    con.execute(f"""CREATE TABLE tgt AS SELECT * FROM ({feature_sql('forecast_hours')}) WHERE spot_id = ? AND date_trunc('hour', t) = ?::TIMESTAMPTZ
                    ORDER BY issued_at DESC, is_now DESC LIMIT 1""", [a.spot, at])
    if not con.execute('SELECT count(*) FROM tgt').fetchone()[0]:
        sys.exit(f'no archived forecast for {a.spot} at {at}Z')
    scale = {f: con.execute(f"SELECT quantile_cont({f}, 0.75) - quantile_cont({f}, 0.25) FROM nf WHERE spot_id = ?", [a.spot]).fetchone()[0] or 1.0 for f, _ in FEATS}
    dist = ' + '.join(f'{w} * pow((n.{f} - g.{f}) / {max(scale[f], 1e-6)}, 2)' for f, w in FEATS)
    show(con, 'SELECT t, issued_at, lead_h, round(approachHsM, 2) AS hs_m, tp, round(dirFrom) AS dir, round(windMph) AS wind_mph, round(windFrom) AS wind_from, round(tideNorm, 2) AS tide, tideRising AS rising, skim, body, surf FROM tgt', title=f'Target ({a.spot})', name='target')
    show(con, f"""SELECT n.t, round(sqrt({dist}), 2) AS distance, round(n.approachHsM, 2) AS hs_m, n.tp, round(n.dirFrom) AS dir, round(n.windMph) AS wind_mph,
            round(n.windFrom) AS wind_from, round(n.tideNorm, 2) AS tide, n.skim, n.body, n.surf,
            (SELECT string_agg(coalesce(sport, 'obs') || ' ' || coalesce(rating::VARCHAR, '?'), ', ') FROM journal j WHERE j.spot_id = n.spot_id AND abs(epoch(j.t - n.t)) <= 3 * 3600) AS journal
        FROM nf n, tgt g WHERE n.spot_id = g.spot_id AND abs(epoch(n.t - g.t)) > 48 * 3600
          AND n.approachHsM IS NOT NULL AND n.tp IS NOT NULL AND n.windMph IS NOT NULL
        ORDER BY distance LIMIT ?""", [a.k], name='similar', title='Most similar archived hours (what the app saw then; journal = your sessions within ±3 h)')
    if not JSON_MODE: print('\nDistance: weighted, robust-scaled (IQR per spot) over wave height, period, wave direction, wind vector and tide. Descriptive only.')


# ── seasonal ──────────────────────────────────────────────────────────────────────────────────────
def cmd_seasonal(a):
    con, _ = views(a)
    for sport in ('skim', 'body', 'surf'):
        show(con, f"""SELECT spot_id, strftime(t, '%Y-%m') AS month, count(*) AS daylight_hours, avg({sport}) AS mean,
              quantile_cont({sport}, 0.75) AS p75, avg(CASE WHEN {sport} >= 6.5 THEN 1 ELSE 0 END) AS share_good,
              avg(CASE WHEN {sport} >= 4.0 THEN 1 ELSE 0 END) AS share_fair_plus, avg(approachHsM) AS mean_hs_m, avg(windMph) AS mean_wind_mph
            FROM now_rows WHERE daylight = 'true' AND {sport} IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 2""", name=sport, title=f'{sport}: by spot and month (what the app showed at the time, daylight hours)')


# ── journal vs forecast (incl. the 0.55 height factor evidence) ───────────────────────────────────
def cmd_journal(a):
    con, _ = views(a)
    con.execute("""CREATE TABLE jf AS SELECT j.*, f.issued_at, f.lead_h, f.skim, f.body, f.surf, f.surfFt, f.hsFt
        FROM journal j ASOF LEFT JOIN (SELECT * FROM now_rows) f ON j.spot_id = f.spot_id AND j.t >= f.t""")
    show(con, """SELECT t, spot_id, kind, sport, rating, CASE sport WHEN 'surf' THEN surf WHEN 'body' THEN body ELSE skim END AS forecast,
          shorebreak_ft, biggest_ft, round(surfFt, 1) AS est_surf_ft FROM jf ORDER BY t DESC LIMIT 40""", title='Journal entries vs the forecast for that hour', name='entries')
    show(con, """SELECT coalesce(sport, 'skim') AS sport, count(*) AS n,
          avg(abs(rating - CASE sport WHEN 'surf' THEN surf WHEN 'body' THEN body ELSE skim END)) AS mean_abs_error
        FROM jf WHERE rating IS NOT NULL GROUP BY 1 ORDER BY 1""", title='Rating error by sport', name='ratingError')
    k = con.execute("""SELECT count(*), median(coalesce(biggest_ft, shorebreak_ft) / surfFt) FROM jf
        WHERE surfFt > 0 AND coalesce(biggest_ft, shorebreak_ft) > 0""").fetchone()
    n, ratio = k
    emit('heightFactorEvidence', {'n': n, 'medianObservedOverEstimated': ratio,
          'impliedK': round(0.55 * ratio, 3) if ratio else None,
          'note': 'K = 0.55 is provisional. Do not change it below 30 observations across 3 size bands, 3 beaches and both tide directions (calibration priorities doc).'})


def cmd_sql(a):
    con, _ = views(a)
    show(con, a.query)


def main(argv=None):
    global JSON_MODE
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--json', action='store_true', help='print results as one JSON object')
    sub = p.add_subparsers(dest='cmd', required=True)
    for name in ('sync', 'check', 'reconcile', 'build', 'health', 'verify', 'seasonal', 'journal'):
        s = sub.add_parser(name); s.add_argument('archive')
        if name == 'sync': s.add_argument('--repair', action='store_true', help='re-download local files that fail their checksum')
    s = sub.add_parser('backup'); s.add_argument('archive'); s.add_argument('dest')
    s = sub.add_parser('restore'); s.add_argument('archive'); s.add_argument('--bucket', required=True)
    s = sub.add_parser('compare'); s.add_argument('archive'); s.add_argument('other')
    s = sub.add_parser('similar'); s.add_argument('archive'); s.add_argument('--spot', required=True); s.add_argument('--at', required=True); s.add_argument('--k', type=int, default=10)
    s = sub.add_parser('sql'); s.add_argument('archive'); s.add_argument('query')
    a = p.parse_args(argv)
    JSON_MODE = a.json; JSON_OUT.clear()
    rc = {'sync': cmd_sync, 'check': cmd_check, 'backup': cmd_backup, 'restore': cmd_restore, 'compare': cmd_compare, 'reconcile': cmd_reconcile, 'build': cmd_build, 'health': cmd_health, 'verify': cmd_verify, 'similar': cmd_similar,
     'seasonal': cmd_seasonal, 'journal': cmd_journal, 'sql': cmd_sql}[a.cmd](a)
    if JSON_MODE: print(json.dumps(JSON_OUT, default=str))
    if a.cmd == 'check' and rc is False: sys.exit(2)


if __name__ == '__main__':
    main()
