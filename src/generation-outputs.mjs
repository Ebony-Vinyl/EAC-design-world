// A provider may return one media object or a batch. Preserve the order of the
// response and the legacy first result without issuing another generation call.
export const maxMediaOutputs = 4;

export function mediaFiles(result, field) {
  const plural = result[`${field}s`], single = result[field];
  const files = plural ?? (Array.isArray(single) ? single : [single]);
  if ((plural != null && single != null) || !Array.isArray(files) || !files.length || files.length > maxMediaOutputs
    || files.some(file => !file || typeof file.url !== 'string')) throw new Error('fal 返回的候选数量与请求不符');
  return files;
}

export function mediaBatch(job) {
  return job.generation?.binding?.protocol === 'fal-queue' && ['voice', 'video-generate'].includes(job.type);
}

export function selectedOutput(result, index = 0) {
  const outputs = result.outputs ?? [result];
  if (!Number.isInteger(index) || index < 0 || index >= outputs.length) throw new Error('候选序号无效，请重新选择');
  return outputs[index];
}

export async function saveMediaOutputs(options, save, discard) {
  const { outputs, port, signal, receipt } = options;
  signal.throwIfAborted();
  if (port && !receipt) await port.checkpoint({ kind: 'output_sources', outputs });
  const results = [];
  try {
    for (const output of outputs) {
      signal.throwIfAborted();
      results.push(await save({ ...options, output }));
    }
    signal.throwIfAborted();
    return results.length === 1 ? results[0] : { ...results[0], outputs: results };
  } catch (error) {
    // The engine owns unpublished output directories when a recovery port exists.
    if (!port) await Promise.allSettled(results.map(result => discard(result.path)));
    throw error;
  }
}

// Keep only times and offsets into the submitted text. Provider metadata and
// arbitrary response text must never become public job or transcript fields.
export function speechTiming(input, text) {
  if (!Array.isArray(input) || !input.length || input.length > 1000) return;
  const timing = [];
  let cursor = 0;
  for (const row of input) {
    const word = row?.text ?? row?.word;
    if (typeof word !== 'string' || !word.trim()) return;
    const offset = text.indexOf(word.trim(), cursor);
    if (offset < 0 || text.slice(cursor, offset).trim()) return;
    cursor = offset + word.trim().length;
    timing.push([row.start, row.end, offset, cursor]);
  }
  if (!text.slice(cursor).trim() && validSpeechTiming(timing, text)) return timing;
}

export function validSpeechTiming(timing, text, duration = 600) {
  if (!Array.isArray(timing) || !timing.length || timing.length > 1000) return false;
  let time = 0, cursor = 0;
  for (const row of timing) {
    if (!Array.isArray(row) || row.length !== 4) return false;
    const [start, end, from, to] = row;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < time || start >= end || end > duration
      || !Number.isInteger(from) || !Number.isInteger(to) || from < cursor || to <= from || to > (text?.length ?? 5000)
      || text?.slice(cursor, from).trim()) return false;
    time = end;
    cursor = to;
  }
  return !text?.slice(cursor).trim();
}
