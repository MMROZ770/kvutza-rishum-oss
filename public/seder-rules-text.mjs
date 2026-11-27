// round 23: the seder time rules in words (docs/decisions.md, "זמני הסדרים: כללים"). The same words on the settings screen
// (public/screens/seder-rules.mjs), in the assistant's cards and in MCP (src/seder-rules.mjs), so a rule reads the same everywhere.
import { hebrewDate } from './hebrew.mjs';

/** weekday 0 = Sunday ... 6 = Saturday night (a seder on Saturday is held after Shabbat, as in the weekly table) */
export const DAY_WORDS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'מוצ״ש'];
export const SEASON_WORDS = { all: 'כל השנה', winter: 'שעון חורף', summer: 'שעון קיץ' };
/** a seder's own season (next to its dates): "only in winter time" and so on */
export const SEDER_SEASON_WORDS = { all: 'תמיד', winter: 'רק בשעון חורף', summer: 'רק בשעון קיץ' };

const joinAnd = list => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} ו${list.at(-1)}`);

/**
 * When a rule applies, in words: "בימי שני וחמישי, ובראש חודש · בשעון חורף · מ־… עד …".
 * @param {{ weekdays?: number[], roshChodesh?: boolean, fromDate?: string|null, untilDate?: string|null, season?: string }} rule
 */
export function ruleWhenText({ weekdays = [], roshChodesh = false, fromDate = null, untilDate = null, season = 'all' } = {}) {
  const days = [...new Set((weekdays ?? []).map(Number))].filter(d => d >= 0 && d <= 6).sort((a, b) => a - b);
  const parts = [];
  if (days.length === 7 || (!days.length && !roshChodesh)) parts.push('כל הימים');
  else if (!days.length) parts.push('רק בראש חודש');
  else parts.push(`${days.length === 1 ? 'ביום' : 'בימי'} ${joinAnd(days.map(d => DAY_WORDS[d]))}${roshChodesh ? ', ובראש חודש' : ''}`);
  if (season === 'winter' || season === 'summer') parts.push(`ב${SEASON_WORDS[season]}`);
  if (fromDate && untilDate) parts.push(`מ־${hebrewDate(fromDate)} עד ${hebrewDate(untilDate)}`);
  else if (fromDate) parts.push(`מ־${hebrewDate(fromDate)}`);
  else if (untilDate) parts.push(`עד ${hebrewDate(untilDate)}`);
  return parts.join(' · ');
}

/** what a rule changes, in words: "מתחיל ב־11:15", "מסתיים ב־18:45", or both */
export function ruleChangeText({ startsAt = null, endsAt = null } = {}) {
  if (startsAt && endsAt) return `מתחיל ב־${startsAt} ומסתיים ב־${endsAt}`;
  if (startsAt) return `מתחיל ב־${startsAt}`;
  if (endsAt) return `מסתיים ב־${endsAt}`;
  return '';
}

/** the whole rule in one line: "נגלה בוקר: מתחיל ב־11:15, בימי שני וחמישי, ובראש חודש" */
export const ruleText = (rule, sederName = rule?.sederName ?? '') => `${sederName ? `${sederName}: ` : ''}${ruleChangeText(rule)}, ${ruleWhenText(rule)}`;
