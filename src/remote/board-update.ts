import type { StatusDrafter } from '../core/operations/board-update.js';
import { staticCapabilities } from './capabilities.js';
import { mappingKeyNames } from './config-file.js';
import { findProvider } from './registry.js';
import { scaffoldMapping } from './scaffold.js';

/**
 * The status drafter that `lpm board update` passes to `planBoardUpdate`.
 *
 * A migration that adds a status to the board config leaves each remote
 * without a mapping for the status, and `openRemote` refuses a remote whose
 * status mapping is not total. This drafter gives the new status the value
 * that `lpm remote add` would draft for it: `scaffoldMapping` over the updated
 * config, with the provider's capabilities and its standard vocabulary.
 *
 * It returns null for an unknown provider, and for a draft that is a `TODO:`
 * marker, because the provider states no convention for the status. The
 * update then lists the status as a gap that a person maps by hand.
 * @see docs/board-updates.md
 */
export const draftRemoteStatus: StatusDrafter = ({ config, provider: name, status }) => {
  const provider = findProvider(name);
  if (!provider) return null;
  const mappingKeys = mappingKeyNames(provider);
  const { mapping } = scaffoldMapping(config, staticCapabilities(provider.capabilities), {
    provider: name,
    ...(provider.standardVocabulary !== undefined ? { vocabulary: provider.standardVocabulary } : {}),
    ...(mappingKeys.length > 0 ? { mappingKeys } : {}),
  });
  const value = (mapping.statuses as Record<string, unknown> | undefined)?.[status];
  if (value === undefined || JSON.stringify(value).includes('TODO:')) return null;
  return value;
};
