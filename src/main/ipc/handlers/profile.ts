import { MAX_PROFILE_TOKENS, estimateTokens, profileForPrompt, type ProfileInfo } from '@shared/profile';
import type { profileRequests } from '@shared/ipc/profile';
import type { AreaHandlers, HandlerDeps } from './deps';

export function profileHandlers(d: HandlerDeps) {
  const { repos } = d;
  const profileInfo = (): ProfileInfo => {
    const markdown = repos.brainProfile.markdown();
    return {
      markdown,
      promptTokens: estimateTokens(profileForPrompt(markdown) ?? ''),
      maxTokens: MAX_PROFILE_TOKENS,
      updatedAt: repos.brainProfile.updatedAt(),
    };
  };

  return {
    'profile:get': () => profileInfo(),
    'profile:set': (r) => {
      const tokens = estimateTokens(profileForPrompt(r.markdown) ?? '');
      if (tokens > MAX_PROFILE_TOKENS)
        throw new Error(`The profile is about ${tokens} tokens; the limit is ${MAX_PROFILE_TOKENS}. Shorten it (hints in <!-- --> don't count).`);
      repos.brainProfile.set(r.markdown);
      return profileInfo();
    },
  } satisfies AreaHandlers<typeof profileRequests>;
}
