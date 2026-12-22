import { Clock } from '../../application/ports/clock';
import { Instant, instantFromEpochMs } from '../../domain/shared/instant';

/** The only place where the engine reads the system clock. */
export class SystemClock implements Clock {
  now(): Instant {
    return instantFromEpochMs(Date.now());
  }
}
