/**
 * 端侧 embedding 运行时（浏览器/WebView 内真实编码器，P0-2）。
 *
 * 把桌面原型 `scripts/prototype_local_embedding.ts` 的加载/编码逻辑搬进 App：
 * - 动态 `import('@huggingface/transformers')` 懒加载（打包为独立 chunk，不进首屏）；
 *   Vite 客户端构建经 exports 的 `default` 条件解析到 `transformers.web.js`（浏览器版）。
 * - 浏览器内从远程下载模型、用 Cache API 缓存模型与 WASM（断网后可复用，支撑离线检索）。
 * - 复用 `DEFAULT_LOCAL_EMBEDDING_PROFILE` 的模型与维度，保证与端侧索引/回填版本一致。
 *
 * 仅做检索级 embedding（384 维），不涉及端侧 LLM 生成（属 Phase 2，明确不在本轮）。
 */
import { DEFAULT_LOCAL_EMBEDDING_PROFILE } from './localEmbeddingModelManager';

type PooledTensor = { data: ArrayLike<number>; dims: number[] };
type FeatureExtractor = (
  texts: string | string[],
  options: { pooling: 'mean'; normalize: boolean },
) => Promise<PooledTensor>;

let extractorPromise: Promise<FeatureExtractor> | null = null;
const TRANSFORMERS_BROWSER_CACHE_KEY = 'transformers-cache';
export const MODELSCOPE_LOCAL_EMBEDDING_REMOTE_HOST = 'https://modelscope.cn/models/';
export const MODELSCOPE_LOCAL_EMBEDDING_REMOTE_PATH_TEMPLATE = '{model}/resolve/{revision}/';

export type LocalEmbeddingRemoteSourceConfig = {
  remoteHost: string;
  remotePathTemplate: string;
};

export type LocalEmbeddingLoadProgress = {
  status: string;
  file?: string;
  name?: string;
  progress?: number;
  loaded?: number;
  total?: number;
};

type LocalEmbeddingLoadOptions = {
  allowRemoteDownload?: boolean;
  onProgress?: (progress: LocalEmbeddingLoadProgress) => void;
};

const normalizeLoadProgress = (value: unknown): LocalEmbeddingLoadProgress => {
  if (!value || typeof value !== 'object') {
    return { status: 'progress' };
  }
  const progress = value as Partial<LocalEmbeddingLoadProgress>;
  return {
    status: typeof progress.status === 'string' ? progress.status : 'progress',
    file: typeof progress.file === 'string' ? progress.file : undefined,
    name: typeof progress.name === 'string' ? progress.name : undefined,
    progress: typeof progress.progress === 'number' ? progress.progress : undefined,
    loaded: typeof progress.loaded === 'number' ? progress.loaded : undefined,
    total: typeof progress.total === 'number' ? progress.total : undefined,
  };
};

export const resolveLocalEmbeddingRemoteSource = (
  env: Pick<ImportMetaEnv, 'VITE_LOCAL_EMBEDDING_REMOTE_HOST' | 'VITE_LOCAL_EMBEDDING_REMOTE_PATH_TEMPLATE'>,
): LocalEmbeddingRemoteSourceConfig | null => {
  const remoteHost = env.VITE_LOCAL_EMBEDDING_REMOTE_HOST?.trim();
  const remotePathTemplate = env.VITE_LOCAL_EMBEDDING_REMOTE_PATH_TEMPLATE?.trim();
  if (!remoteHost && !remotePathTemplate) {
    return null;
  }
  if (!remoteHost || !remotePathTemplate) {
    throw new Error('端侧语义模型源配置不完整：REMOTE_HOST 和 REMOTE_PATH_TEMPLATE 必须同时配置。');
  }
  return { remoteHost, remotePathTemplate };
};

export const buildLocalEmbeddingModelFileUrl = (
  source: LocalEmbeddingRemoteSourceConfig,
  filePath: string,
  model = DEFAULT_LOCAL_EMBEDDING_PROFILE.embeddingModel,
  revision = 'main',
): string => {
  const host = source.remoteHost.endsWith('/') ? source.remoteHost : `${source.remoteHost}/`;
  const pathPrefix = source.remotePathTemplate
    .replaceAll('{model}', model)
    .replaceAll('{revision}', revision);
  const normalizedPrefix = pathPrefix.startsWith('/') ? pathPrefix.slice(1) : pathPrefix;
  const normalizedFilePath = filePath.startsWith('/') ? filePath.slice(1) : filePath;
  return new URL(`${normalizedPrefix}${normalizedFilePath}`, host).toString();
};

export const assertLocalEmbeddingCacheAvailable = (): void => {
  if (typeof caches === 'undefined') {
    throw new Error(
      '当前页面无法使用浏览器缓存。电脑浏览器请通过 http://localhost:5173 或 http://127.0.0.1:5173 打开；不要使用局域网 IP，并退出无痕/隐私模式后重试。',
    );
  }
};

const loadExtractor = (options?: LocalEmbeddingLoadOptions): Promise<FeatureExtractor> => {
  if (!extractorPromise) {
    // A partial browser cache can still trigger network requests for weights or WASM.
    if (options?.allowRemoteDownload === false) {
      return Promise.reject(new Error('本机语义模型尚未载入，本次仅使用词法检索。'));
    }
    const loading = (async () => {
      assertLocalEmbeddingCacheAvailable();
      const { env, pipeline } = await import('@huggingface/transformers');
      // 浏览器内：允许远程下载、禁用本地文件路径、用 Cache API 缓存模型（含 WASM）。
      env.allowRemoteModels = true;
      env.allowLocalModels = false;
      env.useBrowserCache = true;
      const remoteSource = resolveLocalEmbeddingRemoteSource(import.meta.env);
      if (remoteSource) {
        env.remoteHost = remoteSource.remoteHost;
        env.remotePathTemplate = remoteSource.remotePathTemplate;
      }
      const extractorOptions = {
        // 显式 q8 量化：与桌面评测脚本对齐，避免「浏览器 wasm 默认 q8 / Node 默认 fp32」导致向量不同源。
        dtype: 'q8' as const,
        ...(options?.onProgress
          ? {
              progress_callback: (progress: unknown) =>
                options.onProgress?.(normalizeLoadProgress(progress)),
            }
          : {}),
      };
      const extractor = await pipeline(
        'feature-extraction',
        DEFAULT_LOCAL_EMBEDDING_PROFILE.embeddingModel,
        extractorOptions,
      );
      return extractor as unknown as FeatureExtractor;
    })().catch((error: unknown) => {
      // 加载失败后清空缓存的 promise，允许下次重试。
      if (extractorPromise === loading) extractorPromise = null;
      throw error;
    });
    extractorPromise = loading;
  }
  return extractorPromise;
};

const tensorToVectors = (data: ArrayLike<number>, batchSize: number, dimension: number): number[][] =>
  Array.from({ length: batchSize }, (_, row) => {
    const start = row * dimension;
    return Array.from({ length: dimension }, (_, col) => Number(data[start + col]));
  });

/**
 * 估算端侧模型在浏览器存储里的真实占用。
 * 近似取整个 origin 的存储用量（模型权重 + WASM 为绝对大头），避免遍历 Cache 读全量字节。
 */
const estimateLocalEmbeddingCacheBytes = async (): Promise<number> => {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      const { usage } = await navigator.storage.estimate();
      return typeof usage === 'number' ? usage : 0;
    }
  } catch {
    // 估算失败不阻断主流程。
  }
  return 0;
};

/** 预加载端侧 embedding 模型（首次从远程下载并写入浏览器缓存）。返回真实缓存占用。 */
export const loadLocalEmbeddingModel = async (
  options?: LocalEmbeddingLoadOptions,
): Promise<{ cacheBytes: number }> => {
  await loadExtractor(options);
  return { cacheBytes: await estimateLocalEmbeddingCacheBytes() };
};

/** 对一批文本编码为 384 维向量（mean pooling + normalize），与端侧 chunk 向量同构。 */
export const embedTexts = async (texts: string[], options?: LocalEmbeddingLoadOptions): Promise<number[][]> => {
  if (texts.length === 0) {
    return [];
  }
  const extractor = await loadExtractor(options);
  const output = await extractor(texts, { pooling: 'mean', normalize: true });
  if (output.dims.length !== 2) {
    throw new Error(`Expected 2D pooled embeddings, got ${output.dims.join('x')}`);
  }
  const [batchSize, dimension] = output.dims;
  return tensorToVectors(output.data, batchSize, dimension);
};

/** 当前会话是否已触发过模型加载（避免重复 UI 触发）。 */
export const isLocalEmbeddingModelLoading = (): boolean => extractorPromise !== null;

export const disposeLocalEmbeddingRuntime = async (): Promise<void> => {
  const loading = extractorPromise;
  extractorPromise = null;
  if (!loading) return;
  const extractor = await loading.catch(() => null);
  if (extractor && 'dispose' in extractor && typeof extractor.dispose === 'function') {
    await extractor.dispose();
  }
};

export const deleteLocalEmbeddingRuntimeCache = async (): Promise<boolean> => {
  await disposeLocalEmbeddingRuntime();
  if (typeof caches === 'undefined') {
    return false;
  }
  return caches.delete(TRANSFORMERS_BROWSER_CACHE_KEY);
};
