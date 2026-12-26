"""Private OSS read contracts, using in-memory storage and HTTP doubles."""
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import httpx
import pytest

from app.api.v1 import documents as docs
from app.utils import oss_client as oss

BASE = 'https://fixture.oss.example/'
OWNER = '11111111-1111-1111-1111-111111111111'
IMAGE = BASE + 'mineru-images/task/a.png'
VOICE = BASE + f'voice-notes/{OWNER}/clip.webm'
PROXY = '/api/v1/documents/audio-proxy'


@pytest.fixture
def bucket(monkeypatch):
    monkeypatch.setattr(oss.settings, 'oss_bucket', 'fixture')
    monkeypatch.setattr(oss.settings, 'oss_endpoint', 'oss.example')
    monkeypatch.setattr(oss, 'is_oss_configured', lambda: True)
    fake = Mock()
    fake.sign_url.side_effect = lambda method, key, ttl, slash_safe: BASE + key + '?signed'
    monkeypatch.setattr(oss, '_bucket', lambda: fake)
    return fake


@pytest.fixture
def client(bucket, monkeypatch):
    app = FastAPI()
    app.include_router(docs.router)
    app.dependency_overrides[docs.get_device_uuid] = lambda: OWNER
    monkeypatch.setattr(docs, '_validate_audio_proxy_url', Mock(side_effect=lambda url: url))
    monkeypatch.setattr(docs, 'open_public_stream', AsyncMock())
    with TestClient(app) as http:
        yield http


def test_image_scope_and_expiry(bucket, monkeypatch):
    for ttl, expected in [(1, 60), (900, 900), (9999, 3600)]:
        assert oss.sign_owned_document_image_url(IMAGE + '?old', expires_sec=ttl) == IMAGE + '?signed'
        bucket.sign_url.assert_called_with('GET', 'mineru-images/task/a.png', expected, slash_safe=True)
    for url in ['', 'https://other.example/mineru-images/a.png', VOICE, BASE + 'mineru-images/%2e%2e/a',
                BASE + 'mineru-images/bad%20name', IMAGE.replace('https:', 'ftp:')]:
        assert oss.sign_owned_document_image_url(url) == url
    monkeypatch.setattr(oss, 'is_oss_configured', lambda: False)
    assert oss.sign_owned_document_image_url(IMAGE) == IMAGE
    assert bucket.sign_url.call_count == 3


@pytest.mark.parametrize('prefix,extensions', [('podcasts', 'wav mp3'), ('voice-notes', 'aac m4a mp3 mp4 ogg wav webm flac')])
def test_audio_scope(bucket, prefix, extensions):
    for ext in extensions.split():
        key = f'{prefix}/{OWNER}/a_1-2.{ext}'
        assert oss.playback_url(BASE + key + '?expired', OWNER) == BASE + key + '?signed'
        bucket.sign_url.assert_called_with('GET', key, 900, slash_safe=True)
    assert oss.playback_url('https://external.example/a', OWNER) == 'https://external.example/a'


@pytest.mark.parametrize('key', ['', 'voice-notes/other/a.webm', 'sources/other/a.pdf', 'mineru-images/a.png',
                                 'unknown/a.mp3', f'voice-notes/{OWNER}/%2e%2e/a.wav', f'voice-notes/{OWNER}/a.exe',
                                 f'podcasts/{OWNER}/a.m4a'])
def test_proxy_rejects_before_validation(client, bucket, key):
    with pytest.raises(PermissionError):
        oss.playback_url(BASE + key, OWNER)
    response = client.get(PROXY, params={'url': BASE + key})
    assert response.status_code == 403 and response.json()['detail'] == 'Audio access denied'
    docs._validate_audio_proxy_url.assert_not_called()
    docs.open_public_stream.assert_not_awaited()
    bucket.sign_url.assert_not_called()


def test_document_images(client, bucket, monkeypatch):
    inline = BASE + 'mineru-images/inline.jpg'
    raw = f'![a]({IMAGE}) ![b]({inline}) {IMAGE}。下一句'
    row = dict(id=OWNER, device_uuid=OWNER, title='Test', raw_content=raw, image_assets=[{'image_url': IMAGE}])
    original = deepcopy(row)
    monkeypatch.setattr(docs, 'get_supabase_client', Mock())
    monkeypatch.setattr(docs, '_fetch_document', Mock(return_value=SimpleNamespace(data=[row])))
    response = client.get('/api/v1/documents/' + OWNER)
    assert response.status_code == 200
    data = response.json()
    assert data['raw_content'] == f'![a]({IMAGE}?signed) ![b]({inline}) {IMAGE}?signed。下一句'
    assert data['image_assets'][0]['image_url'] == IMAGE + '?signed'
    assert data['raw_content_length'] == len(raw) and bucket.sign_url.call_count == 1
    truncated = raw + f' ![cut]({IMAGE[:-3]}'
    preview = docs._with_document_content_meta({
        'content_preview': truncated, 'raw_content_length': len(truncated) + 4, 'image_assets': row['image_assets'],
    }, preview=True)
    assert preview['content_is_preview'] is True
    assert preview['content_preview'] == preview['raw_content'] == truncated
    assert preview['image_assets'][0]['image_url'] == IMAGE + '?signed'
    bucket.sign_url.side_effect = RuntimeError()
    assert docs._with_document_content_meta(row, preview=False)['raw_content'] == raw
    assert row == original


@pytest.mark.parametrize('field', ['content_preview', 'raw_content'])
def test_complete_list_voice_note(bucket, field):
    raw = f'【语音速记】\n原始语音：{VOICE}\n正文'.ljust(760, '文')
    row = {field: raw, 'raw_content_length': len(raw), 'document_type': 'voice_note'}
    result = docs._with_document_content_meta(row, preview=True, device_uuid=OWNER)
    assert result['content_is_preview'] is False
    assert result['raw_content'] == raw.replace(VOICE, VOICE + '?signed')
    assert result['content_preview'] == row[field] == raw
    assert result['raw_content_length'] == 760

    denied = docs._with_document_content_meta(row, preview=True, device_uuid='other')
    assert denied['raw_content'] == denied['content_preview'] == raw.replace(VOICE, '[音频不可用]')


def test_complete_list_image(bucket):
    raw = f'![a]({IMAGE})'
    result = docs._with_document_content_meta({'content_preview': raw, 'raw_content_length': len(raw)}, preview=True)
    assert result['raw_content'] == raw
    assert result['content_preview'] == raw


def test_image_signing_rejects_cross_device_scoped_key(bucket):
    other = '22222222-2222-2222-2222-222222222222'
    url = BASE + f'mineru-images/{other}/page.png'
    assert oss.sign_owned_document_image_url(url, device_uuid=OWNER) == url
    bucket.sign_url.assert_not_called()


def test_image_signing_accepts_declared_legacy_and_same_device_keys(bucket):
    legacy = BASE + 'mineru-images/legacy.jpg'
    owned = BASE + f'mineru-images/{OWNER}/owned.jpg'
    allowed = {oss.extract_object_key_from_public_url(legacy, allowed_prefix='mineru-images/')}
    assert oss.sign_owned_document_image_url(legacy, device_uuid=OWNER, allowed_keys=allowed) == legacy + '?signed'
    assert oss.sign_owned_document_image_url(owned, device_uuid=OWNER, allowed_keys=set()) == owned + '?signed'


@pytest.mark.parametrize('kind,label', [('voice_note', '原始语音：'), (None, '原始语音：'), ('voice_note', '')])
def test_document_voice(bucket, kind, label):
    raw = f'标题\n{label}{VOICE}\n正文'
    row = dict(document_type=kind, raw_content=raw)
    result = docs._with_document_content_meta(row, preview=False, device_uuid=OWNER)
    assert result['raw_content'] == raw.replace(VOICE, VOICE + '?signed')
    assert row['raw_content'] == raw
    denied = docs._with_document_content_meta(row, preview=False, device_uuid='other')
    assert OWNER not in str(denied) and '正文' in denied['raw_content']


def upstream(status, **headers):
    response = httpx.Response(status, content=b'abc', headers={'content-type': 'audio/webm', **headers})
    response.aclose = AsyncMock(wraps=response.aclose)
    stream = SimpleNamespace(response=response, client=AsyncMock(), final_url=VOICE)
    docs.open_public_stream.return_value = stream
    return stream


@pytest.mark.parametrize('value', [' bytes=0-2 ', 'bytes=-3', 'bytes=1-', 'bytes=0-1, 3-4'])
def test_proxy_partial(client, value):
    upstream(206, **{'Content-Range': 'bytes 0-2/10'})
    response = client.get(PROXY, params={'url': VOICE}, headers={'Range': value})
    call = docs.open_public_stream.await_args
    assert call.args[0] == VOICE + '?signed' and call.kwargs['headers'] == {'Range': value.strip()}
    assert response.status_code == 206 and response.content == b'abc'
    assert response.headers['content-range'] == 'bytes 0-2/10'
    assert response.headers['accept-ranges'] == 'bytes' and response.headers['content-length'] == '3'


@pytest.mark.parametrize('value', ['bytes=-', 'bytes=1-2,-', 'items=0-1', 'bytes=abc', 'bytes=' + '1'*125 + '-'])
def test_proxy_ignores_invalid_ranges(client, value):
    upstream(200, **{'Accept-Ranges': 'none'})
    response = client.get(PROXY, params={'url': VOICE}, headers={'Range': value})
    assert not docs.open_public_stream.await_args.kwargs['headers']
    assert response.status_code == 200 and response.headers['accept-ranges'] == 'none'


@pytest.mark.parametrize('status,expected', [(416, 416), (206, 413)])
def test_proxy_closes_rejected_stream(client, monkeypatch, status, expected):
    monkeypatch.setattr(docs.settings, 'audio_proxy_max_bytes', 2)
    stream = upstream(status)
    response = client.get(PROXY, params={'url': VOICE}, headers={'Range': 'bytes=10-'})
    assert response.status_code == expected
    stream.response.aclose.assert_awaited_once()
    stream.client.aclose.assert_awaited_once()
