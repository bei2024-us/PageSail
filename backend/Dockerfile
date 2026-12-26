FROM python:3.12-slim AS builder

ARG PIP_INDEX_URL=https://mirrors.cloud.tencent.com/pypi/simple/
WORKDIR /build
RUN python -m venv /opt/venv
COPY requirements.txt constraints-deploy.txt ./
RUN /opt/venv/bin/pip install --no-cache-dir -i "${PIP_INDEX_URL}" \
    -r requirements.txt -c constraints-deploy.txt \
    && /opt/venv/bin/pip check

FROM python:3.12-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PATH="/opt/venv/bin:$PATH"
RUN groupadd -r -g 10001 appgroup \
    && useradd -r -u 10001 -g appgroup -d /app -s /sbin/nologin appuser \
    && mkdir -p /app /app/data /data/chroma \
    && chown -R appuser:appgroup /app /data/chroma
WORKDIR /app
COPY --from=builder --chown=appuser:appgroup /opt/venv /opt/venv
COPY --chown=appuser:appgroup . .
USER 10001:10001
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["python", "-c", "import sys, urllib.request; r = urllib.request.build_opener(urllib.request.ProxyHandler({})).open('http://127.0.0.1:8000/health', timeout=4); sys.exit(0 if r.status == 200 else 1)"]
CMD ["python", "-m", "uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
