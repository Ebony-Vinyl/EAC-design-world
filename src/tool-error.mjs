// Keep the public failure details identical across HTTP, remote host and MCP.
export function toolErrorDetails(error) {
  if (typeof error.code !== 'string') return {};
  if (error.code === 'HISTORY_MEDIA_MISSING' && Array.isArray(error.missingMedia)) {
    return { code: error.code, missingMedia: error.missingMedia.filter(name => typeof name === 'string') };
  }
  return { code: error.code };
}
