import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

async function run(command, args) {
  const child = spawn(command, args, { windowsHide: true });
  const stdout = [], stderr = [];
  child.stdout.on('data', chunk => stdout.push(chunk));
  child.stderr.on('data', chunk => stderr.push(chunk));
  const [code] = await once(child, 'close');
  assert.equal(code, 0, `${command}: ${Buffer.concat(stderr).toString('utf8')}`);
  return Buffer.concat(stdout);
}

export async function fixture(args, path) {
  await run('ffmpeg', ['-hide_banner', '-y', '-loglevel', 'error', ...args, path]);
}

export async function rawFrame(path, at, width, height) {
  const buffer = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', String(at), '-i', path,
    '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  assert.ok(buffer.length >= width * height * 3, 'expected a full decodable frame');
  return buffer;
}

export function pixelAt(buffer, width, x, y) {
  const offset = (y * width + x) * 3;
  return { r: buffer[offset], g: buffer[offset + 1], b: buffer[offset + 2] };
}

export async function pngPixels(path) {
  const probe = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height', '-of', 'csv=p=0', path]);
  const [width, height] = probe.toString('utf8').trim().split(',').map(Number);
  const buffer = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', path,
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  assert.equal(buffer.length, width * height * 3, 'expected a complete RGB preview');
  return { buffer, width, height };
}
