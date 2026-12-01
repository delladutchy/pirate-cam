"""Backups: incremental verified sync, damage detection and repair, second copy, restore and compare — against a mock S3 (moto).
Run: python3 tests/archive_backup_test.py   (needs duckdb, boto3, moto; called from tests/archive-analysis.test.mjs)"""
import gzip, hashlib, json, os, sys, tempfile
from argparse import Namespace
from pathlib import Path
import boto3
from moto import mock_aws

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'archive' / 'analysis'))
import pv_archive as pv
pv.JSON_MODE = True

FX = sorted((HERE / 'fixtures' / 'archive').glob('*.ndjson.gz'))
sha = lambda b: hashlib.sha256(b).hexdigest()


def put_bundle(s3, bucket, hour, body, meta_sha=None):
    key = f'v1/hourly/{hour[:4]}/{hour[5:7]}/{hour[8:10]}/{hour}.ndjson.gz'
    s3.put_object(Bucket=bucket, Key=key, Body=body, Metadata={'sha256': meta_sha or sha(body)}, ContentType='application/gzip')
    return key


def out(name):
    v = pv.JSON_OUT[name]; pv.JSON_OUT.clear(); return v


@mock_aws
def main():
    s3 = boto3.client('s3', region_name='us-east-1'); B = 'pv-test'; s3.create_bucket(Bucket=B)
    bodies = [p.read_bytes() for p in FX]
    k1 = put_bundle(s3, B, '2026-11-30T22', bodies[0]); k2 = put_bundle(s3, B, '2026-11-30T23', bodies[1])
    s3.put_object(Bucket=B, Key='v1/journal/2026/12/s1-abc.json', Body=b'{"kind":"session","record":{"id":"s1"}}')
    s3.put_object(Bucket=B, Key='status/usage.json', Body=json.dumps({'bytes': len(bodies[0]) + len(bodies[1]), 'objects': 2}).encode())
    root = Path(tempfile.mkdtemp()); a = Namespace(archive=str(root), repair=False)

    pv.cmd_sync(a, s3=s3, bucket=B); r = out('sync')
    assert r['downloadedNew'] == 3 and r['checksumFailures'] == 0 and r['ledgerDrift'] < 1000, r
    pv.cmd_sync(a, s3=s3, bucket=B); r = out('sync')
    assert r['downloadedNew'] == 0, 'incremental: nothing new'
    # a new hour; and one whose bytes do not match the sha256 R2 recorded → not kept
    third = gzip.compress(b'{"table":"_header","row":{"hour":"2026-12-01T00"}}\n')
    put_bundle(s3, B, '2026-12-01T00', third)
    put_bundle(s3, B, '2026-12-01T01', third, meta_sha='0' * 64)
    pv.cmd_sync(a, s3=s3, bucket=B); r = out('sync')
    assert r['downloadedNew'] == 1 and r['checksumFailures'] == 1, r
    assert not (root / 'v1/hourly/2026/12/01/2026-12-01T01.ndjson.gz').exists()
    assert pv.cmd_check(a) is True; assert out('check')['verified'] >= 4

    # local damage → check fails; sync --repair restores it from the bucket, keeping the damaged copy aside
    p = root / k1; b = bytearray(p.read_bytes()); b[100] ^= 0xFF; p.write_bytes(bytes(b))
    assert pv.cmd_check(a) is False; c = out('check'); assert c['corrupt'] == 1 and not c['healthy']
    pv.cmd_sync(Namespace(archive=str(root), repair=True), s3=s3, bucket=B); out('sync')
    assert pv.cmd_check(a) is True and (root / (k1 + '.corrupt')).exists(); out('check')

    # an archived object changed in the bucket → both kept; an object gone from the bucket → kept locally, reported
    s3.put_object(Bucket=B, Key=k2, Body=third, Metadata={'sha256': sha(third)})
    s3.delete_object(Bucket=B, Key='v1/journal/2026/12/s1-abc.json')
    pv.cmd_sync(a, s3=s3, bucket=B); r = out('sync')
    assert any('changed in bucket' in x for x in r['problems']) and (root / k2).read_bytes() == bodies[1]
    assert 'v1/journal/2026/12/s1-abc.json' in r['missingFromBucketButKeptLocally'] and (root / 'v1/journal/2026/12/s1-abc.json').exists()

    # second copy: incremental, verified
    dst = Path(tempfile.mkdtemp())
    pv.cmd_backup(Namespace(archive=str(root), dest=str(dst))); bk = out('backup'); assert bk['copied'] >= 5 and not bk['failed'], bk
    pv.cmd_backup(Namespace(archive=str(root), dest=str(dst))); assert out('backup')['copied'] == 0
    assert pv.cmd_check(Namespace(archive=str(dst))) is True; out('check')

    # restore into a new bucket, then sync it back into an empty folder and compare: identical
    s3.create_bucket(Bucket='pv-restored')
    pv.cmd_restore(Namespace(archive=str(dst), bucket='pv-restored'), s3=s3); rs = out('restore')
    assert rs['uploaded'] >= 4 and not rs['verifyFailures'], rs
    back = Path(tempfile.mkdtemp())
    pv.cmd_sync(Namespace(archive=str(back), repair=False), s3=s3, bucket='pv-restored'); assert out('sync')['checksumFailures'] == 0
    pv.cmd_compare(Namespace(archive=str(dst), other=str(back))); cmp = out('compare')
    assert cmp['identical'], cmp
    assert s3.head_object(Bucket='pv-restored', Key=k1)['Metadata']['sha256'] == sha(bodies[0]), 'R2 checksum metadata restored'

    # ledger rebuilt from the real listing
    pv.cmd_reconcile(Namespace(archive=str(root))); rc = out('reconcile')
    assert rc['ledgerBytes'] == sum(v['size'] for k, v in pv.load_manifest(root).items() if k.startswith('v1/') and '.changed-' not in k)
    assert 'wrangler r2 object put' in rc['upload']
    print('backup tests: ok')


main()
