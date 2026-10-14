/** Exact opt-in only: an omitted flag retains the reviewed legacy private path.
 * Selection never widens canonical settings consent or touches beta storage. */
export function selectOwnerContextFactory(env, legacyFactory, context72Factory) {
  return env?.OWNER_BETA_CONTEXT_72H_ENABLED === '1' ? context72Factory : legacyFactory;
}
