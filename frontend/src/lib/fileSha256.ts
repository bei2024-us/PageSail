export const computeFileSha256 = async (file: Blob): Promise<string | null> => {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    return null;
  }
  try {
    const buffer = await file.arrayBuffer();
    const hash = await subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hash))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
};
