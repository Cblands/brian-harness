import type { PrListItem } from '@shared/types';
import { api } from '../../api';

export function openOnGitHub(p: PrListItem): void {
  void api.invoke('prs:seen', { prId: p.id });
  window.open(p.url, '_blank');
}
