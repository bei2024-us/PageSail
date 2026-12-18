/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_BACKEND_PROXY_TARGET?: string;
  readonly VITE_DEVICE_UUID?: string;
  readonly VITE_SHOW_RAG_TRACE?: string;
  readonly VITE_LOCAL_EMBEDDING_REMOTE_HOST?: string;
  readonly VITE_LOCAL_EMBEDDING_REMOTE_PATH_TEMPLATE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
