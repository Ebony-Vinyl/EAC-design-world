// Wait for encoded media time: stopping on a wall-clock timer can produce only
// a WebM header when Chromium is still starting the encoder under load.
export async function capturePreview(page, { size = 64, fps = 15, durationMs = 300 } = {}) {
  const { png, bytes } = await page.evaluate(async ({ size, fps, durationMs }) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const context = canvas.getContext('2d');
    context.fillStyle = '#3060d0';
    const stream = canvas.captureStream(fps);
    const chunks = [];
    let frame, timer;
    function paint() {
      context.fillRect(0, 0, size, size);
      frame = requestAnimationFrame(paint);
    }
    try {
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
      await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out recording the WebM preview fixture')), 10000);
        recorder.onerror = event => reject(event.error);
        recorder.onstop = resolve;
        recorder.ondataavailable = event => {
          chunks.push(event.data);
          if (recorder.state === 'recording' && event.timecode >= durationMs) recorder.stop();
        };
        recorder.start(100);
        paint();
      });
      const data = await new Blob(chunks).arrayBuffer();
      return { png: canvas.toDataURL(), bytes: [...new Uint8Array(data)] };
    } finally {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      stream.getTracks().forEach(track => track.stop());
    }
  }, { size, fps, durationMs });
  return { png, movie: Buffer.from(bytes) };
}

export function wave() {
  const samples = 4000, bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; ++i) bytes.writeInt16LE(Math.round(Math.sin(i / 16000 * 440 * Math.PI * 2) * 4000), 44 + i * 2);
  return bytes;
}
