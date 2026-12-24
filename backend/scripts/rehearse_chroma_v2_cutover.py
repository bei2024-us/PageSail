"""Copy an isolated legacy snapshot to an empty cosine collection, without embedding calls."""

import argparse
import json
import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import chromadb
from chromadb.config import Settings as ChromaSettings

# Shared settings require these fields even though this CLI never opens Supabase.
os.environ.setdefault("SUPABASE_URL", "https://offline.invalid")
os.environ.setdefault("SUPABASE_SERVICE_KEY", "offline")

from app.core.config import BASE_DIR, Settings, settings
from app.utils.chroma_client import get_collection_space, get_or_create_cosine_collection


def client(path):
    return chromadb.PersistentClient(
        path=str(path), settings=ChromaSettings(anonymized_telemetry=False)
    )


def seed(source):
    source.add(
        ids=['a1', 'a2', 'b1', 'b2'],
        embeddings=[[1., 0.], [.8, .6], [0., 1.], [-1., 0.]],
        documents=['alpha', 'beta', 'gamma', 'delta'],
        metadatas=[{'device_uuid': device} for device in ('fake-a', 'fake-a', 'fake-b', 'fake-b')],
    )


def records(collection, ids):
    page = collection.get(ids=ids, include=['embeddings', 'documents', 'metadatas'])
    return {
        key: (vector.tolist(), doc, meta)
        for key, vector, doc, meta in zip(
            page['ids'], page['embeddings'], page['documents'], page['metadatas'], strict=True
        )
    }


def verify_copy(source, target):
    count = source.count()
    ids = source.get(include=[])['ids']
    if not count or count != len(set(ids)):
        raise ValueError('Empty or inconsistent source snapshot')
    if get_collection_space(target) != 'cosine' or target.count():
        raise ValueError('Target must be an empty cosine collection')

    checks = dict(metadata_parity=True, document_parity=True, embedding_parity=True)
    for start in range(0, count, 500):
        batch = ids[start:start + 500]
        original = records(source, batch)
        vectors, docs, metadata = zip(*original.values())
        target.add(ids=list(original), embeddings=list(vectors),
                   documents=list(docs) if any(d is not None for d in docs) else None,
                   metadatas=list(metadata) if any(m is not None for m in metadata) else None)
        copied = records(target, batch)
        for key, (vector, doc, meta) in original.items():
            checks['embedding_parity'] &= copied[key][0] == vector
            checks['document_parity'] &= copied[key][1] == doc
            checks['metadata_parity'] &= copied[key][2] == meta

    # Unit vector in the source dimension. Compare ranked IDs, not L2/cosine scores.
    query = [1.] + [0.] * (len(vectors[0]) - 1)

    def top(collection):
        return collection.query(query_embeddings=[query], n_results=min(count, 3))['ids'][0]

    legacy_top = top(source)
    checks.update(
        count_parity=target.count() == count,
        id_parity=set(target.get(include=[])['ids']) == set(ids),
        query_parity=len(legacy_top) == min(count, 3) and top(target) == legacy_top,
        rollback_intact=(source.count() == count and set(source.get(include=[])['ids']) == set(ids)
                         and top(source) == legacy_top),
    )
    return dict(checks, passed=all(checks.values()), target_space=get_collection_space(target),
                source_count=count, target_count=target.count())


def rehearse(args, temp):
    src_name = args.source_collection.strip()
    dst_name = args.target_collection.strip()
    if not src_name or not dst_name:
        raise ValueError('Collection names cannot be empty')
    src = args.source_path.resolve() if args.source_path else None
    dst = args.target_path.resolve() if args.target_path else None
    protected = {(base / path).resolve() for base in (BASE_DIR, Path.cwd())
                 for path in (settings.chroma_persist_path, 'chroma_data')}
    if src and (src, src_name) == (dst, dst_name):
        raise ValueError('Source and target cannot be the same collection at the same path')
    # PersistentClient may initialize or upgrade storage even on open.
    if not args.allow_inplace and any(
        root == path or root in path.parents for root in protected for path in (src, dst) if path
    ):
        raise ValueError('Protected Chroma path; use an isolated snapshot or --allow-inplace')
    if args.dry_run:
        if src or dst:
            raise ValueError('--dry-run uses temporary paths only')
        src, dst = temp / 'legacy', temp / 'v2'
        source = client(src).create_collection(name=src_name)
        seed(source)
    else:
        if not src or not dst or not (src / 'chroma.sqlite3').is_file():
            raise ValueError('Provide --source-path with a Chroma snapshot and --target-path')
        source = client(src).get_collection(name=src_name)
    target = get_or_create_cosine_collection(dst_name, client=client(dst))
    return verify_copy(source, target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--source-path', type=Path)
    parser.add_argument('--target-path', type=Path)
    parser.add_argument('--source-collection', default=settings.chroma_collection_name)
    parser.add_argument('--target-collection', default=settings.chroma_v2_collection_name)
    parser.add_argument('--allow-inplace', action='store_true')
    args = parser.parse_args()
    summary = {
        'mode': 'dry-run' if args.dry_run else 'snapshot',
        'passed': False,
        'default_flag_chroma_use_v2_cosine_collection': Settings.model_fields[
            'chroma_use_v2_cosine_collection'
        ].default,
    }
    try:
        with TemporaryDirectory() as temp:
            summary.update(rehearse(args, Path(temp)))
    except Exception as exc:
        summary.update(passed=False, error=str(exc))
    print(json.dumps(summary))
    return 0 if summary['passed'] else 1


if __name__ == '__main__':
    sys.exit(main())
