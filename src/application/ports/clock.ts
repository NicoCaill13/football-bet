import { Instant } from '../../domain/shared/instant';

/** Source of the decision instant. The domain never reads the system clock itself. */
export interface Clock {
  now(): Instant;
}
