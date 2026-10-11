import { normalizeMessageBody } from './license-messaging.mjs';

const invalid = () => Object.assign(new Error('COMMUNITY_BROADCAST_INVALID'), {code:'COMMUNITY_BROADCAST_INVALID',status:400});
const TOKEN = '{{license_name}}';
const categories = new Set(['welcome','check_in','useful_followup']);

// Reuse Broadcasts' message normalization. Substitution is deliberately not a
// template language: no expressions, caller data, transcript or private knowledge.
export function validateCommunityBroadcast(value) {
  if (value === null) return null;
  if (!value || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'category,template'
    || !categories.has(value.category) || typeof value.template !== 'string' || value.template.length > 1200) throw invalid();
  let template;
  try { template = normalizeMessageBody(value.template); } catch { throw invalid(); }
  const literal = template.replaceAll(TOKEN,'');
  if (!literal.trim() || /[{}]/.test(literal) || template.split(TOKEN).length > 5) throw invalid();
  return {category:value.category,template};
}

export function renderCommunityBroadcast(broadcast, target) {
  const {template} = validateCommunityBroadcast(broadcast);
  const alias = typeof target?.alias === 'string' ? target.alias.trim() : '';
  const name = alias.length > 0 && alias.length <= 80 && /^[\p{L}\p{M}\p{N} ._'’()-]+$/u.test(alias) ? alias : 'your node';
  return normalizeMessageBody(template.replaceAll(TOKEN,()=>name));
}
