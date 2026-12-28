// Convert SRT or ASS text to WebVTT. ASS styling is dropped; line breaks are kept.
export function toVtt(text, codec) {
  const t = text.replace(/^﻿/, '').replace(/\r/g, '');
  if (/^WEBVTT/.test(t)) return t;
  if (codec === 'ass' || codec === 'ssa' || /^\[Script Info\]/m.test(t)) return assToVtt(t);
  // SRT files can carry ASS override tags such as {\an8}; WebVTT would show them as text.
  return 'WEBVTT\n\n' + t.replace(/(\d+:\d+:\d+),(\d+)/g, '$1.$2').replace(/\{\\[^}]*\}/g, '');
}

function assToVtt(t) {
  const lines = t.split('\n');
  const formatLine = lines.find((l) => /^Format:/.test(l) && /\bStart\b/.test(l) && /\bText\b/.test(l));
  const fields = (formatLine || 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text')
    .slice(7)
    .split(',')
    .map((f) => f.trim());
  const iStart = fields.indexOf('Start');
  const iEnd = fields.indexOf('End');
  const iText = fields.indexOf('Text');
  const stamp = (x) => {
    const [hr, m, sec] = x.trim().split(':');
    const [whole, frac = '0'] = sec.split('.');
    return `${hr.padStart(2, '0')}:${m.padStart(2, '0')}:${whole.padStart(2, '0')}.${frac.padEnd(3, '0').slice(0, 3)}`;
  };
  const cues = [];
  for (const l of lines) {
    if (!l.startsWith('Dialogue:')) continue;
    const parts = l.slice(9).split(',');
    const text = parts
      .slice(iText)
      .join(',')
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\N/gi, '\n')
      .replace(/\\h/g, ' ')
      .trim();
    if (!text) continue;
    const safe = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    cues.push([stamp(parts[iStart]), stamp(parts[iEnd]), safe]);
  }
  cues.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return 'WEBVTT\n\n' + cues.map(([a, b, x]) => `${a} --> ${b}\n${x}`).join('\n\n') + '\n';
}
