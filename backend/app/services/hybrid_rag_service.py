"""Bounded bilingual lexical retrieval and rank fusion over Chroma candidates."""

from collections import Counter
from collections.abc import Sequence
import logging
import math
import re

logger = logging.getLogger(__name__)
_WORD = re.compile(r"[a-zA-Z0-9_+-]{2,}|[\u3400-\u4dbf\u4e00-\u9fff]{2,}")
_STOP = frozenset("the and for with this that from are was is of in to on an it or as what how do does 的 了 和 与 在 是 对 为".split())


def tokenize_hybrid_text(text: str) -> list[str]:
    tokens = []
    for word in _WORD.findall(text.lower()):
        if word in _STOP or not any(ch.isalnum() for ch in word):
            continue
        tokens.append(word)
        if not word.isascii() and len(word) > 2:
            tokens.extend(word[i:i + 2] for i in range(len(word) - 1))
    return tokens


def extract_lexical_probe_terms(query: str, max_terms: int = 6) -> list[str]:
    if max_terms <= 0:
        return []
    identifiers, words, phrases, bigrams = [], [], [], []
    for word in dict.fromkeys(_WORD.findall(query)):
        if word.lower() in _STOP or not any(ch.isalnum() for ch in word):
            continue
        if word.isascii():
            technical = not word.isalpha() or sum(ch.isupper() for ch in word) >= 2
            (identifiers if technical else words).append(word)
        else:
            # Prefer specific phrases, then shorter probes that survive changes in context.
            width = min(4, len(word))
            phrases.extend(word[i:i + width] for i in range(len(word) - width + 1))
            bigrams.extend(word[i:i + 2] for i in range(len(word) - 1))

    probes = {}
    for group in (identifiers, words):
        for variant in (str, str.upper, str.lower):
            for word in group:
                probes[variant(word)] = None
                if len(probes) == max_terms:
                    return list(probes)
    for term in phrases + bigrams:
        if term[0] not in _STOP and term[-1] not in _STOP:
            probes[term] = None
            if len(probes) == max_terms:
                break
    return list(probes)


def fetch_lexical_chunk_rows(
    collection, *, where: dict, query: str, limit: int = 40, max_terms: int = 6,
) -> tuple[list[str], list[str], list[dict]]:
    terms = extract_lexical_probe_terms(query, max_terms)
    if not terms or limit <= 0:
        logger.debug("Skipping lexical lookup without probes or candidate budget")
        return [], [], []
    filters = [{"$contains": term} for term in terms]
    where_doc = filters[0] if len(filters) == 1 else {"$or": filters}
    try:
        result = collection.get(where=where, where_document=where_doc, limit=limit,
                                include=["documents", "metadatas"])
    except Exception as exc:
        logger.warning("Chroma lexical filter failed (%s); skipping lexical lookup", type(exc).__name__)
        return [], [], []
    if not isinstance(result, dict) or not isinstance(result.get("ids"), list):
        return [], [], []
    docs, metas = result.get("documents"), result.get("metadatas")
    if not isinstance(docs, list) or not isinstance(metas, list):
        return [], [], []
    return result["ids"][:limit], docs[:limit], metas[:limit]


def score_bm25_documents(
    query: str, docs: Sequence[tuple[str, str, str]], *, k1: float = 1.5, b: float = 0.75,
) -> dict[str, float]:
    """Compute smoothed BM25 using only the authorized candidate pool as the corpus."""
    terms = set(tokenize_hybrid_text(query))
    if not docs or not terms:
        return {cid: 0.0 for cid, _, _ in docs}
    frequencies = {}
    df = Counter()
    for cid, title, content in docs:
        counts = Counter(tokenize_hybrid_text(content))
        for token in tokenize_hybrid_text(title):
            counts[token] += 1.5
        frequencies[cid] = counts
        df.update(terms.intersection(counts))
    n = len(frequencies)
    avgdl = sum(counts.total() for counts in frequencies.values()) / n or 1.0
    idf = {term: math.log1p((n - freq + 0.5) / (freq + 0.5)) for term, freq in df.items()}
    scores = {}
    for cid, counts in frequencies.items():
        norm = k1 * (1 - b + b * counts.total() / avgdl)
        raw = sum(idf[t] * tf * (k1 + 1) / (tf + norm) for t, tf in counts.items() if t in idf)
        scores[cid] = raw / (raw + 1.5)
    return scores


def fuse_ranked_candidates_rrf(
    vector_ids: Sequence[str], lexical_ids: Sequence[str], *, k: int = 60,
    vector_weight: float = 1.0, lexical_weight: float = 0.85,
) -> tuple[list[str], dict[str, float], dict[str, str]]:
    scores, channels = {}, {}
    for ids, weight, channel in ((vector_ids, vector_weight, "vector"), (lexical_ids, lexical_weight, "lexical")):
        for rank, cid in enumerate(dict.fromkeys(ids), 1):
            scores[cid] = scores.get(cid, 0.0) + weight / (k + rank)
            channels[cid] = "hybrid" if cid in channels else channel
    # Stable sort preserves vector order for ties, then lexical order.
    return sorted(scores, key=scores.get, reverse=True), scores, channels
