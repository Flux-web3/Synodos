import type { EventComparison, QualityCheck } from '@synodos/domain/analysis';
import type { Draft } from './analyses';
import { pct, points } from './format';

/** One line, with characters that would break a Markdown table or start markup escaped. */
const line = (s: string) =>
  s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([\\|`*_<>[\]])/g, '\\$1');

export function analysisMarkdown(d: Draft, c: EventComparison, checks: QualityCheck[]): string {
  const list = (stance: 'FOR' | 'AGAINST') => {
    const items = d.evidence.filter((e) => e.stance === stance);
    return items.length
      ? items.map((e) => `- ${line(e.text)} (${line(e.source) || 'no source recorded'})`).join('\n')
      : '- None recorded';
  };
  return `# ${line(d.question)}

Exported from SYNODOS on ${new Date().toISOString()}. ${d.synthetic ? 'SIMULATED, fictional event.' : 'Values were supplied by the user and not verified.'} Not advice.

- Venue: ${line(d.venue) || 'not recorded'}
- Deadline: ${d.deadline || 'not recorded'}
- Prices: ${line(d.priceBasis) || 'type not stated'}, seen ${d.pricesObservedAt || 'at an unrecorded time'} (device time)
- Linked SYNODOS event: ${d.linkedEvent ? line(d.linkedEvent.title) : 'none'}

## Estimate against price (before fees)

| Outcome | Price implies | Without margin | My estimate | Range | Difference |
| --- | --- | --- | --- | --- | --- |
${c.outcomes.map((o) => `| ${line(o.label)} | ${pct(o.price)} | ${pct(o.normalised)} | ${pct(o.estimate)} | ${o.low && o.high ? `${pct(o.low)}–${pct(o.high)}` : '—'} | ${points(o.difference)} |`).join('\n')}

## Supporting evidence

${list('FOR')}

## Contradicting evidence

${list('AGAINST')}

## Assumptions

${line(d.assumptions) || 'None recorded'}

## Catalysts and what would change this

${line(d.wouldChange) || 'None recorded'}

## Resolution

${line(d.resolutionCriteria) || 'No criteria recorded'}

Source: ${line(d.resolutionSource) || 'not recorded'}

## Input checks

${checks.map((k) => `- ${k.state}: ${k.label}. ${line(k.detail)}`).join('\n')}
`;
}

export function downloadText(name: string, type: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
