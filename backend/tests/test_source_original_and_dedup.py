import hashlib
from collections import OrderedDict
from pathlib import Path
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import documents as api
from app.services import object_deletion_service as deletion
from app.utils import oss_client as oss
from tests.test_background_job_service import _FakeDB, _Query

DEVICE = '11111111-1111-1111-1111-111111111111'
DOC = '22222222-2222-2222-2222-222222222222'
PREFIX = f'sources/{DEVICE}/'
KEY = f'{PREFIX}{DOC}.pdf'
BASE = '/api/v1/documents'
HASH = 'ab' * 32


class Query(_Query):
    def select(self, fields):
        self.fields = [field.strip() for field in fields.split(',')]
        return super().select(fields)

    def range(self, start, stop):
        assert start == 0
        return self.limit(stop + 1)

    def execute(self):
        fields = self.fields if self._op == 'select' else self._payload or {}
        if self._table == 'documents' and self._db.legacy:
            for column in fields:
                if column in ('source_object_key', 'source_sha256', 'source_mime_type'):
                    raise RuntimeError(f'column documents.{column} does not exist')
        result = super().execute()
        if self._op == 'select':
            result.data = [{k: row.get(k) for k in fields} for row in result.data]
        return result


class DB(_FakeDB):
    legacy = False

    def table(self, name):
        return Query(self, name)

    def next_id(self):
        return str(uuid4())


@pytest.fixture
def bucket(monkeypatch):
    fake = Mock()
    fake.sign_url.return_value = 'https://offline.invalid/signed'
    fake.put_object.return_value.status = 200
    fake.delete_object.return_value.status = 204
    monkeypatch.setattr(oss, '_bucket', lambda: fake)
    return fake


@pytest.fixture
def db(monkeypatch, bucket):
    fake = DB({'documents': [dict(
        id=DOC, device_uuid=DEVICE, title='Paper', source_file_name='paper.pdf',
        source_object_key=KEY, source_sha256=HASH, source_mime_type='application/pdf',
        raw_content='Full', content_preview='Fu', raw_content_length=4,
        parser_provider='mineru', structured_blocks_meta=[{'page': 1}],
    )]})
    monkeypatch.setattr(api, 'get_supabase_client', lambda: fake)
    monkeypatch.setattr(api, '_delete_document_vectors', lambda **kwargs: 0)
    return fake


@pytest.fixture
def http(db):
    app = FastAPI()
    app.include_router(api.router)
    app.dependency_overrides[api.get_device_uuid] = lambda: DEVICE
    app.dependency_overrides[api.enforce_paid_rate_limit] = lambda: None
    with TestClient(app) as client:
        yield client


@pytest.mark.parametrize('device,doc,ext', [
    ('..', DOC, 'pdf'), (DEVICE, 'a/b', 'pdf'), ('x' * 129, DOC, 'md'),
    (DEVICE, DOC, '.exe'), (DEVICE, DOC, '../pdf'), ('', DOC, 'doc'),
])
def test_invalid_key(device, doc, ext):
    with pytest.raises(ValueError):
        oss.build_source_original_object_key(device, doc, ext)


def test_upload_and_sign(tmp_path, bucket):
    path = tmp_path / 'private.pdf'
    path.write_bytes(b'private')
    assert oss.build_source_original_object_key(DEVICE, DOC, ' PDF ') == KEY
    assert oss.upload_source_original(path, device_uuid=DEVICE, doc_id=DOC, extension='.PDF') == KEY
    assert bucket.put_object.call_args.args[0] == KEY
    for key in (KEY.replace(DEVICE, 'other'), PREFIX + '../a.pdf', PREFIX + 'a/b.pdf'):
        with pytest.raises(PermissionError):
            oss.sign_source_url(key, DEVICE)
    bucket.sign_url.assert_not_called()
    oss.sign_source_url(KEY, DEVICE)
    bucket.sign_url.assert_called_once_with('GET', KEY, 900, slash_safe=True)
    for requested, ttl in [(0, 60), (5000, 3600)]:
        oss.sign_source_url(KEY, DEVICE, expires_sec=requested)
        bucket.sign_url.assert_called_with('GET', KEY, ttl, slash_safe=True)
    bucket.put_object.return_value.status = 500
    with pytest.raises(RuntimeError):
        oss.upload_source_original(path, device_uuid=DEVICE, doc_id=DOC, extension='pdf')


def test_source_url(http, db, bucket):
    url = f'{BASE}/{DOC}/source-url'
    assert http.get(url).json() == dict(doc_id=DOC, signed_url='https://offline.invalid/signed',
                                        expires_in_sec=900, mime_type='application/pdf', file_name='paper.pdf')
    bucket.sign_url.assert_called_once_with('GET', KEY, 900, slash_safe=True)
    row = db.tables['documents'][0]
    row['source_object_key'] = KEY.replace(DEVICE, 'other')
    assert http.get(url).status_code == 403
    row['source_object_key'] = None
    assert http.get(url).status_code == 404
    row.update(source_object_key=KEY, device_uuid='other')
    assert http.get(url).status_code == 404
    row['device_uuid'] = DEVICE
    db.legacy = True
    assert http.get(url).status_code == 404
    db.tables['documents'].clear()
    assert http.get(url).status_code == 404


@pytest.mark.parametrize('legacy', [False, True])
def test_metadata(http, db, legacy):
    db.legacy = legacy
    preview = http.get(BASE + '/').json()[0]
    detail = http.get(f'{BASE}/{DOC}').json()
    assert preview['raw_content'] == 'Fu' and detail['raw_content'] == 'Full'
    for row in (preview, detail):
        assert 'source_object_key' not in row
        assert row['has_source_original'] == (not legacy)
        assert row['source_sha256'] == (None if legacy else HASH)
        if not legacy:
            assert row['parser_provider'] == 'mineru'
            assert row['structured_blocks_meta'] == [{'page': 1}]
            assert row['source_mime_type'] == 'application/pdf'


def test_duplicate_check(http, db):
    docs = db.tables['documents']
    row = docs[0]
    docs.extend([
        dict(row, id='renamed', source_file_name='other.pdf'),
        dict(row, id='different', source_sha256='cd' * 32),
        dict(row, id='unknown', source_sha256=None),
        dict(row, id='foreign', device_uuid='other'),
    ])
    before = [dict(doc) for doc in docs]
    url = BASE + '/check-duplicate'
    payload = dict(source_sha256=' ' + HASH.upper() + ' ', file_name=' paper.pdf ')
    data = http.post(url, json=payload).json()
    assert {m['doc_id'] for m in data['exact_matches']} == {DOC, 'renamed'}
    assert {m['doc_id'] for m in data['name_matches']} == {'different', 'unknown'}
    assert all(m['match_kind'] == 'exact_hash' for m in data['exact_matches'])
    assert all(m['match_kind'] == 'same_name_different_content' for m in data['name_matches'])
    db.legacy = True
    data = http.post(url, json=payload).json()
    assert data['exact_matches'] == []
    assert {m['doc_id'] for m in data['name_matches']} == {DOC, 'different', 'unknown'}
    for body in ({'source_sha256': HASH}, {'file_name': '  '}):
        assert http.post(url, json=body).json() == dict(exact_matches=[], name_matches=[])
    assert docs == before


@pytest.mark.parametrize('key,prefix', [('', PREFIX), (KEY, ''), (KEY, 'sources/other/'), (PREFIX + '../x', PREFIX)])
def test_invalid_queue_entries(db, key, prefix):
    assert not deletion.enqueue_pending_object_deletion_from_key(
        client=db, device_uuid=DEVICE, object_key=key, allowed_prefix=prefix,
        source_type='document_source', source_id=DOC,
    )
    assert 'pending_object_deletions' not in db.tables


@pytest.mark.parametrize('mode', ['ok', 'failure', 'foreign', 'legacy'])
def test_delete(http, db, bucket, mode, monkeypatch):
    db.legacy = mode == 'legacy'
    if mode == 'foreign':
        db.tables['documents'][0]['source_object_key'] = KEY.replace(DEVICE, 'other')
    delete = Mock(wraps=oss.delete_file_by_object_key)
    monkeypatch.setattr(api, 'delete_file_by_object_key', delete)
    if mode == 'failure':
        bucket.delete_object.side_effect = RuntimeError('offline')
    assert http.delete(f'{BASE}/{DOC}').status_code == 200
    assert not db.tables['documents']
    if mode in ('legacy', 'foreign'):
        delete.assert_not_called()
        return
    delete.assert_called_once_with(KEY, allowed_prefix=PREFIX)
    if mode == 'failure':
        task, = db.tables['pending_object_deletions']
        assert task['status'] == 'pending' and task['attempt_count'] == 0
        assert task['object_key'] == KEY and task['object_url'] == ''
        assert task['source_type'] == 'document_source' and task['source_id'] == DOC
        assert task['allowed_prefix'] == PREFIX and task['last_error'] == 'offline'
        bucket.delete_object.side_effect = None
        assert deletion.retry_pending_object_deletions(client=db, device_uuid=DEVICE)['deleted'] == 1
        assert task['status'] == 'done'
        bucket.delete_object.assert_called_with(KEY)


@pytest.mark.parametrize('mode', ['ok', 'disabled', 'optout', 'failure', 'legacy'])
def test_upload(http, db, bucket, mode, monkeypatch):
    db.legacy = mode == 'legacy'
    monkeypatch.setattr(api, '_UPLOAD_TASKS', OrderedDict())
    monkeypatch.setattr(api, 'is_oss_configured', lambda: mode != 'disabled')
    content = b'%PDF-1.4\n' + b'x' * 1048576
    parsed = []

    def parse(local_path, **kwargs):
        path = Path(local_path)
        parsed.append(path.read_bytes())
        path.unlink()

    monkeypatch.setattr(api, '_run_document_parse_task', parse)
    if mode == 'failure':
        bucket.put_object.side_effect = RuntimeError('offline')
    response = http.post(BASE + '/upload', files={'file': ('paper.pdf', content, 'application/pdf')},
                         data={'retain_source': 'false'} if mode == 'optout' else {})
    assert response.status_code == 202, response.text
    assert parsed == [content]
    row = db.tables['documents'][-1]
    if mode != 'legacy':
        assert row['source_sha256'] == hashlib.sha256(content).hexdigest()
        assert row['source_mime_type'] == 'application/pdf'
    if mode == 'ok':
        assert row['source_object_key'] == PREFIX + response.json()['doc_id'] + '.pdf'
    else:
        assert not row.get('source_object_key')
    assert bucket.put_object.call_count == int(mode in ('ok', 'failure'))
