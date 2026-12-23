import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface RenderJob {
  frames: Buffer[];
  width: number;
  height: number;
  durationSec: number;
  fps: number;
  fadeInSec: number;
  fadeOutSec: number;
}

export class RenderError extends Error {
  constructor(
    readonly reason: 'unavailable' | 'timeout' | 'failed' | 'busy',
    message: string,
  ) {
    super(message);
  }
}

/** Renders storyboard frames to a video. Abstract so tests and other engines can replace it. */
export abstract class VideoRenderer {
  abstract render(job: RenderJob): Promise<Buffer>;
}

/**
 * FFmpeg renderer (ADR-0016). FFmpeg runs as a separate process (no linking; an LGPL build is
 * sufficient) with a fixed argument list — never a shell, never user text in arguments — inside a
 * private temp directory that is always removed. Output is WebM (VP8), which LGPL builds include.
 * Concurrency and wall-clock time are bounded.
 */
export class FfmpegRenderer extends VideoRenderer {
  private running = 0;

  constructor(
    private readonly binary: string,
    private readonly timeoutMs: number,
    private readonly maxConcurrent = 2,
  ) {
    super();
  }

  async render(job: RenderJob): Promise<Buffer> {
    if (this.running >= this.maxConcurrent)
      throw new RenderError('busy', 'Too many videos are rendering; try again shortly.');
    this.running++;
    const dir = await mkdtemp(join(tmpdir(), 'amos-render-'));
    try {
      const perFrame = job.durationSec / job.frames.length;
      for (const [i, f] of job.frames.entries())
        await writeFile(join(dir, `f${String(i).padStart(4, '0')}.png`), f);
      const filters = [`scale=${String(job.width)}:${String(job.height)}`, 'format=yuv420p'];
      if (job.fadeInSec > 0) filters.push(`fade=t=in:st=0:d=${job.fadeInSec.toFixed(2)}`);
      if (job.fadeOutSec > 0)
        filters.push(
          `fade=t=out:st=${Math.max(0, job.durationSec - job.fadeOutSec).toFixed(2)}:d=${job.fadeOutSec.toFixed(2)}`,
        );
      const out = join(dir, 'out.webm');
      const args = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-y',
        '-framerate',
        `1/${perFrame.toFixed(4)}`,
        '-i',
        join(dir, 'f%04d.png'),
        '-vf',
        filters.join(','),
        '-r',
        String(job.fps),
        '-t',
        String(job.durationSec),
        '-c:v',
        'libvpx',
        '-b:v',
        '400k',
        '-crf',
        '32',
        // Storyboards are mostly static: few keyframes keep files small.
        '-g',
        String(job.fps * 10),
        '-deadline',
        'realtime',
        '-cpu-used',
        '8',
        '-an',
        out,
      ];
      await this.run(args);
      const bytes = await readFile(out).catch(() => null);
      if (!bytes?.length) throw new RenderError('failed', 'FFmpeg produced no output.');
      return bytes;
    } finally {
      this.running--;
      await rm(dir, { recursive: true, force: true });
    }
  }

  private run(args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.binary, args, { shell: false, stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (d: Buffer) => {
        if (stderr.length < 2000) stderr += d.toString();
      });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new RenderError('timeout', 'Video rendering timed out.'));
      }, this.timeoutMs);
      child.on('error', (err: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(
          err.code === 'ENOENT'
            ? new RenderError('unavailable', 'FFmpeg is not installed on this server.')
            : new RenderError('failed', 'Video rendering failed to start.'),
        );
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else
          reject(
            new RenderError(
              'failed',
              `FFmpeg exited with ${String(code)}: ${stderr.slice(0, 300)}`,
            ),
          );
      });
    });
  }
}
