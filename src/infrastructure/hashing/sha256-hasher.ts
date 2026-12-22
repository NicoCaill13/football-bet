import { createHash } from 'node:crypto';
import { Hasher } from '../../application/ports/backtest-store';

export class Sha256Hasher implements Hasher {
  sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
  }
}
