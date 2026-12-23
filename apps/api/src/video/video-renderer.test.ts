import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MockVideoProvider } from './providers/mock-video.provider.js';
import { FfmpegRenderer, RenderError } from './video-renderer.js';

const job = async () => {
  const out = await new MockVideoProvider().generate({
    model: 'mock-video',
    prompt: 'x',
    aspect: '1:1',
    durationSec: 3,
    palette: [],
  });
  if (out.kind !== 'frames') throw new Error('expected frames');
  return { ...out, durationSec: 3, fps: 12, fadeInSec: 0, fadeOutSec: 0 };
};

/** Executables that ignore FFmpeg arguments: one hangs, one exits 0 without writing output. */
const dir = mkdtempSync(join(tmpdir(), 'amos-fake-ffmpeg-'));
const script = (name: string, body: string) => {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
};
const hangs = script('hangs', 'sleep 5');
const silent = script('silent', 'exit 0');

describe('FfmpegRenderer', () => {
  it('reports a missing FFmpeg binary as unavailable (no shell fallback)', async () => {
    const r = new FfmpegRenderer('/nonexistent/ffmpeg-binary', 5000);
    await expect(r.render(await job())).rejects.toMatchObject({ reason: 'unavailable' });
  });

  it('kills a render that exceeds its time limit', async () => {
    const r = new FfmpegRenderer(hangs, 200);
    const err = await r.render(await job()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RenderError);
    expect((err as RenderError).reason).toBe('timeout');
  });

  it('treats a successful exit without output as a failure', async () => {
    const err = await new FfmpegRenderer(silent, 5000).render(await job()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RenderError);
    expect((err as RenderError).reason).toBe('failed');
  });

  it('bounds concurrent renders', async () => {
    const r = new FfmpegRenderer(hangs, 300, 1);
    const j = await job();
    const first = r.render(j).catch(() => null);
    await expect(r.render(j)).rejects.toMatchObject({ reason: 'busy' });
    await first;
  });
});
