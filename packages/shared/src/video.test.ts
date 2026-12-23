import { describe, expect, it } from 'vitest';
import { buildSubtitles, qcReviewSchema, toSrt, toWebVtt } from './video.js';

describe('subtitles', () => {
  it('builds non-overlapping cues within the duration, max two lines of 42 chars', () => {
    const script = 'Fresh cold brew for long study nights. '.repeat(8);
    const cues = buildSubtitles(script, 15);
    expect(cues.length).toBeGreaterThan(2);
    expect(cues[0]?.start).toBe(0);
    expect(cues.at(-1)?.end).toBe(15);
    for (const [i, c] of cues.entries()) {
      expect(c.end).toBeGreaterThan(c.start);
      if (i > 0) expect(c.start).toBeGreaterThanOrEqual(cues[i - 1]?.end ?? 0);
      const lines = c.text.split('\n');
      expect(lines.length).toBeLessThanOrEqual(2);
      for (const l of lines) expect(l.length).toBeLessThanOrEqual(42);
    }
  });

  it('handles empty scripts and very short videos', () => {
    expect(buildSubtitles('   ', 10)).toEqual([]);
    const cues = buildSubtitles('one two three four five six seven eight nine ten '.repeat(20), 3);
    expect(cues.length).toBeLessThanOrEqual(3);
    expect(cues.at(-1)?.end).toBe(3);
  });

  it('formats WebVTT and SRT and neutralises markup and cue separators', () => {
    const cues = [{ start: 0, end: 1.5, text: '<script>x</script> & --> y' }];
    const vtt = toWebVtt(cues);
    expect(vtt.startsWith('WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.500\n')).toBe(true);
    expect(vtt).toContain('&lt;script>x&lt;/script> &amp; —> y');
    expect(toSrt(cues)).toContain('00:00:00,000 --> 00:00:01,500');
    expect(toSrt(cues)).not.toContain('& --> y');
  });

  it('supports Arabic text', () => {
    const cues = buildSubtitles('قهوة باردة طازجة لليالي الدراسة الطويلة', 4);
    expect(cues[0]?.text).toContain('قهوة');
  });

  it('requires every manual QC item to be stated', () => {
    expect(qcReviewSchema.safeParse({ manual: { rightsCleared: true } }).success).toBe(false);
  });
});
