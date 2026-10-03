export type MessageTemplate = {
  id: string;
  name: string;
  body: string;
  starter?: boolean;
};

export type MessageTemplateContext = {
  alias: string;
  licenseId: string;
  leaseEnd: string;
};

export type MessageStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const TEMPLATE_STORAGE_PREFIX = "nodehub.message.templates.v1:";
const DRAFT_STORAGE_PREFIX = "nodehub.message.draft.v1:";
const RECEIPT_STORAGE_PREFIX = "nodehub.message.delivery-receipt.v1:";
const MAX_TEMPLATES = 40;
const MAX_TEMPLATE_NAME = 80;
const MAX_TEMPLATE_BODY = 5000;
const SAFE_ID = /^[A-Za-z0-9:_./-]{1,240}$/;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export const STARTER_MESSAGE_TEMPLATES: readonly MessageTemplate[] = Object.freeze([
  Object.freeze({
    id: "starter-uptime-check",
    name: "Uptime check-in",
    body: "Hi — I’m reviewing {{alias}} ({{licenseId}}). Could you confirm the current node status and any expected maintenance? Lease ends {{leaseEnd}}.",
    starter: true,
  }),
  Object.freeze({
    id: "starter-maintenance-window",
    name: "Maintenance window",
    body: "Hi — please let me know if {{alias}} will be unavailable during a planned maintenance window. I’m tracking the license through {{leaseEnd}}.",
    starter: true,
  }),
  Object.freeze({
    id: "starter-follow-up",
    name: "Follow up",
    body: "Following up on the node assigned to {{alias}} ({{licenseId}}). Is there an update on its reporting status?",
    starter: true,
  }),
]);

function storageFor(storage?: MessageStorage): MessageStorage | null {
  if (storage) return storage;
  if (typeof window === "undefined") return null;
  try { return window.localStorage; } catch { return null; }
}

function storageKey(prefix: string, identity: string) {
  return prefix + encodeURIComponent(identity);
}

/** Consume a verified delivery once; later edits, even identical text, stay put. */
export function acceptMessageDeliveryReceipt(identity: string, thread: string, messageId: string) {
  const source = storageFor();
  try {
    const key = storageKey(RECEIPT_STORAGE_PREFIX, `${identity}:${thread}`);
    if (source?.getItem(key) === messageId) return false;
    source?.setItem(key, messageId);
  } catch { /* the component also guards repeated processing in memory */ }
  return true;
}

function validTemplate(value: unknown): value is MessageTemplate {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<MessageTemplate>;
  return typeof candidate.id === "string"
    && /^[A-Za-z0-9_-]{1,96}$/.test(candidate.id)
    && typeof candidate.name === "string"
    && candidate.name.trim().length > 0
    && candidate.name.length <= MAX_TEMPLATE_NAME
    && !CONTROL_CHARACTERS.test(candidate.name)
    && typeof candidate.body === "string"
    && candidate.body.trim().length > 0
    && candidate.body.length <= MAX_TEMPLATE_BODY
    && !CONTROL_CHARACTERS.test(candidate.body)
    && candidate.starter !== true;
}

function readCustomTemplates(identity: string, storage?: MessageStorage) {
  const source = storageFor(storage);
  if (!source || !SAFE_ID.test(identity)) return [];
  try {
    const value = JSON.parse(source.getItem(storageKey(TEMPLATE_STORAGE_PREFIX, identity)) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter(validTemplate).slice(0, MAX_TEMPLATES).map(template => ({
      id: template.id,
      name: template.name.trim(),
      body: template.body,
    }));
  } catch { return []; }
}

function writeCustomTemplates(identity: string, templates: MessageTemplate[], storage?: MessageStorage) {
  const source = storageFor(storage);
  if (!source || !SAFE_ID.test(identity)) return false;
  try {
    source.setItem(storageKey(TEMPLATE_STORAGE_PREFIX, identity), JSON.stringify(templates.slice(0, MAX_TEMPLATES)));
    return true;
  } catch { return false; }
}

export function listMessageTemplates(identity: string, storage?: MessageStorage) {
  return [...STARTER_MESSAGE_TEMPLATES, ...readCustomTemplates(identity, storage)];
}

export function saveMessageTemplate(identity: string, name: string, body: string, storage?: MessageStorage) {
  const trimmedName = name.trim();
  const trimmedBody = body.trim();
  if (!SAFE_ID.test(identity) || !trimmedName || trimmedName.length > MAX_TEMPLATE_NAME || CONTROL_CHARACTERS.test(trimmedName)) return null;
  if (!trimmedBody || trimmedBody.length > MAX_TEMPLATE_BODY || CONTROL_CHARACTERS.test(trimmedBody)) return null;
  const template: MessageTemplate = {
    id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: trimmedName,
    body: trimmedBody,
  };
  const custom = readCustomTemplates(identity, storage);
  return writeCustomTemplates(identity, [template, ...custom], storage) ? template : null;
}

export function removeMessageTemplate(identity: string, templateId: string, storage?: MessageStorage) {
  if (!SAFE_ID.test(identity) || !/^[A-Za-z0-9_-]{1,96}$/.test(templateId)) return false;
  const custom = readCustomTemplates(identity, storage);
  const next = custom.filter(template => template.id !== templateId);
  if (next.length === custom.length) return false;
  return writeCustomTemplates(identity, next, storage);
}

export function renderMessageTemplate(body: string, context: MessageTemplateContext) {
  return body.replace(/\{\{\s*(alias|licenseId|leaseEnd)\s*\}\}/g, (_match, key: keyof MessageTemplateContext) => context[key]);
}

export function readMessageDraft(identity: string, licenseId: string, storage?: MessageStorage) {
  const source = storageFor(storage);
  if (!source || !SAFE_ID.test(identity) || !SAFE_ID.test(licenseId)) return "";
  try {
    const value = source.getItem(storageKey(DRAFT_STORAGE_PREFIX, `${identity}:${licenseId}`));
    return typeof value === "string" && value.length <= MAX_TEMPLATE_BODY && !CONTROL_CHARACTERS.test(value) ? value : "";
  } catch { return ""; }
}

export function writeMessageDraft(identity: string, licenseId: string, body: string, storage?: MessageStorage) {
  const source = storageFor(storage);
  if (!source || !SAFE_ID.test(identity) || !SAFE_ID.test(licenseId) || body.length > MAX_TEMPLATE_BODY || CONTROL_CHARACTERS.test(body)) return false;
  try {
    if (!body) source.removeItem(storageKey(DRAFT_STORAGE_PREFIX, `${identity}:${licenseId}`));
    else source.setItem(storageKey(DRAFT_STORAGE_PREFIX, `${identity}:${licenseId}`), body);
    return true;
  } catch { return false; }
}

export function clearMessageDraft(identity: string, licenseId: string, storage?: MessageStorage) {
  const source = storageFor(storage);
  if (!source || !SAFE_ID.test(identity) || !SAFE_ID.test(licenseId)) return false;
  try { source.removeItem(storageKey(DRAFT_STORAGE_PREFIX, `${identity}:${licenseId}`)); return true; } catch { return false; }
}
